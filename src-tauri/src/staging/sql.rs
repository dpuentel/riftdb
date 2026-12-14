use async_trait::async_trait;

use crate::drivers::mysql::ddl::quote_mysql_ident;
use crate::drivers::postgres::ddl::quote_pg_ident;
use crate::error::{RiftError, RiftResult};
use crate::models::{CellValue, EngineKind, KeyValuePair, StagingOperation};

#[derive(Debug, Clone, PartialEq)]
pub struct CompiledSqlStatement {
    pub sql: String,
    pub preview_sql: String,
    pub params: Vec<CellValue>,
    pub expect_single_row: bool,
}

#[async_trait]
pub trait SqlTxExecutor: Send {
    async fn begin(&mut self) -> RiftResult<()>;
    async fn execute(&mut self, stmt: &CompiledSqlStatement) -> RiftResult<u64>;
    async fn commit(&mut self) -> RiftResult<()>;
    async fn rollback(&mut self) -> RiftResult<()>;
}

pub fn quote_ident_for_engine(engine: EngineKind, ident: &str) -> RiftResult<String> {
    match engine {
        EngineKind::Postgres => Ok(quote_pg_ident(ident)),
        EngineKind::Mysql | EngineKind::Mariadb => Ok(quote_mysql_ident(ident)),
        other => Err(RiftError::Unsupported(format!(
            "SQL staging is not supported for {other:?}."
        ))),
    }
}

pub fn quote_table_for_engine(engine: EngineKind, table: &str) -> RiftResult<String> {
    let trimmed = table.trim();
    let stripped = trimmed
        .strip_prefix("table:")
        .or_else(|| trimmed.strip_prefix("view:"))
        .or_else(|| trimmed.strip_prefix("materialized_view:"))
        .unwrap_or(trimmed);

    if stripped.is_empty() {
        return Err(RiftError::Validation(
            "Target SQL table name cannot be empty.".to_string(),
        ));
    }

    if let Some((schema, name)) = stripped.split_once('.') {
        if schema.trim().is_empty() || name.trim().is_empty() {
            return Err(RiftError::Validation(format!(
                "Invalid qualified table name '{table}'."
            )));
        }
        Ok(format!(
            "{}.{}",
            quote_ident_for_engine(engine, schema.trim())?,
            quote_ident_for_engine(engine, name.trim())?
        ))
    } else {
        quote_ident_for_engine(engine, stripped)
    }
}

fn format_preview_literal(cell: &CellValue) -> RiftResult<String> {
    match cell {
        CellValue::Null => Ok("NULL".to_string()),
        CellValue::Bool(b) => Ok(if *b { "TRUE" } else { "FALSE" }.to_string()),
        CellValue::Int64(s) | CellValue::Decimal(s) => {
            if is_plain_numeric_literal(s) {
                Ok(s.clone())
            } else {
                Ok(quote_sql_string(s))
            }
        }
        CellValue::Float64(f) => {
            if f.is_finite() {
                Ok(f.to_string())
            } else {
                Ok(quote_sql_string(&f.to_string()))
            }
        }
        CellValue::String(s)
        | CellValue::Temporal(s)
        | CellValue::Uuid(s)
        | CellValue::Json(s)
        | CellValue::ObjectId(s) => Ok(quote_sql_string(s)),
        CellValue::Bytes { .. } | CellValue::Array(_) => Err(RiftError::Validation(
            "Inline SQL staging does not support Bytes or Array literals.".to_string(),
        )),
    }
}

fn is_plain_numeric_literal(raw: &str) -> bool {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return false;
    }
    let digits = trimmed.strip_prefix('-').unwrap_or(trimmed);
    let mut parts = digits.split('.');
    let int_part = parts.next().unwrap_or("");
    let frac_part = parts.next();
    if parts.next().is_some() || int_part.is_empty() || !int_part.bytes().all(|b| b.is_ascii_digit())
    {
        return false;
    }
    match frac_part {
        Some(f) => !f.is_empty() && f.bytes().all(|b| b.is_ascii_digit()),
        None => true,
    }
}

fn quote_sql_string(raw: &str) -> String {
    format!("'{}'", raw.replace('\'', "''"))
}

