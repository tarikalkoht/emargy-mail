#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod sidecar;
mod vault_key;

use std::fs;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use serde_json::{json, Value};
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, State, Theme, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_clipboard_manager::ClipboardExt;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_shell::ShellExt;
use tokio::sync::watch;

use crate::sidecar::{SidecarBridge, SidecarInit};

pub struct QuittingFlag(pub AtomicBool);

struct AppState {
    sidecar_rx: watch::Receiver<Option<Result<Arc<SidecarBridge>, String>>>,
    close_to_tray: Arc<AtomicBool>,
    store_build: bool,
    portable: bool,
    version: String,
}

impl AppState {
    async fn sidecar(&self) -> Result<Arc<SidecarBridge>, String> {
        let mut rx = self.sidecar_rx.clone();
        let ready = rx
            .wait_for(|v| v.is_some())
            .await
            .map_err(|_| "Mail engine startup was cancelled.".to_string())?;
        ready.as_ref().unwrap().clone()
    }

    fn current_sidecar(&self) -> Option<Arc<SidecarBridge>> {
        self.sidecar_rx
            .borrow()
            .as_ref()
            .and_then(|res| res.as_ref().ok())
            .cloned()
    }
}

pub fn request_clean_quit(app: AppHandle) {
    stop_then(app, |app| app.exit(0));
}

/// Quits, then lets the verified installer replace this copy and open the new version.
/// The mail engine is stopped first, so none of the installed files are in use.
pub fn request_update(app: AppHandle, installer: PathBuf) {
    stop_then(app, move |app| match update_command(&installer).spawn() {
        Ok(_) => app.exit(0),
        // Never leave the reader with a closed app: open this version again.
        Err(error) => {
            eprintln!("Could not start the update: {error}");
            app.request_restart();
        }
    });
}

/// `/S` installs silently over the current copy; `/R` opens the app when it is done.
fn update_command(installer: &std::path::Path) -> std::process::Command {
    let mut command = std::process::Command::new(installer);
    command.args(["/S", "/R"]);
    command
}

fn stop_then(app: AppHandle, finish: impl FnOnce(AppHandle) + Send + 'static) {
    if let Some(flag) = app.try_state::<QuittingFlag>() {
        if flag.0.swap(true, Ordering::SeqCst) {
            return;
        }
    }
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.hide();
    }
    let sc = app
        .try_state::<AppState>()
        .and_then(|st| st.current_sidecar());
    tauri::async_runtime::spawn(async move {
        if let Some(sidecar) = sc {
            sidecar.shutdown().await;
        }
        finish(app);
    });
}

fn is_store_build(exe_dir: &std::path::Path) -> bool {
    if std::env::var("EMARGY_STORE").ok().as_deref() == Some("1") {
        return true;
    }
    if exe_dir.join("store-build.flag").exists() {
        return true;
    }
    #[cfg(windows)]
    {
        let s = exe_dir.to_string_lossy().to_ascii_lowercase();
        if s.contains("\\windowsapps\\emargy.emargymail") {
            return true;
        }
    }
    false
}

