use serde::{Deserialize, Serialize};

/// Lossless cross-IPC cell representation.
/// 64-bit integers and arbitrary-precision decimals are string-encoded so
/// JavaScript `number` precision limits (> 2^53 - 1) never corrupt data.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "kind", content = "value", rename_all = "snake_case")]
pub enum CellValue {
    Null,
    Bool(bool),
    Int64(String),
    Float64(f64),
    Decimal(String),
    String(String),
    Bytes { preview: String, byte_len: usize },
    Temporal(String),
    Uuid(String),
    Json(String),
    ObjectId(String),
    Array(Vec<CellValue>),
}

impl CellValue {
    pub fn from_i64(value: i64) -> Self {
        Self::Int64(value.to_string())
    }

    pub fn from_u64(value: u64) -> Self {
        Self::Int64(value.to_string())
    }

    pub fn from_bytes(bytes: &[u8], max_preview_bytes: usize) -> Self {
        let preview_slice = &bytes[..bytes.len().min(max_preview_bytes)];
        let mut preview = String::with_capacity(preview_slice.len() * 2 + 2);
        preview.push_str("0x");
        for byte in preview_slice {
            use std::fmt::Write;
            let _ = write!(&mut preview, "{byte:02x}");
        }
        if bytes.len() > max_preview_bytes {
            preview.push_str("...");
        }
        Self::Bytes {
            preview,
            byte_len: bytes.len(),
        }
    }
}
