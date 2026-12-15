use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, RwLock};

use aes_gcm::aead::rand_core::RngCore;
use aes_gcm::aead::{Aead, KeyInit, OsRng};
use aes_gcm::{Aes256Gcm, Nonce};
use argon2::{Algorithm, Argon2, Params, Version};
use base64::engine::general_purpose::STANDARD as B64;
use base64::Engine;
use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use zeroize::{Zeroize, Zeroizing};

use crate::error::{RiftError, RiftResult};

use super::bundle::SecretBundle;
use super::keyring_store::SecretStore;

const DEFAULT_M_COST_KIB: u32 = 19_456;
const DEFAULT_T_COST: u32 = 2;
const DEFAULT_P_COST: u32 = 1;
const MIN_PASSPHRASE_LEN: usize = 8;

#[derive(Serialize, Deserialize)]
struct VaultEnvelope {
    version: u32,
    kdf: String,
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
    salt_b64: String,
    nonce_b64: String,
    ciphertext_b64: String,
}

struct UnlockedVault {
    key: Zeroizing<[u8; 32]>,
    salt: Vec<u8>,
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
    entries: HashMap<String, String>,
}

impl Drop for UnlockedVault {
    fn drop(&mut self) {
        for value in self.entries.values_mut() {
            value.zeroize();
        }
    }
}

pub struct EncryptedVaultStore {
    path: RwLock<PathBuf>,
    default_m_cost: u32,
    default_t_cost: u32,
    default_p_cost: u32,
    state: Mutex<Option<UnlockedVault>>,
}

impl EncryptedVaultStore {
    pub fn new(path: PathBuf) -> Self {
        Self {
            path: RwLock::new(path),
            default_m_cost: DEFAULT_M_COST_KIB,
            default_t_cost: DEFAULT_T_COST,
            default_p_cost: DEFAULT_P_COST,
            state: Mutex::new(None),
        }
    }

    pub fn with_kdf_params(path: PathBuf, m_cost: u32, t_cost: u32, p_cost: u32) -> Self {
        Self {
            path: RwLock::new(path),
            default_m_cost: m_cost,
            default_t_cost: t_cost,
            default_p_cost: p_cost,
            state: Mutex::new(None),
        }
    }