fn resolve_sidecar_paths(app: &AppHandle) -> Result<(PathBuf, PathBuf), String> {
    let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
    let exe_dir = exe_path.parent().ok_or("Executable directory missing.")?;

    #[cfg(windows)]
    let bin_name = "emargy-node.exe";
    #[cfg(not(windows))]
    let bin_name = "emargy-node";

    let mut node_candidates = vec![exe_dir.join(bin_name)];
    if let Ok(res_dir) = app.path().resource_dir() {
        node_candidates.push(res_dir.join(bin_name));
    }

    let packaged_node = node_candidates.into_iter().find(|p| p.exists());

    let mut script_candidates = Vec::new();
    if let Ok(res_dir) = app.path().resource_dir() {
        script_candidates.push(res_dir.join("resources").join("backend").join("electron").join("sidecar.cjs"));
        script_candidates.push(res_dir.join("backend").join("electron").join("sidecar.cjs"));
    }
    script_candidates.push(exe_dir.join("resources").join("backend").join("electron").join("sidecar.cjs"));
    if let Some(repo) = exe_dir.ancestors().nth(3) {
        script_candidates.push(repo.join("electron").join("sidecar.cjs"));
    }
    if let Ok(cwd) = std::env::current_dir() {
        script_candidates.push(cwd.join("electron").join("sidecar.cjs"));
        if let Some(parent) = cwd.parent() {
            script_candidates.push(parent.join("electron").join("sidecar.cjs"));
        }
    }

    let script_path = script_candidates
        .into_iter()
        .find(|p| p.exists())
        .ok_or_else(|| "Could not locate electron/sidecar.cjs.".to_string())?;

    let node_path = packaged_node.unwrap_or_else(|| {
        #[cfg(windows)]
        {
            PathBuf::from("node.exe")
        }
        #[cfg(not(windows))]
        {
            PathBuf::from("node")
        }
    });

    Ok((node_path, script_path))
}

fn show_main_window(app: &AppHandle) {
    if let Some(win) = app.get_webview_window("main") {
        let _ = win.unminimize();
        let _ = win.show();
        let _ = win.set_focus();
    }
}

/// Write a file that came by email and mark it as downloaded from the internet, as browsers and
/// Outlook do, so SmartScreen and Office's Protected View still check it when it is opened.
fn write_untrusted_file(dest: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    fs::write(dest, bytes).map_err(|e| e.to_string())?;
    #[cfg(windows)]
    {
        let mut zone = dest.as_os_str().to_os_string();
        zone.push(":Zone.Identifier");
        // Some drives (FAT, some network shares) cannot hold the mark; the file is still saved.
        let _ = fs::write(zone, b"[ZoneTransfer]\r\nZoneId=3\r\n");
    }
    Ok(())
}

/// The window may only ever show the app itself: a dropped link or file must not replace it.
/// `about:` and `blob:` are the email, print and PDF preview frames.
fn is_app_url(url: &tauri::Url) -> bool {
    match url.scheme() {
        "tauri" | "about" | "blob" => true,
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                || (cfg!(debug_assertions)
                    && url.host_str() == Some("127.0.0.1")
                    && url.port() == Some(5173))
        }
        _ => false,
    }
}

/// Fetch a file from the mail engine, ask the reader where to put it, write it there, and log it.
/// Returns the chosen path, or null when the dialog was cancelled.
async fn save_fetched_file(
    app: &AppHandle,
    state: &State<'_, AppState>,
    args: Vec<Value>,
    fetch_channel: &str,
    audit_channel: &str,
    fallback_name: &str,
    filter: Option<(&str, &[&str])>,
) -> Result<Value, String> {
    let sc = state.sidecar().await?;
    let message_id = args
        .first()
        .and_then(|v| v.get("messageId"))
        .cloned()
        .unwrap_or(Value::Null);
    let fetched = sc.call(fetch_channel, args).await?;
    let filename = fetched
        .get("filename")
        .and_then(|v| v.as_str())
        .unwrap_or(fallback_name)
        .to_string();
    let b64 = fetched
        .get("contentBase64")
        .and_then(|v| v.as_str())
        .ok_or("The mail engine returned no file.")?;
    let bytes = B64.decode(b64).map_err(|e| e.to_string())?;
    let mut dialog = app.dialog().file().set_file_name(&filename);
    if let Some((label, extensions)) = filter {
        dialog = dialog.add_filter(label, extensions);
    }
    let Some(dest) = dialog.blocking_save_file().and_then(|p| p.into_path().ok()) else {
        return Ok(Value::Null);
    };
    write_untrusted_file(&dest, &bytes)?;
    let _ = sc
        .call(audit_channel, vec![json!({ "messageId": message_id, "filename": filename })])
        .await;
    Ok(Value::String(dest.to_string_lossy().to_string()))
}

