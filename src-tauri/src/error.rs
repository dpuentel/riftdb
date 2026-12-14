use serde::{Deserialize, Serialize};
use thiserror::Error;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RiftErrorPayload {
    pub code: String,
    pub message: String,
    pub retryable: bool,
    pub statement_hash: Option<String>,
}

#[derive(Debug, Error)]
pub enum RiftError {
    #[error("Validation error: {0}")]
    Validation(String),

    #[error("Not found: {0}")]
    NotFound(String),

    #[error("Read-only connection violation: {0}")]
    ReadOnlyViolation(String),

    #[error("Destructive confirmation required: {reason}")]
    DestructiveConfirmationRequired {
        statement_hash: String,
        reason: String,
    },

    #[error("Connection failed: {0}")]
    ConnectionFailed(String),

    #[error("Authentication failed: {0}")]
    AuthenticationFailed(String),

    #[error("Query execution failed: {0}")]
    QueryExecution(String),

    #[error("Query cancelled: {0}")]
    QueryCancelled(String),

    #[error("Storage error: {0}")]
    Storage(String),

    #[error("Secrets error: {0}")]
    Secrets(String),

    #[error("Unsupported operation: {0}")]
    Unsupported(String),

    #[error("Internal error: {0}")]
    Internal(String),
}

impl RiftError {
    pub fn to_payload(&self) -> RiftErrorPayload {
        match self {
            Self::Validation(msg) => RiftErrorPayload {
                code: "VALIDATION_ERROR".to_string(),
                message: msg.clone(),
                retryable: false,
                statement_hash: None,
            },
            Self::NotFound(msg) => RiftErrorPayload {
                code: "NOT_FOUND".to_string(),
                message: msg.clone(),
                retryable: false,
                statement_hash: None,
            },
            Self::ReadOnlyViolation(msg) => RiftErrorPayload {
                code: "READ_ONLY_VIOLATION".to_string(),
                message: msg.clone(),
                retryable: false,
                statement_hash: None,
            },
            Self::DestructiveConfirmationRequired {
                statement_hash,
                reason,
            } => RiftErrorPayload {
                code: "DESTRUCTIVE_CONFIRMATION_REQUIRED".to_string(),
                message: reason.clone(),
                retryable: true,
                statement_hash: Some(statement_hash.clone()),
            },
            Self::ConnectionFailed(msg) => RiftErrorPayload {
                code: "CONNECTION_FAILED".to_string(),
                message: msg.clone(),
                retryable: true,
                statement_hash: None,
            },
            Self::AuthenticationFailed(msg) => RiftErrorPayload {
                code: "AUTHENTICATION_FAILED".to_string(),
                message: msg.clone(),
                retryable: false,
                statement_hash: None,
            },
            Self::QueryExecution(msg) => RiftErrorPayload {
                code: "QUERY_EXECUTION_ERROR".to_string(),
                message: msg.clone(),
                retryable: false,
                statement_hash: None,
            },
            Self::QueryCancelled(msg) => RiftErrorPayload {
                code: "QUERY_CANCELLED".to_string(),
                message: msg.clone(),
                retryable: true,
                statement_hash: None,
            },
            Self::Storage(msg) => RiftErrorPayload {
                code: "STORAGE_ERROR".to_string(),
                message: msg.clone(),
                retryable: false,
                statement_hash: None,
            },
            Self::Secrets(msg) => RiftErrorPayload {
                code: "SECRETS_ERROR".to_string(),
                message: msg.clone(),
                retryable: false,
                statement_hash: None,
            },
            Self::Unsupported(msg) => RiftErrorPayload {
                code: "UNSUPPORTED".to_string(),
                message: msg.clone(),
                retryable: false,
                statement_hash: None,
            },
            Self::Internal(msg) => RiftErrorPayload {
                code: "INTERNAL_ERROR".to_string(),
                message: msg.clone(),
                retryable: false,
                statement_hash: None,
            },
        }
    }
}

impl Serialize for RiftError {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: serde::Serializer,
    {
        self.to_payload().serialize(serializer)
    }
}

pub type RiftResult<T> = Result<T, RiftError>;

/// Scrubs explicit secret values and embedded `scheme://user:password@host` URI credentials
/// before error strings cross IPC or hit persistent history/logs.
pub fn sanitize_error_text(raw: &str, secrets: &[&str]) -> String {
    let mut cleaned = redact_uri_passwords(raw);
    for secret in secrets {
        if !secret.is_empty() {
            cleaned = cleaned.replace(secret, "[REDACTED]");
        }
    }
    cleaned
}

fn redact_uri_passwords(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut cursor = 0;

    while let Some(scheme_offset) = input[cursor..].find("://") {
        let authority_start = cursor + scheme_offset + 3;
        out.push_str(&input[cursor..authority_start]);

        let rest = &input[authority_start..];
        let authority_end_rel = rest
            .find(|c: char| c == '/' || c == '?' || c == '#' || c.is_whitespace() || c == '\'' || c == '"')
            .unwrap_or(rest.len());
        let authority = &rest[..authority_end_rel];

        if let Some(at_pos) = authority.rfind('@') {
            let userinfo = &authority[..at_pos];
            let host_part = &authority[at_pos..];
            if let Some(colon_pos) = userinfo.find(':') {
                out.push_str(&userinfo[..=colon_pos]);
                out.push_str("[REDACTED]");
                out.push_str(host_part);
            } else {
                out.push_str(authority);
            }
        } else {
            out.push_str(authority);
        }

        cursor = authority_start + authority_end_rel;
    }

    out.push_str(&input[cursor..]);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn serializes_variants_to_expected_payloads() {
        let ro = RiftError::ReadOnlyViolation("Writes disabled".to_string());
        let ro_json = serde_json::to_value(&ro).expect("serialize ReadOnlyViolation");
        assert_eq!(ro_json["code"], "READ_ONLY_VIOLATION");
        assert_eq!(ro_json["message"], "Writes disabled");
        assert_eq!(ro_json["retryable"], false);
        assert!(ro_json["statement_hash"].is_null());

        let destructive = RiftError::DestructiveConfirmationRequired {
            statement_hash: "sha256:abc123".to_string(),
            reason: "DROP TABLE detected on prod".to_string(),
        };
        let d_json = serde_json::to_value(&destructive).expect("serialize destructive");
        assert_eq!(d_json["code"], "DESTRUCTIVE_CONFIRMATION_REQUIRED");
        assert_eq!(d_json["retryable"], true);
        assert_eq!(d_json["statement_hash"], "sha256:abc123");
    }

    #[test]
    fn sanitizes_explicit_secrets_and_uri_credentials() {
        let raw = "failed connecting to postgres://admin:s3cr3t!@db.internal:5432/prod and mysql://root:pass123@localhost/app with token s3cr3t!";
        let sanitized = sanitize_error_text(raw, &["s3cr3t!", ""]);
        assert!(!sanitized.contains("s3cr3t!"));
        assert!(!sanitized.contains("pass123"));
        assert!(sanitized.contains("postgres://admin:[REDACTED]@db.internal:5432/prod"));
        assert!(sanitized.contains("mysql://root:[REDACTED]@localhost/app"));
        assert!(sanitized.ends_with("with token [REDACTED]"));

        let mongo = sanitize_error_text("mongodb://user:p@ss@mongo:27017/db", &[]);
        assert_eq!(mongo, "mongodb://user:[REDACTED]@mongo:27017/db");

        let redis = sanitize_error_text("redis://:my_redis_pw@127.0.0.1:6379/0", &[]);
        assert_eq!(redis, "redis://:[REDACTED]@127.0.0.1:6379/0");
    }
}
