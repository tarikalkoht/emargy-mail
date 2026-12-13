//! Local encryption key management and seamless Electron -> Tauri migration.
//!
//! Emargy Mail's SQLite database is encrypted with a random 32-byte AES-256-GCM key.
//! On Electron (v0.12), that 32-byte key was base64-encoded (44 bytes) and wrapped via
//! Electron's `safeStorage.encryptString`, which on Windows uses Chromium OSCrypt:
//!   - `Local State` JSON -> `os_crypt.encrypted_key` -> base64 -> strip `"DPAPI"` (5 bytes)
//!     -> Windows DPAPI (`CryptUnprotectData`) -> 32-byte OSCrypt AES-256-GCM master key
//!   - `vault.key` -> `"v10"` (3 bytes) + 12-byte nonce + ciphertext + 16-byte GCM tag
//!
//! On first launch in Tauri 2, we transparently decrypt Electron's `vault.key` (using
//! `Local State` + DPAPI), re-wrap the exact 32-byte vault key directly with Windows DPAPI
//! into `vault.dpapi.key` (keeping `vault.key` untouched as a read-only backup), and pass
//! the 32-byte key to the Node sidecar over stdin. Existing users keep 100% of their mail,
//! accounts, projects, and settings with zero re-login.

use std::fs;
use std::path::{Path, PathBuf};

use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use rand::RngCore;

/// Resolve the data directory, matching Electron's `app.getPath("userData")` exactly
/// (`%APPDATA%\emargy-mail` on Windows, `~/.config/emargy-mail` on Linux).
pub fn resolve_data_dir() -> Result<PathBuf, String> {
    if let Ok(custom) = std::env::var("EMARGY_DATA_DIR") {
        let trimmed = custom.trim();
        if !trimmed.is_empty() {
            return Ok(PathBuf::from(trimmed));
        }
    }
    #[cfg(windows)]
    {
        let appdata = std::env::var("APPDATA")
            .map_err(|_| "APPDATA environment variable is missing.".to_string())?;
        return Ok(PathBuf::from(appdata).join("emargy-mail"));
    }
    #[cfg(target_os = "linux")]
    {
        if let Ok(xdg) = std::env::var("XDG_CONFIG_HOME") {
            if !xdg.trim().is_empty() {
                return Ok(PathBuf::from(xdg).join("emargy-mail"));
            }
        }
        let home = std::env::var("HOME")
            .map_err(|_| "HOME environment variable is missing.".to_string())?;
        return Ok(PathBuf::from(home).join(".config").join("emargy-mail"));
    }
    #[allow(unreachable_code)]
    Err("Unsupported operating system.".to_string())
}

