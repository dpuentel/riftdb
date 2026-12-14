use base64::{engine::general_purpose::STANDARD as BASE64_STANDARD, Engine as _};
use mongodb::bson::oid::ObjectId;
use mongodb::bson::spec::BinarySubtype;
use mongodb::bson::{Binary, Bson, DateTime as BsonDateTime, Decimal128, Document, Regex};

use crate::error::{RiftError, RiftResult};

#[derive(Debug, Clone, PartialEq)]
pub enum UpdateSpec {
    Document(Document),
    Pipeline(Vec<Document>),
}

#[derive(Debug, Clone, PartialEq)]
pub enum ParsedMqlCommand {
    Find {
        collection: String,
        filter: Document,
        projection: Option<Document>,
        sort: Option<Document>,
        limit: Option<i64>,
        skip: Option<u64>,
        count_only: bool,
    },
    FindOne {
        collection: String,
        filter: Document,
        projection: Option<Document>,
    },
    Aggregate {
        collection: String,
        pipeline: Vec<Document>,
    },
    CountDocuments {
        collection: String,
        filter: Document,
    },
    EstimatedDocumentCount {
        collection: String,
    },
    Distinct {
        collection: String,
        field: String,
        filter: Document,
    },
    InsertOne {
        collection: String,
        document: Document,
    },
    InsertMany {
        collection: String,
        documents: Vec<Document>,
    },
    UpdateOne {
        collection: String,
        filter: Document,
        update: UpdateSpec,
        upsert: bool,
    },
    UpdateMany {
        collection: String,
        filter: Document,
        update: UpdateSpec,
        upsert: bool,
    },
    ReplaceOne {
        collection: String,
        filter: Document,
        replacement: Document,
        upsert: bool,
    },
    DeleteOne {
        collection: String,
        filter: Document,
    },
    DeleteMany {
        collection: String,
        filter: Document,
    },
    GetIndexes {
        collection: String,
    },
    DropCollection {
        collection: String,
    },
    DropDatabase,
    GetCollectionNames,
    DbStats,
    RunCommand {
        command: Document,
        admin: bool,
    },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct Span {
    line: usize,
    col: usize,
}

#[derive(Debug, Clone, PartialEq)]
enum TokenKind {
    Ident(String),
    String(String),
    Number { raw: String, is_float: bool },
    Regex { pattern: String, options: String },
    LBrace,
    RBrace,
    LBracket,
    RBracket,
    LParen,
    RParen,
    Colon,
    Comma,
    Dot,
    Semicolon,
    Plus,
    Minus,
}

#[derive(Debug, Clone)]
struct Token {
    kind: TokenKind,
    span: Span,
}

struct Lexer<'a> {
    src: &'a str,
    pos: usize,
    line: usize,
    col: usize,
    prev_value_ended: bool,
}

impl<'a> Lexer<'a> {
    fn new(src: &'a str) -> Self {
        Self {
            src,
            pos: 0,
            line: 1,
            col: 1,
            prev_value_ended: false,
        }
    }

    fn span(&self) -> Span {
        Span {
            line: self.line,
            col: self.col,
        }
    }

    fn peek(&self) -> Option<char> {
        self.src[self.pos..].chars().next()
    }

    fn peek_second(&self) -> Option<char> {
        let mut iter = self.src[self.pos..].chars();
        iter.next()?;
        iter.next()
    }

    fn bump(&mut self) -> Option<char> {
        let ch = self.peek()?;
        self.pos += ch.len_utf8();
        if ch == '\n' {
            self.line += 1;
            self.col = 1;
        } else {
            self.col += 1;
        }
        Some(ch)
    }

    fn skip_ws_and_comments(&mut self) -> RiftResult<()> {
        loop {
            while let Some(ch) = self.peek() {
                if ch.is_whitespace() {
                    self.bump();
                } else {
                    break;
                }
            }

            if self.peek() == Some('/') && self.peek_second() == Some('/') {
                while let Some(ch) = self.bump() {
                    if ch == '\n' {
                        break;
                    }
                }
                continue;
            }

            if self.peek() == Some('/') && self.peek_second() == Some('*') {
                let start_span = self.span();
                self.bump();
                self.bump();
                let mut closed = false;
                while let Some(ch) = self.bump() {
                    if ch == '*' && self.peek() == Some('/') {
                        self.bump();
                        closed = true;
                        break;
                    }
                }
                if !closed {
                    return Err(syntax_err(
                        start_span,
                        "Unterminated block comment '/*' in MQL query.",
                    ));
                }
                continue;
            }

            break;
        }
        Ok(())
    }

    fn lex_all(mut self) -> RiftResult<Vec<Token>> {
        let mut tokens = Vec::new();
        loop {
            self.skip_ws_and_comments()?;
            let Some(ch) = self.peek() else {
                break;
            };
            let span = self.span();

            let token = match ch {
                '{' => {
                    self.bump();
                    self.prev_value_ended = false;
                    Token {
                        kind: TokenKind::LBrace,
                        span,
                    }
                }
                '}' => {
                    self.bump();
                    self.prev_value_ended = true;
                    Token {
                        kind: TokenKind::RBrace,
                        span,
                    }
                }
                '[' => {
                    self.bump();
                    self.prev_value_ended = false;
                    Token {
                        kind: TokenKind::LBracket,
                        span,
                    }
                }
                ']' => {
                    self.bump();
                    self.prev_value_ended = true;
                    Token {
                        kind: TokenKind::RBracket,
                        span,
                    }
                }
                '(' => {
                    self.bump();
                    self.prev_value_ended = false;
                    Token {
                        kind: TokenKind::LParen,
                        span,
                    }
                }
                ')' => {
                    self.bump();
                    self.prev_value_ended = true;
                    Token {
                        kind: TokenKind::RParen,
                        span,
                    }
                }
                ':' => {
                    self.bump();
                    self.prev_value_ended = false;
                    Token {
                        kind: TokenKind::Colon,
                        span,
                    }
                }
                ',' => {
                    self.bump();
                    self.prev_value_ended = false;
                    Token {
                        kind: TokenKind::Comma,
                        span,
                    }
                }
                '.' => {
                    self.bump();
                    self.prev_value_ended = false;
                    Token {
                        kind: TokenKind::Dot,
                        span,
                    }
                }
                ';' => {
                    self.bump();
                    self.prev_value_ended = false;
                    Token {
                        kind: TokenKind::Semicolon,
                        span,
                    }
                }
                '+' => {
                    self.bump();
                    self.prev_value_ended = false;
                    Token {
                        kind: TokenKind::Plus,
                        span,
                    }
                }
                '-' => {
                    self.bump();
                    self.prev_value_ended = false;
                    Token {
                        kind: TokenKind::Minus,
                        span,
                    }
                }
                '\'' | '"' => {
                    let s = self.lex_string(ch, span)?;
                    self.prev_value_ended = true;
                    Token {
                        kind: TokenKind::String(s),
                        span,
                    }
                }
                '/' if !self.prev_value_ended => {
                    let (pattern, options) = self.lex_regex(span)?;
                    self.prev_value_ended = true;
                    Token {
                        kind: TokenKind::Regex { pattern, options },
                        span,
                    }
                }
                '0'..='9' => {
                    let (raw, is_float) = self.lex_number(span)?;
                    self.prev_value_ended = true;
                    Token {
                        kind: TokenKind::Number { raw, is_float },
                        span,
                    }
                }
                c if is_ident_start(c) => {
                    let ident = self.lex_ident();
                    self.prev_value_ended = true;
                    Token {
                        kind: TokenKind::Ident(ident),
                        span,
                    }
                }
                other => {
                    return Err(syntax_err(
                        span,
                        &format!("Unexpected character '{other}' in MQL input."),
                    ));
                }
            };
            tokens.push(token);
        }
        Ok(tokens)
    }

