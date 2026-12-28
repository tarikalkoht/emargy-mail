//! Async JSON-RPC client supervising the bundled Node.js mail sidecar process.

use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use serde_json::{json, Value};
use tauri::{AppHandle, Emitter};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::process::{Child, ChildStdin, Command};
use tokio::sync::{oneshot, Mutex};

type PendingMap = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

pub struct SidecarBridge {
    stdin: Arc<Mutex<ChildStdin>>,
    pending: PendingMap,
    next_id: AtomicU64,
    child: Arc<Mutex<Option<Child>>>,
}

pub struct SidecarInit {
    pub node_path: PathBuf,
    pub script_path: PathBuf,
    pub exe_path: PathBuf,
    pub data_dir: PathBuf,
    pub vault_key_b64: String,
    pub version: String,
    pub is_packaged: bool,
    pub store: bool,
    pub portable: bool,
}

impl SidecarBridge {
    pub async fn spawn(app: AppHandle, init: SidecarInit) -> Result<Arc<Self>, String> {
        let mut cmd = Command::new(&init.node_path);
        cmd.arg(&init.script_path)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .kill_on_drop(true);

        #[cfg(windows)]
        {
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to start Node mail engine ({}): {}", init.node_path.display(), e))?;

        let stdin = child.stdin.take().ok_or("Sidecar stdin unavailable.")?;
        let stdout = child.stdout.take().ok_or("Sidecar stdout unavailable.")?;

        let stdin_arc = Arc::new(Mutex::new(stdin));
        let pending: PendingMap = Arc::new(Mutex::new(HashMap::new()));
        let (ready_tx, ready_rx) = oneshot::channel::<Result<(), String>>();
        let ready_slot = Arc::new(Mutex::new(Some(ready_tx)));

        let pending_reader = Arc::clone(&pending);
        let app_reader = app.clone();
        let ready_reader = Arc::clone(&ready_slot);

        tauri::async_runtime::spawn(async move {
            let mut lines = BufReader::new(stdout).lines();
            while let Ok(Some(line)) = lines.next_line().await {
                if line.trim().is_empty() {
                    continue;
                }
                let Ok(msg) = serde_json::from_str::<Value>(&line) else {
                    continue;
                };
                let kind = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
                match kind {
                    "ready" => {
                        if let Some(tx) = ready_reader.lock().await.take() {
                            let _ = tx.send(Ok(()));
                        }
                    }
                    "init_error" => {
                        let err = msg
                            .get("error")
                            .and_then(|v| v.as_str())
                            .unwrap_or("Sidecar initialization failed.")
                            .to_string();
                        if let Some(tx) = ready_reader.lock().await.take() {
                            let _ = tx.send(Err(err));
                        }
                    }
                    "res" => {
                        if let Some(id) = msg.get("id").and_then(|v| v.as_u64()) {
                            let tx = pending_reader.lock().await.remove(&id);
                            if let Some(tx) = tx {
                                if msg.get("ok").and_then(|v| v.as_bool()).unwrap_or(false) {
                                    let _ = tx.send(Ok(msg.get("result").cloned().unwrap_or(Value::Null)));
                                } else {
                                    let err = msg
                                        .get("error")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("Unknown error")
                                        .to_string();
                                    let _ = tx.send(Err(err));
                                }
                            }
                        }
                    }
                    "event" => {
                        if let Some(channel) = msg.get("channel").and_then(|v| v.as_str()) {
                            let payload = msg.get("payload").cloned().unwrap_or(Value::Null);
                            let _ = app_reader.emit(channel, payload);
                        }
                    }
                    "host" => {
                        let action = msg.get("action").and_then(|v| v.as_str()).unwrap_or("");
                        let payload = msg.get("payload").cloned().unwrap_or(Value::Null);
                        handle_host_action(&app_reader, action, payload);
                    }
                    _ => {}
                }
            }

            // Sidecar exited: fail any waiting requests
            if let Some(tx) = ready_reader.lock().await.take() {
                let _ = tx.send(Err("Mail engine exited before becoming ready.".to_string()));
            }
            let mut map = pending_reader.lock().await;
            for (_, tx) in map.drain() {
                let _ = tx.send(Err("Mail engine stopped unexpectedly.".to_string()));
            }
        });

        // Send init handshake over stdin (vault key never touches CLI args or env)
        let init_msg = json!({
            "type": "init",
            "dataDir": init.data_dir.to_string_lossy(),
            "exePath": init.exe_path.to_string_lossy(),
            "vaultKeyBase64": init.vault_key_b64,
            "version": init.version,
            "isPackaged": init.is_packaged,
            "store": init.store,
            "portable": init.portable,
        });
        {
            let mut writer = stdin_arc.lock().await;
            let mut line = init_msg.to_string();
            line.push('\n');
            writer.write_all(line.as_bytes()).await.map_err(|e| e.to_string())?;
            writer.flush().await.map_err(|e| e.to_string())?;
        }

        tokio::time::timeout(std::time::Duration::from_secs(60), ready_rx)
            .await
            .map_err(|_| "Timed out waiting for mail engine startup.".to_string())?
            .map_err(|_| "Mail engine closed during startup.".to_string())??;

        Ok(Arc::new(Self {
            stdin: stdin_arc,
            pending,
            next_id: AtomicU64::new(1),
            child: Arc::new(Mutex::new(Some(child))),
        }))
    }

    pub async fn call(&self, channel: &str, args: Vec<Value>) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let (tx, rx) = oneshot::channel();
        self.pending.lock().await.insert(id, tx);

        let req = json!({
            "type": "req",
            "id": id,
            "channel": channel,
            "args": args,
        });
        {
            let mut writer = self.stdin.lock().await;
            let mut line = req.to_string();
            line.push('\n');
            if let Err(e) = writer.write_all(line.as_bytes()).await {
                self.pending.lock().await.remove(&id);
                return Err(format!("Failed to write to mail engine: {}", e));
            }
            let _ = writer.flush().await;
        }

        rx.await
            .map_err(|_| "Mail engine closed before answering.".to_string())?
    }

