pub mod diff;

use std::collections::{BTreeMap, BTreeSet};

use serde::{Deserialize, Serialize};

use crate::models::{EngineKind, TableStructure};

pub use diff::*;

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ErCardinality {
    OneToOne,
    OneToMany,
    ManyToOne,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ErRelationship {
    pub id: String,
    pub constraint_name: String,
    pub from_table: String,
    pub from_columns: Vec<String>,
    pub to_table: String,
    pub to_columns: Vec<String>,
    pub cardinality: ErCardinality,
    pub on_delete: Option<String>,
    pub on_update: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SchemaGraph {
    pub engine: EngineKind,
    pub schema_name: String,
    pub tables: Vec<TableStructure>,
    pub relationships: Vec<ErRelationship>,
}

/// Normalizes a foreign-key referenced table name by stripping a matching schema prefix.
pub(crate) fn strip_matching_schema(table_ref: &str, schema_name: &str) -> String {
    let trimmed = table_ref.trim();
    if let Some((schema, table)) = trimmed.split_once('.') {
        if schema.trim().eq_ignore_ascii_case(schema_name.trim()) {
            return table.trim().to_string();
        }
    }
    trimmed.to_string()
}

fn normalized_col_set(cols: &[String]) -> BTreeSet<String> {
    cols.iter()
        .map(|c| c.trim().to_ascii_lowercase())
        .filter(|c| !c.is_empty())
        .collect()
}

/// Builds ER relationship edges and cardinality (`one_to_one` vs `many_to_one`) from introspected tables.
pub fn build_er_relationships(schema_name: &str, tables: &[TableStructure]) -> Vec<ErRelationship> {
    let mut relationships = Vec::new();
    let mut table_lookup: BTreeMap<String, &TableStructure> = BTreeMap::new();
    for table in tables {
        table_lookup.insert(table.name.to_ascii_lowercase(), table);
    }

    for table in tables {
        let pk_cols: BTreeSet<String> = table
            .columns
            .iter()
            .filter(|c| c.is_primary_key)
            .map(|c| c.name.trim().to_ascii_lowercase())
            .collect();

        let unique_sets: Vec<BTreeSet<String>> = table
            .indexes
            .iter()
            .filter(|idx| idx.unique)
            .map(|idx| normalized_col_set(&idx.columns))
            .filter(|s| !s.is_empty())
            .collect();

        for fk in &table.foreign_keys {
            let fk_cols = normalized_col_set(&fk.columns);
            let is_unique_child = !fk_cols.is_empty()
                && ((!pk_cols.is_empty() && fk_cols == pk_cols)
                    || unique_sets.contains(&fk_cols));

            let to_table = strip_matching_schema(&fk.referenced_table, schema_name);
            let cardinality = if is_unique_child {
                ErCardinality::OneToOne
            } else {
                ErCardinality::ManyToOne
            };

            relationships.push(ErRelationship {
                id: format!("{}::{}::{}", table.name, fk.name, to_table),
                constraint_name: fk.name.clone(),
                from_table: table.name.clone(),
                from_columns: fk.columns.clone(),
                to_table,
                to_columns: fk.referenced_columns.clone(),
                cardinality,
                on_delete: fk.on_delete.clone(),
                on_update: fk.on_update.clone(),
            });
        }
    }

    relationships.sort_by(|a, b| {
        a.from_table
            .to_ascii_lowercase()
            .cmp(&b.from_table.to_ascii_lowercase())
            .then_with(|| a.constraint_name.cmp(&b.constraint_name))
    });
    relationships
}
