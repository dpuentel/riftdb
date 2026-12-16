pub mod bundle;
pub mod keyring_store;
pub mod vault;

use std::path::{Path, PathBuf};
use std::sync::RwLock;

use secrecy::SecretString;
use serde::{Deserialize, Serialize};

use crate::error::{sanitize_error_text, RiftError, RiftResult};

pub use bundle::SecretBundle;
pub use keyring_store::{InMemorySecretStore, KeyringSecretStore, SecretBackendKind, SecretStore};
pub use vault::EncryptedVaultStore;

const KEYRING_SERVICE: &str = "com.riftdb.app";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SecretStoreStatus {
    pub backend: SecretBackendKind,
    pub vault_exists: bool,
    pub vault_unlocked: bool,
}

pub struct SecretManager {
    keyring: KeyringSecretStore,
    vault: EncryptedVaultStore,
    custom_store: Option<Box<dyn SecretStore>>,
    active_backend: RwLock<SecretBackendKind>,
}

impl SecretManager {
    pub fn new(vault_path: PathBuf) -> Self {
        let initial_backend = if vault_path.exists() {
            SecretBackendKind::EncryptedVault
        } else {
            SecretBackendKind::OsKeychain
        };
        Self {
            keyring: KeyringSecretStore::new(KEYRING_SERVICE),
            vault: EncryptedVaultStore::new(vault_path),
            custom_store: None,
            active_backend: RwLock::new(initial_backend),
        }
    }

    pub fn with_store(store: Box<dyn SecretStore>, vault_path: PathBuf) -> Self {
        Self {
            keyring: KeyringSecretStore::new(KEYRING_SERVICE),
            vault: EncryptedVaultStore::new(vault_path),
            custom_store: Some(store),
            active_backend: RwLock::new(SecretBackendKind::OsKeychain),
        }
    }

    pub fn status(&self) -> SecretStoreStatus {
        let backend = self
            .active_backend
            .read()
            .map(|g| *g)
            .unwrap_or(SecretBackendKind::OsKeychain);
        SecretStoreStatus {
            backend,
            vault_exists: self.vault.exists(),
            vault_unlocked: self.vault.is_unlocked(),
        }
    }

    pub fn enable_encrypted_vault(
        &self,
        master_passphrase: &SecretString,
    ) -> RiftResult<SecretStoreStatus> {
        if self.vault.exists() {
            self.vault.unlock(master_passphrase)?;
        } else {
            self.vault.initialize(master_passphrase)?;
        }
        let mut guard = self
            .active_backend
            .write()
            .map_err(|_| RiftError::Secrets("Secret backend lock poisoned".to_string()))?;
        *guard = SecretBackendKind::EncryptedVault;
        drop(guard);
        Ok(self.status())
    }

    pub fn unlock_encrypted_vault(
        &self,
        master_passphrase: &SecretString,
    ) -> RiftResult<SecretStoreStatus> {
        self.vault.unlock(master_passphrase)?;
        let mut guard = self
            .active_backend
            .write()
            .map_err(|_| RiftError::Secrets("Secret backend lock poisoned".to_string()))?;
        *guard = SecretBackendKind::EncryptedVault;
        drop(guard);
        Ok(self.status())
    }

    pub fn lock_encrypted_vault(&self) -> SecretStoreStatus {
        self.vault.lock();
        self.status()
    }

    pub fn relocate_vault(&self, target_dir: &Path, migrate_existing: bool) -> RiftResult<()> {
        let next_vault_path = target_dir.join(crate::storage::storage_config::VAULT_FILE_NAME);
        self.vault.relocate(next_vault_path, migrate_existing)?;
        if let Ok(mut guard) = self.active_backend.write() {
            *guard = if self.vault.exists() {
                SecretBackendKind::EncryptedVault
            } else {
                SecretBackendKind::OsKeychain
            };
        }
        Ok(())
    }

    pub fn get(&self, secret_ref: &str) -> RiftResult<Option<SecretBundle>> {
        if let Some(ref custom) = self.custom_store {
            return custom.get(secret_ref);
        }
        match self.status().backend {
            SecretBackendKind::OsKeychain => self.keyring.get(secret_ref),
            SecretBackendKind::EncryptedVault => self.vault.get(secret_ref),
        }
    }

    pub fn set(&self, secret_ref: &str, bundle: &SecretBundle) -> RiftResult<()> {
        if let Some(ref custom) = self.custom_store {
            return custom.set(secret_ref, bundle);
        }
        match self.status().backend {
            SecretBackendKind::OsKeychain => self.keyring.set(secret_ref, bundle),
            SecretBackendKind::EncryptedVault => self.vault.set(secret_ref, bundle),
        }
    }

    pub fn delete(&self, secret_ref: &str) -> RiftResult<()> {
        if let Some(ref custom) = self.custom_store {
            return custom.delete(secret_ref);
        }
        match self.status().backend {
            SecretBackendKind::OsKeychain => self.keyring.delete(secret_ref),
            SecretBackendKind::EncryptedVault => self.vault.delete(secret_ref),
        }
    }
}

pub fn sanitize_with_bundle(raw: &str, bundle: &SecretBundle) -> String {
    let secrets = bundle.exposed_secrets();
    sanitize_error_text(raw, &secrets)
}

#[cfg(test)]
mod tests {
    use super::*;
    use base64::Engine;
    use secrecy::ExposeSecret;

