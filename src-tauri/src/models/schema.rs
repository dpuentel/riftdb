use serde::{Deserialize, Serialize};

use super::query::ColumnMeta;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SchemaNodeKind {
    Database,
    Schema,
    Table,
    View,
    MaterializedView,
    Function,
    Collection,
    KeyPrefix,
    Key,
    Column,
    Index,
    ForeignKey,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SchemaNode {
    pub id: String,
    pub name: String,
    pub kind: SchemaNodeKind,
    pub detail: Option<String>,
    pub has_children: bool,
    pub metadata: Option<serde_json::Value>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct IndexMeta {
    pub name: String,
    pub columns: Vec<String>,
    pub unique: bool,
    pub is_primary: bool,
    pub method: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ForeignKeyMeta {
    pub name: String,
    pub columns: Vec<String>,
    pub referenced_table: String,
    pub referenced_columns: Vec<String>,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TableStructure {
    pub object_id: String,
    pub name: String,
    pub schema: Option<String>,
    pub columns: Vec<ColumnMeta>,
    pub indexes: Vec<IndexMeta>,
    pub foreign_keys: Vec<ForeignKeyMeta>,
    pub ddl: Option<String>,
    pub row_count_estimate: Option<u64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum SortDirection {
    Asc,
    Desc,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TablePageRequest {
    pub connection_id: String,
    pub object_id: String,
    pub page: u64,
    pub page_size: usize,
    pub sort_column: Option<String>,
    pub sort_direction: Option<SortDirection>,
    pub filter: Option<String>,
}
