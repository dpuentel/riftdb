use serde::{Deserialize, Serialize};

use super::connection::EngineKind;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct Workspace {
    pub id: String,
    pub name: String,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ConnectionFolder {
    pub id: String,
    pub workspace_id: String,
    pub parent_id: Option<String>,
    pub name: String,
    pub sort_order: i32,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SavedQuery {
    pub id: String,
    pub workspace_id: String,
    pub connection_id: Option<String>,
    pub folder_name: Option<String>,
    #[serde(default)]
    pub target_table: Option<String>,
    pub title: String,
    pub engine: EngineKind,
    pub body: String,
    #[serde(default)]
    pub sort_order: i32,
    pub created_at: String,
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum QueryHistoryStatus {
    Success,
    Error,
    Cancelled,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QueryHistoryEntry {
    pub id: String,
    pub workspace_id: String,
    pub connection_id: Option<String>,
    pub engine: EngineKind,
    pub database_name: Option<String>,
    pub body: String,
    pub duration_ms: u64,
    pub row_count: Option<u64>,
    pub status: QueryHistoryStatus,
    pub error_summary: Option<String>,
    pub executed_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StorageInfo {
    pub current_data_dir: String,
    pub db_path: String,
    pub default_data_dir: String,
    pub is_custom: bool,
}

pub fn utc_now_rfc3339() -> String {
    chrono::Utc::now().to_rfc3339()
}