    #[test]
    fn secret_bundle_debug_never_exposes_plaintext() {
        let bundle = SecretBundle {
            db_password: Some(SecretString::from("db-s3cr3t-pw")),
            ssh_password: Some(SecretString::from("ssh-s3cr3t-pw")),
            ssh_passphrase: Some(SecretString::from("ssh-passphrase-99")),
            ssh_private_key: Some(SecretString::from("-----BEGIN PRIVATE KEY-----SECRETKEY")),
            tls_client_key: Some(SecretString::from("-----BEGIN TLS KEY-----TLSSECRET")),
            git_https_token: Some(SecretString::from("git-pat-secret-77")),
        };

        let debug_text = format!("{bundle:?}");
        for leak in [
            "db-s3cr3t-pw",
            "ssh-s3cr3t-pw",
            "ssh-passphrase-99",
            "SECRETKEY",
            "TLSSECRET",
            "git-pat-secret-77",
        ] {
            assert!(
                !debug_text.contains(leak),
                "Debug output leaked secret fragment: {leak}"
            );
        }
        assert!(debug_text.contains("[REDACTED]"));
    }

    #[test]
    fn encrypted_vault_round_trips_and_rejects_wrong_passphrase_or_tampering() {
        let dir = std::env::temp_dir().join(format!("riftdb-vault-{}", uuid::Uuid::new_v4()));
        let vault_path = dir.join("vault.enc");
        let master = SecretString::from("correct-horse-battery-staple");
        let wrong = SecretString::from("wrong-passphrase-123");

        // Use fast Argon2id params in unit test while exercising full KDF + AES-256-GCM pipeline.
        let vault = EncryptedVaultStore::with_kdf_params(vault_path.clone(), 4096, 1, 1);
        vault.initialize(&master).expect("initialize vault");

        let bundle = SecretBundle {
            db_password: Some(SecretString::from("prod-db-password-42")),
            ssh_private_key: Some(SecretString::from("PRIVATE-SSH-PEM-BODY")),
            ..Default::default()
        };
        vault.set("sec-1", &bundle).expect("store bundle");

        // Verify disk contents never include plaintext secrets
        let raw_disk = std::fs::read_to_string(&vault_path).expect("read vault.enc");
        assert!(!raw_disk.contains("prod-db-password-42"));
        assert!(!raw_disk.contains("PRIVATE-SSH-PEM-BODY"));
        assert!(!raw_disk.contains("correct-horse-battery-staple"));

        // Lock -> rejects access while locked
        vault.lock();
        assert!(!vault.is_unlocked());
        assert!(matches!(
            vault.get("sec-1"),
            Err(RiftError::AuthenticationFailed(_))
        ));

        // Wrong passphrase -> AuthenticationFailed
        assert!(matches!(
            vault.unlock(&wrong),
            Err(RiftError::AuthenticationFailed(_))
        ));

        // Correct passphrase -> unlocks & decrypts cleanly
        vault.unlock(&master).expect("unlock with master");
        let loaded = vault
            .get("sec-1")
            .expect("get sec-1")
            .expect("bundle exists");
        assert_eq!(
            loaded.db_password.as_ref().map(|s| s.expose_secret()),
            Some("prod-db-password-42")
        );
        assert_eq!(
            loaded.ssh_private_key.as_ref().map(|s| s.expose_secret()),
            Some("PRIVATE-SSH-PEM-BODY")
        );

        // Delete removes entry
        vault.delete("sec-1").expect("delete sec-1");
        assert!(vault.get("sec-1").expect("after delete").is_none());

        // Tamper ciphertext -> AEAD tag verification fails
        let mut json: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&vault_path).expect("read"))
                .expect("parse envelope");
        let ct = json["ciphertext_b64"].as_str().expect("ct").to_string();
        let mut ct_bytes = base64::engine::general_purpose::STANDARD
            .decode(ct)
            .expect("decode b64");
        ct_bytes[0] ^= 0xFF;
        json["ciphertext_b64"] = serde_json::Value::String(
            base64::engine::general_purpose::STANDARD.encode(ct_bytes),
        );
        std::fs::write(
            &vault_path,
            serde_json::to_string(&json).expect("serialize tampered"),
        )
        .expect("write tampered");

        vault.lock();
        assert!(matches!(
            vault.unlock(&master),
            Err(RiftError::AuthenticationFailed(_))
        ));

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn bundle_merge_and_error_sanitization_work() {
        let mut existing = SecretBundle {
            db_password: Some(SecretString::from("original-db-pw")),
            ssh_passphrase: Some(SecretString::from("ssh-pass-1")),
            ..Default::default()
        };
        existing.merge_from(SecretBundle {
            ssh_passphrase: Some(SecretString::from("ssh-pass-2")),
            ..Default::default()
        });

        assert_eq!(
            existing.db_password.as_ref().map(|s| s.expose_secret()),
            Some("original-db-pw")
        );
        assert_eq!(
            existing.ssh_passphrase.as_ref().map(|s| s.expose_secret()),
            Some("ssh-pass-2")
        );

        let sanitized = sanitize_with_bundle(
            "postgres://app:original-db-pw@db:5432/prod auth error ssh-pass-2",
            &existing,
        );
        assert!(!sanitized.contains("original-db-pw"));
        assert!(!sanitized.contains("ssh-pass-2"));
        assert!(sanitized.contains("[REDACTED]"));
    }
}
