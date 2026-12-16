use std::io::BufRead;

use crate::error::{RiftError, RiftResult};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SqlStatementRecord {
    pub line_number: u64,
    pub sql: String,
    pub bytes_read: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum SqlLexState {
    Normal,
    SingleQuote,
    DoubleQuote,
    BacktickQuote,
    LineComment,
    BlockComment,
    DollarQuote(String),
}

pub struct SqlStatementStreamReader<R: BufRead> {
    reader: R,
    line_buf: String,
    pos: usize,
    current_line: u64,
    bytes_read: u64,
    eof: bool,
}

impl<R: BufRead> SqlStatementStreamReader<R> {
    pub fn new(reader: R) -> Self {
        Self {
            reader,
            line_buf: String::new(),
            pos: 0,
            current_line: 1,
            bytes_read: 0,
            eof: false,
        }
    }

    fn refill_line(&mut self) -> RiftResult<bool> {
        if self.pos < self.line_buf.len() {
            return Ok(true);
        }
        if self.eof {
            return Ok(false);
        }
        self.line_buf.clear();
        self.pos = 0;
        let n = self
            .reader
            .read_line(&mut self.line_buf)
            .map_err(|e| RiftError::Storage(format!("Failed reading SQL dump: {e}")))?;
        if n == 0 {
            self.eof = true;
            return Ok(false);
        }
        self.bytes_read += n as u64;
        if self.current_line == 1 && self.line_buf.starts_with('\u{FEFF}') {
            self.pos = '\u{FEFF}'.len_utf8();
        }
        Ok(true)
    }

    pub fn next_statement(&mut self) -> RiftResult<Option<SqlStatementRecord>> {
        let mut out = String::new();
        let mut state = SqlLexState::Normal;
        let mut start_line: Option<u64> = None;

        loop {
            if !self.refill_line()? {
                let trimmed = out.trim();
                if trimmed.is_empty() {
                    return Ok(None);
                }
                return Ok(Some(SqlStatementRecord {
                    line_number: start_line.unwrap_or(self.current_line),
                    sql: trimmed.to_string(),
                    bytes_read: self.bytes_read,
                }));
            }

            let line_slice = &self.line_buf[self.pos..];
            let bytes = line_slice.as_bytes();
            let mut i = 0_usize;
            let mut emitted_delimiter = false;

            while i < bytes.len() {
                let b = bytes[i];
                match &state {
                    SqlLexState::LineComment => {
                        out.push(line_slice[i..].chars().next().unwrap());
                        let ch_len = line_slice[i..].chars().next().unwrap().len_utf8();
                        i += ch_len;
                        if b == b'\n' {
                            state = SqlLexState::Normal;
                            self.current_line += 1;
                        }
                    }
                    SqlLexState::BlockComment => {
                        if b == b'*' && i + 1 < bytes.len() && bytes[i + 1] == b'/' {
                            out.push_str("*/");
                            i += 2;
                            state = SqlLexState::Normal;
                        } else {
                            let ch = line_slice[i..].chars().next().unwrap();
                            out.push(ch);
                            i += ch.len_utf8();
                            if b == b'\n' {
                                self.current_line += 1;
                            }
                        }
                    }
                    SqlLexState::SingleQuote => {
                        if b == b'\\' && i + 1 < bytes.len() {
                            let next_ch = line_slice[i + 1..].chars().next().unwrap();
                            out.push('\\');
                            out.push(next_ch);
                            i += 1 + next_ch.len_utf8();
                            if next_ch == '\n' {
                                self.current_line += 1;
                            }
                        } else if b == b'\'' {
                            out.push('\'');
                            i += 1;
                            if i < bytes.len() && bytes[i] == b'\'' {
                                out.push('\'');
                                i += 1;
                            } else {
                                state = SqlLexState::Normal;
                            }
                        } else {
                            let ch = line_slice[i..].chars().next().unwrap();
                            out.push(ch);
                            i += ch.len_utf8();
                            if b == b'\n' {
                                self.current_line += 1;
                            }
                        }
                    }
                    SqlLexState::DoubleQuote => {
                        if b == b'"' {
                            out.push('"');
                            i += 1;
                            if i < bytes.len() && bytes[i] == b'"' {
                                out.push('"');
                                i += 1;
                            } else {
                                state = SqlLexState::Normal;
                            }
                        } else {
                            let ch = line_slice[i..].chars().next().unwrap();
                            out.push(ch);
                            i += ch.len_utf8();
                            if b == b'\n' {
                                self.current_line += 1;
                            }
                        }
                    }
                    SqlLexState::BacktickQuote => {
                        if b == b'`' {
                            out.push('`');
                            i += 1;
                            if i < bytes.len() && bytes[i] == b'`' {
                                out.push('`');
                                i += 1;
                            } else {
                                state = SqlLexState::Normal;
                            }
                        } else {
                            let ch = line_slice[i..].chars().next().unwrap();
                            out.push(ch);
                            i += ch.len_utf8();
                            if b == b'\n' {
                                self.current_line += 1;
                            }
                        }
                    }
                    SqlLexState::DollarQuote(tag) => {
                        let tag_bytes = tag.as_bytes();
                        if bytes[i..].starts_with(tag_bytes) {
                            out.push_str(tag);
                            i += tag_bytes.len();
                            state = SqlLexState::Normal;
                        } else {
                            let ch = line_slice[i..].chars().next().unwrap();
                            out.push(ch);
                            i += ch.len_utf8();
                            if b == b'\n' {
                                self.current_line += 1;
                            }
                        }
                    }
                    SqlLexState::Normal => {
                        if b == b'-' && i + 1 < bytes.len() && bytes[i + 1] == b'-' {
                            out.push_str("--");
                            i += 2;
                            state = SqlLexState::LineComment;
                            continue;
                        }
                        if b == b'/' && i + 1 < bytes.len() && bytes[i + 1] == b'*' {
                            out.push_str("/*");
                            i += 2;
                            state = SqlLexState::BlockComment;
                            continue;
                        }
                        if b == b';' {
                            i += 1;
                            let trimmed = out.trim();
                            if !trimmed.is_empty() && !is_only_comments_and_ws(trimmed) {
                                self.pos += i;
                                return Ok(Some(SqlStatementRecord {
                                    line_number: start_line.unwrap_or(self.current_line),
                                    sql: trimmed.to_string(),
                                    bytes_read: self.bytes_read,
                                }));
                            }
                            out.clear();
                            start_line = None;
                            emitted_delimiter = true;
                            continue;
                        }

                        if b == b'\'' {
                            start_line.get_or_insert(self.current_line);
                            out.push('\'');
                            i += 1;
                            state = SqlLexState::SingleQuote;
                        } else if b == b'"' {
                            start_line.get_or_insert(self.current_line);
                            out.push('"');
                            i += 1;
                            state = SqlLexState::DoubleQuote;
                        } else if b == b'`' {
                            start_line.get_or_insert(self.current_line);
                            out.push('`');
                            i += 1;
                            state = SqlLexState::BacktickQuote;
                        } else if b == b'$' {
                            if let Some(end_rel) = find_dollar_tag(&bytes[i..]) {
                                let tag = String::from_utf8_lossy(&bytes[i..=i + end_rel])
                                    .into_owned();
                                start_line.get_or_insert(self.current_line);
                                out.push_str(&tag);
                                i += end_rel + 1;
                                state = SqlLexState::DollarQuote(tag);
                            } else {
                                start_line.get_or_insert(self.current_line);
                                out.push('$');
                                i += 1;
                            }
                        } else {
                            let ch = line_slice[i..].chars().next().unwrap();
                            if !ch.is_whitespace() {
                                start_line.get_or_insert(self.current_line);
                            }
                            out.push(ch);
                            i += ch.len_utf8();
                            if b == b'\n' {
                                self.current_line += 1;
                            }
                        }
                    }
                }
            }

            if !emitted_delimiter {
                self.pos = self.line_buf.len();
            } else {
                self.pos += i;
            }
        }
    }
}

fn find_dollar_tag(slice: &[u8]) -> Option<usize> {
    if slice.len() < 2 || slice[0] != b'$' {
        return None;
    }
    for (idx, &b) in slice.iter().enumerate().skip(1) {
        if b == b'$' {
            return Some(idx);
        }
        if !(b.is_ascii_alphanumeric() || b == b'_') {
            return None;
        }
    }
    None
}

fn is_only_comments_and_ws(text: &str) -> bool {
    let bytes = text.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i].is_ascii_whitespace() {
            i += 1;
        } else if bytes[i..].starts_with(b"--") {
            while i < bytes.len() && bytes[i] != b'\n' {
                i += 1;
            }
        } else if bytes[i..].starts_with(b"/*") {
            i += 2;
            while i + 1 < bytes.len() && !(bytes[i] == b'*' && bytes[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(bytes.len());
        } else {
            return false;
        }
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn splits_sql_statements_respecting_comments_strings_and_dollar_quotes() {
        let dump = "-- leading comment;\n/* block ; comment */\nINSERT INTO users (name) VALUES ('a;b''c');\nCREATE FUNCTION fn() RETURNS text AS $body$\nBEGIN\n  RETURN 'x;y';\nEND;\n$body$ LANGUAGE plpgsql;\nINSERT INTO t VALUES (1)\n";
        let mut reader = SqlStatementStreamReader::new(Cursor::new(dump.as_bytes()));

        let s1 = reader.next_statement().unwrap().unwrap();
        assert_eq!(s1.line_number, 3);
        assert!(s1.sql.contains("INSERT INTO users"));

        let s2 = reader.next_statement().unwrap().unwrap();
        assert_eq!(s2.line_number, 4);
        assert!(s2.sql.contains("$body$ LANGUAGE plpgsql"));

        let s3 = reader.next_statement().unwrap().unwrap();
        assert_eq!(s3.line_number, 9);
        assert_eq!(s3.sql, "INSERT INTO t VALUES (1)");

        assert!(reader.next_statement().unwrap().is_none());
    }
}
