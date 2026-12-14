use secrecy::SecretString;
use url::Url;

use crate::error::{RiftError, RiftResult};
use crate::models::{EngineKind, TlsMode};

#[derive(Debug)]
pub struct ParsedConnectionUri {
    pub engine: EngineKind,
    pub host: String,
    pub port: u16,
    pub database_name: Option<String>,
    pub username: Option<String>,
    pub password: Option<SecretString>,
    pub tls_mode: TlsMode,
}

pub fn parse_connection_uri(raw: &str) -> RiftResult<ParsedConnectionUri> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(RiftError::Validation(
            "Connection URI cannot be empty.".to_string(),
        ));
    }

    let url = Url::parse(trimmed)
        .map_err(|e| RiftError::Validation(format!("Invalid connection URI: {e}")))?;

    let (engine, implicit_tls) = match url.scheme().to_ascii_lowercase().as_str() {
        "postgres" | "postgresql" => (EngineKind::Postgres, false),
        "mysql" => (EngineKind::Mysql, false),
        "mariadb" => (EngineKind::Mariadb, false),
        "mongodb" => (EngineKind::Mongo, false),
        "mongodb+srv" => (EngineKind::Mongo, true),
        "redis" => (EngineKind::Redis, false),
        "rediss" => (EngineKind::Redis, true),
        other => {
            return Err(RiftError::Validation(format!(
                "Unsupported URI scheme '{other}'."
            )))
        }
    };

    let host = url
        .host_str()
        .filter(|h| !h.is_empty())
        .ok_or_else(|| RiftError::Validation("Connection URI is missing a host.".to_string()))?
        .to_string();

    let port = url.port().unwrap_or_else(|| engine.default_port());

    let username = if url.username().is_empty() {
        None
    } else {
        Some(percent_decode(url.username()))
    };

    let password = url
        .password()
        .map(|p| SecretString::from(percent_decode(p)));

    let path_db = url.path().trim_start_matches('/').trim();
    let database_name = if path_db.is_empty() {
        None
    } else {
        Some(percent_decode(path_db))
    };

    let mut tls_mode = if implicit_tls {
        TlsMode::VerifyFull
    } else {
        TlsMode::Disable
    };

    for (key, value) in url.query_pairs() {
        let k = key.to_ascii_lowercase();
        let v = value.to_ascii_lowercase();
        if k == "sslmode" || k == "ssl-mode" {
            tls_mode = match v.as_str() {
                "disable" => TlsMode::Disable,
                "prefer" | "allow" => TlsMode::Prefer,
                "require" | "required" => TlsMode::Require,
                "verify-ca" | "verify_ca" => TlsMode::VerifyCa,
                "verify-full" | "verify_full" | "verify-identity" => TlsMode::VerifyFull,
                _ => tls_mode,
            };
        } else if (k == "tls" || k == "ssl")
            && (v == "true" || v == "1")
            && tls_mode == TlsMode::Disable
        {
            tls_mode = TlsMode::Require;
        }
    }

    Ok(ParsedConnectionUri {
        engine,
        host,
        port,
        database_name,
        username,
        password,
        tls_mode,
    })
}

fn percent_decode(raw: &str) -> String {
    url::form_urlencoded::parse(raw.as_bytes())
        .map(|(k, v)| {
            if v.is_empty() {
                k.into_owned()
            } else {
                format!("{k}={v}")
            }
        })
        .collect::<Vec<_>>()
        .join("&")
}