    fn lex_string(&mut self, quote: char, start_span: Span) -> RiftResult<String> {
        self.bump();
        let mut out = String::new();
        while let Some(ch) = self.bump() {
            if ch == quote {
                return Ok(out);
            }
            if ch == '\\' {
                let esc = self.bump().ok_or_else(|| {
                    syntax_err(start_span, "Unterminated escape sequence in string literal.")
                })?;
                match esc {
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    'b' => out.push('\u{0008}'),
                    'f' => out.push('\u{000C}'),
                    '\\' => out.push('\\'),
                    '\'' => out.push('\''),
                    '"' => out.push('"'),
                    '/' => out.push('/'),
                    'u' => {
                        let mut hex = String::with_capacity(4);
                        for _ in 0..4 {
                            let h = self.bump().ok_or_else(|| {
                                syntax_err(start_span, "Incomplete \\uXXXX escape in string.")
                            })?;
                            hex.push(h);
                        }
                        let code = u32::from_str_radix(&hex, 16).map_err(|_| {
                            syntax_err(start_span, &format!("Invalid unicode escape '\\u{hex}'."))
                        })?;
                        let decoded = char::from_u32(code).ok_or_else(|| {
                            syntax_err(start_span, &format!("Invalid unicode codepoint '\\u{hex}'."))
                        })?;
                        out.push(decoded);
                    }
                    other => out.push(other),
                }
            } else {
                out.push(ch);
            }
        }
        Err(syntax_err(
            start_span,
            "Unterminated string literal in MQL input.",
        ))
    }

    fn lex_regex(&mut self, start_span: Span) -> RiftResult<(String, String)> {
        self.bump(); // '/'
        let mut pattern = String::new();
        let mut in_class = false;
        let mut closed = false;

        while let Some(ch) = self.bump() {
            if ch == '\\' {
                let esc = self.bump().ok_or_else(|| {
                    syntax_err(start_span, "Unterminated escape in regex literal.")
                })?;
                if esc == '/' {
                    pattern.push('/');
                } else {
                    pattern.push('\\');
                    pattern.push(esc);
                }
                continue;
            }
            if ch == '[' {
                in_class = true;
                pattern.push(ch);
                continue;
            }
            if ch == ']' {
                in_class = false;
                pattern.push(ch);
                continue;
            }
            if ch == '/' && !in_class {
                closed = true;
                break;
            }
            if ch == '\n' {
                return Err(syntax_err(start_span, "Unterminated regex literal."));
            }
            pattern.push(ch);
        }

        if !closed {
            return Err(syntax_err(start_span, "Unterminated regex literal."));
        }

        let mut options = String::new();
        while let Some(ch) = self.peek() {
            if ch.is_ascii_alphabetic() {
                options.push(ch);
                self.bump();
            } else {
                break;
            }
        }

        Ok((pattern, options))
    }

    fn lex_number(&mut self, start_span: Span) -> RiftResult<(String, bool)> {
        let mut raw = String::new();
        let mut is_float = false;

        while let Some(ch) = self.peek() {
            if ch.is_ascii_digit() {
                raw.push(ch);
                self.bump();
            } else {
                break;
            }
        }

        if self.peek() == Some('.')
            && self
                .peek_second()
                .map(|c| c.is_ascii_digit())
                .unwrap_or(false)
        {
            is_float = true;
            raw.push('.');
            self.bump();
            while let Some(ch) = self.peek() {
                if ch.is_ascii_digit() {
                    raw.push(ch);
                    self.bump();
                } else {
                    break;
                }
            }
        }

        if let Some(exp @ ('e' | 'E')) = self.peek() {
            is_float = true;
            raw.push(exp);
            self.bump();
            if let Some(sign @ ('+' | '-')) = self.peek() {
                raw.push(sign);
                self.bump();
            }
            let mut has_exp_digits = false;
            while let Some(ch) = self.peek() {
                if ch.is_ascii_digit() {
                    has_exp_digits = true;
                    raw.push(ch);
                    self.bump();
                } else {
                    break;
                }
            }
            if !has_exp_digits {
                return Err(syntax_err(
                    start_span,
                    "Invalid exponent in numeric literal.",
                ));
            }
        }

        Ok((raw, is_float))
    }

    fn lex_ident(&mut self) -> String {
        let mut out = String::new();
        while let Some(ch) = self.peek() {
            if is_ident_continue(ch) {
                out.push(ch);
                self.bump();
            } else {
                break;
            }
        }
        out
    }
}

fn is_ident_start(ch: char) -> bool {
    ch.is_ascii_alphabetic() || ch == '_' || ch == '$'
}

fn is_ident_continue(ch: char) -> bool {
    is_ident_start(ch) || ch.is_ascii_digit()
}

fn syntax_err(span: Span, msg: &str) -> RiftError {
    RiftError::Validation(format!(
        "MQL syntax error at line {}, col {}: {msg}",
        span.line, span.col
    ))
}

struct Parser {
    tokens: Vec<Token>,
    idx: usize,
}

impl Parser {
    fn new(tokens: Vec<Token>) -> Self {
        Self { tokens, idx: 0 }
    }

    fn peek(&self) -> Option<&Token> {
        self.tokens.get(self.idx)
    }

    fn bump(&mut self) -> Option<&Token> {
        let tok = self.tokens.get(self.idx)?;
        self.idx += 1;
        Some(tok)
    }