#[tauri::command]
async fn rpc(
    app: AppHandle,
    state: State<'_, AppState>,
    channel: String,
    args: Vec<Value>,
) -> Result<Value, String> {
    match channel.as_str() {
        "app:info" => Ok(json!({
            "platform": if cfg!(windows) { "win32" } else { "linux" },
            "store": state.store_build,
            "portable": state.portable,
            "version": state.version,
            "titleBar": 0,
            "shell": "tauri"
        })),
        "app:quit" => {
            request_clean_quit(app);
            Ok(Value::Bool(true))
        }
        "window:theme" => {
            if let Some(win) = app.get_webview_window("main") {
                let theme = match args.first() {
                    Some(v) if v.get("dark").and_then(|d| d.as_bool()) == Some(true) => Some(Theme::Dark),
                    Some(v) if v.get("dark").and_then(|d| d.as_bool()) == Some(false) => Some(Theme::Light),
                    Some(v) if v.as_str() == Some("dark") => Some(Theme::Dark),
                    Some(v) if v.as_str() == Some("light") => Some(Theme::Light),
                    _ => None,
                };
                let _ = win.set_theme(theme);
            }
            Ok(Value::Bool(true))
        }
        "clipboard:write" => {
            let text = args.first().and_then(|v| v.as_str()).unwrap_or("");
            let clipped: String = text.chars().take(200_000).collect();
            app.clipboard().write_text(clipped).map_err(|e| e.to_string())?;
            Ok(Value::Bool(true))
        }
        "badge:set" => {
            let label = args
                .first()
                .and_then(|v| v.get("label"))
                .and_then(|v| v.as_str())
                .unwrap_or("");
            if let Some(tray) = app.tray_by_id("main-tray") {
                let tip = if label.is_empty() {
                    "Emargy Mail".to_string()
                } else {
                    format!("Emargy Mail ({})", label)
                };
                let _ = tray.set_tooltip(Some(&tip));
            }
            Ok(Value::Bool(true))
        }
        "link:open" => {
            let url = args.first().and_then(|v| v.as_str()).unwrap_or("").trim();
            let lower = url.to_ascii_lowercase();
            let safe = lower.starts_with("https://")
                || lower.starts_with("http://")
                || lower.starts_with("mailto:")
                || lower.starts_with("tel:");
            if safe {
                #[allow(deprecated)]
                if let Err(err) = app.shell().open(url, None) {
                    #[cfg(windows)]
                    {
                        use std::os::windows::process::CommandExt;
                        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
                        std::process::Command::new("rundll32.exe")
                            .args(["url.dll,FileProtocolHandler", url])
                            .creation_flags(CREATE_NO_WINDOW)
                            .spawn()
                            .map_err(|e| format!("{err}; fallback failed: {e}"))?;
                    }
                    #[cfg(not(windows))]
                    return Err(err.to_string());
                }
                Ok(Value::Bool(true))
            } else {
                Err("Blocked unsafe link protocol.".to_string())
            }
        }
        "compose:pickImage" => {
            let picked = app
                .dialog()
                .file()
                .add_filter("Images", &["png", "jpg", "jpeg", "gif", "webp"])
                .blocking_pick_file();
            let Some(file_path) = picked.and_then(|p| p.into_path().ok()) else {
                return Ok(Value::Null);
            };
            let meta = fs::metadata(&file_path).map_err(|e| e.to_string())?;
            if meta.len() > 5 * 1024 * 1024 {
                return Err("Images must be smaller than 5 MB.".to_string());
            }
            let bytes = fs::read(&file_path).map_err(|e| e.to_string())?;
            let ext = file_path
                .extension()
                .and_then(|e| e.to_str())
                .unwrap_or("png")
                .to_ascii_lowercase();
            let mime = if ext == "jpg" { "jpeg" } else { ext.as_str() };
            Ok(Value::String(format!("data:image/{};base64,{}", mime, B64.encode(&bytes))))
        }
        "compose:pickFiles" => {
            let picked = app.dialog().file().blocking_pick_files();
            let Some(files) = picked else {
                return Ok(Value::Array(vec![]));
            };
            let mut out = Vec::new();
            for fp in files {
                let Ok(path) = fp.into_path() else { continue };
                let meta = fs::metadata(&path).map_err(|e| e.to_string())?;
                if meta.len() > 20 * 1024 * 1024 {
                    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("file");
                    return Err(format!("{} is larger than 20 MB.", name));
                }
                let bytes = fs::read(&path).map_err(|e| e.to_string())?;
                let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("attachment");
                out.push(json!({
                    "filename": name,
                    "contentType": "application/octet-stream",
                    "size": bytes.len(),
                    "content": B64.encode(&bytes),
                }));
            }
            Ok(Value::Array(out))
        }
        "attachment:save" => {
            save_fetched_file(&app, &state, args, "attachment:fetch", "attachment:audited", "attachment", None).await
        }
        "message:save" => {
            save_fetched_file(
                &app,
                &state,
                args,
                "message:fetchFile",
                "message:audited",
                "message.eml",
                Some(("Email", &["eml"])),
            )
            .await
        }
        "contacts:import" => {
            let project_id = args
                .first()
                .and_then(|v| v.get("projectId"))
                .and_then(|v| v.as_str())
                .unwrap_or("all")
                .to_string();
            let picked = app
                .dialog()
                .file()
                .add_filter("Contacts (CSV / vCard)", &["csv", "vcf", "vcard", "txt"])
                .blocking_pick_file();
            let Some(src) = picked.and_then(|p| p.into_path().ok()) else {
                return Ok(Value::Null);
            };
            let meta = fs::metadata(&src).map_err(|e| e.to_string())?;
            if meta.len() > 5 * 1024 * 1024 {
                return Err("Contacts file must be smaller than 5 MB.".to_string());
            }
            let content = fs::read_to_string(&src).map_err(|e| e.to_string())?;
            let filename = src
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("contacts.csv")
                .to_string();
            let sc = state.sidecar().await?;
            sc.call(
                "contacts:importText",
                vec![json!({ "content": content, "filename": filename, "projectId": project_id })],
            )
            .await
        }
        "contacts:parseFile" => {
            let picked = app
                .dialog()
                .file()
                .add_filter("Contacts (CSV / vCard)", &["csv", "vcf", "vcard", "txt"])
                .blocking_pick_file();
            let Some(src) = picked.and_then(|p| p.into_path().ok()) else {
                return Ok(Value::Null);
            };
            let meta = fs::metadata(&src).map_err(|e| e.to_string())?;
            if meta.len() > 5 * 1024 * 1024 {
                return Err("Contacts file must be smaller than 5 MB.".to_string());
            }
            let content = fs::read_to_string(&src).map_err(|e| e.to_string())?;
            let filename = src
                .file_name()
                .and_then(|n| n.to_str())
                .unwrap_or("contacts.csv")
                .to_string();
            let sc = state.sidecar().await?;
            sc.call(
                "contacts:parseText",
                vec![json!({ "content": content, "filename": filename })],
            )
            .await
        }
        "contacts:export" => {
            let sc = state.sidecar().await?;
            let exported = sc.call("contacts:exportText", args).await?;
            let filename = exported
                .get("filename")
                .and_then(|v| v.as_str())
                .unwrap_or("emargy-contacts.csv")
                .to_string();
            let content = exported
                .get("content")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let count = exported.get("count").and_then(|v| v.as_u64()).unwrap_or(0);
            let is_vcf = filename.ends_with(".vcf");
            let saved = app
                .dialog()
                .file()
                .set_file_name(&filename)
                .add_filter(
                    if is_vcf { "vCard" } else { "CSV (Excel)" },
                    if is_vcf { &["vcf"] } else { &["csv"] },
                )
                .blocking_save_file();
            let Some(dest) = saved.and_then(|p| p.into_path().ok()) else {
                return Ok(Value::Null);
            };
            fs::write(&dest, content.as_bytes()).map_err(|e| e.to_string())?;
            Ok(json!({ "path": dest.to_string_lossy(), "count": count }))
        }
        "backup:export" => {
            let sc = state.sidecar().await?;
            let exported = sc.call("backup:exportBuffer", args).await?;
            let b64 = exported
                .get("contentBase64")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let bytes = B64.decode(b64).map_err(|e| e.to_string())?;
            let saved = app
                .dialog()
                .file()
                .set_file_name("emargy-mail-backup.emargy")
                .add_filter("Emargy Backup", &["emargy"])
                .blocking_save_file();
            let Some(dest) = saved.and_then(|p| p.into_path().ok()) else {
                return Ok(Value::Null);
            };
            fs::write(&dest, &bytes).map_err(|e| e.to_string())?;
            Ok(json!({ "path": dest.to_string_lossy(), "bytes": bytes.len() }))
        }
        "backup:import" => {
            let passphrase = args
                .first()
                .and_then(|v| v.get("passphrase"))
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string();
            let picked = app
                .dialog()
                .file()
                .add_filter("Emargy Backup", &["emargy"])
                .blocking_pick_file();
            let Some(src) = picked.and_then(|p| p.into_path().ok()) else {
                return Ok(Value::Null);
            };
            let bytes = fs::read(&src).map_err(|e| e.to_string())?;
            let sc = state.sidecar().await?;
            sc.call(
                "backup:importBuffer",
                vec![json!({
                    "contentBase64": B64.encode(&bytes),
                    "passphrase": passphrase,
                })],
            )
            .await
        }
        _ => {
            let sc = state.sidecar().await?;
            let res = sc.call(&channel, args).await?;
            // Keep closeToTray cached in an AtomicBool so CloseRequested never blocks the UI thread.
            if matches!(channel.as_str(), "state:get" | "settings:update") {
                if let Some(v) = res
                    .get("settings")
                    .and_then(|s| s.get("closeToTray"))
                    .and_then(|b| b.as_bool())
                {
                    state.close_to_tray.store(v, Ordering::Relaxed);
                }
            }
            Ok(res)
        }
    }
}