    fn current_path(&self) -> PathBuf {
        self.path
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| PathBuf::from("vault.enc"))
    }

    pub fn exists(&self) -> bool {
        self.current_path().exists()
    }

    pub fn is_unlocked(&self) -> bool {
        self.state.lock().map(|g| g.is_some()).unwrap_or(false)
    }

    pub fn relocate(&self, next_path: PathBuf, migrate_existing: bool) -> RiftResult<()> {
        let mut path_guard = self
            .path
            .write()
            .map_err(|_| RiftError::Secrets("Encrypted vault path lock poisoned".to_string()))?;
        if *path_guard == next_path {
            return Ok(());
        }
        self.lock();
        if migrate_existing && path_guard.exists() && !next_path.exists() {
            if let Some(parent) = next_path.parent() {
                if !parent.as_os_str().is_empty() {
                    std::fs::create_dir_all(parent).map_err(|e| {
                        RiftError::Secrets(format!("Failed creating vault directory: {e}"))
                    })?;
                }
            }
            std::fs::copy(&*path_guard, &next_path).map_err(|e| {
                RiftError::Secrets(format!("Failed copying encrypted vault: {e}"))
            })?;
        }
        *path_guard = next_path;
        Ok(())
    }

    pub fn initialize(&self, master_passphrase: &SecretString) -> RiftResult<()> {
        validate_passphrase(master_passphrase)?;

        let mut salt = vec![0u8; 16];
        OsRng.fill_bytes(&mut salt);

        let key = derive_key(
            master_passphrase,
            &salt,
            self.default_m_cost,
            self.default_t_cost,
            self.default_p_cost,
        )?;

        let unlocked = UnlockedVault {
            key,
            salt,
            m_cost: self.default_m_cost,
            t_cost: self.default_t_cost,
            p_cost: self.default_p_cost,
            entries: HashMap::new(),
        };

        let vault_path = self.current_path();
        write_encrypted_envelope(&vault_path, &unlocked)?;
        let mut guard = self
            .state
            .lock()
            .map_err(|_| RiftError::Secrets("Encrypted vault mutex poisoned".to_string()))?;
        *guard = Some(unlocked);
        Ok(())
    }

    pub fn unlock(&self, master_passphrase: &SecretString) -> RiftResult<()> {
        let vault_path = self.current_path();
        if !vault_path.exists() {
            return Err(RiftError::NotFound(
                "Encrypted local vault has not been initialized.".to_string(),
            ));
        }

        let raw = std::fs::read_to_string(&vault_path)
            .map_err(|e| RiftError::Secrets(format!("Failed reading encrypted vault: {e}")))?;
        let envelope: VaultEnvelope = serde_json::from_str(&raw)
            .map_err(|e| RiftError::Secrets(format!("Invalid encrypted vault envelope: {e}")))?;

        if envelope.version != 1 || envelope.kdf != "argon2id" {
            return Err(RiftError::Secrets(
                "Unsupported encrypted vault format.".to_string(),
            ));
        }

        let salt = B64
            .decode(&envelope.salt_b64)
            .map_err(|_| RiftError::Secrets("Invalid vault salt encoding.".to_string()))?;
        let nonce_bytes = B64
            .decode(&envelope.nonce_b64)
            .map_err(|_| RiftError::Secrets("Invalid vault nonce encoding.".to_string()))?;
        let ciphertext = B64
            .decode(&envelope.ciphertext_b64)
            .map_err(|_| RiftError::Secrets("Invalid vault ciphertext encoding.".to_string()))?;

        if nonce_bytes.len() != 12 {
            return Err(RiftError::Secrets("Invalid AES-GCM nonce length.".to_string()));
        }

        let key = derive_key(
            master_passphrase,
            &salt,
            envelope.m_cost,
            envelope.t_cost,
            envelope.p_cost,
        )?;

        let cipher = Aes256Gcm::new_from_slice(key.as_ref())
            .map_err(|_| RiftError::Secrets("Failed initializing AES-256-GCM cipher.".to_string()))?;
        let nonce = Nonce::from_slice(&nonce_bytes);
        let mut plaintext = cipher
            .decrypt(nonce, ciphertext.as_ref())
            .map_err(|_| RiftError::AuthenticationFailed("Invalid master passphrase or tampered vault.".to_string()))?;

        let entries: HashMap<String, String> = serde_json::from_slice(&plaintext).map_err(|e| {
            plaintext.zeroize();
            RiftError::Secrets(format!("Corrupt decrypted vault payload: {e}"))
        })?;
        plaintext.zeroize();

        let mut guard = self
            .state
            .lock()
            .map_err(|_| RiftError::Secrets("Encrypted vault mutex poisoned".to_string()))?;
        *guard = Some(UnlockedVault {
            key,
            salt,
            m_cost: envelope.m_cost,
            t_cost: envelope.t_cost,
            p_cost: envelope.p_cost,
            entries,
        });
        Ok(())
    }

    pub fn lock(&self) {
        if let Ok(mut guard) = self.state.lock() {
            *guard = None;
        }
    }
}

impl SecretStore for EncryptedVaultStore {
    fn get(&self, secret_ref: &str) -> RiftResult<Option<SecretBundle>> {
        let guard = self
            .state
            .lock()
            .map_err(|_| RiftError::Secrets("Encrypted vault mutex poisoned".to_string()))?;
        let unlocked = guard.as_ref().ok_or_else(|| {
            RiftError::AuthenticationFailed("Encrypted local vault is locked.".to_string())
        })?;
        match unlocked.entries.get(secret_ref) {
            Some(raw) => {
                let secret = SecretString::from(raw.clone());
                Ok(Some(SecretBundle::from_json_secret(&secret)?))
            }
            None => Ok(None),
        }
    }