    fn current_span(&self) -> Span {
        self.peek()
            .map(|t| t.span)
            .or_else(|| self.tokens.last().map(|t| t.span))
            .unwrap_or(Span { line: 1, col: 1 })
    }

    fn expect_kind(&mut self, expected: &TokenKind, label: &str) -> RiftResult<()> {
        let span = self.current_span();
        match self.bump() {
            Some(tok) if &tok.kind == expected => Ok(()),
            Some(tok) => Err(syntax_err(
                tok.span,
                &format!("Expected {label}, found {:?}.", tok.kind),
            )),
            None => Err(syntax_err(
                span,
                &format!("Expected {label}, found end of input."),
            )),
        }
    }

    fn parse_bson_value(&mut self) -> RiftResult<Bson> {
        let span = self.current_span();
        let tok = self
            .peek()
            .cloned()
            .ok_or_else(|| syntax_err(span, "Expected value, found end of input."))?;

        match tok.kind {
            TokenKind::LBrace => {
                let doc = self.parse_document()?;
                maybe_unwrap_extended_json(doc, tok.span)
            }
            TokenKind::LBracket => Ok(Bson::Array(self.parse_array()?)),
            TokenKind::String(s) => {
                self.bump();
                Ok(Bson::String(s))
            }
            TokenKind::Regex { pattern, options } => {
                self.bump();
                Ok(Bson::RegularExpression(Regex { pattern, options }))
            }
            TokenKind::Plus | TokenKind::Minus => {
                let negative = tok.kind == TokenKind::Minus;
                self.bump();
                self.parse_signed_number(negative, tok.span)
            }
            TokenKind::Number { raw, is_float } => {
                self.bump();
                number_to_bson(false, &raw, is_float, tok.span)
            }
            TokenKind::Ident(ident) => {
                self.bump();
                match ident.as_str() {
                    "true" => Ok(Bson::Boolean(true)),
                    "false" => Ok(Bson::Boolean(false)),
                    "null" => Ok(Bson::Null),
                    "new" => {
                        let next_span = self.current_span();
                        let ctor = match self.bump() {
                            Some(Token {
                                kind: TokenKind::Ident(name),
                                ..
                            }) => name.clone(),
                            _ => {
                                return Err(syntax_err(
                                    next_span,
                                    "Expected constructor name after 'new'.",
                                ))
                            }
                        };
                        self.parse_constructor(&ctor, next_span)
                    }
                    other => {
                        if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::LParen)) {
                            self.parse_constructor(other, tok.span)
                        } else {
                            Err(syntax_err(
                                tok.span,
                                &format!("Unexpected identifier '{other}' where value was expected."),
                            ))
                        }
                    }
                }
            }
            other => Err(syntax_err(
                tok.span,
                &format!("Expected value, found {:?}.", other),
            )),
        }
    }

    fn parse_signed_number(&mut self, negative: bool, sign_span: Span) -> RiftResult<Bson> {
        match self.bump() {
            Some(Token {
                kind: TokenKind::Number { raw, is_float },
                span,
            }) => number_to_bson(negative, &raw.clone(), *is_float, *span),
            _ => Err(syntax_err(sign_span, "Expected numeric literal after sign.")),
        }
    }

    fn parse_constructor(&mut self, name: &str, span: Span) -> RiftResult<Bson> {
        self.expect_kind(&TokenKind::LParen, "'('")?;
        let mut args = Vec::new();
        if !matches!(self.peek().map(|t| &t.kind), Some(TokenKind::RParen)) {
            loop {
                args.push(self.parse_bson_value()?);
                if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::Comma)) {
                    self.bump();
                    if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::RParen)) {
                        break;
                    }
                } else {
                    break;
                }
            }
        }
        self.expect_kind(&TokenKind::RParen, "')'")?;

        match name {
            "ObjectId" => {
                if args.is_empty() {
                    Ok(Bson::ObjectId(ObjectId::new()))
                } else if let [Bson::String(hex)] = args.as_slice() {
                    let oid = ObjectId::parse_str(hex).map_err(|e| {
                        syntax_err(span, &format!("Invalid ObjectId('{hex}'): {e}"))
                    })?;
                    Ok(Bson::ObjectId(oid))
                } else {
                    Err(syntax_err(
                        span,
                        "ObjectId() accepts either zero arguments or a 24-character hex string.",
                    ))
                }
            }
            "ISODate" | "Date" => {
                if args.is_empty() {
                    Ok(Bson::DateTime(BsonDateTime::now()))
                } else if let [Bson::String(raw)] = args.as_slice() {
                    let dt = parse_iso_datetime(raw).map_err(|e| syntax_err(span, &e))?;
                    Ok(Bson::DateTime(dt))
                } else if let [Bson::Int32(ms)] = args.as_slice() {
                    Ok(Bson::DateTime(BsonDateTime::from_millis(i64::from(*ms))))
                } else if let [Bson::Int64(ms)] = args.as_slice() {
                    Ok(Bson::DateTime(BsonDateTime::from_millis(*ms)))
                } else {
                    Err(syntax_err(
                        span,
                        &format!("{name}() requires an ISO-8601 date string or epoch millis."),
                    ))
                }
            }
            "NumberLong" => match args.as_slice() {
                [Bson::String(s)] => {
                    let parsed = s.trim().parse::<i64>().map_err(|e| {
                        syntax_err(span, &format!("Invalid NumberLong('{s}'): {e}"))
                    })?;
                    Ok(Bson::Int64(parsed))
                }
                [Bson::Int32(n)] => Ok(Bson::Int64(i64::from(*n))),
                [Bson::Int64(n)] => Ok(Bson::Int64(*n)),
                _ => Err(syntax_err(
                    span,
                    "NumberLong() requires an integer or numeric string.",
                )),
            },
            "NumberInt" => match args.as_slice() {
                [Bson::String(s)] => {
                    let parsed = s.trim().parse::<i32>().map_err(|e| {
                        syntax_err(span, &format!("Invalid NumberInt('{s}'): {e}"))
                    })?;
                    Ok(Bson::Int32(parsed))
                }
                [Bson::Int32(n)] => Ok(Bson::Int32(*n)),
                [Bson::Int64(n)] => i32::try_from(*n)
                    .map(Bson::Int32)
                    .map_err(|_| syntax_err(span, "NumberInt() value overflows 32-bit integer.")),
                _ => Err(syntax_err(
                    span,
                    "NumberInt() requires an integer or numeric string.",
                )),
            },
            "NumberDecimal" => match args.as_slice() {
                [Bson::String(s)] => {
                    let dec: Decimal128 = s.trim().parse().map_err(|e| {
                        syntax_err(span, &format!("Invalid NumberDecimal('{s}'): {e}"))
                    })?;
                    Ok(Bson::Decimal128(dec))
                }
                [Bson::Int32(n)] => {
                    let dec: Decimal128 = n
                        .to_string()
                        .parse()
                        .map_err(|e| syntax_err(span, &format!("Invalid NumberDecimal: {e}")))?;
                    Ok(Bson::Decimal128(dec))
                }
                [Bson::Int64(n)] => {
                    let dec: Decimal128 = n
                        .to_string()
                        .parse()
                        .map_err(|e| syntax_err(span, &format!("Invalid NumberDecimal: {e}")))?;
                    Ok(Bson::Decimal128(dec))
                }
                [Bson::Double(n)] => {
                    let dec: Decimal128 = n
                        .to_string()
                        .parse()
                        .map_err(|e| syntax_err(span, &format!("Invalid NumberDecimal: {e}")))?;
                    Ok(Bson::Decimal128(dec))
                }
                _ => Err(syntax_err(
                    span,
                    "NumberDecimal() requires a decimal string or number.",
                )),
            },
            "UUID" => match args.as_slice() {
                [Bson::String(s)] => {
                    let parsed = uuid::Uuid::parse_str(s.trim()).map_err(|e| {
                        syntax_err(span, &format!("Invalid UUID('{s}'): {e}"))
                    })?;
                    Ok(Bson::Binary(Binary {
                        subtype: BinarySubtype::Uuid,
                        bytes: parsed.as_bytes().to_vec(),
                    }))
                }
                _ => Err(syntax_err(span, "UUID() requires a UUID string.")),
            },
            "BinData" => match args.as_slice() {
                [Bson::Int32(sub), Bson::String(b64)] => {
                    let subtype_u8 = u8::try_from(*sub).map_err(|_| {
                        syntax_err(span, "BinData() subtype must be between 0 and 255.")
                    })?;
                    let bytes = BASE64_STANDARD.decode(b64.trim()).map_err(|e| {
                        syntax_err(span, &format!("Invalid BinData base64 payload: {e}"))
                    })?;
                    Ok(Bson::Binary(Binary {
                        subtype: BinarySubtype::from(subtype_u8),
                        bytes,
                    }))
                }
                _ => Err(syntax_err(
                    span,
                    "BinData(subtype, base64) requires a subtype integer and base64 string.",
                )),
            },
            "RegExp" => match args.as_slice() {
                [Bson::String(pattern)] => Ok(Bson::RegularExpression(Regex {
                    pattern: pattern.clone(),
                    options: String::new(),
                })),
                [Bson::String(pattern), Bson::String(options)] => {
                    Ok(Bson::RegularExpression(Regex {
                        pattern: pattern.clone(),
                        options: options.clone(),
                    }))
                }
                _ => Err(syntax_err(
                    span,
                    "RegExp() requires pattern and optional flags strings.",
                )),
            },
            unsupported => Err(syntax_err(
                span,
                &format!(
                    "Unsupported MQL/JavaScript helper '{unsupported}()'. Supported constructors: ObjectId, ISODate, Date, NumberLong, NumberInt, NumberDecimal, UUID, BinData, RegExp."
                ),
            )),
        }
    }

    fn parse_document(&mut self) -> RiftResult<Document> {
        let open_span = self.current_span();
        self.expect_kind(&TokenKind::LBrace, "'{'")?;
        let mut doc = Document::new();

        if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::RBrace)) {
            self.bump();
            return Ok(doc);
        }

        loop {
            let key_span = self.current_span();
            let key = match self.bump() {
                Some(Token {
                    kind: TokenKind::Ident(k),
                    ..
                })
                | Some(Token {
                    kind: TokenKind::String(k),
                    ..
                }) => k.clone(),
                Some(tok) => {
                    return Err(syntax_err(
                        tok.span,
                        &format!("Expected field name in document, found {:?}.", tok.kind),
                    ))
                }
                None => {
                    return Err(syntax_err(
                        open_span,
                        "Unterminated document '{' in MQL query.",
                    ))
                }
            };

            let _ = key_span;
            self.expect_kind(&TokenKind::Colon, "':'")?;
            let value = self.parse_bson_value()?;
            doc.insert(key, value);

            if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::Comma)) {
                self.bump();
                if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::RBrace)) {
                    break;
                }
            } else {
                break;
            }
        }

        self.expect_kind(&TokenKind::RBrace, "'}'")?;
        Ok(doc)
    }

    fn parse_array(&mut self) -> RiftResult<Vec<Bson>> {
        self.expect_kind(&TokenKind::LBracket, "'['")?;
        let mut items = Vec::new();
        if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::RBracket)) {
            self.bump();
            return Ok(items);
        }

        loop {
            items.push(self.parse_bson_value()?);
            if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::Comma)) {
                self.bump();
                if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::RBracket)) {
                    break;
                }
            } else {
                break;
            }
        }

        self.expect_kind(&TokenKind::RBracket, "']'")?;
        Ok(items)
    }

    fn parse_call_args(&mut self) -> RiftResult<Vec<Bson>> {
        self.expect_kind(&TokenKind::LParen, "'('")?;
        let mut args = Vec::new();
        if !matches!(self.peek().map(|t| &t.kind), Some(TokenKind::RParen)) {
            loop {
                args.push(self.parse_bson_value()?);
                if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::Comma)) {
                    self.bump();
                    if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::RParen)) {
                        break;
                    }
                } else {
                    break;
                }
            }
        }
        self.expect_kind(&TokenKind::RParen, "')'")?;
        Ok(args)
    }

    fn parse_command(mut self) -> RiftResult<ParsedMqlCommand> {
        let start_span = self.current_span();
        match self.bump() {
            Some(Token {
                kind: TokenKind::Ident(root),
                ..
            }) if root == "db" => {}
            Some(Token {
                kind: TokenKind::Ident(other),
                span,
            }) => {
                return Err(syntax_err(
                    *span,
                    &format!(
                        "Unsupported MQL root '{other}'. Queries must start with 'db.<collection>.<method>(...)' or 'db.<command>(...)'."
                    ),
                ));
            }
            Some(tok) => {
                return Err(syntax_err(
                    tok.span,
                    "MQL queries must start with 'db'. Arbitrary JavaScript expressions are not supported.",
                ));
            }
            None => {
                return Err(syntax_err(start_span, "MQL query cannot be empty."));
            }
        }

        // Handle db["collection"] or db.getCollection("name") or db.seg...method(...)
        let (collection_opt, method, method_span) = self.parse_db_target()?;

        let mut cmd = match collection_opt {
            None => self.build_db_command(&method, method_span)?,
            Some(collection) => self.build_collection_command(collection, &method, method_span)?,
        };

        // Parse cursor chains for Find: .sort({...}).limit(n).skip(n).projection({...}).count()
        while matches!(self.peek().map(|t| &t.kind), Some(TokenKind::Dot)) {
            self.bump();
            let chain_span = self.current_span();
            let chain_name = match self.bump() {
                Some(Token {
                    kind: TokenKind::Ident(name),
                    ..
                }) => name.clone(),
                _ => {
                    return Err(syntax_err(
                        chain_span,
                        "Expected chained cursor method name after '.'.",
                    ))
                }
            };
            let args = self.parse_call_args()?;

            match &mut cmd {
                ParsedMqlCommand::Find {
                    projection,
                    sort,
                    limit,
                    skip,
                    count_only,
                    ..
                } => match chain_name.as_str() {
                    "sort" => {
                        *sort = Some(expect_single_doc(&args, "sort", chain_span)?);
                    }
                    "projection" | "project" => {
                        *projection = Some(expect_single_doc(&args, &chain_name, chain_span)?);
                    }
                    "limit" => {
                        let val = expect_single_int(&args, "limit", chain_span)?;
                        if val < 0 {
                            return Err(syntax_err(chain_span, "limit() cannot be negative."));
                        }
                        *limit = Some(val);
                    }
                    "skip" => {
                        let val = expect_single_int(&args, "skip", chain_span)?;
                        if val < 0 {
                            return Err(syntax_err(chain_span, "skip() cannot be negative."));
                        }
                        *skip = Some(val as u64);
                    }
                    "count" => {
                        *count_only = true;
                    }
                    "pretty" | "toArray" => {}
                    other => {
                        return Err(syntax_err(
                            chain_span,
                            &format!("Unsupported cursor modifier '.{other}()' on find()."),
                        ));
                    }
                },
                _ => {
                    return Err(syntax_err(
                        chain_span,
                        &format!(
                            "Cursor modifier '.{chain_name}()' is only valid after find()."
                        ),
                    ));
                }
            }
        }

        // Consume optional trailing semicolons
        while matches!(self.peek().map(|t| &t.kind), Some(TokenKind::Semicolon)) {
            self.bump();
        }

        if let Some(extra) = self.peek() {
            return Err(syntax_err(
                extra.span,
                &format!(
                    "Unexpected trailing token {:?}. Execute one MQL statement at a time.",
                    extra.kind
                ),
            ));
        }

        Ok(cmd)
    }

    fn parse_db_target(&mut self) -> RiftResult<(Option<String>, String, Span)> {
        if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::LBracket)) {
            self.bump();
            let key_span = self.current_span();
            let collection = match self.bump() {
                Some(Token {
                    kind: TokenKind::String(name),
                    ..
                }) if !name.trim().is_empty() => name.trim().to_string(),
                _ => {
                    return Err(syntax_err(
                        key_span,
                        "Expected non-empty collection name string inside db[\"...\"]",
                    ))
                }
            };
            self.expect_kind(&TokenKind::RBracket, "']'")?;
            self.expect_kind(&TokenKind::Dot, "'.'")?;
            let method_span = self.current_span();
            let method = match self.bump() {
                Some(Token {
                    kind: TokenKind::Ident(m),
                    ..
                }) => m.clone(),
                _ => return Err(syntax_err(method_span, "Expected method name after '.'")),
            };
            return Ok((Some(collection), method, method_span));
        }

        self.expect_kind(&TokenKind::Dot, "'.'")?;
        let first_span = self.current_span();
        let first_ident = match self.bump() {
            Some(Token {
                kind: TokenKind::Ident(s),
                ..
            }) => s.clone(),
            _ => {
                return Err(syntax_err(
                    first_span,
                    "Expected collection name or database command after 'db.'.",
                ))
            }
        };

        // Check db.getCollection("name").method(...)
        if first_ident == "getCollection"
            && matches!(self.peek().map(|t| &t.kind), Some(TokenKind::LParen))
        {
            let args = self.parse_call_args()?;
            let coll = match args.as_slice() {
                [Bson::String(s)] if !s.trim().is_empty() => s.trim().to_string(),
                _ => {
                    return Err(syntax_err(
                        first_span,
                        "db.getCollection(...) requires a single non-empty collection name string.",
                    ))
                }
            };
            self.expect_kind(&TokenKind::Dot, "'.'")?;
            let method_span = self.current_span();
            let method = match self.bump() {
                Some(Token {
                    kind: TokenKind::Ident(m),
                    ..
                }) => m.clone(),
                _ => {
                    return Err(syntax_err(
                        method_span,
                        "Expected collection method after getCollection(...).",
                    ))
                }
            };
            return Ok((Some(coll), method, method_span));
        }

        // Database-level method: db.dropDatabase(), db.runCommand({...}), etc.
        if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::LParen)) {
            return Ok((None, first_ident, first_span));
        }

        // Otherwise gather dotted collection path segments until the final `.method(`
        let mut segments = vec![first_ident];
        let mut last_span = first_span;

        while matches!(self.peek().map(|t| &t.kind), Some(TokenKind::Dot)) {
            self.bump();
            let seg_span = self.current_span();
            let seg = match self.bump() {
                Some(Token {
                    kind: TokenKind::Ident(s),
                    ..
                }) => s.clone(),
                _ => return Err(syntax_err(seg_span, "Expected identifier after '.'")),
            };
            last_span = seg_span;
            if matches!(self.peek().map(|t| &t.kind), Some(TokenKind::LParen)) {
                let collection = segments.join(".");
                return Ok((Some(collection), seg, last_span));
            }
            segments.push(seg);
        }

        Err(syntax_err(
            last_span,
            "Expected '(<args>)' method invocation on MQL statement.",
        ))
    }

    fn build_db_command(&mut self, method: &str, span: Span) -> RiftResult<ParsedMqlCommand> {
        let args = self.parse_call_args()?;
        match method {
            "dropDatabase" => Ok(ParsedMqlCommand::DropDatabase),
            "getCollectionNames" | "showCollections" => Ok(ParsedMqlCommand::GetCollectionNames),
            "stats" => Ok(ParsedMqlCommand::DbStats),
            "runCommand" => {
                let command = expect_single_doc(&args, "runCommand", span)?;
                Ok(ParsedMqlCommand::RunCommand {
                    command,
                    admin: false,
                })
            }
            "adminCommand" => {
                let command = expect_single_doc(&args, "adminCommand", span)?;
                Ok(ParsedMqlCommand::RunCommand {
                    command,
                    admin: true,
                })
            }
            other => Err(syntax_err(
                span,
                &format!("Unsupported database command 'db.{other}()'."),
            )),
        }
    }

    fn build_collection_command(
        &mut self,
        collection: String,
        method: &str,
        span: Span,
    ) -> RiftResult<ParsedMqlCommand> {
        let args = self.parse_call_args()?;
        match method {
            "find" => {
                let filter = match args.first() {
                    Some(val) => expect_doc(val, "find filter", span)?,
                    None => Document::new(),
                };
                let projection = match args.get(1) {
                    Some(val) => Some(expect_doc(val, "find projection", span)?),
                    None => None,
                };
                if args.len() > 2 {
                    return Err(syntax_err(
                        span,
                        "find() accepts at most 2 arguments: (filter, projection).",
                    ));
                }
                Ok(ParsedMqlCommand::Find {
                    collection,
                    filter,
                    projection,
                    sort: None,
                    limit: None,
                    skip: None,
                    count_only: false,
                })
            }
            "findOne" => {
                let filter = match args.first() {
                    Some(val) => expect_doc(val, "findOne filter", span)?,
                    None => Document::new(),
                };
                let projection = match args.get(1) {
                    Some(val) => Some(expect_doc(val, "findOne projection", span)?),
                    None => None,
                };
                if args.len() > 2 {
                    return Err(syntax_err(
                        span,
                        "findOne() accepts at most 2 arguments: (filter, projection).",
                    ));
                }
                Ok(ParsedMqlCommand::FindOne {
                    collection,
                    filter,
                    projection,
                })
            }
            "aggregate" => {
                let pipeline = match args.as_slice() {
                    [] => Vec::new(),
                    [Bson::Array(arr)] => arr
                        .iter()
                        .map(|item| expect_doc(item, "aggregate stage", span))
                        .collect::<RiftResult<Vec<_>>>()?,
                    many => many
                        .iter()
                        .map(|item| expect_doc(item, "aggregate stage", span))
                        .collect::<RiftResult<Vec<_>>>()?,
                };
                Ok(ParsedMqlCommand::Aggregate {
                    collection,
                    pipeline,
                })
            }
            "countDocuments" | "count" => {
                let filter = match args.first() {
                    Some(val) => expect_doc(val, "countDocuments filter", span)?,
                    None => Document::new(),
                };
                Ok(ParsedMqlCommand::CountDocuments { collection, filter })
            }
            "estimatedDocumentCount" => {
                if !args.is_empty() {
                    return Err(syntax_err(
                        span,
                        "estimatedDocumentCount() takes no arguments.",
                    ));
                }
                Ok(ParsedMqlCommand::EstimatedDocumentCount { collection })
            }
            "distinct" => {
                let field = match args.first() {
                    Some(Bson::String(s)) if !s.trim().is_empty() => s.trim().to_string(),
                    _ => {
                        return Err(syntax_err(
                            span,
                            "distinct(field, [filter]) requires a field name string.",
                        ))
                    }
                };
                let filter = match args.get(1) {
                    Some(val) => expect_doc(val, "distinct filter", span)?,
                    None => Document::new(),
                };
                Ok(ParsedMqlCommand::Distinct {
                    collection,
                    field,
                    filter,
                })
            }
            "insertOne" => {
                let document = expect_single_doc(&args, "insertOne", span)?;
                Ok(ParsedMqlCommand::InsertOne {
                    collection,
                    document,
                })
            }
            "insertMany" => {
                let documents = match args.as_slice() {
                    [Bson::Array(arr)] => arr
                        .iter()
                        .map(|item| expect_doc(item, "insertMany document", span))
                        .collect::<RiftResult<Vec<_>>>()?,
                    _ => {
                        return Err(syntax_err(
                            span,
                            "insertMany([...]) requires an array of documents.",
                        ))
                    }
                };
                Ok(ParsedMqlCommand::InsertMany {
                    collection,
                    documents,
                })
            }
            "updateOne" | "updateMany" => {
                if args.len() < 2 || args.len() > 3 {
                    return Err(syntax_err(
                        span,
                        &format!("{method}(filter, update, [options]) requires 2 or 3 arguments."),
                    ));
                }
                let filter = expect_doc(&args[0], &format!("{method} filter"), span)?;
                let update = match &args[1] {
                    Bson::Document(d) => UpdateSpec::Document(d.clone()),
                    Bson::Array(arr) => {
                        let stages = arr
                            .iter()
                            .map(|item| expect_doc(item, "update pipeline stage", span))
                            .collect::<RiftResult<Vec<_>>>()?;
                        UpdateSpec::Pipeline(stages)
                    }
                    _ => {
                        return Err(syntax_err(
                            span,
                            &format!("{method}() update must be a document or pipeline array."),
                        ))
                    }
                };
                let upsert = extract_upsert_flag(args.get(2), span)?;
                if method == "updateOne" {
                    Ok(ParsedMqlCommand::UpdateOne {
                        collection,
                        filter,
                        update,
                        upsert,
                    })
                } else {
                    Ok(ParsedMqlCommand::UpdateMany {
                        collection,
                        filter,
                        update,
                        upsert,
                    })
                }
            }
            "replaceOne" => {
                if args.len() < 2 || args.len() > 3 {
                    return Err(syntax_err(
                        span,
                        "replaceOne(filter, replacement, [options]) requires 2 or 3 arguments.",
                    ));
                }
                let filter = expect_doc(&args[0], "replaceOne filter", span)?;
                let replacement = expect_doc(&args[1], "replaceOne replacement", span)?;
                let upsert = extract_upsert_flag(args.get(2), span)?;
                Ok(ParsedMqlCommand::ReplaceOne {
                    collection,
                    filter,
                    replacement,
                    upsert,
                })
            }
            "deleteOne" => {
                let filter = expect_single_doc(&args, "deleteOne", span)?;
                Ok(ParsedMqlCommand::DeleteOne { collection, filter })
            }
            "deleteMany" => {
                let filter = expect_single_doc(&args, "deleteMany", span)?;
                Ok(ParsedMqlCommand::DeleteMany { collection, filter })
            }
            "getIndexes" => {
                if !args.is_empty() {
                    return Err(syntax_err(span, "getIndexes() takes no arguments."));
                }
                Ok(ParsedMqlCommand::GetIndexes { collection })
            }
            "drop" => {
                if !args.is_empty() {
                    return Err(syntax_err(span, "drop() takes no arguments."));
                }
                Ok(ParsedMqlCommand::DropCollection { collection })
            }
            other => Err(syntax_err(
                span,
                &format!("Unsupported MongoDB collection method '.{other}()'."),
            )),
        }
    }
}

