use crate::drivers::ConnectionManager;
use crate::error::RiftResult;
use crate::models::ConnectionProfile;
use crate::secrets::{SecretBundle, SecretManager};
use crate::storage::SqliteStore;
use crate::sync::GitSyncManager;

pub struct AppState {
    pub store: SqliteStore,
    pub secrets: SecretManager,
    pub connections: ConnectionManager,
    pub git_sync: GitSyncManager,
}

impl AppState {
    pub fn new(store: SqliteStore, secrets: SecretManager) -> Self {
        Self {
            store,
            secrets,
            connections: ConnectionManager::with_default_drivers(),
            git_sync: GitSyncManager::new(),
        }
    }

    /// Saves a connection profile to SQLite while isolating all secret fields
    /// into `SecretManager` keyed only by `secret_ref`.
    pub fn save_connection_with_secrets(
        &self,
        mut profile: ConnectionProfile,
        incoming: SecretBundle,
    ) -> RiftResult<ConnectionProfile> {
        let existing_secret_ref = if !profile.id.trim().is_empty() {
            self.store
                .get_connection(&profile.id)
                .ok()
                .and_then(|c| c.secret_ref)
        } else {
            None
        };

        let effective_ref = profile
            .secret_ref
            .clone()
            .or(existing_secret_ref)
            .or_else(|| {
                if incoming.is_empty() {
                    None
                } else {
                    Some(uuid::Uuid::new_v4().to_string())
                }
            });

        if let Some(ref secret_ref) = effective_ref {
            let mut merged = self.secrets.get(secret_ref)?.unwrap_or_default();
            if !incoming.is_empty() {
                merged.merge_from(incoming);
                self.secrets.set(secret_ref, &merged)?;
            }
            profile.tls.has_client_key = profile.tls.has_client_key || merged.has_tls_client_key();
        }

        profile.secret_ref = effective_ref;
        self.store.save_connection(&profile)
    }

    pub fn delete_connection_with_secrets(&self, connection_id: &str) -> RiftResult<()> {
        if let Some(secret_ref) = self.store.delete_connection(connection_id)? {
            self.secrets.delete(&secret_ref)?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{EngineKind, EnvironmentTag, SshConfig, TlsConfig};
    use crate::secrets::InMemorySecretStore;
    use secrecy::{ExposeSecret, SecretString};
    use std::path::PathBuf;

    fn sample_profile(id: &str, ws_id: &str) -> ConnectionProfile {
        ConnectionProfile {
            id: id.to_string(),
            workspace_id: ws_id.to_string(),
            folder_id: None,
            name: "prod-db".to_string(),
            engine: EngineKind::Postgres,
            environment: EnvironmentTag::Prod,
            host: "db.example.com".to_string(),
            port: 5432,
            database_name: Some("core".to_string()),
            username: Some("app".to_string()),
            tls: TlsConfig::default(),
            ssh: SshConfig::default(),
            read_only: false,
            secret_ref: None,
            options: serde_json::json!({}),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn connection_lifecycle_isolates_preserves_and_cleans_up_secrets() {
        let store = SqliteStore::open_in_memory().expect("open sqlite");
        let ws = store.list_workspaces().expect("ws").remove(0);
        let secrets = SecretManager::with_store(
            Box::new(InMemorySecretStore::new()),
            PathBuf::from("unused-vault.enc"),
        );
        let state = AppState::new(store, secrets);

        let saved = state
            .save_connection_with_secrets(
                sample_profile("c-1", &ws.id),
                SecretBundle {
                    db_password: Some(SecretString::from("initial-pw-123")),
                    tls_client_key: Some(SecretString::from("tls-key-pem")),
                    ..Default::default()
                },
            )
            .expect("save connection");

        let sec_ref = saved.secret_ref.clone().expect("secret_ref assigned");
        assert!(saved.tls.has_client_key);

        // Editing metadata without resending password preserves the stored password
        let mut updated_profile = saved.clone();
        updated_profile.name = "prod-db-renamed".to_string();
        let updated = state
            .save_connection_with_secrets(updated_profile, SecretBundle::default())
            .expect("update connection");
        assert_eq!(updated.secret_ref.as_deref(), Some(sec_ref.as_str()));

        let stored_bundle = state
            .secrets
            .get(&sec_ref)
            .expect("read secret")
            .expect("bundle exists");
        assert_eq!(
            stored_bundle.db_password.as_ref().map(|s| s.expose_secret()),
            Some("initial-pw-123")
        );

        // Deleting connection also purges its SecretStore entry
        state
            .delete_connection_with_secrets("c-1")
            .expect("delete connection");
        assert!(state.secrets.get(&sec_ref).expect("after delete").is_none());
    }
}
