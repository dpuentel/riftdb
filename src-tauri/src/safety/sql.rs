use sha2::{Digest, Sha256};
use sqlparser::ast::{SetExpr, Statement};
use sqlparser::dialect::{MySqlDialect, PostgreSqlDialect};
use sqlparser::parser::Parser;

use crate::models::{EngineKind, SafetyClassification};

pub fn compute_statement_hash(query: &str) -> String {
    let mut hasher = Sha256::new();
    hasher.update(query.trim().as_bytes());
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(7 + digest.len() * 2);
    hex.push_str("sha256:");
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

pub fn max_classification(
    a: SafetyClassification,
    b: SafetyClassification,
) -> SafetyClassification {
    use SafetyClassification::{Destructive, ReadOnly, Write};
    match (a, b) {
        (Destructive, _) | (_, Destructive) => Destructive,
        (Write, _) | (_, Write) => Write,
        (ReadOnly, ReadOnly) => ReadOnly,
    }
}

pub fn classify_sql(
    engine: EngineKind,
    query: &str,
) -> (SafetyClassification, Vec<String>, Option<String>) {
    let trimmed = query.trim();
    if trimmed.is_empty() {
        return (SafetyClassification::ReadOnly, Vec::new(), None);
    }

    let parsed = match engine {
        EngineKind::Postgres => Parser::parse_sql(&PostgreSqlDialect {}, trimmed),
        EngineKind::Mysql | EngineKind::Mariadb => Parser::parse_sql(&MySqlDialect {}, trimmed),
        _ => Parser::parse_sql(&PostgreSqlDialect {}, trimmed),
    };

    match parsed {
        Ok(statements) if !statements.is_empty() => {
            let mut overall = SafetyClassification::ReadOnly;
            let mut matched = Vec::new();
            let mut reasons = Vec::new();

            for stmt in &statements {
                let (cls, reason) = classify_statement(stmt);
                overall = max_classification(overall, cls);
                if cls != SafetyClassification::ReadOnly {
                    matched.push(stmt.to_string());
                }
                if let Some(r) = reason {
                    reasons.push(r);
                }
            }

            let joined_reason = if reasons.is_empty() {
                None
            } else {
                Some(reasons.join("; "))
            };
            (overall, matched, joined_reason)
        }
        Ok(_) => (SafetyClassification::ReadOnly, Vec::new(), None),
        Err(_) => classify_sql_fallback(trimmed),
    }
}

fn classify_statement(stmt: &Statement) -> (SafetyClassification, Option<String>) {
    match stmt {
        Statement::Query(query) => {
            if let Some(ref with) = query.with {
                let mut overall = SafetyClassification::ReadOnly;
                let mut reasons = Vec::new();
                for cte in &with.cte_tables {
                    let (cls, reason) = classify_set_expr(&cte.query.body);
                    overall = max_classification(overall, cls);
                    if let Some(r) = reason {
                        reasons.push(r);
                    }
                }
                let joined = if reasons.is_empty() {
                    None
                } else {
                    Some(reasons.join("; "))
                };
                return (overall, joined);
            }
            (SafetyClassification::ReadOnly, None)
        }
        Statement::ShowFunctions { .. }
        | Statement::ShowVariable { .. }
        | Statement::ShowVariables { .. }
        | Statement::ShowCreate { .. }
        | Statement::ShowColumns { .. }
        | Statement::ShowTables { .. }
        | Statement::ShowDatabases { .. }
        | Statement::ShowSchemas { .. }
        | Statement::ShowStatus { .. }
        | Statement::ShowCollation { .. }
        | Statement::ShowViews { .. }
        | Statement::Use(_) => (SafetyClassification::ReadOnly, None),

        Statement::Explain {
            analyze, statement, ..
        } => {
            let has_analyze_opt = *analyze || strip_leading_explain(&stmt.to_string()).1;
            if has_analyze_opt {
                classify_statement(statement)
            } else {
                (SafetyClassification::ReadOnly, None)
            }
        }

        Statement::Drop { .. } => (
            SafetyClassification::Destructive,
            Some("DROP statement permanently removes database objects.".to_string()),
        ),
        Statement::Truncate { .. } => (
            SafetyClassification::Destructive,
            Some("TRUNCATE statement removes all rows from target table(s).".to_string()),
        ),
        Statement::AlterTable { .. }
        | Statement::AlterIndex { .. }
        | Statement::AlterView { .. }
        | Statement::AlterRole { .. } => (
            SafetyClassification::Destructive,
            Some("ALTER statement modifies schema or role definitions.".to_string()),
        ),
        Statement::Grant { .. } | Statement::Revoke { .. } => (
            SafetyClassification::Destructive,
            Some("Privilege modification statement (GRANT/REVOKE).".to_string()),
        ),
        Statement::Delete(del) => {
            if del.selection.is_none() {
                (
                    SafetyClassification::Destructive,
                    Some("DELETE without WHERE clause deletes every row.".to_string()),
                )
            } else {
                (SafetyClassification::Write, None)
            }
        }
        Statement::Update { selection, .. } => {
            if selection.is_none() {
                (
                    SafetyClassification::Destructive,
                    Some("UPDATE without WHERE clause modifies every row.".to_string()),
                )
            } else {
                (SafetyClassification::Write, None)
            }
        }

        Statement::Insert(_)
        | Statement::Merge { .. }
        | Statement::CreateTable(_)
        | Statement::CreateIndex(_)
        | Statement::CreateView { .. }
        | Statement::CreateSchema { .. }
        | Statement::CreateDatabase { .. }
        | Statement::CreateFunction(_)
        | Statement::Copy { .. }
        | Statement::StartTransaction { .. }
        | Statement::Commit { .. }
        | Statement::Rollback { .. }
        | Statement::Savepoint { .. }
        | Statement::SetTransaction { .. }
        | Statement::SetVariable { .. }
        | Statement::SetNames { .. } => (SafetyClassification::Write, None),

        // Fail-closed: any unrecognized DDL/admin statement requires write permission.
        _ => (SafetyClassification::Write, None),
    }
}

fn classify_set_expr(expr: &SetExpr) -> (SafetyClassification, Option<String>) {
    match expr {
        SetExpr::Insert(stmt) | SetExpr::Update(stmt) => classify_statement(stmt),
        SetExpr::Query(q) => classify_set_expr(&q.body),
        SetExpr::SetOperation { left, right, .. } => {
            let (l_cls, l_reason) = classify_set_expr(left);
            let (r_cls, r_reason) = classify_set_expr(right);
            (
                max_classification(l_cls, r_cls),
                l_reason.or(r_reason),
            )
        }
        _ => (SafetyClassification::ReadOnly, None),
    }
}

/// Strips leading `EXPLAIN (...)` / `EXPLAIN ANALYZE` / `ANALYZE FORMAT=JSON` prefixes
/// and returns `(inner_statement, header_had_analyze)`.
pub fn strip_leading_explain(query: &str) -> (&str, bool) {
    let mut rest = strip_leading_sql_comments(query);
    let first_word_end = rest
        .find(|c: char| c.is_whitespace() || c == '(' || c == ';')
        .unwrap_or(rest.len());
    let first_word = rest[..first_word_end].to_ascii_uppercase();

    let mut has_analyze = false;
    if first_word == "EXPLAIN" {
        rest = rest[first_word_end..].trim_start();
    } else if first_word == "ANALYZE" {
        let after = rest[first_word_end..].trim_start();
        if after
            .get(..6)
            .is_some_and(|p| p.eq_ignore_ascii_case("FORMAT"))
        {
            has_analyze = true;
            rest = after;
        } else {
            return (query.trim(), false);
        }
    } else {
        return (query.trim(), false);
    }

    loop {
        rest = strip_leading_sql_comments(rest);
        if rest.starts_with('(') {
            let mut depth = 0usize;
            let mut close_idx = None;
            for (idx, ch) in rest.char_indices() {
                match ch {
                    '(' => depth += 1,
                    ')' => {
                        depth = depth.saturating_sub(1);
                        if depth == 0 {
                            close_idx = Some(idx);
                            break;
                        }
                    }
                    _ => {}
                }
            }
            if let Some(end) = close_idx {
                let inner_opts = &rest[1..end];
                if inner_opts
                    .split(|c: char| !c.is_ascii_alphanumeric() && c != '_')
                    .any(|tok| tok.eq_ignore_ascii_case("ANALYZE"))
                {
                    has_analyze = true;
                }
                rest = &rest[end + 1..];
                continue;
            }
            break;
        }

        let word_end = rest
            .find(|c: char| c.is_whitespace() || c == '=' || c == ';')
            .unwrap_or(rest.len());
        if word_end == 0 {
            break;
        }
        let word = &rest[..word_end];
        if word.eq_ignore_ascii_case("ANALYZE") {
            has_analyze = true;
            rest = &rest[word_end..];
            continue;
        }
        if word.eq_ignore_ascii_case("VERBOSE")
            || word.eq_ignore_ascii_case("EXTENDED")
            || word.eq_ignore_ascii_case("PARTITIONS")
        {
            rest = &rest[word_end..];
            continue;
        }
        if word.eq_ignore_ascii_case("FORMAT") {
            let after_fmt = rest[word_end..].trim_start();
            let after_eq = after_fmt.strip_prefix('=').unwrap_or(after_fmt).trim_start();
            let val_end = after_eq
                .find(|c: char| c.is_whitespace() || c == ';')
                .unwrap_or(after_eq.len());
            if val_end > 0 {
                rest = &after_eq[val_end..];
                continue;
            }
        }
        break;
    }

    (rest.trim(), has_analyze)
}

/// Fail-closed fallback when vendor-specific syntax cannot be parsed by sqlparser.
fn classify_sql_fallback(query: &str) -> (SafetyClassification, Vec<String>, Option<String>) {
    let stripped = strip_leading_sql_comments(query);
    let first_word = stripped
        .split(|c: char| c.is_whitespace() || c == '(' || c == ';')
        .find(|w| !w.is_empty())
        .unwrap_or("")
        .to_ascii_uppercase();

    match first_word.as_str() {
        "EXPLAIN" | "ANALYZE" => {
            let (inner, had_analyze) = strip_leading_explain(stripped);
            if first_word == "EXPLAIN" && !had_analyze {
                return (SafetyClassification::ReadOnly, Vec::new(), None);
            }
            if had_analyze && !inner.is_empty() && inner != stripped {
                return classify_sql(EngineKind::Postgres, inner);
            }
            (SafetyClassification::Write, vec![query.to_string()], None)
        }
        "SELECT" | "SHOW" | "DESCRIBE" | "DESC" | "VALUES" | "WITH" => {
            (SafetyClassification::ReadOnly, Vec::new(), None)
        }
        "DROP" | "TRUNCATE" | "ALTER" => (
            SafetyClassification::Destructive,
            vec![query.to_string()],
            Some(format!("Destructive {first_word} statement detected.")),
        ),
        "" => (SafetyClassification::ReadOnly, Vec::new(), None),
        _ => (SafetyClassification::Write, vec![query.to_string()], None),
    }
}

fn strip_leading_sql_comments(mut input: &str) -> &str {
    loop {
        input = input.trim_start();
        if let Some(rest) = input.strip_prefix("--") {
            if let Some(nl) = rest.find('\n') {
                input = &rest[nl + 1..];
                continue;
            }
            return "";
        }
        if let Some(rest) = input.strip_prefix("/*") {
            if let Some(end) = rest.find("*/") {
                input = &rest[end + 2..];
                continue;
            }
            return "";
        }
        return input;
    }
}