fn number_to_bson(negative: bool, raw: &str, is_float: bool, span: Span) -> RiftResult<Bson> {
    let signed = if negative {
        format!("-{raw}")
    } else {
        raw.to_string()
    };

    if is_float {
        let f = signed
            .parse::<f64>()
            .map_err(|e| syntax_err(span, &format!("Invalid float '{signed}': {e}")))?;
        return Ok(Bson::Double(f));
    }

    if let Ok(i) = signed.parse::<i32>() {
        return Ok(Bson::Int32(i));
    }
    if let Ok(i) = signed.parse::<i64>() {
        return Ok(Bson::Int64(i));
    }
    let f = signed
        .parse::<f64>()
        .map_err(|e| syntax_err(span, &format!("Invalid number '{signed}': {e}")))?;
    Ok(Bson::Double(f))
}

fn maybe_unwrap_extended_json(doc: Document, span: Span) -> RiftResult<Bson> {
    if doc.len() == 1 {
        if let Some((k, v)) = doc.iter().next() {
            match k.as_str() {
                "$oid" => {
                    if let Bson::String(hex) = v {
                        let oid = ObjectId::parse_str(hex).map_err(|e| {
                            syntax_err(span, &format!("Invalid $oid '{hex}': {e}"))
                        })?;
                        return Ok(Bson::ObjectId(oid));
                    }
                }
                "$date" => match v {
                    Bson::String(iso) => {
                        let dt = parse_iso_datetime(iso).map_err(|e| syntax_err(span, &e))?;
                        return Ok(Bson::DateTime(dt));
                    }
                    Bson::Int64(ms) => return Ok(Bson::DateTime(BsonDateTime::from_millis(*ms))),
                    Bson::Int32(ms) => {
                        return Ok(Bson::DateTime(BsonDateTime::from_millis(i64::from(*ms))))
                    }
                    _ => {}
                },
                "$numberLong" => {
                    if let Bson::String(s) = v {
                        let n = s.trim().parse::<i64>().map_err(|e| {
                            syntax_err(span, &format!("Invalid $numberLong '{s}': {e}"))
                        })?;
                        return Ok(Bson::Int64(n));
                    }
                }
                "$numberInt" => {
                    if let Bson::String(s) = v {
                        let n = s.trim().parse::<i32>().map_err(|e| {
                            syntax_err(span, &format!("Invalid $numberInt '{s}': {e}"))
                        })?;
                        return Ok(Bson::Int32(n));
                    }
                }
                "$numberDecimal" => {
                    if let Bson::String(s) = v {
                        let dec: Decimal128 = s.trim().parse().map_err(|e| {
                            syntax_err(span, &format!("Invalid $numberDecimal '{s}': {e}"))
                        })?;
                        return Ok(Bson::Decimal128(dec));
                    }
                }
                "$uuid" => {
                    if let Bson::String(s) = v {
                        let parsed = uuid::Uuid::parse_str(s.trim()).map_err(|e| {
                            syntax_err(span, &format!("Invalid $uuid '{s}': {e}"))
                        })?;
                        return Ok(Bson::Binary(Binary {
                            subtype: BinarySubtype::Uuid,
                            bytes: parsed.as_bytes().to_vec(),
                        }));
                    }
                }
                _ => {}
            }
        }
    }
    Ok(Bson::Document(doc))
}