#[cfg(windows)]
pub fn dpapi_protect(plain: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Security::Cryptography::{
        CryptProtectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    use windows_sys::Win32::Foundation::LocalFree;

    let input = CRYPT_INTEGER_BLOB {
        cbData: plain.len() as u32,
        pbData: plain.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptProtectData(
            &input,
            ptr::null(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("Windows DPAPI CryptProtectData failed.".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let result = slice.to_vec();
    unsafe {
        LocalFree(output.pbData as *mut _);
    }
    Ok(result)
}

#[cfg(windows)]
pub fn dpapi_unprotect(protected: &[u8]) -> Result<Vec<u8>, String> {
    use std::ptr;
    use windows_sys::Win32::Security::Cryptography::{
        CryptUnprotectData, CRYPTPROTECT_UI_FORBIDDEN, CRYPT_INTEGER_BLOB,
    };
    use windows_sys::Win32::Foundation::LocalFree;

    let input = CRYPT_INTEGER_BLOB {
        cbData: protected.len() as u32,
        pbData: protected.as_ptr() as *mut u8,
    };
    let mut output = CRYPT_INTEGER_BLOB {
        cbData: 0,
        pbData: ptr::null_mut(),
    };

    let ok = unsafe {
        CryptUnprotectData(
            &input,
            ptr::null_mut(),
            ptr::null(),
            ptr::null_mut(),
            ptr::null(),
            CRYPTPROTECT_UI_FORBIDDEN,
            &mut output,
        )
    };
    if ok == 0 || output.pbData.is_null() {
        return Err("Windows DPAPI CryptUnprotectData failed.".to_string());
    }
    let slice = unsafe { std::slice::from_raw_parts(output.pbData, output.cbData as usize) };
    let result = slice.to_vec();
    unsafe {
        LocalFree(output.pbData as *mut _);
    }
    Ok(result)
}

#[cfg(windows)]
fn decrypt_electron_v10(data_dir: &Path, vault_bytes: &[u8]) -> Result<[u8; 32], String> {
    use aes_gcm::aead::{Aead, KeyInit};
    use aes_gcm::{Aes256Gcm, Nonce};

    if vault_bytes.len() < 3 + 12 + 16 || &vault_bytes[..3] != b"v10" {
        return Err("Invalid Electron v10 vault.key header.".to_string());
    }
    let local_state_path = data_dir.join("Local State");
    let local_state_str = fs::read_to_string(&local_state_path).map_err(|e| {
        format!(
            "Could not read Electron Local State at {}: {}",
            local_state_path.display(),
            e
        )
    })?;
    let local_state: serde_json::Value = serde_json::from_str(&local_state_str)
        .map_err(|e| format!("Invalid Local State JSON: {}", e))?;
    let enc_key_b64 = local_state
        .get("os_crypt")
        .and_then(|v| v.get("encrypted_key"))
        .and_then(|v| v.as_str())
        .ok_or_else(|| "os_crypt.encrypted_key not found in Local State.".to_string())?;
    let enc_key_raw = B64
        .decode(enc_key_b64.trim())
        .map_err(|e| format!("Invalid os_crypt.encrypted_key base64: {}", e))?;
    if enc_key_raw.len() <= 5 || &enc_key_raw[..5] != b"DPAPI" {
        return Err("Unexpected os_crypt.encrypted_key prefix.".to_string());
    }
    let master_key = dpapi_unprotect(&enc_key_raw[5..])?;
    if master_key.len() != 32 {
        return Err(format!(
            "Unexpected Chromium OSCrypt key length: {}",
            master_key.len()
        ));
    }

    let cipher = Aes256Gcm::new_from_slice(&master_key)
        .map_err(|_| "Failed to initialize AES-256-GCM cipher.".to_string())?;
    let nonce = Nonce::from_slice(&vault_bytes[3..15]);
    let plaintext = cipher
        .decrypt(nonce, &vault_bytes[15..])
        .map_err(|_| "Failed to decrypt Electron vault.key with Local State key.".to_string())?;

    decode_vault_key_bytes(&plaintext)
}

fn decode_vault_key_bytes(raw: &[u8]) -> Result<[u8; 32], String> {
    if raw.len() == 32 {
        let mut out = [0u8; 32];
        out.copy_from_slice(raw);
        return Ok(out);
    }
    let as_str = std::str::from_utf8(raw)
        .map_err(|_| "Decrypted vault key is neither 32 raw bytes nor valid UTF-8 base64.".to_string())?
        .trim();
    let decoded = B64
        .decode(as_str)
        .map_err(|e| format!("Invalid base64 in decrypted vault key: {}", e))?;
    if decoded.len() != 32 {
        return Err(format!("Vault key must be 32 bytes, got {}.", decoded.len()));
    }
    let mut out = [0u8; 32];
    out.copy_from_slice(&decoded);
    Ok(out)
}

fn atomic_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    let tmp = path.with_extension("tmp");
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, path).map_err(|e| e.to_string())?;
    Ok(())
}

/// Load or create the 32-byte AES-256-GCM vault key, migrating from Electron `v10` if present.
#[cfg(windows)]
pub fn load_or_create_vault_key(data_dir: &Path) -> Result<[u8; 32], String> {
    fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let dpapi_file = data_dir.join("vault.dpapi.key");
    if dpapi_file.exists() {
        let blob = fs::read(&dpapi_file).map_err(|e| e.to_string())?;
        let plain = dpapi_unprotect(&blob)?;
        return decode_vault_key_bytes(&plain);
    }

    // Transparent migration from Electron v0.12 vault.key
    let legacy_file = data_dir.join("vault.key");
    if legacy_file.exists() {
        let legacy = fs::read(&legacy_file).map_err(|e| e.to_string())?;
        let key = if legacy.len() >= 31 && &legacy[..3] == b"v10" {
            decrypt_electron_v10(data_dir, &legacy)?
        } else {
            let plain = dpapi_unprotect(&legacy)?;
            decode_vault_key_bytes(&plain)?
        };
        let protected = dpapi_protect(&key)?;
        atomic_write(&dpapi_file, &protected)?;
        return Ok(key);
    }

    // Fresh installation: generate a new 256-bit key protected with Windows DPAPI
    let mut key = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut key);
    let protected = dpapi_protect(&key)?;
    atomic_write(&dpapi_file, &protected)?;
    Ok(key)
}

#[cfg(target_os = "linux")]
pub fn load_or_create_vault_key(data_dir: &Path) -> Result<[u8; 32], String> {
    fs::create_dir_all(data_dir).map_err(|e| e.to_string())?;
    let entry = keyring::Entry::new("emargy-mail", "vault-key")
        .map_err(|e| format!("System keyring unavailable: {}", e))?;
    match entry.get_password() {
        Ok(b64) => decode_vault_key_bytes(b64.as_bytes()),
        Err(_) => {
            let mut key = [0u8; 32];
            rand::thread_rng().fill_bytes(&mut key);
            entry
                .set_password(&B64.encode(key))
                .map_err(|e| format!("Could not store vault key in system keyring: {}", e))?;
            Ok(key)
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;
    use aes_gcm::aead::{Aead, KeyInit};
    use aes_gcm::{Aes256Gcm, Nonce};

    #[test]
    fn dpapi_roundtrip_and_electron_v10_migration() {
        let dir = std::env::temp_dir().join(format!("emargy-vault-test-{}", rand::random::<u64>()));
        fs::create_dir_all(&dir).unwrap();

        // Simulate Electron v0.12 Local State + v10 vault.key
        let mut os_crypt_key = [0u8; 32];
        let mut vault_key = [0u8; 32];
        rand::thread_rng().fill_bytes(&mut os_crypt_key);
        rand::thread_rng().fill_bytes(&mut vault_key);

        let dpapi_os_key = dpapi_protect(&os_crypt_key).unwrap();
        let mut prefixed = b"DPAPI".to_vec();
        prefixed.extend_from_slice(&dpapi_os_key);
        let local_state = serde_json::json!({
            "os_crypt": { "encrypted_key": B64.encode(&prefixed) }
        });
        fs::write(dir.join("Local State"), local_state.to_string()).unwrap();

        let cipher = Aes256Gcm::new_from_slice(&os_crypt_key).unwrap();
        let nonce_bytes = [7u8; 12];
        let b64_vault_key = B64.encode(&vault_key);
        let ct = cipher
            .encrypt(Nonce::from_slice(&nonce_bytes), b64_vault_key.as_bytes())
            .unwrap();
        let mut v10_blob = b"v10".to_vec();
        v10_blob.extend_from_slice(&nonce_bytes);
        v10_blob.extend_from_slice(&ct);
        assert_eq!(v10_blob.len(), 75);
        fs::write(dir.join("vault.key"), &v10_blob).unwrap();

        // First load must transparently migrate v10 -> vault.dpapi.key
        let migrated = load_or_create_vault_key(&dir).unwrap();
        assert_eq!(migrated, vault_key);
        assert!(dir.join("vault.dpapi.key").exists());

        // Subsequent load reads vault.dpapi.key directly even without Local State
        fs::remove_file(dir.join("Local State")).unwrap();
        let reloaded = load_or_create_vault_key(&dir).unwrap();
        assert_eq!(reloaded, vault_key);

        let _ = fs::remove_dir_all(&dir);
    }
}