fn push_param_placeholder(
    engine: EngineKind,
    params: &mut Vec<CellValue>,
    cell: &CellValue,
) -> RiftResult<String> {
    match engine {
        EngineKind::Postgres => {
            let idx = params.len() + 1;
            params.push(cell.clone());
            let cast = match cell {
                CellValue::Decimal(_) => "::text::numeric",
                CellValue::Int64(s) if s.parse::<i64>().is_err() => "::text::numeric",
                CellValue::Uuid(_) => "::text::uuid",
                CellValue::Json(_) => "::text::jsonb",
                _ => "",
            };
            Ok(format!("${idx}{cast}"))
        }
        EngineKind::Mysql | EngineKind::Mariadb => {
            params.push(cell.clone());
            Ok("?".to_string())
        }
        other => Err(RiftError::Unsupported(format!(
            "SQL staging is not supported for {other:?}."
        ))),
    }
}

fn build_where_predicates(
    engine: EngineKind,
    primary_key: &[KeyValuePair],
    params: &mut Vec<CellValue>,
) -> RiftResult<(Vec<String>, Vec<String>)> {
    if primary_key.is_empty() {
        return Err(RiftError::Validation(
            "Primary key predicate is required for staged UPDATE/DELETE.".to_string(),
        ));
    }

    let mut exec_clauses = Vec::with_capacity(primary_key.len());
    let mut preview_clauses = Vec::with_capacity(primary_key.len());

    for kv in primary_key {
        let col_ident = quote_ident_for_engine(engine, &kv.column)?;
        if matches!(kv.value, CellValue::Null) {
            exec_clauses.push(format!("{col_ident} IS NULL"));
            preview_clauses.push(format!("{col_ident} IS NULL"));
        } else {
            let placeholder = push_param_placeholder(engine, params, &kv.value)?;
            let literal = format_preview_literal(&kv.value)?;
            exec_clauses.push(format!("{col_ident} = {placeholder}"));
            preview_clauses.push(format!("{col_ident} = {literal}"));
        }
    }

    Ok((exec_clauses, preview_clauses))
}

pub fn compile_sql_staging_op(
    engine: EngineKind,
    op: &StagingOperation,
) -> RiftResult<CompiledSqlStatement> {
    super::ensure_sql_engine(engine)?;

    match op {
        StagingOperation::SqlUpdate {
            table,
            primary_key,
            column,
            old_value: _,
            new_value,
        } => {
            let fq_table = quote_table_for_engine(engine, table)?;
            let col_ident = quote_ident_for_engine(engine, column)?;
            let mut params = Vec::new();

            let (exec_set_expr, preview_set_expr) = if matches!(new_value, CellValue::Null) {
                ("NULL".to_string(), "NULL".to_string())
            } else {
                (
                    push_param_placeholder(engine, &mut params, new_value)?,
                    format_preview_literal(new_value)?,
                )
            };

            let (exec_where, preview_where) =
                build_where_predicates(engine, primary_key, &mut params)?;

            Ok(CompiledSqlStatement {
                sql: format!(
                    "UPDATE {fq_table} SET {col_ident} = {exec_set_expr} WHERE {}",
                    exec_where.join(" AND ")
                ),
                preview_sql: format!(
                    "UPDATE {fq_table} SET {col_ident} = {preview_set_expr} WHERE {};",
                    preview_where.join(" AND ")
                ),
                params,
                expect_single_row: true,
            })
        }
        StagingOperation::SqlInsert { table, values } => {
            if values.is_empty() {
                return Err(RiftError::Validation(
                    "Staged INSERT requires at least one column value.".to_string(),
                ));
            }
            let fq_table = quote_table_for_engine(engine, table)?;
            let mut params = Vec::new();
            let mut col_idents = Vec::with_capacity(values.len());
            let mut exec_vals = Vec::with_capacity(values.len());
            let mut preview_vals = Vec::with_capacity(values.len());

            for kv in values {
                col_idents.push(quote_ident_for_engine(engine, &kv.column)?);
                if matches!(kv.value, CellValue::Null) {
                    exec_vals.push("NULL".to_string());
                    preview_vals.push("NULL".to_string());
                } else {
                    exec_vals.push(push_param_placeholder(engine, &mut params, &kv.value)?);
                    preview_vals.push(format_preview_literal(&kv.value)?);
                }
            }

            let cols_sql = col_idents.join(", ");
            Ok(CompiledSqlStatement {
                sql: format!(
                    "INSERT INTO {fq_table} ({cols_sql}) VALUES ({})",
                    exec_vals.join(", ")
                ),
                preview_sql: format!(
                    "INSERT INTO {fq_table} ({cols_sql}) VALUES ({});",
                    preview_vals.join(", ")
                ),
                params,
                expect_single_row: false,
            })
        }
        StagingOperation::SqlDelete { table, primary_key } => {
            let fq_table = quote_table_for_engine(engine, table)?;
            let mut params = Vec::new();
            let (exec_where, preview_where) =
                build_where_predicates(engine, primary_key, &mut params)?;

            Ok(CompiledSqlStatement {
                sql: format!(
                    "DELETE FROM {fq_table} WHERE {}",
                    exec_where.join(" AND ")
                ),
                preview_sql: format!(
                    "DELETE FROM {fq_table} WHERE {};",
                    preview_where.join(" AND ")
                ),
                params,
                expect_single_row: true,
            })
        }
        _ => Err(RiftError::Unsupported(
            "Non-SQL staging operations cannot be compiled by SQL staging compiler.".to_string(),
        )),
    }
}