fn unwrap_ejson_bson(val: Bson, span: Span) -> RiftResult<Bson> {
    match val {
        Bson::Document(doc) => {
            let mut out = Document::new();
            for (k, v) in doc {
                out.insert(k, unwrap_ejson_bson(v, span)?);
            }
            maybe_unwrap_extended_json(out, span)
        }
        Bson::Array(items) => Ok(Bson::Array(
            items
                .into_iter()
                .map(|item| unwrap_ejson_bson(item, span))
                .collect::<RiftResult<Vec<_>>>()?,
        )),
        other => Ok(other),
    }
}

fn parse_iso_datetime(raw: &str) -> Result<BsonDateTime, String> {
    let trimmed = raw.trim();
    if let Ok(dt) = chrono::DateTime::parse_from_rfc3339(trimmed) {
        return Ok(BsonDateTime::from_millis(dt.timestamp_millis()));
    }
    if let Ok(naive) = chrono::NaiveDate::parse_from_str(trimmed, "%Y-%m-%d") {
        if let Some(dt) = naive.and_hms_opt(0, 0, 0) {
            return Ok(BsonDateTime::from_millis(dt.and_utc().timestamp_millis()));
        }
    }
    Err(format!("Invalid ISO-8601 date '{trimmed}'."))
}

fn expect_doc(val: &Bson, context: &str, span: Span) -> RiftResult<Document> {
    match val {
        Bson::Document(doc) => Ok(doc.clone()),
        _ => Err(syntax_err(
            span,
            &format!("Expected document for {context}."),
        )),
    }
}

