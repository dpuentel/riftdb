use std::io::BufRead;

use serde_json::{Map, Value};

use crate::models::CellValue;

#[derive(Debug, Clone)]
pub struct JsonObjectRecord {
    pub line_number: u64,
    pub object: Map<String, Value>,
    pub bytes_read: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct JsonRecordError {
    pub line_number: u64,
    pub message: String,
}

pub fn json_value_to_cell(v: &Value) -> CellValue {
    match v {
        Value::Null => CellValue::Null,
        Value::Bool(b) => CellValue::Bool(*b),
        Value::Number(n) => {
            if let Some(i) = n.as_i64() {
                CellValue::Int64(i.to_string())
            } else if let Some(u) = n.as_u64() {
                CellValue::Int64(u.to_string())
            } else if let Some(f) = n.as_f64() {
                CellValue::Float64(f)
            } else {
                CellValue::Decimal(n.to_string())
            }
        }
        Value::String(s) => CellValue::String(s.clone()),
        Value::Array(_) | Value::Object(_) => {
            CellValue::Json(serde_json::to_string(v).unwrap_or_else(|_| "{}".to_string()))
        }
    }
}

pub struct NdjsonStreamReader<R: BufRead> {
    reader: R,
    line_buf: String,
    current_line: u64,
    bytes_read: u64,
}

impl<R: BufRead> NdjsonStreamReader<R> {
    pub fn new(reader: R) -> Self {
        Self {
            reader,
            line_buf: String::new(),
            current_line: 0,
            bytes_read: 0,
        }
    }

    pub fn next_record(&mut self) -> Option<Result<JsonObjectRecord, JsonRecordError>> {
        loop {
            self.line_buf.clear();
            let n = match self.reader.read_line(&mut self.line_buf) {
                Ok(n) => n,
                Err(e) => {
                    return Some(Err(JsonRecordError {
                        line_number: self.current_line.max(1),
                        message: format!("I/O error reading NDJSON: {e}"),
                    }));
                }
            };
            if n == 0 {
                return None;
            }
            self.current_line += 1;
            self.bytes_read += n as u64;

            let trimmed = self
                .line_buf
                .trim_start_matches('\u{FEFF}')
                .trim();
            if trimmed.is_empty() {
                continue;
            }

            return Some(match serde_json::from_str::<Value>(trimmed) {
                Ok(Value::Object(map)) => Ok(JsonObjectRecord {
                    line_number: self.current_line,
                    object: map,
                    bytes_read: self.bytes_read,
                }),
                Ok(_) => Err(JsonRecordError {
                    line_number: self.current_line,
                    message: "Expected a JSON object on NDJSON line.".to_string(),
                }),
                Err(e) => Err(JsonRecordError {
                    line_number: self.current_line,
                    message: format!("Malformed JSON on line {}: {e}", self.current_line),
                }),
            });
        }
    }
}

pub struct JsonArrayStreamReader<R: BufRead> {
    reader: R,
    current_line: u64,
    bytes_read: u64,
    started: bool,
    finished: bool,
    expect_comma_or_end: bool,
}

impl<R: BufRead> JsonArrayStreamReader<R> {
    pub fn new(reader: R) -> Self {
        Self {
            reader,
            current_line: 1,
            bytes_read: 0,
            started: false,
            finished: false,
            expect_comma_or_end: false,
        }
    }

    fn next_byte(&mut self) -> Result<Option<u8>, JsonRecordError> {
        let buf = self.reader.fill_buf().map_err(|e| JsonRecordError {
            line_number: self.current_line,
            message: format!("I/O error reading JSON: {e}"),
        })?;
        if buf.is_empty() {
            return Ok(None);
        }
        let b = buf[0];
        self.reader.consume(1);
        self.bytes_read += 1;
        if b == b'\n' {
            self.current_line += 1;
        }
        Ok(Some(b))
    }

    fn peek_byte(&mut self) -> Result<Option<u8>, JsonRecordError> {
        let buf = self.reader.fill_buf().map_err(|e| JsonRecordError {
            line_number: self.current_line,
            message: format!("I/O error reading JSON: {e}"),
        })?;
        Ok(buf.first().copied())
    }

    fn skip_ws(&mut self) -> Result<Option<u8>, JsonRecordError> {
        while let Some(b) = self.peek_byte()? {
            if b.is_ascii_whitespace() {
                let _ = self.next_byte()?;
            } else {
                return Ok(Some(b));
            }
        }
        Ok(None)
    }

    fn ensure_started(&mut self) -> Result<bool, JsonRecordError> {
        if self.started {
            return Ok(true);
        }
        self.started = true;
        if let Ok(buf) = self.reader.fill_buf() {
            if buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
                self.reader.consume(3);
                self.bytes_read += 3;
            }
        }
        match self.skip_ws()? {
            Some(b'[') => {
                let _ = self.next_byte()?;
                Ok(true)
            }
            Some(other) => {
                self.finished = true;
                Err(JsonRecordError {
                    line_number: self.current_line,
                    message: format!(
                        "Expected top-level JSON array '[', found '{}'.",
                        other as char
                    ),
                })
            }
            None => {
                self.finished = true;
                Err(JsonRecordError {
                    line_number: self.current_line,
                    message: "JSON file is empty; expected a top-level array '[...]'.".to_string(),
                })
            }
        }
    }

