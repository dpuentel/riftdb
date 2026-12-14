use serde::{Deserialize, Serialize};

use super::cell::CellValue;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ColumnMeta {
    pub name: String,
    pub data_type: String,
    pub nullable: bool,
    pub is_primary_key: bool,
    pub is_foreign_key: bool,
    pub default_value: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct QueryResult {
    pub statement_index: usize,
    pub columns: Vec<ColumnMeta>,
    pub rows: Vec<Vec<CellValue>>,
    pub affected_rows: Option<u64>,
    pub duration_ms: u64,
    pub truncated: bool,
    pub notices: Vec<String>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SafetyClassification {
    ReadOnly,
    Write,
    Destructive,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SafetyAssessment {
    pub classification: SafetyClassification,
    pub requires_confirmation: bool,
    pub statement_hash: Option<String>,
    pub reason: Option<String>,
    pub matched_statements: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct QueryExecutionRequest {
    pub connection_id: String,
    pub database: Option<String>,
    pub query: String,
    pub max_rows: Option<usize>,
    pub query_id: Option<String>,
    pub confirmed_destructive_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct QueryExecutionResponse {
    pub query_id: String,
    pub results: Vec<QueryResult>,
    pub safety: Option<SafetyAssessment>,
}
