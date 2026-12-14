use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum RedisKeyType {
    String,
    Hash,
    List,
    Set,
    Zset,
    Stream,
    None,
    Unknown,
}

impl RedisKeyType {
    pub fn from_type_str(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "string" => Self::String,
            "hash" => Self::Hash,
            "list" => Self::List,
            "set" => Self::Set,
            "zset" => Self::Zset,
            "stream" => Self::Stream,
            "none" => Self::None,
            _ => Self::Unknown,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::String => "string",
            Self::Hash => "hash",
            Self::List => "list",
            Self::Set => "set",
            Self::Zset => "zset",
            Self::Stream => "stream",
            Self::None => "none",
            Self::Unknown => "unknown",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedisScanRequest {
    pub connection_id: String,
    pub db: u8,
    pub cursor: u64,
    pub pattern: Option<String>,
    pub count: Option<u32>,
    pub delimiter: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedisScannedKey {
    pub key: String,
    pub key_type: RedisKeyType,
    pub ttl_ms: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedisScanResponse {
    pub db: u8,
    pub cursor: u64,
    pub finished: bool,
    pub keys: Vec<RedisScannedKey>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedisHashEntry {
    pub field: String,
    pub value: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RedisZSetEntry {
    pub member: String,
    pub score: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RedisStreamEntry {
    pub id: String,
    pub fields: Vec<RedisHashEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum RedisKeyValue {
    String {
        text: String,
        hex_preview: String,
        byte_len: usize,
        is_utf8: bool,
    },
    Hash {
        entries: Vec<RedisHashEntry>,
        total_len: u64,
        truncated: bool,
    },
    List {
        items: Vec<String>,
        total_len: u64,
        truncated: bool,
    },
    Set {
        members: Vec<String>,
        total_len: u64,
        truncated: bool,
    },
    Zset {
        entries: Vec<RedisZSetEntry>,
        total_len: u64,
        truncated: bool,
    },
    Stream {
        entries: Vec<RedisStreamEntry>,
        total_len: u64,
        truncated: bool,
    },
    Empty,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct RedisKeyInspection {
    pub db: u8,
    pub key: String,
    pub key_type: RedisKeyType,
    pub ttl_ms: i64,
    pub memory_bytes: Option<u64>,
    pub encoding: Option<String>,
    pub value: RedisKeyValue,
}
