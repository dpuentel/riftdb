use crate::error::{RiftError, RiftResult};
use crate::models::{ColumnMeta, ForeignKeyMeta, IndexMeta, SortDirection};

/// Quotes a MySQL/MariaDB identifier with backticks and escapes any embedded backticks.
pub fn quote_mysql_ident(ident: &str) -> String {
    format!("`{}`", ident.replace('`', "``"))
}

/// Parses a MySQL/MariaDB object identifier (`table:db.users`, `view:db.v`, `db.users`, or `users` with `default_db`).
pub fn parse_mysql_table_id(
    object_id: &str,
    default_db: Option<&str>,
) -> RiftResult<(String, String)> {
    let trimmed = object_id.trim();
    let stripped = trimmed
        .strip_prefix("table:")
        .or_else(|| trimmed.strip_prefix("view:"))
        .or_else(|| trimmed.strip_prefix("routine:"))
        .or_else(|| trimmed.strip_prefix("function:"))
        .or_else(|| trimmed.strip_prefix("procedure:"))
        .unwrap_or(trimmed);

    if stripped.is_empty() {
        return Err(RiftError::Validation(
            "MySQL/MariaDB object identifier cannot be empty.".to_string(),
        ));
    }

    if let Some((db, table)) = stripped.split_once('.') {
        let db_trimmed = db.trim();
        let table_trimmed = table.trim();
        if db_trimmed.is_empty() || table_trimmed.is_empty() {
            return Err(RiftError::Validation(format!(
                "Invalid qualified MySQL/MariaDB object identifier '{object_id}'."
            )));
        }
        Ok((db_trimmed.to_string(), table_trimmed.to_string()))
    } else {
        let db = default_db
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| {
                RiftError::Validation(
                    "Unqualified MySQL/MariaDB object requires a default database.".to_string(),
                )
            })?;
        Ok((db.to_string(), stripped.to_string()))
    }
}

/// Builds a server-side paginated `SELECT` query with strict backtick identifier quoting.
pub fn build_mysql_page_sql(
    db: &str,
    table: &str,
    sort_column: Option<&str>,
    sort_direction: Option<SortDirection>,
    page: u64,
    page_size: usize,
) -> String {
    let effective_size = page_size.clamp(1, 10_000);
    let fetch_limit = effective_size + 1;
    let offset = page.saturating_mul(effective_size as u64);

    let order_clause = match sort_column.map(str::trim).filter(|c| !c.is_empty()) {
        Some(col) => {
            let dir = match sort_direction.unwrap_or(SortDirection::Asc) {
                SortDirection::Asc => "ASC",
                SortDirection::Desc => "DESC",
            };
            format!(" ORDER BY {} {dir}", quote_mysql_ident(col))
        }
        None => String::new(),
    };

    format!(
        "SELECT * FROM {}.{}{order_clause} LIMIT {fetch_limit} OFFSET {offset}",
        quote_mysql_ident(db),
        quote_mysql_ident(table),
    )
}

/// Synthesizes fallback `CREATE TABLE` DDL when native `SHOW CREATE TABLE` is unavailable (e.g., views or restricted privileges).
pub fn build_mysql_ddl(
    db: &str,
    table: &str,
    columns: &[ColumnMeta],
    indexes: &[IndexMeta],
    foreign_keys: &[ForeignKeyMeta],
) -> String {
    let fq_table = format!("{}.{}", quote_mysql_ident(db), quote_mysql_ident(table));
    let mut parts: Vec<String> = Vec::new();

    for col in columns {
        let mut line = format!("  {} {}", quote_mysql_ident(&col.name), col.data_type);
        if !col.nullable {
            line.push_str(" NOT NULL");
        }
        if let Some(ref def) = col.default_value {
            if def.eq_ignore_ascii_case("AUTO_INCREMENT") {
                line.push_str(" AUTO_INCREMENT");
            } else {
                line.push_str(&format!(" DEFAULT {def}"));
            }
        }
        parts.push(line);
    }

    let pk_cols: Vec<String> = columns
        .iter()
        .filter(|c| c.is_primary_key)
        .map(|c| quote_mysql_ident(&c.name))
        .collect();
    if !pk_cols.is_empty() {
        parts.push(format!("  PRIMARY KEY ({})", pk_cols.join(", ")));
    }

    for idx in indexes.iter().filter(|i| !i.is_primary) {
        let prefix = if idx.unique { "UNIQUE KEY" } else { "KEY" };
        let cols = idx
            .columns
            .iter()
            .map(|c| quote_mysql_ident(c))
            .collect::<Vec<_>>()
            .join(", ");
        let using = idx
            .method
            .as_deref()
            .filter(|m| !m.is_empty() && !m.eq_ignore_ascii_case("btree"))
            .map(|m| format!(" USING {m}"))
            .unwrap_or_default();
        parts.push(format!(
            "  {prefix} {} ({cols}){using}",
            quote_mysql_ident(&idx.name)
        ));
    }

    for fk in foreign_keys {
        let cols = fk
            .columns
            .iter()
            .map(|c| quote_mysql_ident(c))
            .collect::<Vec<_>>()
            .join(", ");
        let ref_cols = fk
            .referenced_columns
            .iter()
            .map(|c| quote_mysql_ident(c))
            .collect::<Vec<_>>()
            .join(", ");
        let ref_table = match fk.referenced_table.split_once('.') {
            Some((rs, rt)) => format!("{}.{}", quote_mysql_ident(rs), quote_mysql_ident(rt)),
            None => quote_mysql_ident(&fk.referenced_table),
        };
        let mut line = format!(
            "  CONSTRAINT {} FOREIGN KEY ({cols}) REFERENCES {ref_table} ({ref_cols})",
            quote_mysql_ident(&fk.name)
        );
        if let Some(ref on_del) = fk.on_delete {
            line.push_str(&format!(" ON DELETE {on_del}"));
        }
        if let Some(ref on_upd) = fk.on_update {
            line.push_str(&format!(" ON UPDATE {on_upd}"));
        }
        parts.push(line);
    }

    format!("CREATE TABLE {fq_table} (\n{}\n);", parts.join(",\n"))
}