fn setup_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open Emargy Mail", true, None::<&str>)?;
    let compose = MenuItem::with_id(app, "compose", "New message", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&open, &compose, &quit])?;

    let mut builder = TrayIconBuilder::with_id("main-tray")
        .tooltip("Emargy Mail")
        .menu(&menu)
        .on_menu_event(|app, event| match event.id.as_ref() {
            "open" => show_main_window(app),
            "compose" => {
                show_main_window(app);
                let _ = app.emit("compose:new", json!({}));
            }
            "quit" => request_clean_quit(app.clone()),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click {
                button: MouseButton::Left,
                button_state: MouseButtonState::Up,
                ..
            } = event
            {
                show_main_window(tray.app_handle());
            }
        });

    if let Some(icon) = app.default_window_icon() {
        builder = builder.icon(icon.clone());
    }
    let _ = builder.build(app)?;
    Ok(())
}

fn main() {
    let mut builder = tauri::Builder::default();
    // One window per mailbox store. A run pointed at its own data folder (tests) is a separate
    // store, so it may run next to the reader's app.
    if std::env::var_os("EMARGY_DATA_DIR").is_none() {
        builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
            show_main_window(app);
        }));
    }
    builder
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            None,
        ))
        .manage(QuittingFlag(AtomicBool::new(false)))
        .setup(|app| {
            let handle = app.handle().clone();
            let exe_path = std::env::current_exe().map_err(|e| e.to_string())?;
            let exe_dir = exe_path.parent().ok_or("Executable directory missing.")?;
            let store_build = is_store_build(exe_dir);
            let portable = exe_dir.join("portable.flag").exists()
                || std::env::var("EMARGY_PORTABLE").ok().as_deref() == Some("1");
            let version = app.package_info().version.to_string();

            let data_dir = vault_key::resolve_data_dir()?;
            let key = vault_key::load_or_create_vault_key(&data_dir)?;
            let (node_path, script_path) = resolve_sidecar_paths(&handle)?;

            let (sidecar_tx, sidecar_rx) = watch::channel(None);
            let close_to_tray = Arc::new(AtomicBool::new(true));

            app.manage(AppState {
                sidecar_rx,
                close_to_tray,
                store_build,
                portable,
                version: version.clone(),
            });

            // Start the Node mail engine off the UI thread so the window never freezes on large mailboxes.
            let spawn_handle = handle.clone();
            let init = SidecarInit {
                node_path,
                script_path,
                exe_path,
                data_dir,
                vault_key_b64: B64.encode(key),
                version,
                is_packaged: !cfg!(debug_assertions),
                store: store_build,
                portable,
            };
            tauri::async_runtime::spawn(async move {
                let result = SidecarBridge::spawn(spawn_handle, init).await;
                let _ = sidecar_tx.send(Some(result));
            });

            let link_app = handle.clone();
            let mut win_builder = WebviewWindowBuilder::new(
                app,
                "main",
                WebviewUrl::App("index.html".into()),
            )
            .title("Emargy Mail")
            .inner_size(1340.0, 840.0)
            .min_inner_size(980.0, 620.0)
            .resizable(true)
            .decorations(true)
            .visible(true)
            // Without this, WebView2 on Windows swallows drag and drop inside the page (moving
            // messages to a folder, reordering projects and accounts).
            .disable_drag_drop_handler()
            .on_navigation(is_app_url)
            .on_new_window(move |url, _features| {
                let raw = url.as_str().to_string();
                let scheme = url.scheme().to_ascii_lowercase();
                if scheme == "https" || scheme == "http" || scheme == "mailto" {
                    let host = url.host_str().unwrap_or(&raw).to_string();
                    let app_clone = link_app.clone();
                    let preview: String = raw.chars().take(400).collect();
                    std::thread::spawn(move || {
                        let ok = app_clone
                            .dialog()
                            .message(format!("Open this link in your browser?\n\nSite: {}\n{}", host, preview))
                            .title("Open external link")
                            .kind(MessageDialogKind::Warning)
                            .buttons(MessageDialogButtons::OkCancelCustom(
                                "Open link".to_string(),
                                "Cancel".to_string(),
                            ))
                            .blocking_show();
                        if ok {
                            #[allow(deprecated)]
                            let _ = app_clone.shell().open(&raw, None);
                        }
                    });
                }
                NewWindowResponse::Deny
            });
            if let Some(icon) = app.default_window_icon() {
                win_builder = win_builder.icon(icon.clone())?;
            }
            win_builder.build()?;

            let _ = setup_tray(&handle);
            Ok(())
        })
        .on_window_event(|window, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                let app = window.app_handle();
                let is_quitting = app
                    .try_state::<QuittingFlag>()
                    .map(|f| f.0.load(Ordering::SeqCst))
                    .unwrap_or(false);
                if is_quitting {
                    return;
                }
                let close_to_tray = app
                    .try_state::<AppState>()
                    .map(|st| st.close_to_tray.load(Ordering::Relaxed))
                    .unwrap_or(true);
                api.prevent_close();
                if close_to_tray {
                    let _ = window.hide();
                } else {
                    request_clean_quit(app.clone());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![rpc])
        .run(tauri::generate_context!())
        .expect("error while running Emargy Mail");
}

#[cfg(test)]
mod tests {
    use super::is_app_url;

    #[test]
    fn window_only_shows_the_app() {
        let ok = |u: &str| is_app_url(&u.parse().unwrap());
        assert!(ok("http://tauri.localhost/index.html"));
        assert!(ok("tauri://localhost/index.html"));
        assert!(ok("about:srcdoc"));
        assert!(!ok("https://example.com/"));
        assert!(!ok("https://tauri.localhost.example.com/"));
        assert!(!ok("file:///C:/Users/x/page.html"));
        assert!(!ok("data:text/html,hi"));
    }
}