fn expect_single_doc(args: &[Bson], fn_name: &str, span: Span) -> RiftResult<Document> {
    match args {
        [Bson::Document(doc)] => Ok(doc.clone()),
        _ => Err(syntax_err(
            span,
            &format!("{fn_name}() requires a single document argument."),
        )),
    }
}

fn expect_single_int(args: &[Bson], fn_name: &str, span: Span) -> RiftResult<i64> {
    match args {
        [Bson::Int32(n)] => Ok(i64::from(*n)),
        [Bson::Int64(n)] => Ok(*n),
        _ => Err(syntax_err(
            span,
            &format!("{fn_name}() requires a single integer argument."),
        )),
    }
}

fn extract_upsert_flag(opt: Option<&Bson>, span: Span) -> RiftResult<bool> {
    match opt {
        None => Ok(false),
        Some(Bson::Document(doc)) => Ok(doc.get_bool("upsert").unwrap_or(false)),
        Some(_) => Err(syntax_err(
            span,
            "Options argument must be a document (e.g. { upsert: true }).",
        )),
    }
}

impl Parser {
    // Override doc unwrapping recursively inside parse_document via helper:
    // Actually unwrap runs in parse_document -> maybe_unwrap_extended_json, which recurses bottom-up because values are parsed first!
}

