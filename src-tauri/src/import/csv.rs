use std::io::BufRead;

use crate::models::CellValue;

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsvField {
    pub value: String,
    pub quoted: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsvRecord {
    pub line_number: u64,
    pub fields: Vec<CsvField>,
    pub bytes_read: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CsvParseError {
    pub line_number: u64,
    pub message: String,
}

pub fn decode_csv_delimiter(spec: Option<&str>) -> u8 {
    match spec.unwrap_or(",") {
        "\\t" | "\t" | "tab" => b'\t',
        ";" => b';',
        "|" => b'|',
        s if s.len() == 1 => s.as_bytes()[0],
        _ => b',',
    }
}

pub fn csv_field_to_cell(field: &CsvField) -> CellValue {
    if !field.quoted && field.value.is_empty() {
        CellValue::Null
    } else {
        CellValue::String(field.value.clone())
    }
}

pub struct CsvStreamReader<R: BufRead> {
    reader: R,
    delimiter: u8,
    current_line: u64,
    bytes_read: u64,
    first_record: bool,
    eof: bool,
}

impl<R: BufRead> CsvStreamReader<R> {
    pub fn new(reader: R, delimiter: u8) -> Self {
        Self {
            reader,
            delimiter,
            current_line: 1,
            bytes_read: 0,
            first_record: true,
            eof: false,
        }
    }

    fn next_byte(&mut self) -> Result<Option<u8>, CsvParseError> {
        let buf = self.reader.fill_buf().map_err(|e| CsvParseError {
            line_number: self.current_line,
            message: format!("I/O error reading CSV: {e}"),
        })?;
        if buf.is_empty() {
            self.eof = true;
            return Ok(None);
        }
        let b = buf[0];
        self.reader.consume(1);
        self.bytes_read += 1;
        Ok(Some(b))
    }

    fn peek_byte(&mut self) -> Result<Option<u8>, CsvParseError> {
        let buf = self.reader.fill_buf().map_err(|e| CsvParseError {
            line_number: self.current_line,
            message: format!("I/O error reading CSV: {e}"),
        })?;
        if buf.is_empty() {
            Ok(None)
        } else {
            Ok(Some(buf[0]))
        }
    }

    fn skip_to_next_line(&mut self) {
        while let Ok(Some(b)) = self.next_byte() {
            if b == b'\n' {
                self.current_line += 1;
                break;
            }
        }
    }

    pub fn next_record(&mut self) -> Option<Result<CsvRecord, CsvParseError>> {
        if self.eof {
            return None;
        }

        // Strip UTF-8 BOM at the very start of the stream
        if self.first_record {
            self.first_record = false;
            if let Ok(buf) = self.reader.fill_buf() {
                if buf.starts_with(&[0xEF, 0xBB, 0xBF]) {
                    self.reader.consume(3);
                    self.bytes_read += 3;
                }
            }
        }

        // Skip completely empty lines between records
        loop {
            match self.peek_byte() {
                Ok(None) => {
                    self.eof = true;
                    return None;
                }
                Ok(Some(b'\n')) => {
                    let _ = self.next_byte();
                    self.current_line += 1;
                }
                Ok(Some(b'\r')) => {
                    let _ = self.next_byte();
                    if matches!(self.peek_byte(), Ok(Some(b'\n'))) {
                        let _ = self.next_byte();
                    }
                    self.current_line += 1;
                }
                Ok(Some(_)) => break,
                Err(e) => return Some(Err(e)),
            }
        }

        let start_line = self.current_line;
        let mut fields: Vec<CsvField> = Vec::new();

        loop {
            let mut field_bytes: Vec<u8> = Vec::new();
            let mut quoted = false;

            match self.peek_byte() {
                Ok(Some(b'"')) => {
                    quoted = true;
                    let _ = self.next_byte(); // consume opening quote
                    loop {
                        match self.next_byte() {
                            Ok(None) => {
                                return Some(Err(CsvParseError {
                                    line_number: start_line,
                                    message: "Unterminated quoted CSV field at EOF.".to_string(),
                                }));
                            }
                            Ok(Some(b'"')) => {
                                if matches!(self.peek_byte(), Ok(Some(b'"'))) {
                                    let _ = self.next_byte();
                                    field_bytes.push(b'"');
                                } else {
                                    // Closing quote; next byte must be delimiter, CR, LF, or EOF
                                    match self.peek_byte() {
                                        Ok(None) | Ok(Some(b'\r')) | Ok(Some(b'\n')) => break,
                                        Ok(Some(next)) if next == self.delimiter => break,
                                        Ok(Some(other)) => {
                                            self.skip_to_next_line();
                                            return Some(Err(CsvParseError {
                                                line_number: start_line,
                                                message: format!(
                                                    "Unexpected character '{}' after closing quote.",
                                                    other as char
                                                ),
                                            }));
                                        }
                                        Err(e) => return Some(Err(e)),
                                    }
                                }
                            }
                            Ok(Some(b'\n')) => {
                                self.current_line += 1;
                                field_bytes.push(b'\n');
                            }
                            Ok(Some(b'\r')) => {
                                if matches!(self.peek_byte(), Ok(Some(b'\n'))) {
                                    let _ = self.next_byte();
                                    self.current_line += 1;
                                    field_bytes.push(b'\n');
                                } else {
                                    field_bytes.push(b'\r');
                                }
                            }
                            Ok(Some(b)) => field_bytes.push(b),
                            Err(e) => return Some(Err(e)),
                        }
                    }
                }
                Ok(Some(_)) => {
                    loop {
                        match self.peek_byte() {
                            Ok(None) | Ok(Some(b'\n')) | Ok(Some(b'\r')) => break,
                            Ok(Some(b)) if b == self.delimiter => break,
                            Ok(Some(b'"')) => {
                                self.skip_to_next_line();
                                return Some(Err(CsvParseError {
                                    line_number: start_line,
                                    message: "Unescaped quote inside unquoted CSV field."
                                        .to_string(),
                                }));
                            }
                            Ok(Some(_)) => {
                                if let Ok(Some(b)) = self.next_byte() {
                                    field_bytes.push(b);
                                }
                            }
                            Err(e) => return Some(Err(e)),
                        }
                    }
                }
                Ok(None) => {}
                Err(e) => return Some(Err(e)),
            }

            let value = String::from_utf8_lossy(&field_bytes).into_owned();
            fields.push(CsvField { value, quoted });

            match self.next_byte() {
                Ok(Some(b)) if b == self.delimiter => {
                    // Continue parsing next field on same record (trailing delimiter yields empty field)
                    if matches!(self.peek_byte(), Ok(None)) {
                        fields.push(CsvField {
                            value: String::new(),
                            quoted: false,
                        });
                        break;
                    }
                    continue;
                }
                Ok(Some(b'\r')) => {
                    if matches!(self.peek_byte(), Ok(Some(b'\n'))) {
                        let _ = self.next_byte();
                    }
                    self.current_line += 1;
                    break;
                }
                Ok(Some(b'\n')) => {
                    self.current_line += 1;
                    break;
                }
                Ok(None) => break,
                Ok(Some(_)) => break,
                Err(e) => return Some(Err(e)),
            }
        }

        Some(Ok(CsvRecord {
            line_number: start_line,
            fields,
            bytes_read: self.bytes_read,
        }))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn parses_rfc4180_quoted_multiline_bom_and_delimiters() {
        let data = "\u{FEFF}id;name;bio\r\n1;\"Alice, Jr.\";\"Line 1\r\nLine \"\"2\"\"\"\r\n2;;\"\"\r\n";
        let mut reader = CsvStreamReader::new(Cursor::new(data.as_bytes()), b';');

        let header = reader.next_record().unwrap().unwrap();
        assert_eq!(header.line_number, 1);
        assert_eq!(
            header
                .fields
                .iter()
                .map(|f| f.value.as_str())
                .collect::<Vec<_>>(),
            vec!["id", "name", "bio"]
        );

        let r1 = reader.next_record().unwrap().unwrap();
        assert_eq!(r1.line_number, 2);
        assert_eq!(r1.fields[0].value, "1");
        assert_eq!(r1.fields[1].value, "Alice, Jr.");
        assert_eq!(r1.fields[2].value, "Line 1\nLine \"2\"");

        let r2 = reader.next_record().unwrap().unwrap();
        assert_eq!(r2.line_number, 4);
        assert_eq!(csv_field_to_cell(&r2.fields[1]), CellValue::Null);
        assert_eq!(
            csv_field_to_cell(&r2.fields[2]),
            CellValue::String(String::new())
        );
        assert!(reader.next_record().is_none());
    }

    #[test]
    fn reports_line_level_errors_on_malformed_quotes_and_recovers() {
        let data = "id,val\n1,\"bad\"trailing\n2,good\n3,\"unclosed";
        let mut reader = CsvStreamReader::new(Cursor::new(data.as_bytes()), b',');
        assert!(reader.next_record().unwrap().is_ok());

        let err1 = reader.next_record().unwrap().unwrap_err();
        assert_eq!(err1.line_number, 2);
        assert!(err1.message.contains("after closing quote"));

        let good = reader.next_record().unwrap().unwrap();
        assert_eq!(good.line_number, 3);
        assert_eq!(good.fields[1].value, "good");

        let err2 = reader.next_record().unwrap().unwrap_err();
        assert_eq!(err2.line_number, 4);
        assert!(err2.message.contains("Unterminated quoted"));
    }
}