    pub fn next_record(&mut self) -> Option<Result<JsonObjectRecord, JsonRecordError>> {
        if self.finished {
            return None;
        }
        if let Err(e) = self.ensure_started() {
            return Some(Err(e));
        }

        if self.expect_comma_or_end {
            match self.skip_ws() {
                Ok(Some(b',')) => {
                    let _ = self.next_byte();
                    self.expect_comma_or_end = false;
                }
                Ok(Some(b']')) => {
                    let _ = self.next_byte();
                    self.finished = true;
                    return None;
                }
                Ok(None) => {
                    self.finished = true;
                    return Some(Err(JsonRecordError {
                        line_number: self.current_line,
                        message: "Unexpected EOF inside JSON array before closing ']'.".to_string(),
                    }));
                }
                Ok(Some(other)) => {
                    self.finished = true;
                    return Some(Err(JsonRecordError {
                        line_number: self.current_line,
                        message: format!(
                            "Expected ',' or ']' after JSON element, found '{}'.",
                            other as char
                        ),
                    }));
                }
                Err(e) => {
                    self.finished = true;
                    return Some(Err(e));
                }
            }
        }

        match self.skip_ws() {
            Ok(Some(b']')) => {
                let _ = self.next_byte();
                self.finished = true;
                return None;
            }
            Ok(None) => {
                self.finished = true;
                return Some(Err(JsonRecordError {
                    line_number: self.current_line,
                    message: "Unexpected EOF inside JSON array.".to_string(),
                }));
            }
            Ok(Some(_)) => {}
            Err(e) => {
                self.finished = true;
                return Some(Err(e));
            }
        }

        let start_line = self.current_line;
        let mut raw_elem: Vec<u8> = Vec::new();
        let mut depth: i32 = 0;
        let mut in_string = false;
        let mut escaped = false;

        while let Some(b) = match self.peek_byte() {
            Ok(v) => v,
            Err(e) => {
                self.finished = true;
                return Some(Err(e));
            }
        } {
            if !in_string && depth == 0 && !raw_elem.is_empty() && (b == b',' || b == b']') {
                break;
            }
            let _ = self.next_byte();
            raw_elem.push(b);

            if in_string {
                if escaped {
                    escaped = false;
                } else if b == b'\\' {
                    escaped = true;
                } else if b == b'"' {
                    in_string = false;
                }
                continue;
            }

            match b {
                b'"' => in_string = true,
                b'{' | b'[' => depth += 1,
                b'}' | b']' => {
                    depth -= 1;
                    if depth == 0 {
                        break;
                    }
                    if depth < 0 {
                        self.finished = true;
                        return Some(Err(JsonRecordError {
                            line_number: start_line,
                            message: "Unexpected closing delimiter in JSON array.".to_string(),
                        }));
                    }
                }
                _ => {}
            }
        }

        if depth != 0 || in_string {
            self.finished = true;
            return Some(Err(JsonRecordError {
                line_number: start_line,
                message: "Unterminated JSON element in array.".to_string(),
            }));
        }

        self.expect_comma_or_end = true;
        let raw_str = String::from_utf8_lossy(&raw_elem);
        Some(match serde_json::from_str::<Value>(raw_str.trim()) {
            Ok(Value::Object(map)) => Ok(JsonObjectRecord {
                line_number: start_line,
                object: map,
                bytes_read: self.bytes_read,
            }),
            Ok(_) => Err(JsonRecordError {
                line_number: start_line,
                message: "Each JSON array element must be a JSON object.".to_string(),
            }),
            Err(e) => Err(JsonRecordError {
                line_number: start_line,
                message: format!("Malformed JSON object at line {start_line}: {e}"),
            }),
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn streams_ndjson_with_blank_lines_large_ints_and_malformed_lines() {
        let input = "\n{\"id\":9007199254740993,\"meta\":{\"a\":1}}\n{bad json\n\"not-object\"\n{\"id\":2,\"ok\":true}\n";
        let mut reader = NdjsonStreamReader::new(Cursor::new(input.as_bytes()));

        let first = reader.next_record().unwrap().unwrap();
        assert_eq!(first.line_number, 2);
        assert_eq!(
            json_value_to_cell(&first.object["id"]),
            CellValue::Int64("9007199254740993".to_string())
        );
        assert!(matches!(
            json_value_to_cell(&first.object["meta"]),
            CellValue::Json(_)
        ));

        let err1 = reader.next_record().unwrap().unwrap_err();
        assert_eq!(err1.line_number, 3);

        let err2 = reader.next_record().unwrap().unwrap_err();
        assert_eq!(err2.line_number, 4);

        let last = reader.next_record().unwrap().unwrap();
        assert_eq!(last.line_number, 5);
        assert_eq!(json_value_to_cell(&last.object["ok"]), CellValue::Bool(true));
        assert!(reader.next_record().is_none());
    }

    #[test]
    fn streams_json_array_elements_with_brackets_and_escapes_in_strings() {
        let input = "[\n  {\"id\": 1, \"txt\": \"hello ] } \\\" [ world\"},\n  42,\n  {\"id\": 2, \"nested\": {\"x\": [1, 2]}}\n]";
        let mut reader = JsonArrayStreamReader::new(Cursor::new(input.as_bytes()));

        let r1 = reader.next_record().unwrap().unwrap();
        assert_eq!(r1.line_number, 2);
        assert_eq!(
            r1.object["txt"].as_str(),
            Some("hello ] } \" [ world")
        );

        let err = reader.next_record().unwrap().unwrap_err();
        assert_eq!(err.line_number, 3);

        let r2 = reader.next_record().unwrap().unwrap();
        assert_eq!(r2.line_number, 4);
        assert!(reader.next_record().is_none());
    }
}
