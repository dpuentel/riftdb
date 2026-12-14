use serde::{Deserialize, Serialize};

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
