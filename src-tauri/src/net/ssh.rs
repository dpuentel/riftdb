use std::net::SocketAddr;
use std::sync::{Arc, Mutex};

use russh::client;
use russh::keys::key::PrivateKeyWithHashAlg;
use russh::keys::{decode_secret_key, Algorithm, HashAlg, PublicKey};
use secrecy::ExposeSecret;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpListener;
use tokio::sync::watch;

use crate::error::{sanitize_error_text, RiftError, RiftResult};
use crate::models::{SshAuthMethod, SshConfig};
use crate::secrets::{sanitize_with_bundle, SecretBundle};

pub struct SshTunnelGuard {
    local_addr: SocketAddr,
    observed_fingerprint: String,
    shutdown_tx: Option<watch::Sender<bool>>,
}

impl SshTunnelGuard {
    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    pub fn local_port(&self) -> u16 {
        self.local_addr.port()
    }

    pub fn observed_fingerprint(&self) -> &str {
        &self.observed_fingerprint
    }

    #[cfg(test)]
    pub(crate) fn subscribe_shutdown(&self) -> Option<watch::Receiver<bool>> {
        self.shutdown_tx.as_ref().map(|tx| tx.subscribe())
    }
}

impl Drop for SshTunnelGuard {
    fn drop(&mut self) {
        if let Some(tx) = self.shutdown_tx.take() {
            let _ = tx.send(true);
        }
    }
}

pub fn verify_host_key_fingerprint(
    expected: Option<&str>,
    actual: &str,
    trust_on_first_use: bool,
) -> Result<(), String> {
    match expected.map(str::trim).filter(|s| !s.is_empty()) {
        Some(expected_fp) => {
            if expected_fp == actual {
                Ok(())
            } else {
                Err(format!(
                    "SSH host key fingerprint mismatch (expected {expected_fp}, got {actual})"
                ))
            }
        }
        None => {
            if trust_on_first_use {
                Ok(())
            } else {
                Err(format!(
                    "Untrusted SSH host key fingerprint {actual}. Confirm fingerprint in connection settings."
                ))
            }
        }
    }
}

struct TunnelClientHandler {
    expected_fingerprint: Option<String>,
    trust_on_first_use: bool,
    observed_fingerprint: Arc<Mutex<Option<String>>>,
}

#[async_trait::async_trait]
impl client::Handler for TunnelClientHandler {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        server_public_key: &PublicKey,
    ) -> Result<bool, Self::Error> {
        let fp = server_public_key.fingerprint(HashAlg::Sha256).to_string();
        if let Ok(mut slot) = self.observed_fingerprint.lock() {
            *slot = Some(fp.clone());
        }
        Ok(verify_host_key_fingerprint(
            self.expected_fingerprint.as_deref(),
            &fp,
            self.trust_on_first_use,
        )
        .is_ok())
    }
}

pub(crate) async fn relay_streams<A, B>(
    mut inbound: A,
    mut outbound: B,
) -> std::io::Result<(u64, u64)>
where
    A: AsyncRead + AsyncWrite + Unpin,
    B: AsyncRead + AsyncWrite + Unpin,
{
    tokio::io::copy_bidirectional(&mut inbound, &mut outbound).await
}

/// Spawns a generic local TCP accept loop forwarding each accepted socket into
/// a stream produced by `connector`. Used by `open_ssh_tunnel`.
pub(crate) async fn spawn_tcp_forwarder<F, Fut, S>(
    connector: F,
    observed_fingerprint: String,
) -> RiftResult<SshTunnelGuard>
where
    F: Fn(u16) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = std::io::Result<S>> + Send + 'static,
    S: AsyncRead + AsyncWrite + Unpin + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| RiftError::ConnectionFailed(format!("Failed binding local tunnel port: {e}")))?;
    let local_addr = listener
        .local_addr()
        .map_err(|e| RiftError::ConnectionFailed(format!("Failed reading local tunnel addr: {e}")))?;
    let local_port = local_addr.port();

    let (shutdown_tx, mut shutdown_rx) = watch::channel(false);
    let connector = Arc::new(connector);

    tokio::spawn(async move {
        loop {
            tokio::select! {
                changed = shutdown_rx.changed() => {
                    if changed.is_err() || *shutdown_rx.borrow() {
                        break;
                    }
                }
                accepted = listener.accept() => {
                    let Ok((inbound, _)) = accepted else {
                        break;
                    };
                    let conn_fn = Arc::clone(&connector);
                    tokio::spawn(async move {
                        if let Ok(outbound) = conn_fn(local_port).await {
                            let _ = relay_streams(inbound, outbound).await;
                        }
                    });
                }
            }
        }
    });

    Ok(SshTunnelGuard {
        local_addr,
        observed_fingerprint,
        shutdown_tx: Some(shutdown_tx),
    })
}