    fn set(&self, secret_ref: &str, bundle: &SecretBundle) -> RiftResult<()> {
        let encoded = bundle.to_json_secret()?;
        let mut guard = self
            .state
            .lock()
            .map_err(|_| RiftError::Secrets("Encrypted vault mutex poisoned".to_string()))?;
        let unlocked = guard.as_mut().ok_or_else(|| {
            RiftError::AuthenticationFailed("Encrypted local vault is locked.".to_string())
        })?;
        unlocked
            .entries
            .insert(secret_ref.to_string(), encoded.expose_secret().to_string());
        write_encrypted_envelope(&self.current_path(), unlocked)
    }

    fn delete(&self, secret_ref: &str) -> RiftResult<()> {
        let mut guard = self
            .state
            .lock()
            .map_err(|_| RiftError::Secrets("Encrypted vault mutex poisoned".to_string()))?;
        let unlocked = guard.as_mut().ok_or_else(|| {
            RiftError::AuthenticationFailed("Encrypted local vault is locked.".to_string())
        })?;
        if let Some(mut old) = unlocked.entries.remove(secret_ref) {
            old.zeroize();
            write_encrypted_envelope(&self.current_path(), unlocked)?;
        }
        Ok(())
    }
}

fn validate_passphrase(passphrase: &SecretString) -> RiftResult<()> {
    if passphrase.expose_secret().chars().count() < MIN_PASSPHRASE_LEN {
        return Err(RiftError::Validation(format!(
            "Master passphrase must be at least {MIN_PASSPHRASE_LEN} characters."
        )));
    }
    Ok(())
}

fn derive_key(
    passphrase: &SecretString,
    salt: &[u8],
    m_cost: u32,
    t_cost: u32,
    p_cost: u32,
) -> RiftResult<Zeroizing<[u8; 32]>> {
    let params = Params::new(m_cost, t_cost, p_cost, Some(32))
        .map_err(|e| RiftError::Secrets(format!("Invalid Argon2id parameters: {e}")))?;
    let argon2 = Argon2::new(Algorithm::Argon2id, Version::V0x13, params);
    let mut key = Zeroizing::new([0u8; 32]);
    argon2
        .hash_password_into(passphrase.expose_secret().as_bytes(), salt, key.as_mut())
        .map_err(|e| RiftError::Secrets(format!("Argon2id key derivation failed: {e}")))?;
    Ok(key)
}

fn write_encrypted_envelope(path: &Path, unlocked: &UnlockedVault) -> RiftResult<()> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| {
                RiftError::Secrets(format!("Failed creating vault directory: {e}"))
            })?;
        }
    }

    let mut plaintext = serde_json::to_vec(&unlocked.entries)
        .map_err(|e| RiftError::Secrets(format!("Failed serializing vault map: {e}")))?;

    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);

    let cipher = Aes256Gcm::new_from_slice(unlocked.key.as_ref())
        .map_err(|_| RiftError::Secrets("Failed initializing AES-256-GCM cipher.".to_string()))?;
    let nonce = Nonce::from_slice(&nonce_bytes);
    let ciphertext = cipher
        .encrypt(nonce, plaintext.as_ref())
        .map_err(|_| RiftError::Secrets("AES-256-GCM encryption failed.".to_string()))?;
    plaintext.zeroize();

    let envelope = VaultEnvelope {
        version: 1,
        kdf: "argon2id".to_string(),
        m_cost: unlocked.m_cost,
        t_cost: unlocked.t_cost,
        p_cost: unlocked.p_cost,
        salt_b64: B64.encode(&unlocked.salt),
        nonce_b64: B64.encode(nonce_bytes),
        ciphertext_b64: B64.encode(ciphertext),
    };

    let json = serde_json::to_string_pretty(&envelope)
        .map_err(|e| RiftError::Secrets(format!("Failed serializing vault envelope: {e}")))?;

    let tmp_path = path.with_extension("enc.tmp");
    std::fs::write(&tmp_path, json.as_bytes())
        .map_err(|e| RiftError::Secrets(format!("Failed writing vault file: {e}")))?;

    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&tmp_path, std::fs::Permissions::from_mode(0o600));
    }

    std::fs::rename(&tmp_path, path)
        .map_err(|e| RiftError::Secrets(format!("Failed committing vault file: {e}")))?;

    Ok(())
}
