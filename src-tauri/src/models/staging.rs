use serde::{Deserialize, Serialize};

use super::cell::CellValue;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct KeyValuePair {
    pub column: String,
    pub value: CellValue,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum StagingOperation {
    SqlUpdate {
        table: String,
        primary_key: Vec<KeyValuePair>,
        column: String,
        old_value: CellValue,
        new_value: CellValue,
    },
    SqlInsert {
        table: String,
        values: Vec<KeyValuePair>,
    },
    SqlDelete {
        table: String,
        primary_key: Vec<KeyValuePair>,
    },
    MongoUpdate {
        collection: String,
        document_id: CellValue,
        patch_ejson: String,
    },
    MongoInsert {
        collection: String,
        document_ejson: String,
    },
    MongoDelete {
        collection: String,
        document_id: CellValue,
    },
    RedisCommand {
        command: String,
        args: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        db: Option<u8>,
    },
}
