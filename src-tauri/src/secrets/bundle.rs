use std::fmt;

use secrecy::{ExposeSecret, SecretString};
use serde::{Deserialize, Serialize};
use zeroize::Zeroize;

use crate::error::{RiftError, RiftResult};

/// Holds all sensitive credentials associated with one `secret_ref` UUID.
/// Intentionally does NOT implement `Serialize` publicly so secrets cannot
/// accidentally be dumped across IPC or into workspace JSON exports.
#[derive(Clone, Default)]
pub struct SecretBundle {
    pub db_password: Option<SecretString>,
    pub ssh_password: Option<SecretString>,
    pub ssh_passphrase: Option<SecretString>,
    pub ssh_private_key: Option<SecretString>,
    pub tls_client_key: Option<SecretString>,
    pub git_https_token: Option<SecretString>,
}

impl fmt::Debug for SecretBundle {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("SecretBundle")
            .field(
                "db_password",
                &self.db_password.as_ref().map(|_| "[REDACTED]"),
            )
            .field(
                "ssh_password",
                &self.ssh_password.as_ref().map(|_| "[REDACTED]"),
            )
            .field(
                "ssh_passphrase",
                &self.ssh_passphrase.as_ref().map(|_| "[REDACTED]"),
            )
            .field(
                "ssh_private_key",
                &self.ssh_private_key.as_ref().map(|_| "[REDACTED]"),
            )
            .field(
                "tls_client_key",
                &self.tls_client_key.as_ref().map(|_| "[REDACTED]"),
            )
            .field(
                "git_https_token",
                &self.git_https_token.as_ref().map(|_| "[REDACTED]"),
            )
            .finish()
    }
}

#[derive(Serialize, Deserialize, Default)]
struct RawSecretBundleDto {
    #[serde(default)]
    db_password: Option<String>,
    #[serde(default)]
    ssh_password: Option<String>,
    #[serde(default)]
    ssh_passphrase: Option<String>,
    #[serde(default)]
    ssh_private_key: Option<String>,
    #[serde(default)]
    tls_client_key: Option<String>,
    #[serde(default)]
    git_https_token: Option<String>,
}

impl Drop for RawSecretBundleDto {
    fn drop(&mut self) {
        if let Some(ref mut s) = self.db_password {
            s.zeroize();
        }
        if let Some(ref mut s) = self.ssh_password {
            s.zeroize();
        }
        if let Some(ref mut s) = self.ssh_passphrase {
            s.zeroize();
        }
        if let Some(ref mut s) = self.ssh_private_key {
            s.zeroize();
        }
        if let Some(ref mut s) = self.tls_client_key {
            s.zeroize();
        }
        if let Some(ref mut s) = self.git_https_token {
            s.zeroize();
        }
    }
}

impl SecretBundle {
    pub fn is_empty(&self) -> bool {
        self.db_password.is_none()
            && self.ssh_password.is_none()
            && self.ssh_passphrase.is_none()
            && self.ssh_private_key.is_none()
            && self.tls_client_key.is_none()
            && self.git_https_token.is_none()
    }

    pub fn has_tls_client_key(&self) -> bool {
        self.tls_client_key
            .as_ref()
            .is_some_and(|k| !k.expose_secret().is_empty())
    }

    /// Merges newly provided non-empty fields onto an existing bundle,
    /// preserving previously stored secrets that were omitted on connection edit.
    pub fn merge_from(&mut self, incoming: SecretBundle) {
        if let Some(v) = incoming.db_password {
            if !v.expose_secret().is_empty() {
                self.db_password = Some(v);
            }
        }
        if let Some(v) = incoming.ssh_password {
            if !v.expose_secret().is_empty() {
                self.ssh_password = Some(v);
            }
        }
        if let Some(v) = incoming.ssh_passphrase {
            if !v.expose_secret().is_empty() {
                self.ssh_passphrase = Some(v);
            }
        }
        if let Some(v) = incoming.ssh_private_key {
            if !v.expose_secret().is_empty() {
                self.ssh_private_key = Some(v);
            }
        }
        if let Some(v) = incoming.tls_client_key {
            if !v.expose_secret().is_empty() {
                self.tls_client_key = Some(v);
            }
        }
        if let Some(v) = incoming.git_https_token {
            if !v.expose_secret().is_empty() {
                self.git_https_token = Some(v);
            }
        }
    }

    pub fn exposed_secrets(&self) -> Vec<&str> {
        let mut out = Vec::new();
        for field in [
            &self.db_password,
            &self.ssh_password,
            &self.ssh_passphrase,
            &self.ssh_private_key,
            &self.tls_client_key,
            &self.git_https_token,
        ]
        .into_iter()
        .flatten()
        {
            let exposed = field.expose_secret();
            if !exposed.is_empty() {
                out.push(exposed);
            }
        }
        out
    }

    pub(crate) fn to_json_secret(&self) -> RiftResult<SecretString> {
        let dto = RawSecretBundleDto {
            db_password: self
                .db_password
                .as_ref()
                .map(|s| s.expose_secret().to_string()),
            ssh_password: self
                .ssh_password
                .as_ref()
                .map(|s| s.expose_secret().to_string()),
            ssh_passphrase: self
                .ssh_passphrase
                .as_ref()
                .map(|s| s.expose_secret().to_string()),
            ssh_private_key: self
                .ssh_private_key
                .as_ref()
                .map(|s| s.expose_secret().to_string()),
            tls_client_key: self
                .tls_client_key
                .as_ref()
                .map(|s| s.expose_secret().to_string()),
            git_https_token: self
                .git_https_token
                .as_ref()
                .map(|s| s.expose_secret().to_string()),
        };
        let mut serialized = serde_json::to_string(&dto)
            .map_err(|e| RiftError::Secrets(format!("Failed serializing secret bundle: {e}")))?;
        let secret = SecretString::from(serialized.clone());
        serialized.zeroize();
        Ok(secret)
    }

    pub(crate) fn from_json_secret(raw: &SecretString) -> RiftResult<Self> {
        let dto: RawSecretBundleDto = serde_json::from_str(raw.expose_secret())
            .map_err(|e| RiftError::Secrets(format!("Corrupt secret bundle payload: {e}")))?;
        Ok(Self {
            db_password: dto.db_password.clone().map(SecretString::from),
            ssh_password: dto.ssh_password.clone().map(SecretString::from),
            ssh_passphrase: dto.ssh_passphrase.clone().map(SecretString::from),
            ssh_private_key: dto.ssh_private_key.clone().map(SecretString::from),
            tls_client_key: dto.tls_client_key.clone().map(SecretString::from),
            git_https_token: dto.git_https_token.clone().map(SecretString::from),
        })
    }
}