    pub async fn shutdown(&self) {
        let msg = "{\"type\":\"shutdown\"}\n";
        if let Ok(mut writer) = self.stdin.try_lock() {
            let _ = writer.write_all(msg.as_bytes()).await;
            let _ = writer.flush().await;
        }
        if let Some(mut child) = self.child.lock().await.take() {
            let _ = tokio::time::timeout(std::time::Duration::from_secs(3), child.wait()).await;
            let _ = child.kill().await;
        }
    }
}

fn handle_host_action(app: &AppHandle, action: &str, payload: Value) {
    match action {
        "notify" => {
            use tauri_plugin_notification::NotificationExt;
            let title = payload.get("title").and_then(|v| v.as_str()).unwrap_or("Emargy Mail");
            let body = payload.get("body").and_then(|v| v.as_str()).unwrap_or("");
            let _ = app.notification().builder().title(title).body(body).show();
        }
        "openExternal" => {
            if let Some(url) = payload.get("url").and_then(|v| v.as_str()) {
                let lower = url.to_ascii_lowercase();
                if lower.starts_with("https://")
                    || lower.starts_with("http://")
                    || lower.starts_with("mailto:")
                    || lower.starts_with("ms-windows-store://")
                {
                    use tauri_plugin_shell::ShellExt;
                    #[allow(deprecated)]
                    let _ = app.shell().open(url, None);
                }
            }
        }
        "autostart" => {
            use tauri_plugin_autostart::ManagerExt;
            let enabled = payload.get("enabled").and_then(|v| v.as_bool()).unwrap_or(false);
            let mgr = app.autolaunch();
            let _ = if enabled { mgr.enable() } else { mgr.disable() };
        }
        "quit" => {
            crate::request_clean_quit(app.clone());
        }
        "installUpdate" => {
            if let Some(installer) = payload.get("installer").and_then(|v| v.as_str()) {
                crate::request_update(app.clone(), PathBuf::from(installer));
            }
        }
        _ => {}
    }
}