pub fn compile_sql_batch(
    engine: EngineKind,
    ops: &[StagingOperation],
) -> RiftResult<Vec<CompiledSqlStatement>> {
    ops.iter()
        .map(|op| compile_sql_staging_op(engine, op))
        .collect()
}

pub fn preview_sql_batch(engine: EngineKind, ops: &[StagingOperation]) -> RiftResult<Vec<String>> {
    let compiled = compile_sql_batch(engine, ops)?;
    Ok(compiled.into_iter().map(|c| c.preview_sql).collect())
}

pub async fn execute_staged_batch<E: SqlTxExecutor>(
    executor: &mut E,
    engine: EngineKind,
    ops: &[StagingOperation],
) -> RiftResult<u64> {
    let compiled = compile_sql_batch(engine, ops)?;
    executor.begin().await?;

    let mut total_affected = 0u64;
    for (idx, stmt) in compiled.iter().enumerate() {
        match executor.execute(stmt).await {
            Ok(affected) => {
                if stmt.expect_single_row && affected != 1 {
                    let _ = executor.rollback().await;
                    return Err(RiftError::QueryExecution(format!(
                        "Staged statement #{} affected {affected} row(s), expected exactly 1. Transaction rolled back.",
                        idx + 1
                    )));
                }
                total_affected = total_affected.saturating_add(affected);
            }
            Err(err) => {
                let _ = executor.rollback().await;
                return Err(err);
            }
        }
    }

    executor.commit().await?;
    Ok(total_affected)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{ConnectionProfile, EnvironmentTag, SshConfig, TlsConfig};
    use crate::staging::enforce_staging_safety;
    use std::sync::{Arc, Mutex};

    #[test]
    fn preview_sql_preserves_dialect_quoting_nulls_and_lossless_numbers() {
        let ops = vec![
            StagingOperation::SqlUpdate {
                table: "table:public.ledger".to_string(),
                primary_key: vec![KeyValuePair {
                    column: "id".to_string(),
                    value: CellValue::from_i64(9_007_199_254_740_993),
                }],
                column: "amount".to_string(),
                old_value: CellValue::Decimal("10.00".to_string()),
                new_value: CellValue::Decimal("12345678901234567890.000000123456".to_string()),
            },
            StagingOperation::SqlUpdate {
                table: "public.ledger".to_string(),
                primary_key: vec![KeyValuePair {
                    column: "id".to_string(),
                    value: CellValue::from_i64(42),
                }],
                column: "note".to_string(),
                old_value: CellValue::String("O'Reilly".to_string()),
                new_value: CellValue::Null,
            },
            StagingOperation::SqlInsert {
                table: "public.ledger".to_string(),
                values: vec![
                    KeyValuePair {
                        column: "id".to_string(),
                        value: CellValue::from_i64(99),
                    },
                    KeyValuePair {
                        column: "active".to_string(),
                        value: CellValue::Bool(true),
                    },
                ],
            },
            StagingOperation::SqlDelete {
                table: "public.ledger".to_string(),
                primary_key: vec![KeyValuePair {
                    column: "id".to_string(),
                    value: CellValue::from_i64(7),
                }],
            },
        ];

        let pg_compiled = compile_sql_batch(EngineKind::Postgres, &ops).expect("pg compile");
        assert_eq!(
            pg_compiled[0].sql,
            "UPDATE \"public\".\"ledger\" SET \"amount\" = $1::text::numeric WHERE \"id\" = $2"
        );
        assert_eq!(
            pg_compiled[0].preview_sql,
            "UPDATE \"public\".\"ledger\" SET \"amount\" = 12345678901234567890.000000123456 WHERE \"id\" = 9007199254740993;"
        );
        assert_eq!(
            pg_compiled[1].preview_sql,
            "UPDATE \"public\".\"ledger\" SET \"note\" = NULL WHERE \"id\" = 42;"
        );
        assert_eq!(
            pg_compiled[2].preview_sql,
            "INSERT INTO \"public\".\"ledger\" (\"id\", \"active\") VALUES (99, TRUE);"
        );
        assert_eq!(
            pg_compiled[3].preview_sql,
            "DELETE FROM \"public\".\"ledger\" WHERE \"id\" = 7;"
        );

        let mysql_compiled = compile_sql_batch(EngineKind::Mysql, &ops).expect("mysql compile");
        assert_eq!(
            mysql_compiled[0].sql,
            "UPDATE `public`.`ledger` SET `amount` = ? WHERE `id` = ?"
        );
        assert_eq!(
            mysql_compiled[0].preview_sql,
            "UPDATE `public`.`ledger` SET `amount` = 12345678901234567890.000000123456 WHERE `id` = 9007199254740993;"
        );
    }

    struct MockTxExecutor {
        events: Arc<Mutex<Vec<String>>>,
        fail_on_exec_index: Option<usize>,
        affected_override: Option<u64>,
        exec_count: usize,
    }

    #[async_trait]
    impl SqlTxExecutor for MockTxExecutor {
        async fn begin(&mut self) -> RiftResult<()> {
            self.events.lock().unwrap().push("BEGIN".to_string());
            Ok(())
        }

        async fn execute(&mut self, stmt: &CompiledSqlStatement) -> RiftResult<u64> {
            let idx = self.exec_count;
            self.exec_count += 1;
            self.events
                .lock()
                .unwrap()
                .push(format!("EXEC:{idx}:{}", stmt.preview_sql));
            if self.fail_on_exec_index == Some(idx) {
                return Err(RiftError::QueryExecution("constraint violation".to_string()));
            }
            Ok(self.affected_override.unwrap_or(1))
        }

        async fn commit(&mut self) -> RiftResult<()> {
            self.events.lock().unwrap().push("COMMIT".to_string());
            Ok(())
        }

        async fn rollback(&mut self) -> RiftResult<()> {
            self.events.lock().unwrap().push("ROLLBACK".to_string());
            Ok(())
        }
    }

    fn three_ops() -> Vec<StagingOperation> {
        vec![
            StagingOperation::SqlUpdate {
                table: "public.users".to_string(),
                primary_key: vec![KeyValuePair {
                    column: "id".to_string(),
                    value: CellValue::from_i64(1),
                }],
                column: "name".to_string(),
                old_value: CellValue::String("Ada".to_string()),
                new_value: CellValue::String("Grace".to_string()),
            },
            StagingOperation::SqlUpdate {
                table: "public.users".to_string(),
                primary_key: vec![KeyValuePair {
                    column: "id".to_string(),
                    value: CellValue::from_i64(2),
                }],
                column: "name".to_string(),
                old_value: CellValue::String("Alan".to_string()),
                new_value: CellValue::String("Linus".to_string()),
            },
            StagingOperation::SqlDelete {
                table: "public.users".to_string(),
                primary_key: vec![KeyValuePair {
                    column: "id".to_string(),
                    value: CellValue::from_i64(3),
                }],
            },
        ]
    }

    #[tokio::test]
    async fn execute_staged_batch_commits_all_or_rolls_back_on_second_failure_or_row_mismatch() {
        let events_ok = Arc::new(Mutex::new(Vec::new()));
        let mut mock_ok = MockTxExecutor {
            events: Arc::clone(&events_ok),
            fail_on_exec_index: None,
            affected_override: None,
            exec_count: 0,
        };
        let total = execute_staged_batch(&mut mock_ok, EngineKind::Postgres, &three_ops())
            .await
            .expect("commit succeeds");
        assert_eq!(total, 3);
        {
            let log_ok = events_ok.lock().unwrap();
            assert_eq!(log_ok.first().map(String::as_str), Some("BEGIN"));
            assert_eq!(log_ok.last().map(String::as_str), Some("COMMIT"));
            assert!(!log_ok.contains(&"ROLLBACK".to_string()));
        }

        // Failure on 2nd of 3 statements triggers ROLLBACK and never reaches 3rd statement or COMMIT
        let events_fail = Arc::new(Mutex::new(Vec::new()));
        let mut mock_fail = MockTxExecutor {
            events: Arc::clone(&events_fail),
            fail_on_exec_index: Some(1),
            affected_override: None,
            exec_count: 0,
        };
        let err = execute_staged_batch(&mut mock_fail, EngineKind::Postgres, &three_ops())
            .await
            .unwrap_err();
        assert!(matches!(err, RiftError::QueryExecution(_)));
        {
            let log_fail = events_fail.lock().unwrap();
            assert_eq!(log_fail.len(), 4); // BEGIN, EXEC:0, EXEC:1, ROLLBACK
            assert_eq!(log_fail.last().map(String::as_str), Some("ROLLBACK"));
            assert!(!log_fail.contains(&"COMMIT".to_string()));
        }

        // Stale row mismatch (affected = 0) rolls back cleanly
        let events_stale = Arc::new(Mutex::new(Vec::new()));
        let mut mock_stale = MockTxExecutor {
            events: Arc::clone(&events_stale),
            fail_on_exec_index: None,
            affected_override: Some(0),
            exec_count: 0,
        };
        let stale_err = execute_staged_batch(&mut mock_stale, EngineKind::Postgres, &three_ops())
            .await
            .unwrap_err();
        assert!(stale_err.to_string().contains("rolled back"));
        assert_eq!(
            events_stale.lock().unwrap().last().map(String::as_str),
            Some("ROLLBACK")
        );
    }

    #[test]
    fn enforce_staging_safety_blocks_read_only_and_guards_prod_deletes() {
        let mut profile = ConnectionProfile {
            id: "c1".to_string(),
            workspace_id: "w1".to_string(),
            folder_id: None,
            name: "prod-pg".to_string(),
            engine: EngineKind::Postgres,
            environment: EnvironmentTag::Prod,
            host: "127.0.0.1".to_string(),
            port: 5432,
            database_name: Some("app".to_string()),
            username: Some("postgres".to_string()),
            tls: TlsConfig::default(),
            ssh: SshConfig::default(),
            read_only: true,
            secret_ref: None,
            options: serde_json::json!({}),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        };

        let delete_op = vec![StagingOperation::SqlDelete {
            table: "public.users".to_string(),
            primary_key: vec![KeyValuePair {
                column: "id".to_string(),
                value: CellValue::from_i64(5),
            }],
        }];

        let ro_err = enforce_staging_safety(&profile, &delete_op, None).unwrap_err();
        assert!(matches!(ro_err, RiftError::ReadOnlyViolation(_)));

        profile.read_only = false;
        let challenge = enforce_staging_safety(&profile, &delete_op, None).unwrap_err();
        let hash = match challenge {
            RiftError::DestructiveConfirmationRequired { statement_hash, .. } => statement_hash,
            other => panic!("unexpected: {other:?}"),
        };

        assert!(enforce_staging_safety(&profile, &delete_op, Some(&hash)).is_ok());
    }
}