pub async fn open_ssh_tunnel(
    ssh: &SshConfig,
    target_host: &str,
    target_port: u16,
    secrets: Option<&SecretBundle>,
    trust_on_first_use: bool,
) -> RiftResult<SshTunnelGuard> {
    if !ssh.enabled {
        return Err(RiftError::Validation(
            "SSH tunnel is not enabled on this connection.".to_string(),
        ));
    }

    let bastion_host = ssh
        .host
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| RiftError::Validation("SSH bastion host is required.".to_string()))?
        .to_string();
    let username = ssh
        .username
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| RiftError::Validation("SSH username is required.".to_string()))?
        .to_string();

    let observed_fp = Arc::new(Mutex::new(None));
    let handler = TunnelClientHandler {
        expected_fingerprint: ssh.known_host_fingerprint.clone(),
        trust_on_first_use,
        observed_fingerprint: Arc::clone(&observed_fp),
    };

    let config = Arc::new(client::Config {
        keepalive_interval: Some(std::time::Duration::from_secs(15)),
        keepalive_max: 3,
        ..Default::default()
    });
    let mut handle = client::connect(config, (bastion_host.as_str(), ssh.port), handler)
        .await
        .map_err(|e| {
            let msg = format!("SSH connection to {bastion_host}:{} failed: {e}", ssh.port);
            RiftError::ConnectionFailed(match secrets {
                Some(b) => sanitize_with_bundle(&msg, b),
                None => sanitize_error_text(&msg, &[]),
            })
        })?;

    let authenticated = match ssh.auth_method {
        SshAuthMethod::Password => {
            let password = secrets
                .and_then(|s| s.ssh_password.as_ref())
                .ok_or_else(|| {
                    RiftError::AuthenticationFailed("SSH password is missing.".to_string())
                })?;
            handle
                .authenticate_password(&username, password.expose_secret())
                .await
                .map_err(|e| {
                    RiftError::AuthenticationFailed(format!("SSH password auth failed: {e}"))
                })?
        }
        SshAuthMethod::PrivateKey => {
            let key_pem = if let Some(inline) = secrets.and_then(|s| s.ssh_private_key.as_ref()) {
                inline.expose_secret().to_string()
            } else if let Some(ref key_path) = ssh.private_key_path {
                std::fs::read_to_string(key_path).map_err(|e| {
                    RiftError::Validation(format!(
                        "Failed reading SSH private key '{key_path}': {e}"
                    ))
                })?
            } else {
                return Err(RiftError::Validation(
                    "SSH private key path or PEM is required.".to_string(),
                ));
            };

            let passphrase = secrets
                .and_then(|s| s.ssh_passphrase.as_ref())
                .map(|p| p.expose_secret());
            let key_pair = decode_secret_key(&key_pem, passphrase).map_err(|e| {
                RiftError::AuthenticationFailed(format!("Failed decoding SSH private key: {e}"))
            })?;

            let hash_alg = if matches!(key_pair.algorithm(), Algorithm::Rsa { .. }) {
                Some(HashAlg::Sha256)
            } else {
                None
            };
            let auth_key = PrivateKeyWithHashAlg::new(Arc::new(key_pair), hash_alg).map_err(
                |e| RiftError::AuthenticationFailed(format!("Invalid SSH key parameters: {e}")),
            )?;

            handle
                .authenticate_publickey(&username, auth_key)
                .await
                .map_err(|e| {
                    RiftError::AuthenticationFailed(format!("SSH key authentication failed: {e}"))
                })?
        }
        SshAuthMethod::Agent => {
            return Err(RiftError::Unsupported(
                "SSH agent forwarding is not supported in this build; use Private Key or Password."
                    .to_string(),
            ));
        }
    };

    if !authenticated {
        return Err(RiftError::AuthenticationFailed(
            "SSH bastion rejected the provided credentials.".to_string(),
        ));
    }

    let handle = Arc::new(handle);
    let target_host = target_host.to_string();
    let target_port_u32 = u32::from(target_port);
    let fp = observed_fp
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_default();

    spawn_tcp_forwarder(
        move |local_port| {
            let session = Arc::clone(&handle);
            let host = target_host.clone();
            async move {
                let channel = session
                    .channel_open_direct_tcpip(
                        host,
                        target_port_u32,
                        "127.0.0.1",
                        u32::from(local_port),
                    )
                    .await
                    .map_err(std::io::Error::other)?;
                Ok(channel.into_stream())
            }
        },
        fp,
    )
    .await
}
