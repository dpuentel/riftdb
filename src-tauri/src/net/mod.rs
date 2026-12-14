pub mod ssh;
pub mod tls;
pub mod uri;

use std::time::{Duration, Instant};

use tokio::net::TcpStream;

use crate::error::{sanitize_error_text, RiftError, RiftResult};
use crate::models::{ConnectionProfile, ServerInfo, TlsMode};
use crate::secrets::{sanitize_with_bundle, SecretBundle};

pub async fn probe_connection(
    profile: &ConnectionProfile,
    secrets: Option<&SecretBundle>,
) -> RiftResult<ServerInfo> {
    if profile.host.trim().is_empty() {
        return Err(RiftError::Validation(
            "Host cannot be empty.".to_string(),
        ));
    }

    // Validate TLS/mTLS configuration & PEMs before dialing.
    let _tls_cfg = tls::build_tls_client_config(&profile.tls, secrets)?;

    let started = Instant::now();
    let _tunnel_guard = if profile.ssh.enabled {
        let guard = ssh::open_ssh_tunnel(&profile.ssh, &profile.host, profile.port, secrets, true)
            .await?;
        let local_addr = guard.local_addr();
        tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(local_addr))
            .await
            .map_err(|_| {
                RiftError::ConnectionFailed("Timed out waiting for tunneled TCP socket.".to_string())
            })?
            .map_err(|e| RiftError::ConnectionFailed(format!("Tunneled TCP connect failed: {e}")))?;
        Some(guard)
    } else {
        let target = format!("{}:{}", profile.host.trim(), profile.port);
        tokio::time::timeout(Duration::from_secs(5), TcpStream::connect(&target))
            .await
            .map_err(|_| {
                RiftError::ConnectionFailed(format!(
                    "Timed out connecting to {target} after 5s."
                ))
            })?
            .map_err(|e| {
                let raw = format!("TCP connection to {target} failed: {e}");
                RiftError::ConnectionFailed(match secrets {
                    Some(b) => sanitize_with_bundle(&raw, b),
                    None => sanitize_error_text(&raw, &[]),
                })
            })?;
        None
    };

    let latency_ms = started.elapsed().as_millis() as u64;
    Ok(ServerInfo {
        engine: profile.engine,
        server_version: "TCP reachable".to_string(),
        latency_ms,
        tls_active: profile.tls.mode != TlsMode::Disable,
        ssh_tunnel_active: profile.ssh.enabled,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EngineKind, TlsConfig};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    #[test]
    fn tls_builder_handles_modes_and_rejects_invalid_pems() {
        let disabled = tls::build_tls_client_config(&TlsConfig::default(), None)
            .expect("disabled tls");
        assert!(disabled.is_none());

        for mode in [
            TlsMode::Prefer,
            TlsMode::Require,
            TlsMode::VerifyCa,
            TlsMode::VerifyFull,
        ] {
            let cfg = tls::build_tls_client_config(
                &TlsConfig {
                    mode,
                    ca_cert_path: None,
                    client_cert_path: None,
                    has_client_key: false,
                },
                None,
            )
            .expect("valid tls config");
            assert!(cfg.is_some());
        }

        assert!(matches!(
            tls::parse_pem_certs_from_bytes(b"not a certificate"),
            Err(RiftError::Validation(_))
        ));
        assert!(matches!(
            tls::parse_private_key_from_bytes(b"not a private key"),
            Err(RiftError::Validation(_))
        ));
    }

    #[test]
    fn uri_parser_supports_all_five_engines_and_extracts_secrets() {
        use secrecy::ExposeSecret;

        let pg = uri::parse_connection_uri(
            "postgres://alice:s3cr3t%21@db.internal:5433/core?sslmode=verify-full",
        )
        .expect("parse pg");
        assert_eq!(pg.engine, EngineKind::Postgres);
        assert_eq!(pg.host, "db.internal");
        assert_eq!(pg.port, 5433);
        assert_eq!(pg.database_name.as_deref(), Some("core"));
        assert_eq!(pg.username.as_deref(), Some("alice"));
        assert_eq!(
            pg.password.as_ref().map(|p| p.expose_secret()),
            Some("s3cr3t!")
        );
        assert_eq!(pg.tls_mode, TlsMode::VerifyFull);

        let my = uri::parse_connection_uri("mysql://root:pw@localhost/shop").expect("mysql");
        assert_eq!(my.engine, EngineKind::Mysql);
        assert_eq!(my.port, 3306);

        let ma = uri::parse_connection_uri("mariadb://admin@10.0.0.2/analytics?tls=true")
            .expect("mariadb");
        assert_eq!(ma.engine, EngineKind::Mariadb);
        assert_eq!(ma.tls_mode, TlsMode::Require);

        let mg = uri::parse_connection_uri("mongodb+srv://user:pw@cluster0.example.net/events")
            .expect("mongo");
        assert_eq!(mg.engine, EngineKind::Mongo);
        assert_eq!(mg.port, 27017);
        assert_eq!(mg.tls_mode, TlsMode::VerifyFull);

        let rd = uri::parse_connection_uri("rediss://:tok@cache.internal/2").expect("redis");
        assert_eq!(rd.engine, EngineKind::Redis);
        assert_eq!(rd.port, 6379);
        assert_eq!(rd.database_name.as_deref(), Some("2"));
        assert_eq!(rd.tls_mode, TlsMode::VerifyFull);

        assert!(matches!(
            uri::parse_connection_uri("http://example.com"),
            Err(RiftError::Validation(_))
        ));
    }

    #[test]
    fn ssh_fingerprint_verification_checks_known_hosts() {
        assert!(ssh::verify_host_key_fingerprint(Some("SHA256:abc"), "SHA256:abc", false).is_ok());
        assert!(ssh::verify_host_key_fingerprint(Some("SHA256:abc"), "SHA256:xyz", true).is_err());
        assert!(ssh::verify_host_key_fingerprint(None, "SHA256:new", false).is_err());
        assert!(ssh::verify_host_key_fingerprint(None, "SHA256:new", true).is_ok());
    }

    #[tokio::test]
    async fn ssh_tunnel_guard_and_stream_relay_clean_up_on_drop() {
        // Test bidirectional stream forwarding using in-memory duplex channels
        // (avoids OS socket connect() calls blocked in strict network sandboxes).
        let (mut client_in, tunnel_in) = tokio::io::duplex(256);
        let (tunnel_out, mut server_out) = tokio::io::duplex(256);

        let relay_task = tokio::spawn(async move { ssh::relay_streams(tunnel_in, tunnel_out).await });

        client_in.write_all(b"ping-riftdb").await.expect("write");
        let mut received = [0u8; 11];
        server_out.read_exact(&mut received).await.expect("read");
        assert_eq!(&received, b"ping-riftdb");

        server_out.write_all(b"pong-riftdb").await.expect("reply");
        let mut echoed = [0u8; 11];
        client_in.read_exact(&mut echoed).await.expect("read reply");
        assert_eq!(&echoed, b"pong-riftdb");

        drop(client_in);
        drop(server_out);
        let _ = relay_task.await;

        // Verify SshTunnelGuard binds an ephemeral port and signals shutdown on Drop
        let guard = ssh::spawn_tcp_forwarder(
            move |_local_port| async {
                let (a, _b) = tokio::io::duplex(64);
                Ok::<_, std::io::Error>(a)
            },
            "SHA256:loopback".to_string(),
        )
        .await
        .expect("spawn forwarder");

        assert!(guard.local_port() > 0);
        assert_eq!(guard.observed_fingerprint(), "SHA256:loopback");
        let shutdown_rx = guard.subscribe_shutdown().expect("shutdown rx");
        assert!(!*shutdown_rx.borrow());

        drop(guard);
        assert!(*shutdown_rx.borrow());
    }
}
