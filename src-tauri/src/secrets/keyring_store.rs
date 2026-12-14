use std::collections::HashMap;
use std::sync::Mutex;

use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};

use crate::error::{RiftError, RiftResult};

use super::bundle::SecretBundle;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SecretBackendKind {
    OsKeychain,
    EncryptedVault,
}

pub trait SecretStore: Send + Sync {
    fn get(&self, secret_ref: &str) -> RiftResult<Option<SecretBundle>>;
    fn set(&self, secret_ref: &str, bundle: &SecretBundle) -> RiftResult<()>;
    fn delete(&self, secret_ref: &str) -> RiftResult<()>;
}

pub struct KeyringSecretStore {
    service: String,
}

impl KeyringSecretStore {
    pub fn new(service: impl Into<String>) -> Self {
        Self {
            service: service.into(),
        }
    }
}

impl SecretStore for KeyringSecretStore {
    fn get(&self, secret_ref: &str) -> RiftResult<Option<SecretBundle>> {
        let entry = keyring::Entry::new(&self.service, secret_ref).map_err(|e| {
            RiftError::Secrets(format!("OS keychain entry initialization failed: {e}"))
        })?;
        match entry.get_password() {
            Ok(raw) => {
                let secret = SecretString::from(raw);
                Ok(Some(SecretBundle::from_json_secret(&secret)?))
            }
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(RiftError::Secrets(format!(
                "OS keychain read failed ({err}). Consider enabling the encrypted local vault fallback."
            ))),
        }
    }

    fn set(&self, secret_ref: &str, bundle: &SecretBundle) -> RiftResult<()> {
        let entry = keyring::Entry::new(&self.service, secret_ref).map_err(|e| {
            RiftError::Secrets(format!("OS keychain entry initialization failed: {e}"))
        })?;
        let encoded = bundle.to_json_secret()?;
        entry.set_password(encoded.expose_secret()).map_err(|err| {
            RiftError::Secrets(format!(
                "OS keychain write failed ({err}). Consider enabling the encrypted local vault fallback."
            ))
        })
    }

    fn delete(&self, secret_ref: &str) -> RiftResult<()> {
        let entry = keyring::Entry::new(&self.service, secret_ref).map_err(|e| {
            RiftError::Secrets(format!("OS keychain entry initialization failed: {e}"))
        })?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(RiftError::Secrets(format!(
                "OS keychain delete failed: {err}"
            ))),
        }
    }
}

/// Deterministic in-memory `SecretStore` used strictly in offline unit tests.
#[derive(Default)]
pub struct InMemorySecretStore {
    entries: Mutex<HashMap<String, SecretString>>,
}

impl InMemorySecretStore {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn len(&self) -> usize {
        self.entries.lock().map(|g| g.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

impl SecretStore for InMemorySecretStore {
    fn get(&self, secret_ref: &str) -> RiftResult<Option<SecretBundle>> {
        let guard = self
            .entries
            .lock()
            .map_err(|_| RiftError::Secrets("InMemorySecretStore mutex poisoned".to_string()))?;
        match guard.get(secret_ref) {
            Some(raw) => Ok(Some(SecretBundle::from_json_secret(raw)?)),
            None => Ok(None),
        }
    }

    fn set(&self, secret_ref: &str, bundle: &SecretBundle) -> RiftResult<()> {
        let encoded = bundle.to_json_secret()?;
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| RiftError::Secrets("InMemorySecretStore mutex poisoned".to_string()))?;
        guard.insert(secret_ref.to_string(), encoded);
        Ok(())
    }

    fn delete(&self, secret_ref: &str) -> RiftResult<()> {
        let mut guard = self
            .entries
            .lock()
            .map_err(|_| RiftError::Secrets("InMemorySecretStore mutex poisoned".to_string()))?;
        guard.remove(secret_ref);
        Ok(())
    }
}
