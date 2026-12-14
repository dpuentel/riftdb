use crate::error::{RiftError, RiftResult};

/// Parses a single Redis CLI command line into `[command, arg1, arg2, ...]`,
/// honoring single/double quotes and backslash escapes (`\"`, `\'`, `\\`, `\n`, `\r`, `\t`, `\xHH`).
pub fn parse_redis_line(line: &str) -> RiftResult<Vec<String>> {
    let chars: Vec<char> = line.chars().collect();
    let mut tokens = Vec::new();
    let mut i = 0;

    while i < chars.len() {
        while i < chars.len() && chars[i].is_whitespace() {
            i += 1;
        }
        if i >= chars.len() {
            break;
        }
        if tokens.is_empty() && (chars[i] == '#' || (chars[i] == '/' && i + 1 < chars.len() && chars[i + 1] == '/')) {
            break;
        }

        let mut token = String::new();
        let mut quote: Option<char> = None;

        while i < chars.len() {
            let ch = chars[i];
            match quote {
                None => {
                    if ch.is_whitespace() {
                        break;
                    } else if ch == '"' || ch == '\'' {
                        quote = Some(ch);
                        i += 1;
                    } else if ch == '\\' {
                        i += 1;
                        if i >= chars.len() {
                            return Err(RiftError::Validation(
                                "Trailing backslash in Redis command.".to_string(),
                            ));
                        }
                        token.push(decode_escape(&chars, &mut i, ch)?);
                    } else {
                        token.push(ch);
                        i += 1;
                    }
                }
                Some(q) => {
                    if ch == q {
                        quote = None;
                        i += 1;
                    } else if ch == '\\' {
                        i += 1;
                        if i >= chars.len() {
                            return Err(RiftError::Validation(format!(
                                "Unterminated quoted string ({q}) in Redis command."
                            )));
                        }
                        if chars[i] == q {
                            token.push(q);
                            i += 1;
                        } else if q == '"' {
                            token.push(decode_escape(&chars, &mut i, q)?);
                        } else if chars[i] == '\\' {
                            token.push('\\');
                            i += 1;
                        } else {
                            token.push('\\');
                            token.push(chars[i]);
                            i += 1;
                        }
                    } else {
                        token.push(ch);
                        i += 1;
                    }
                }
            }
        }

        if let Some(q) = quote {
            return Err(RiftError::Validation(format!(
                "Unterminated quoted string ({q}) in Redis command."
            )));
        }

        tokens.push(token);
    }

    Ok(tokens)
}

fn decode_escape(chars: &[char], idx: &mut usize, _ctx: char) -> RiftResult<char> {
    let esc = chars[*idx];
    *idx += 1;
    match esc {
        'n' => Ok('\n'),
        'r' => Ok('\r'),
        't' => Ok('\t'),
        '\\' => Ok('\\'),
        '"' => Ok('"'),
        '\'' => Ok('\''),
        'x' => {
            if *idx + 2 <= chars.len() {
                let hex: String = chars[*idx..*idx + 2].iter().collect();
                if let Ok(byte) = u8::from_str_radix(&hex, 16) {
                    *idx += 2;
                    return Ok(byte as char);
                }
            }
            Ok('x')
        }
        other => Ok(other),
    }
}

/// Parses multi-line Redis console text into individual tokenized commands.
/// Skips blank lines and `#` / `//` comment lines.
pub fn parse_redis_commands(input: &str) -> RiftResult<Vec<Vec<String>>> {
    let mut commands = Vec::new();
    for (line_idx, raw_line) in input.lines().enumerate() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("//") {
            continue;
        }
        let tokens = parse_redis_line(trimmed).map_err(|e| match e {
            RiftError::Validation(msg) => {
                RiftError::Validation(format!("Line {}: {msg}", line_idx + 1))
            }
            other => other,
        })?;
        if !tokens.is_empty() {
            commands.push(tokens);
        }
    }
    Ok(commands)
}

/// Quotes an argument safely for Redis CLI preview display.
pub fn format_redis_arg_for_preview(arg: &str) -> String {
    if !arg.is_empty()
        && arg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, ':' | '.' | '-' | '_' | '*' | '/'))
    {
        return arg.to_string();
    }
    let mut out = String::with_capacity(arg.len() + 2);
    out.push('"');
    for ch in arg.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_quotes_escapes_and_multiline_commands() {
        let cmds = parse_redis_commands(
            r#"
            # Setup session key
            SET "session:u 1" "{\"ok\":true}\n" EX 3600
            HSET 'user:42' bio 'don\'t panic' empty ""
            PING
            "#,
        )
        .expect("parse commands");

        assert_eq!(cmds.len(), 3);
        assert_eq!(
            cmds[0],
            vec!["SET", "session:u 1", "{\"ok\":true}\n", "EX", "3600"]
        );
        assert_eq!(
            cmds[1],
            vec!["HSET", "user:42", "bio", "don't panic", "empty", ""]
        );
        assert_eq!(cmds[2], vec!["PING"]);
    }

    #[test]
    fn rejects_unterminated_quotes() {
        let err = parse_redis_commands("SET mykey \"unclosed").unwrap_err();
        assert!(matches!(err, RiftError::Validation(_)));
        assert!(err.to_string().contains("Unterminated quoted string"));
    }

    #[test]
    fn parses_hex_escape_sequences() {
        let line = parse_redis_line(r#"SET bin "\x41\x42""#).expect("parse hex");
        assert_eq!(line, vec!["SET", "bin", "AB"]);
    }
}
