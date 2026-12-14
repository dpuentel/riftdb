use crate::error::{RiftError, RiftResult};
use crate::models::{ColumnMeta, ForeignKeyMeta, IndexMeta, SortDirection};

pub fn quote_pg_ident(ident: &str) -> String {
    format!("\"{}\"", ident.replace('"', "\"\""))
}

pub fn parse_pg_table_id(object_id: &str) -> RiftResult<(String, String)> {
    let trimmed = object_id.trim();
    let stripped = trimmed
        .strip_prefix("table:")
        .or_else(|| trimmed.strip_prefix("view:"))
        .or_else(|| trimmed.strip_prefix("materialized_view:"))
        .unwrap_or(trimmed);

    if stripped.is_empty() {
        return Err(RiftError::Validation(
            "PostgreSQL object identifier cannot be empty.".to_string(),
        ));
    }

    if let Some((schema, table)) = stripped.split_once('.') {
        if schema.trim().is_empty() || table.trim().is_empty() {
            return Err(RiftError::Validation(format!(
                "Invalid qualified PostgreSQL object identifier '{object_id}'."
            )));
        }
        Ok((schema.trim().to_string(), table.trim().to_string()))
    } else {
        Ok(("public".to_string(), stripped.to_string()))
    }
}

pub fn build_pg_page_sql(
    schema: &str,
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
            format!(" ORDER BY {} {dir}", quote_pg_ident(col))
        }
        None => String::new(),
    };

    format!(
        "SELECT * FROM {}.{}{order_clause} LIMIT {fetch_limit} OFFSET {offset}",
        quote_pg_ident(schema),
        quote_pg_ident(table),
    )
}

pub fn build_postgres_ddl(
    schema: &str,
    table: &str,
    columns: &[ColumnMeta],
    indexes: &[IndexMeta],
    foreign_keys: &[ForeignKeyMeta],
) -> String {
    let fq_table = format!("{}.{}", quote_pg_ident(schema), quote_pg_ident(table));
    let mut parts: Vec<String> = Vec::new();

    for col in columns {
        let mut line = format!("  {} {}", quote_pg_ident(&col.name), col.data_type);
        if let Some(ref def) = col.default_value {
            line.push_str(&format!(" DEFAULT {def}"));
        }
        if !col.nullable {
            line.push_str(" NOT NULL");
        }
        parts.push(line);
    }

    let pk_cols: Vec<String> = columns
        .iter()
        .filter(|c| c.is_primary_key)
        .map(|c| quote_pg_ident(&c.name))
        .collect();
    if !pk_cols.is_empty() {
        parts.push(format!("  PRIMARY KEY ({})", pk_cols.join(", ")));
    }

    for fk in foreign_keys {
        let cols = fk
            .columns
            .iter()
            .map(|c| quote_pg_ident(c))
            .collect::<Vec<_>>()
            .join(", ");
        let ref_cols = fk
            .referenced_columns
            .iter()
            .map(|c| quote_pg_ident(c))
            .collect::<Vec<_>>()
            .join(", ");
        let ref_table = match fk.referenced_table.split_once('.') {
            Some((rs, rt)) => format!("{}.{}", quote_pg_ident(rs), quote_pg_ident(rt)),
            None => quote_pg_ident(&fk.referenced_table),
        };
        let mut line = format!(
            "  CONSTRAINT {} FOREIGN KEY ({cols}) REFERENCES {ref_table} ({ref_cols})",
            quote_pg_ident(&fk.name)
        );
        if let Some(ref on_del) = fk.on_delete {
            line.push_str(&format!(" ON DELETE {on_del}"));
        }
        if let Some(ref on_upd) = fk.on_update {
            line.push_str(&format!(" ON UPDATE {on_upd}"));
        }
        parts.push(line);
    }

    let mut ddl = format!("CREATE TABLE {fq_table} (\n{}\n);", parts.join(",\n"));

    for idx in indexes.iter().filter(|i| !i.is_primary) {
        let unique = if idx.unique { "UNIQUE " } else { "" };
        let method = idx
            .method
            .as_deref()
            .filter(|m| !m.is_empty() && *m != "btree")
            .map(|m| format!(" USING {m}"))
            .unwrap_or_default();
        let cols = idx
            .columns
            .iter()
            .map(|c| quote_pg_ident(c))
            .collect::<Vec<_>>()
            .join(", ");
        ddl.push_str(&format!(
            "\nCREATE {unique}INDEX {} ON {fq_table}{method} ({cols});",
            quote_pg_ident(&idx.name)
        ));
    }

    ddl
}