/// Parses an MQL query (`db.<collection>.<method>(...)`) without external `mongosh`.
pub fn parse_mql(input: &str) -> RiftResult<ParsedMqlCommand> {
    let tokens = Lexer::new(input).lex_all()?;
    if tokens.is_empty() {
        return Err(RiftError::Validation("MQL query cannot be empty.".to_string()));
    }
    Parser::new(tokens).parse_command()
}

/// Parses a single relaxed JSON / EJSON value (used for staging patches and table filters).
pub fn parse_relaxed_bson_value(input: &str) -> RiftResult<Bson> {
    let tokens = Lexer::new(input).lex_all()?;
    if tokens.is_empty() {
        return Err(RiftError::Validation("Value cannot be empty.".to_string()));
    }
    let mut parser = Parser::new(tokens);
    let val = parser.parse_bson_value()?;
    let val = unwrap_ejson_bson(val, Span { line: 1, col: 1 })?;
    if let Some(extra) = parser.peek() {
        return Err(syntax_err(
            extra.span,
            &format!("Unexpected trailing token {:?} after value.", extra.kind),
        ));
    }
    Ok(val)
}

/// Parses a relaxed JSON / EJSON document `{ ... }`.
pub fn parse_relaxed_document(input: &str) -> RiftResult<Document> {
    let trimmed = input.trim();
    if trimmed.is_empty() {
        return Ok(Document::new());
    }
    match parse_relaxed_bson_value(trimmed)? {
        Bson::Document(doc) => Ok(doc),
        _ => Err(RiftError::Validation(
            "Expected a BSON/EJSON object document '{ ... }'.".to_string(),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_find_with_relaxed_json_ejson_helpers_and_chained_modifiers() {
        let query = r#"
            // Filter active orders with trailing comma & unquoted keys
            db.orders.find(
              {
                status: "active",
                _id: ObjectId("65f1a9b2c3d4e5f6a7b8c9d0"),
                created_at: { $gte: ISODate("2026-12-01T00:00:00Z") },
                seq: NumberLong("9007199254740993"),
                amount: NumberDecimal("125.50"),
                note: /urgent.*/i,
              },
              { status: 1, amount: 1 }
            ).sort({ created_at: -1 }).skip(10).limit(50);
        "#;

        let parsed = parse_mql(query).expect("parse chained find");
        match parsed {
            ParsedMqlCommand::Find {
                collection,
                filter,
                projection,
                sort,
                limit,
                skip,
                count_only,
            } => {
                assert_eq!(collection, "orders");
                assert_eq!(filter.get_str("status").ok(), Some("active"));
                assert_eq!(
                    filter.get_object_id("_id").map(|o| o.to_hex()).ok(),
                    Some("65f1a9b2c3d4e5f6a7b8c9d0".to_string())
                );
                assert_eq!(filter.get_i64("seq").ok(), Some(9_007_199_254_740_993));
                assert!(matches!(filter.get("amount"), Some(Bson::Decimal128(_))));
                assert!(matches!(
                    filter.get("note"),
                    Some(Bson::RegularExpression(_))
                ));
                assert!(projection.is_some());
                assert_eq!(sort.and_then(|d| d.get_i32("created_at").ok()), Some(-1));
                assert_eq!(skip, Some(10));
                assert_eq!(limit, Some(50));
                assert!(!count_only);
            }
            other => panic!("unexpected variant: {other:?}"),
        }
    }

    #[test]
    fn parses_get_collection_bracket_dotted_aggregate_and_mutations() {
        let agg = r#"
            db.getCollection("user-events").aggregate([
              { $match: { tenant: UUID("550e8400-e29b-41d4-a716-446655440000") } },
              { $group: { _id: "$event_type", total: { $sum: 1 } } }
            ])
        "#;
        match parse_mql(agg).expect("parse aggregate") {
            ParsedMqlCommand::Aggregate {
                collection,
                pipeline,
            } => {
                assert_eq!(collection, "user-events");
                assert_eq!(pipeline.len(), 2);
            }
            other => panic!("unexpected variant: {other:?}"),
        }

        let dotted = parse_mql("db.analytics.page_views.findOne({ path: '/home' })")
            .expect("dotted collection");
        assert!(matches!(
            dotted,
            ParsedMqlCommand::FindOne { ref collection, .. } if collection == "analytics.page_views"
        ));

        let bracket = parse_mql("db['my.col'].countDocuments({ ok: true })").expect("bracket");
        assert!(matches!(
            bracket,
            ParsedMqlCommand::CountDocuments { ref collection, .. } if collection == "my.col"
        ));

        let upd = parse_mql(
            "db.users.updateOne({ _id: new ObjectId('65f1a9b2c3d4e5f6a7b8c9d0') }, { $set: { role: 'admin' } }, { upsert: true })",
        )
        .expect("updateOne");
        match upd {
            ParsedMqlCommand::UpdateOne { upsert, .. } => assert!(upsert),
            other => panic!("unexpected: {other:?}"),
        }

        assert!(matches!(
            parse_mql("db.users.distinct('country', { active: true })").expect("distinct"),
            ParsedMqlCommand::Distinct { ref field, .. } if field == "country"
        ));
        assert!(matches!(
            parse_mql("db.logs.deleteMany({})").expect("deleteMany"),
            ParsedMqlCommand::DeleteMany { ref filter, .. } if filter.is_empty()
        ));
        assert!(matches!(
            parse_mql("db.dropDatabase()").expect("dropDatabase"),
            ParsedMqlCommand::DropDatabase
        ));
        assert!(matches!(
            parse_mql("db.users.getIndexes()").expect("getIndexes"),
            ParsedMqlCommand::GetIndexes { ref collection } if collection == "users"
        ));
    }

    #[test]
    fn rejects_arbitrary_javascript_and_reports_line_col_error_spans() {
        let js_err = parse_mql("for (let i = 0; i < 10; i++) {}").unwrap_err();
        let js_msg = js_err.to_string();
        assert!(js_msg.contains("line 1, col 1"));
        assert!(matches!(js_err, RiftError::Validation(_)));

        let bad_helper = parse_mql("db.users.find({ x: print('hi') })").unwrap_err();
        assert!(bad_helper.to_string().contains("Unsupported"));

        let syntax = parse_mql("db.users.find(\n  { broken: ");
        assert!(syntax.unwrap_err().to_string().contains("line 2"));
    }

    #[test]
    fn parse_relaxed_document_handles_extended_json_fields() {
        let doc = parse_relaxed_document(
            r#"{ _id: { $oid: "65f1a9b2c3d4e5f6a7b8c9d0" }, qty: { $numberLong: "42" }, amt: NumberDecimal("9.99") }"#,
        )
        .expect("relaxed ejson");
        assert!(matches!(doc.get("_id"), Some(Bson::ObjectId(_))));
        assert_eq!(doc.get_i64("qty").ok(), Some(42));
        assert!(matches!(doc.get("amt"), Some(Bson::Decimal128(_))));
    }
}
