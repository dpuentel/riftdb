use rusqlite::Connection;

use crate::error::{RiftError, RiftResult};
use crate::models::utc_now_rfc3339;

pub struct Migration {
    pub version: i64,
    pub name: &'static str,
    pub sql: &'static str,
}

pub const MIGRATIONS: &[Migration] = &[
    Migration {
        version: 1,
        name: "001_init",
        sql: include_str!("migrations/001_init.sql"),
    },
    Migration {
        version: 2,
        name: "002_saved_queries_sort_order",
        sql: include_str!("migrations/002_saved_queries_sort_order.sql"),
    },
    Migration {
        version: 3,
        name: "003_git_sync",
        sql: include_str!("migrations/003_git_sync.sql"),
    },
    Migration {
        version: 4,
        name: "004_git_sync_riftql_parity",
        sql: include_str!("migrations/004_git_sync_riftql_parity.sql"),
    },
    Migration {
        version: 5,
        name: "005_saved_queries_target_table",
        sql: include_str!("migrations/005_saved_queries_target_table.sql"),
    },
];

pub fn run_migrations(conn: &mut Connection) -> RiftResult<()> {
    conn.execute_batch(
        "CREATE TABLE IF NOT EXISTS schema_migrations (
            version INTEGER PRIMARY KEY,
            name TEXT NOT NULL,
            applied_at TEXT NOT NULL
        );",
    )
    .map_err(|e| RiftError::Storage(format!("Failed to initialize schema_migrations: {e}")))?;

    for migration in MIGRATIONS {
        let already_applied: bool = conn
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM schema_migrations WHERE version = ?1)",
                [migration.version],
                |row| row.get(0),
            )
            .map_err(|e| RiftError::Storage(format!("Failed checking migration status: {e}")))?;

        if already_applied {
            continue;
        }

        let tx = conn
            .transaction()
            .map_err(|e| RiftError::Storage(format!("Failed starting migration tx: {e}")))?;
        tx.execute_batch(migration.sql).map_err(|e| {
            RiftError::Storage(format!(
                "Failed executing migration {} ({}): {e}",
                migration.version, migration.name
            ))
        })?;
        tx.execute(
            "INSERT INTO schema_migrations (version, name, applied_at) VALUES (?1, ?2, ?3)",
            rusqlite::params![migration.version, migration.name, utc_now_rfc3339()],
        )
        .map_err(|e| {
            RiftError::Storage(format!(
                "Failed recording migration {}: {e}",
                migration.version
            ))
        })?;
        tx.commit().map_err(|e| {
            RiftError::Storage(format!(
                "Failed committing migration {}: {e}",
                migration.version
            ))
        })?;
    }

    Ok(())
}
