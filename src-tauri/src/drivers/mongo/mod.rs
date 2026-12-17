pub mod parser;
pub mod types;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use async_trait::async_trait;
use mongodb::bson::{doc, Bson, Document};
use mongodb::options::{
    ClientOptions, CollectionOptions, Credential, ServerAddress, Tls, TlsOptions,
    UpdateModifications,
};
use mongodb::results::CollectionType;
use mongodb::Client;
use secrecy::ExposeSecret;

use crate::drivers::{DriverFactory, EngineDriver, ExecutionContext};
use crate::error::{sanitize_error_text, RiftError, RiftResult};
use crate::models::{
    CellValue, ColumnMeta, ConnectionProfile, EngineKind, ExplainPlanResponse, ExplainRequest,
    IndexMeta, QueryExecutionRequest, QueryExecutionResponse, QueryResult, SchemaNode,
    SchemaNodeKind, ServerInfo, SortDirection, StagingOperation, TablePageRequest, TableStructure,
    TlsMode,
};
use crate::net::ssh::{open_ssh_tunnel, SshTunnelGuard};
use crate::secrets::{sanitize_with_bundle, SecretBundle};

use parser::{parse_mql, parse_relaxed_document, ParsedMqlCommand, UpdateSpec};
use types::{
    bson_to_cell_value, cell_value_to_bson, documents_to_query_result, parse_mongo_object_id,
    sample_schema_fields,
};

const SCHEMA_SAMPLE_LIMIT: i64 = 50;

pub struct MongoDriver {
    client: Client,
    profile: ConnectionProfile,
    secrets: Option<SecretBundle>,
    _ssh_tunnel: Option<SshTunnelGuard>,
}

impl MongoDriver {
    pub fn factory() -> DriverFactory {
        Arc::new(|profile, secrets| {
            Box::pin(async move {
                let driver = Self::connect(profile, secrets).await?;
                Ok(Arc::new(driver) as Arc<dyn EngineDriver>)
            })
        })
    }

    pub async fn connect(
        profile: ConnectionProfile,
        secrets: Option<SecretBundle>,
    ) -> RiftResult<Self> {
        let (target_host, target_port, ssh_tunnel) = if profile.ssh.enabled {
            let guard = open_ssh_tunnel(
                &profile.ssh,
                &profile.host,
                profile.port,
                secrets.as_ref(),
                true,
            )
            .await?;
            let local_port = guard.local_port();
            ("127.0.0.1".to_string(), local_port, Some(guard))
        } else {
            (profile.host.clone(), profile.port, None)
        };

        let client_options =
            build_client_options(&profile, secrets.as_ref(), &target_host, target_port)?;
        let client = Client::with_options(client_options)
            .map_err(|e| RiftError::ConnectionFailed(sanitize_mongo_err(&e.to_string(), secrets.as_ref())))?;

        Ok(Self {
            client,
            profile,
            secrets,
            _ssh_tunnel: ssh_tunnel,
        })
    }

    fn sanitize(&self, raw: &str) -> String {
        sanitize_mongo_err(raw, self.secrets.as_ref())
    }

    fn default_database_name<'a>(&'a self, override_db: Option<&'a str>) -> &'a str {
        override_db
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .or_else(|| {
                self.profile
                    .database_name
                    .as_deref()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
            })
            .unwrap_or("test")
    }

    fn register_kill_op(
        &self,
        ctx: &ExecutionContext,
        comment: String,
    ) -> crate::drivers::QueryCancellationGuard {
        let client = self.client.clone();
        let secrets = self.secrets.clone();
        ctx.cancellation.register(
            ctx.query_id.clone(),
            Box::new(move || {
                Box::pin(async move {
                    let admin = client.database("admin");
                    let current = admin
                        .run_command(doc! {
                            "currentOp": 1,
                            "command.comment": &comment,
                        })
                        .await
                        .map_err(|e| {
                            RiftError::QueryExecution(sanitize_mongo_err(
                                &e.to_string(),
                                secrets.as_ref(),
                            ))
                        })?;

                    if let Ok(inprog) = current.get_array("inprog") {
                        for entry in inprog {
                            if let Some(op_doc) = entry.as_document() {
                                if let Some(opid) = op_doc.get("opid") {
                                    let _ = admin
                                        .run_command(doc! {
                                            "killOp": 1,
                                            "op": opid.clone(),
                                        })
                                        .await;
                                }
                            }
                        }
                    }
                    Ok(())
                })
            }),
        )
    }
}

pub fn build_client_options(
    profile: &ConnectionProfile,
    secrets: Option<&SecretBundle>,
    host: &str,
    port: u16,
) -> RiftResult<ClientOptions> {
    let trimmed_host = host.trim();
    if trimmed_host.is_empty() {
        return Err(RiftError::Validation(
            "MongoDB host cannot be empty.".to_string(),
        ));
    }

    let credential = profile
        .username
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(|user| {
            let password = secrets
                .and_then(|s| s.db_password.as_ref())
                .map(|p| p.expose_secret().to_string());
            let auth_source = profile
                .options
                .get("auth_source")
                .and_then(|v| v.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .unwrap_or("admin")
                .to_string();

            Credential::builder()
                .username(Some(user.to_string()))
                .password(password)
                .source(Some(auth_source))
                .build()
        });

    let tls = match profile.tls.mode {
        TlsMode::Disable => Tls::Disabled,
        TlsMode::Prefer | TlsMode::Require => Tls::Enabled(
            TlsOptions::builder()
                .allow_invalid_certificates(Some(true))
                .ca_file_path(non_empty_path(profile.tls.ca_cert_path.as_deref()))
                .cert_key_file_path(non_empty_path(profile.tls.client_cert_path.as_deref()))
                .build(),
        ),
        TlsMode::VerifyCa | TlsMode::VerifyFull => Tls::Enabled(
            TlsOptions::builder()
                .ca_file_path(non_empty_path(profile.tls.ca_cert_path.as_deref()))
                .cert_key_file_path(non_empty_path(profile.tls.client_cert_path.as_deref()))
                .build(),
        ),
    };

    let direct_connection = profile
        .options
        .get("direct_connection")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);

    let mut options = ClientOptions::builder()
        .hosts(vec![ServerAddress::Tcp {
            host: trimmed_host.to_string(),
            port: Some(port),
        }])
        .app_name(Some("RiftDB".to_string()))
        .direct_connection(Some(direct_connection))
        .connect_timeout(Some(Duration::from_secs(10)))
        .server_selection_timeout(Some(Duration::from_secs(10)))
        .credential(credential)
        .tls(Some(tls))
        .build();

    options.default_database = profile
        .database_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    Ok(options)
}

fn non_empty_path(raw: Option<&str>) -> Option<PathBuf> {
    raw.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

fn sanitize_mongo_err(raw: &str, secrets: Option<&SecretBundle>) -> String {
    match secrets {
        Some(bundle) => sanitize_with_bundle(raw, bundle),
        None => sanitize_error_text(raw, &[]),
    }
}

async fn collect_cursor_docs(
    mut cursor: mongodb::Cursor<Document>,
    limit: usize,
) -> Result<(Vec<Document>, bool), mongodb::error::Error> {
    let mut docs = Vec::new();
    let mut truncated = false;

    while cursor.advance().await? {
        if docs.len() >= limit {
            truncated = true;
            break;
        }
        docs.push(cursor.deserialize_current()?);
    }

    Ok((docs, truncated))
}

#[async_trait]
impl EngineDriver for MongoDriver {
    fn engine(&self) -> EngineKind {
        EngineKind::Mongo
    }

    async fn test_connection(&self) -> RiftResult<ServerInfo> {
        let started = Instant::now();
        let admin = self.client.database("admin");
        let version = match admin.run_command(doc! { "buildInfo": 1 }).await {
            Ok(info) => info
                .get_str("version")
                .map(|v| format!("MongoDB {v}"))
                .unwrap_or_else(|_| "MongoDB".to_string()),
            Err(_) => {
                admin
                    .run_command(doc! { "ping": 1 })
                    .await
                    .map_err(|e| RiftError::ConnectionFailed(self.sanitize(&e.to_string())))?;
                "MongoDB".to_string()
            }
        };

        Ok(ServerInfo {
            engine: EngineKind::Mongo,
            server_version: version,
            latency_ms: started.elapsed().as_millis() as u64,
            tls_active: self.profile.tls.mode != TlsMode::Disable,
            ssh_tunnel_active: self.profile.ssh.enabled,
        })
    }

    async fn list_databases(&self) -> RiftResult<Vec<SchemaNode>> {
        let mut names = self
            .client
            .list_database_names()
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let default_db = self.profile.database_name.as_deref().map(str::trim);
        names.sort_by(|a, b| {
            let a_def = default_db == Some(a.as_str());
            let b_def = default_db == Some(b.as_str());
            b_def.cmp(&a_def).then_with(|| a.cmp(b))
        });

        Ok(names
            .into_iter()
            .map(|name| SchemaNode {
                id: format!("db:{name}"),
                name,
                kind: SchemaNodeKind::Database,
                detail: None,
                has_children: true,
                metadata: None,
            })
            .collect())
    }

    async fn list_schema_nodes(&self, parent_id: Option<&str>) -> RiftResult<Vec<SchemaNode>> {
        match parent_id {
            None => self.list_databases().await,
            Some(pid) if pid.starts_with("db:") => {
                let db_name = pid.trim_start_matches("db:").trim();
                let db = self.client.database(db_name);
                let mut cursor = db
                    .list_collections()
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

                let mut nodes = Vec::new();
                while cursor
                    .advance()
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?
                {
                    let spec = cursor
                        .deserialize_current()
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    let is_view = matches!(spec.collection_type, CollectionType::View);
                    let kind = if is_view {
                        SchemaNodeKind::View
                    } else {
                        SchemaNodeKind::Collection
                    };
                    let prefix = if is_view { "view" } else { "col" };
                    nodes.push(SchemaNode {
                        id: format!("{prefix}:{db_name}.{}", spec.name),
                        name: spec.name,
                        kind,
                        detail: if is_view {
                            Some("view".to_string())
                        } else {
                            None
                        },
                        has_children: true,
                        metadata: None,
                    });
                }

                nodes.sort_by(|a, b| a.name.cmp(&b.name));
                Ok(nodes)
            }
            Some(pid) => {
                let (db_name, coll_name) =
                    parse_mongo_object_id(pid, self.profile.database_name.as_deref())?;
                let coll = self
                    .client
                    .database(&db_name)
                    .collection::<Document>(&coll_name);

                let cursor = coll
                    .find(doc! {})
                    .limit(SCHEMA_SAMPLE_LIMIT)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let (docs, _) = collect_cursor_docs(cursor, SCHEMA_SAMPLE_LIMIT as usize)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

                let sampled = sample_schema_fields(&docs);
                Ok(sampled
                    .into_iter()
                    .map(|col| {
                        let detail = if col.is_primary_key {
                            format!("{} · PK", col.data_type)
                        } else {
                            col.data_type
                        };
                        SchemaNode {
                            id: format!("field:{db_name}.{coll_name}.{}", col.name),
                            name: col.name,
                            kind: SchemaNodeKind::Column,
                            detail: Some(detail),
                            has_children: false,
                            metadata: None,
                        }
                    })
                    .collect())
            }
        }
    }

    async fn describe_object(&self, object_id: &str) -> RiftResult<TableStructure> {
        let (db_name, coll_name) =
            parse_mongo_object_id(object_id, self.profile.database_name.as_deref())?;
        let coll = self
            .client
            .database(&db_name)
            .collection::<Document>(&coll_name);

        let est_count = coll.estimated_document_count().await.ok();

        let cursor = coll
            .find(doc! {})
            .limit(SCHEMA_SAMPLE_LIMIT)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let (docs, _) = collect_cursor_docs(cursor, SCHEMA_SAMPLE_LIMIT as usize)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let columns = sample_schema_fields(&docs);

        let mut idx_cursor = coll
            .list_indexes()
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let mut indexes = Vec::new();
        while idx_cursor
            .advance()
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?
        {
            let idx = idx_cursor
                .deserialize_current()
                .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
            let opts = idx.options.as_ref();
            let name = opts
                .and_then(|o| o.name.clone())
                .unwrap_or_else(|| "unnamed_index".to_string());
            let unique = opts.and_then(|o| o.unique).unwrap_or(false);
            let cols: Vec<String> = idx.keys.keys().cloned().collect();
            indexes.push(IndexMeta {
                is_primary: name == "_id_",
                name,
                columns: cols,
                unique,
                method: Some("btree".to_string()),
            });
        }

        let ddl = format!(
            "// MongoDB Collection: {db_name}.{coll_name}\n// Sampled {} documents ({} field paths, {} indexes)",
            docs.len(),
            columns.len(),
            indexes.len()
        );

        Ok(TableStructure {
            object_id: format!("col:{db_name}.{coll_name}"),
            name: coll_name,
            schema: Some(db_name),
            columns,
            indexes,
            foreign_keys: Vec::new(),
            ddl: Some(ddl),
            row_count_estimate: est_count,
        })
    }

    async fn execute_query(
        &self,
        ctx: ExecutionContext,
        request: &QueryExecutionRequest,
    ) -> RiftResult<QueryExecutionResponse> {
        let cmd = parse_mql(&request.query)?;
        let db_name = self.default_database_name(request.database.as_deref());
        let db = self.client.database(db_name);
        let max_rows = ctx.max_rows.clamp(1, 100_000);
        let comment = format!("riftdb:{}", ctx.query_id);
        let _cancel_guard = self.register_kill_op(&ctx, comment.clone());
        let started = Instant::now();

        let result = match cmd {
            ParsedMqlCommand::Find {
                collection,
                filter,
                projection,
                sort,
                limit,
                skip,
                count_only,
            } => {
                let coll = db.collection::<Document>(&collection);
                if count_only {
                    let count = coll
                        .count_documents(filter)
                        .comment(Bson::String(comment))
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    single_metric_result("count", CellValue::from_u64(count), started)
                } else {
                    let effective_limit = limit
                        .filter(|l| *l > 0)
                        .map(|l| (l as usize).min(max_rows))
                        .unwrap_or(max_rows);
                    let mut action = coll
                        .find(filter)
                        .limit((effective_limit + 1) as i64)
                        .comment(Bson::String(comment));
                    if let Some(proj) = projection {
                        action = action.projection(proj);
                    }
                    if let Some(s) = sort {
                        action = action.sort(s);
                    }
                    if let Some(sk) = skip {
                        action = action.skip(sk);
                    }
                    let cursor = action
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    let (docs, truncated) = collect_cursor_docs(cursor, effective_limit)
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    documents_to_query_result(&docs, started.elapsed().as_millis() as u64, truncated)
                }
            }

            ParsedMqlCommand::FindOne {
                collection,
                filter,
                projection,
            } => {
                let coll = db.collection::<Document>(&collection);
                let mut action = coll.find(filter).limit(1).comment(Bson::String(comment));
                if let Some(proj) = projection {
                    action = action.projection(proj);
                }
                let cursor = action
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let (docs, _) = collect_cursor_docs(cursor, 1)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                documents_to_query_result(&docs, started.elapsed().as_millis() as u64, false)
            }

            ParsedMqlCommand::Aggregate {
                collection,
                pipeline,
            } => {
                let coll = db.collection::<Document>(&collection);
                let cursor = coll
                    .aggregate(pipeline)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let (docs, truncated) = collect_cursor_docs(cursor, max_rows)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                documents_to_query_result(&docs, started.elapsed().as_millis() as u64, truncated)
            }

            ParsedMqlCommand::CountDocuments { collection, filter } => {
                let coll = db.collection::<Document>(&collection);
                let count = coll
                    .count_documents(filter)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                single_metric_result("count", CellValue::from_u64(count), started)
            }

            ParsedMqlCommand::EstimatedDocumentCount { collection } => {
                let coll = db.collection::<Document>(&collection);
                let count = coll
                    .estimated_document_count()
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                single_metric_result("estimated_count", CellValue::from_u64(count), started)
            }

            ParsedMqlCommand::Distinct {
                collection,
                field,
                filter,
            } => {
                let coll = db.collection::<Document>(&collection);
                let vals = coll
                    .distinct(&field, filter)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let rows: Vec<Vec<CellValue>> =
                    vals.iter().map(|v| vec![bson_to_cell_value(v)]).collect();
                QueryResult {
                    statement_index: 0,
                    columns: vec![simple_col(&field, "mixed")],
                    rows,
                    affected_rows: None,
                    duration_ms: started.elapsed().as_millis() as u64,
                    truncated: false,
                    notices: Vec::new(),
                }
            }

            ParsedMqlCommand::InsertOne {
                collection,
                document,
            } => {
                let coll = db.collection::<Document>(&collection);
                let res = coll
                    .insert_one(document)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                QueryResult {
                    statement_index: 0,
                    columns: vec![simple_col("inserted_id", "mixed")],
                    rows: vec![vec![bson_to_cell_value(&res.inserted_id)]],
                    affected_rows: Some(1),
                    duration_ms: started.elapsed().as_millis() as u64,
                    truncated: false,
                    notices: Vec::new(),
                }
            }

            ParsedMqlCommand::InsertMany {
                collection,
                documents,
            } => {
                let coll = db.collection::<Document>(&collection);
                let res = coll
                    .insert_many(documents)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let count = res.inserted_ids.len() as u64;
                let rows = res
                    .inserted_ids
                    .into_values()
                    .map(|id| vec![bson_to_cell_value(&id)])
                    .collect();
                QueryResult {
                    statement_index: 0,
                    columns: vec![simple_col("inserted_id", "mixed")],
                    rows,
                    affected_rows: Some(count),
                    duration_ms: started.elapsed().as_millis() as u64,
                    truncated: false,
                    notices: Vec::new(),
                }
            }

            ParsedMqlCommand::UpdateOne {
                collection,
                filter,
                update,
                upsert,
            } => {
                let coll = db.collection::<Document>(&collection);
                let mods = match update {
                    UpdateSpec::Document(d) => UpdateModifications::Document(d),
                    UpdateSpec::Pipeline(p) => UpdateModifications::Pipeline(p),
                };
                let res = coll
                    .update_one(filter, mods)
                    .upsert(upsert)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                update_summary_result(
                    res.matched_count,
                    res.modified_count,
                    res.upserted_id.as_ref(),
                    started,
                )
            }

            ParsedMqlCommand::UpdateMany {
                collection,
                filter,
                update,
                upsert,
            } => {
                let coll = db.collection::<Document>(&collection);
                let mods = match update {
                    UpdateSpec::Document(d) => UpdateModifications::Document(d),
                    UpdateSpec::Pipeline(p) => UpdateModifications::Pipeline(p),
                };
                let res = coll
                    .update_many(filter, mods)
                    .upsert(upsert)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                update_summary_result(
                    res.matched_count,
                    res.modified_count,
                    res.upserted_id.as_ref(),
                    started,
                )
            }

            ParsedMqlCommand::ReplaceOne {
                collection,
                filter,
                replacement,
                upsert,
            } => {
                let coll = db.collection::<Document>(&collection);
                let res = coll
                    .replace_one(filter, replacement)
                    .upsert(upsert)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                update_summary_result(
                    res.matched_count,
                    res.modified_count,
                    res.upserted_id.as_ref(),
                    started,
                )
            }

            ParsedMqlCommand::DeleteOne { collection, filter } => {
                let coll = db.collection::<Document>(&collection);
                let res = coll
                    .delete_one(filter)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                delete_summary_result(res.deleted_count, started)
            }

            ParsedMqlCommand::DeleteMany { collection, filter } => {
                let coll = db.collection::<Document>(&collection);
                let res = coll
                    .delete_many(filter)
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                delete_summary_result(res.deleted_count, started)
            }

            ParsedMqlCommand::GetIndexes { collection } => {
                let coll = db.collection::<Document>(&collection);
                let mut cursor = coll
                    .list_indexes()
                    .comment(Bson::String(comment))
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let mut docs = Vec::new();
                while cursor
                    .advance()
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?
                {
                    let idx = cursor
                        .deserialize_current()
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    let name = idx
                        .options
                        .as_ref()
                        .and_then(|o| o.name.clone())
                        .unwrap_or_default();
                    let unique = idx.options.as_ref().and_then(|o| o.unique).unwrap_or(false);
                    docs.push(doc! {
                        "name": name,
                        "key": idx.keys,
                        "unique": unique,
                    });
                }
                documents_to_query_result(&docs, started.elapsed().as_millis() as u64, false)
            }

            ParsedMqlCommand::DropCollection { collection } => {
                let coll = db.collection::<Document>(&collection);
                coll.drop()
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                QueryResult {
                    statement_index: 0,
                    columns: vec![simple_col("dropped_collection", "string")],
                    rows: vec![vec![CellValue::String(collection)]],
                    affected_rows: Some(1),
                    duration_ms: started.elapsed().as_millis() as u64,
                    truncated: false,
                    notices: Vec::new(),
                }
            }

            ParsedMqlCommand::DropDatabase => {
                db.drop()
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                QueryResult {
                    statement_index: 0,
                    columns: vec![simple_col("dropped_database", "string")],
                    rows: vec![vec![CellValue::String(db_name.to_string())]],
                    affected_rows: Some(1),
                    duration_ms: started.elapsed().as_millis() as u64,
                    truncated: false,
                    notices: Vec::new(),
                }
            }

            ParsedMqlCommand::GetCollectionNames => {
                let names = db
                    .list_collection_names()
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                let rows = names.into_iter().map(|n| vec![CellValue::String(n)]).collect();
                QueryResult {
                    statement_index: 0,
                    columns: vec![simple_col("collection", "string")],
                    rows,
                    affected_rows: None,
                    duration_ms: started.elapsed().as_millis() as u64,
                    truncated: false,
                    notices: Vec::new(),
                }
            }

            ParsedMqlCommand::DbStats => {
                let reply = db
                    .run_command(doc! { "dbStats": 1 })
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                documents_to_query_result(&[reply], started.elapsed().as_millis() as u64, false)
            }

            ParsedMqlCommand::RunCommand { command, admin } => {
                let target_db = if admin {
                    self.client.database("admin")
                } else {
                    db
                };
                let reply = target_db
                    .run_command(command)
                    .await
                    .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                documents_to_query_result(&[reply], started.elapsed().as_millis() as u64, false)
            }
        };

        Ok(QueryExecutionResponse {
            query_id: ctx.query_id,
            results: vec![result],
            safety: None,
        })
    }

    async fn explain_query(
        &self,
        ctx: ExecutionContext,
        request: &ExplainRequest,
    ) -> RiftResult<ExplainPlanResponse> {
        let parsed = parse_mql(&request.query)?;
        let db_name = self.default_database_name(request.database.as_deref());
        let db = self.client.database(db_name);
        let comment = format!("riftdb-explain:{}", ctx.query_id);
        let _cancel_guard = self.register_kill_op(&ctx, comment.clone());

        let inner_cmd: Document = match parsed {
            ParsedMqlCommand::Find {
                collection,
                filter,
                projection,
                sort,
                limit,
                skip,
                count_only,
            } => {
                if count_only {
                    doc! { "count": collection, "query": filter }
                } else {
                    let mut cmd = doc! { "find": collection, "filter": filter };
                    if let Some(proj) = projection {
                        cmd.insert("projection", proj);
                    }
                    if let Some(s) = sort {
                        cmd.insert("sort", s);
                    }
                    if let Some(lim) = limit {
                        cmd.insert("limit", lim);
                    }
                    if let Some(sk) = skip {
                        cmd.insert("skip", sk as i64);
                    }
                    cmd
                }
            }
            ParsedMqlCommand::FindOne {
                collection,
                filter,
                projection,
            } => {
                let mut cmd = doc! { "find": collection, "filter": filter, "limit": 1_i64 };
                if let Some(proj) = projection {
                    cmd.insert("projection", proj);
                }
                cmd
            }
            ParsedMqlCommand::Aggregate {
                collection,
                pipeline,
            } => {
                doc! {
                    "aggregate": collection,
                    "pipeline": pipeline,
                    "cursor": {}
                }
            }
            ParsedMqlCommand::CountDocuments { collection, filter } => {
                doc! { "count": collection, "query": filter }
            }
            ParsedMqlCommand::Distinct {
                collection,
                field,
                filter,
            } => {
                doc! { "distinct": collection, "key": field, "query": filter }
            }
            ParsedMqlCommand::UpdateOne {
                collection,
                filter,
                update,
                upsert,
            } => {
                let u_bson = match update {
                    UpdateSpec::Document(d) => Bson::Document(d),
                    UpdateSpec::Pipeline(p) => {
                        Bson::Array(p.into_iter().map(Bson::Document).collect())
                    }
                };
                doc! {
                    "update": collection,
                    "updates": [{
                        "q": filter,
                        "u": u_bson,
                        "multi": false,
                        "upsert": upsert,
                    }]
                }
            }
            ParsedMqlCommand::UpdateMany {
                collection,
                filter,
                update,
                upsert,
            } => {
                let u_bson = match update {
                    UpdateSpec::Document(d) => Bson::Document(d),
                    UpdateSpec::Pipeline(p) => {
                        Bson::Array(p.into_iter().map(Bson::Document).collect())
                    }
                };
                doc! {
                    "update": collection,
                    "updates": [{
                        "q": filter,
                        "u": u_bson,
                        "multi": true,
                        "upsert": upsert,
                    }]
                }
            }
            ParsedMqlCommand::DeleteOne { collection, filter } => {
                doc! {
                    "delete": collection,
                    "deletes": [{ "q": filter, "limit": 1_i32 }]
                }
            }
            ParsedMqlCommand::DeleteMany { collection, filter } => {
                doc! {
                    "delete": collection,
                    "deletes": [{ "q": filter, "limit": 0_i32 }]
                }
            }
            ParsedMqlCommand::RunCommand { command, .. } => command,
            _ => {
                return Err(RiftError::Unsupported(
                    "MongoDB EXPLAIN supports find, findOne, aggregate, count, distinct, update, and delete commands."
                        .to_string(),
                ));
            }
        };

        let verbosity = if request.analyze {
            "executionStats"
        } else {
            "queryPlanner"
        };

        let reply = db
            .run_command(doc! {
                "explain": inner_cmd,
                "verbosity": verbosity,
                "comment": comment,
            })
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        let raw_json_val = Bson::Document(reply).into_relaxed_extjson();
        let raw_json = serde_json::to_string_pretty(&raw_json_val).map_err(|e| {
            RiftError::QueryExecution(format!("Failed serializing MongoDB explain plan: {e}"))
        })?;

        crate::explain::mongo::parse_mongo_explain(&raw_json, request.analyze, ctx.query_id)
    }

    async fn fetch_table_page(
        &self,
        ctx: ExecutionContext,
        request: &TablePageRequest,
    ) -> RiftResult<QueryResult> {
        let (db_name, coll_name) =
            parse_mongo_object_id(&request.object_id, self.profile.database_name.as_deref())?;
        let coll = self
            .client
            .database(&db_name)
            .collection::<Document>(&coll_name);

        let filter = match request.filter.as_deref().map(str::trim) {
            Some(raw) if !raw.is_empty() => parse_relaxed_document(raw)?,
            _ => doc! {},
        };

        let page_size = request.page_size.clamp(1, 10_000);
        let skip = request.page.saturating_mul(page_size as u64);
        let comment = format!("riftdb:{}", ctx.query_id);
        let _cancel_guard = self.register_kill_op(&ctx, comment.clone());

        let mut action = coll
            .find(filter)
            .skip(skip)
            .limit((page_size + 1) as i64)
            .comment(Bson::String(comment));

        if let Some(sort_col) = request
            .sort_column
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let dir = match request.sort_direction {
                Some(SortDirection::Desc) => -1_i32,
                _ => 1_i32,
            };
            action = action.sort(doc! { sort_col: dir });
        }

        let started = Instant::now();
        let cursor = action
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
        let (docs, truncated) = collect_cursor_docs(cursor, page_size)
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        Ok(documents_to_query_result(
            &docs,
            started.elapsed().as_millis() as u64,
            truncated,
        ))
    }

    async fn apply_staged_ops(&self, ops: &[StagingOperation]) -> RiftResult<u64> {
        if ops.is_empty() {
            return Ok(0);
        }

        let mut total_affected = 0_u64;
        for op in ops {
            match op {
                StagingOperation::MongoInsert {
                    collection,
                    document_ejson,
                } => {
                    let (db_name, coll_name) =
                        parse_mongo_object_id(collection, self.profile.database_name.as_deref())?;
                    let coll = self
                        .client
                        .database(&db_name)
                        .collection_with_options::<Document>(
                            &coll_name,
                            CollectionOptions::default(),
                        );
                    let doc = parse_relaxed_document(document_ejson)?;
                    coll.insert_one(doc)
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    total_affected += 1;
                }
                StagingOperation::MongoUpdate {
                    collection,
                    document_id,
                    patch_ejson,
                } => {
                    let (db_name, coll_name) =
                        parse_mongo_object_id(collection, self.profile.database_name.as_deref())?;
                    let coll = self
                        .client
                        .database(&db_name)
                        .collection::<Document>(&coll_name);
                    let id_bson = cell_value_to_bson(document_id)?;
                    let patch = parse_relaxed_document(patch_ejson)?;
                    let update_doc = if patch.keys().any(|k| k.starts_with('$')) {
                        patch
                    } else {
                        doc! { "$set": patch }
                    };
                    let res = coll
                        .update_one(doc! { "_id": id_bson }, update_doc)
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    total_affected += res.modified_count.max(res.matched_count);
                }
                StagingOperation::MongoDelete {
                    collection,
                    document_id,
                } => {
                    let (db_name, coll_name) =
                        parse_mongo_object_id(collection, self.profile.database_name.as_deref())?;
                    let coll = self
                        .client
                        .database(&db_name)
                        .collection::<Document>(&coll_name);
                    let id_bson = cell_value_to_bson(document_id)?;
                    let res = coll
                        .delete_one(doc! { "_id": id_bson })
                        .await
                        .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;
                    total_affected += res.deleted_count;
                }
                other => {
                    return Err(RiftError::Unsupported(format!(
                        "MongoDB driver cannot apply staging operation {other:?}."
                    )));
                }
            }
        }
        Ok(total_affected)
    }

    async fn execute_bulk_import(
        &self,
        request: &crate::import::ImportRequest,
        import_id: &str,
        cancel_flag: Arc<AtomicBool>,
        on_progress: Box<dyn Fn(u64, u64, u64, u64, u64) + Send + Sync>,
    ) -> RiftResult<crate::import::ImportSummary> {
        use crate::import::{
            record_line_error, ImportErrorPolicy, ImportFormat, ImportLineError,
            ImportRecordStream, ImportStreamItem, ImportSummary, MappedImportRow,
            DEFAULT_BATCH_SIZE,
        };

        if request.format == ImportFormat::Sql {
            return Err(RiftError::Unsupported(
                "SQL dump import is not supported for MongoDB connections.".to_string(),
            ));
        }

        let (db_name, coll_name) =
            parse_mongo_object_id(&request.target_object, self.profile.database_name.as_deref())?;
        let coll = self
            .client
            .database(&db_name)
            .collection_with_options::<Document>(&coll_name, CollectionOptions::default());

        let started = Instant::now();
        let batch_size = request.batch_size.unwrap_or(DEFAULT_BATCH_SIZE).clamp(1, 10_000);
        let mut stream = ImportRecordStream::open(request)?;
        let total_bytes = stream.total_bytes;
        let target_cols: Vec<String> = stream
            .target_columns()
            .iter()
            .map(|s| (*s).to_string())
            .collect();

        let mut rows_processed = 0_u64;
        let mut rows_inserted = 0_u64;
        let mut rows_skipped = 0_u64;
        let mut errors: Vec<ImportLineError> = Vec::new();
        let mut truncated_errors = 0_usize;
        let mut batch: Vec<MappedImportRow> = Vec::with_capacity(batch_size);
        let mut last_bytes_read = 0_u64;

        loop {
            while batch.len() < batch_size {
                if cancel_flag.load(Ordering::Relaxed) {
                    return Err(RiftError::QueryCancelled(
                        "Bulk import cancelled by user.".to_string(),
                    ));
                }
                let Some(item) = stream.next_item() else {
                    break;
                };
                match item {
                    ImportStreamItem::ParseError {
                        line_number,
                        message,
                        bytes_read,
                    } => {
                        last_bytes_read = bytes_read;
                        rows_processed += 1;
                        let sanitized = self.sanitize(&message);
                        if request.error_policy == ImportErrorPolicy::StopRollback {
                            return Err(RiftError::Validation(format!(
                                "Line {line_number}: {sanitized}"
                            )));
                        }
                        rows_skipped += 1;
                        record_line_error(&mut errors, &mut truncated_errors, line_number, sanitized);
                    }
                    ImportStreamItem::Row(row) => {
                        last_bytes_read = row.bytes_read;
                        rows_processed += 1;
                        batch.push(row);
                    }
                }
            }

            if batch.is_empty() {
                break;
            }

            let mut docs: Vec<Document> = Vec::with_capacity(batch.len());
            for row in &batch {
                let mut doc = Document::new();
                for (idx, field_name) in target_cols.iter().enumerate() {
                    let bson_val = match row.raw_json.get(idx).and_then(|v| v.as_ref()) {
                        Some(json_val) => mongodb::bson::to_bson(json_val).map_err(|e| {
                            RiftError::Validation(format!(
                                "Line {}: invalid JSON field '{}': {e}",
                                row.line_number, field_name
                            ))
                        })?,
                        None => match row.values.get(idx) {
                            Some(cell) => cell_value_to_bson(cell)?,
                            None => Bson::Null,
                        },
                    };
                    doc.insert(field_name.clone(), bson_val);
                }
                docs.push(doc);
            }

            let ordered = request.error_policy == ImportErrorPolicy::StopRollback;
            let batch_len = docs.len();
            match coll.insert_many(docs).ordered(ordered).await {
                Ok(res) => {
                    rows_inserted += res.inserted_ids.len() as u64;
                }
                Err(err) => {
                    let msg = self.sanitize(&err.to_string());
                    if request.error_policy == ImportErrorPolicy::StopRollback {
                        let line_hint = batch.first().map(|r| r.line_number).unwrap_or(1);
                        return Err(RiftError::QueryExecution(format!(
                            "Line {line_hint}: {msg}"
                        )));
                    }

                    match *err.kind {
                        mongodb::error::ErrorKind::InsertMany(ref im) => {
                            let failed = im.write_errors.as_deref().unwrap_or(&[]);
                            if failed.is_empty() {
                                rows_skipped += batch_len as u64;
                                let line_hint = batch.first().map(|r| r.line_number).unwrap_or(1);
                                record_line_error(&mut errors, &mut truncated_errors, line_hint, msg);
                            } else {
                                rows_skipped += failed.len() as u64;
                                rows_inserted += batch_len.saturating_sub(failed.len()) as u64;
                                for we in failed {
                                    let line_no = batch
                                        .get(we.index)
                                        .map(|r| r.line_number)
                                        .unwrap_or(1);
                                    record_line_error(
                                        &mut errors,
                                        &mut truncated_errors,
                                        line_no,
                                        self.sanitize(&we.message),
                                    );
                                }
                            }
                        }
                        _ => {
                            rows_skipped += batch_len as u64;
                            let line_hint = batch.first().map(|r| r.line_number).unwrap_or(1);
                            record_line_error(&mut errors, &mut truncated_errors, line_hint, msg);
                        }
                    }
                }
            }

            batch.clear();
            on_progress(
                rows_processed,
                rows_inserted,
                rows_skipped,
                last_bytes_read,
                total_bytes,
            );
        }

        Ok(ImportSummary {
            import_id: import_id.to_string(),
            rows_processed,
            rows_inserted,
            rows_skipped,
            duration_ms: started.elapsed().as_millis() as u64,
            rolled_back: false,
            errors,
            truncated_errors,
        })
    }

    async fn collect_monitor_snapshot(
        &self,
        connection_id: &str,
    ) -> RiftResult<crate::monitor::MonitorSnapshot> {
        use crate::models::utc_now_rfc3339;
        use crate::monitor::{
            MonitorActivityEntry, MonitorConnectionsSummary, MonitorDatabaseMetric,
            MonitorHealthStatus, MonitorMemoryMetrics, MonitorReplicationInfo, MonitorSnapshot,
            MonitorThroughputMetrics,
        };

        let started = Instant::now();
        let admin = self.client.database("admin");
        let mut warnings = Vec::new();

        let server_status = admin.run_command(doc! { "serverStatus": 1 }).await;
        let latency_ms = started.elapsed().as_millis() as u64;

        let (server_version, uptime_seconds, connections, memory, throughput, mut status) =
            match server_status {
                Ok(doc_status) => {
                    let ver = doc_status
                        .get_str("version")
                        .map(|v| format!("MongoDB {v}"))
                        .unwrap_or_else(|_| "MongoDB".to_string());
                    let uptime = doc_status.get("uptime").and_then(bson_as_u64);

                    let conn_doc = doc_status.get_document("connections").ok();
                    let active_conns = conn_doc
                        .and_then(|c| c.get("active").or_else(|| c.get("current")))
                        .and_then(bson_as_u64)
                        .unwrap_or(0);
                    let current_conns = conn_doc
                        .and_then(|c| c.get("current"))
                        .and_then(bson_as_u64)
                        .unwrap_or(active_conns);
                    let avail_conns = conn_doc
                        .and_then(|c| c.get("available"))
                        .and_then(bson_as_u64);
                    let max_conns = avail_conns.map(|a| current_conns.saturating_add(a));

                    let global_lock_waiting = doc_status
                        .get_document("globalLock")
                        .ok()
                        .and_then(|g| g.get_document("currentQueue").ok())
                        .map(|q| {
                            let r = q.get("readers").and_then(bson_as_u64).unwrap_or(0);
                            let w = q.get("writers").and_then(bson_as_u64).unwrap_or(0);
                            r.saturating_add(w)
                        });

                    let mem_doc = doc_status.get_document("mem").ok();
                    let rss_bytes = mem_doc
                        .and_then(|m| m.get("resident"))
                        .and_then(bson_as_u64)
                        .map(|mb| mb.saturating_mul(1024 * 1024));

                    let wt_cache = doc_status
                        .get_document("wiredTiger")
                        .ok()
                        .and_then(|wt| wt.get_document("cache").ok());
                    let wt_used = wt_cache
                        .and_then(|c| c.get("bytes currently in the cache"))
                        .and_then(bson_as_u64);
                    let wt_max = wt_cache
                        .and_then(|c| c.get("maximum bytes configured"))
                        .and_then(bson_as_u64);
                    let wt_read_into = wt_cache
                        .and_then(|c| c.get("bytes read into cache"))
                        .and_then(bson_as_u64)
                        .unwrap_or(0);
                    let wt_evicted = wt_cache
                        .and_then(|c| c.get("pages evicted by application threads"))
                        .and_then(bson_as_u64);
                    let wt_requests = wt_cache
                        .and_then(|c| c.get("pages requested from the cache"))
                        .and_then(bson_as_u64)
                        .unwrap_or(0);
                    let cache_hit = if wt_requests > 0 {
                        let misses_approx = wt_read_into / 8192;
                        let hits = wt_requests.saturating_sub(misses_approx);
                        crate::monitor::compute_cache_hit_ratio(hits, misses_approx)
                    } else {
                        None
                    };

                    let opcounters = doc_status.get_document("opcounters").ok();
                    let total_ops = opcounters.map(|o| {
                        ["insert", "query", "update", "delete", "getmore", "command"]
                            .iter()
                            .filter_map(|k| o.get(*k).and_then(bson_as_u64))
                            .fold(0u64, u64::saturating_add)
                    });
                    let net_doc = doc_status.get_document("network").ok();
                    let bytes_in = net_doc.and_then(|n| n.get("bytesIn")).and_then(bson_as_u64);
                    let bytes_out = net_doc.and_then(|n| n.get("bytesOut")).and_then(bson_as_u64);

                    let health = if max_conns
                        .is_some_and(|m| m > 0 && (current_conns as f64 / m as f64) > 0.9)
                    {
                        MonitorHealthStatus::Degraded
                    } else {
                        MonitorHealthStatus::Online
                    };

                    (
                        ver,
                        uptime,
                        MonitorConnectionsSummary {
                            active: active_conns,
                            total: current_conns,
                            max: max_conns,
                            idle: Some(current_conns.saturating_sub(active_conns)),
                            waiting: global_lock_waiting,
                        },
                        MonitorMemoryMetrics {
                            used_bytes: wt_used.or(rss_bytes),
                            max_bytes: wt_max,
                            rss_bytes,
                            cache_hit_ratio: cache_hit,
                            fragmentation_ratio: None,
                            evicted_keys: wt_evicted,
                            label: Some(if wt_used.is_some() {
                                "WiredTiger Cache".to_string()
                            } else {
                                "Resident Memory".to_string()
                            }),
                        },
                        MonitorThroughputMetrics {
                            total_commands_or_queries: total_ops,
                            instantaneous_ops_per_sec: None,
                            commits: None,
                            rollbacks: None,
                            slow_queries: None,
                            deadlocks: None,
                            bytes_in,
                            bytes_out,
                        },
                        health,
                    )
                }
                Err(e) => {
                    warnings.push(format!(
                        "serverStatus unavailable (check clusterMonitor role): {}",
                        self.sanitize(&e.to_string())
                    ));
                    let info = self.test_connection().await?;
                    (
                        info.server_version,
                        None,
                        MonitorConnectionsSummary::default(),
                        MonitorMemoryMetrics::default(),
                        MonitorThroughputMetrics::default(),
                        MonitorHealthStatus::Degraded,
                    )
                }
            };

        // Databases list & sizes
        let mut databases = Vec::new();
        match admin.run_command(doc! { "listDatabases": 1 }).await {
            Ok(res) => {
                if let Ok(db_arr) = res.get_array("databases") {
                    for entry in db_arr {
                        if let Some(d) = entry.as_document() {
                            let name = d.get_str("name").unwrap_or("").to_string();
                            if name.is_empty() {
                                continue;
                            }
                            let size_bytes = d.get("sizeOnDisk").and_then(bson_as_u64);
                            let empty = d.get_bool("empty").unwrap_or(false);
                            databases.push(MonitorDatabaseMetric {
                                name,
                                size_bytes,
                                active_connections: None,
                                object_count: None,
                                extra: if empty { Some("empty".to_string()) } else { None },
                            });
                        }
                    }
                }
            }
            Err(e) => {
                warnings.push(format!(
                    "Could not list MongoDB databases: {}",
                    self.sanitize(&e.to_string())
                ));
            }
        }
        databases.sort_by(|a, b| a.name.cmp(&b.name));
        let available_databases: Vec<String> = databases.iter().map(|d| d.name.clone()).collect();

        // Active operations (currentOp)
        let activities = match admin.run_command(doc! { "currentOp": 1, "active": true }).await {
            Ok(res) => {
                let mut entries = Vec::new();
                if let Ok(inprog) = res.get_array("inprog") {
                    for item in inprog {
                        let Some(op_doc) = item.as_document() else {
                            continue;
                        };
                        if op_doc
                            .get_document("command")
                            .ok()
                            .is_some_and(|c| c.contains_key("currentOp"))
                        {
                            continue;
                        }
                        let Some(opid) = op_doc.get("opid").and_then(bson_as_i64) else {
                            continue;
                        };
                        let ns = op_doc.get_str("ns").ok().map(|s| s.to_string());
                        let db_name = ns
                            .as_deref()
                            .and_then(|s| s.split('.').next())
                            .filter(|s| !s.is_empty())
                            .map(|s| s.to_string());
                        let op_kind = op_doc.get_str("op").unwrap_or("command").to_string();
                        let duration_ms = op_doc
                            .get("microsecs_running")
                            .and_then(bson_as_u64)
                            .map(|us| us / 1000)
                            .or_else(|| {
                                op_doc
                                    .get("secs_running")
                                    .and_then(bson_as_u64)
                                    .map(|s| s.saturating_mul(1000))
                            });
                        let client_addr = op_doc.get_str("client").ok().map(|s| s.to_string());
                        let waiting = op_doc.get_bool("waitingForLock").unwrap_or(false);
                        let cmd_preview = op_doc
                            .get_document("command")
                            .map(|c| {
                                let json = serde_json::to_string(c).unwrap_or_default();
                                if json.chars().count() > 2000 {
                                    let head: String = json.chars().take(2000).collect();
                                    format!("{head}...")
                                } else {
                                    json
                                }
                            })
                            .unwrap_or_else(|_| op_kind.clone());

                        entries.push(MonitorActivityEntry {
                            id: opid.to_string(),
                            user: op_doc
                                .get_str("effectiveUsers")
                                .ok()
                                .map(|s| s.to_string()),
                            database: db_name,
                            client_addr,
                            state: if waiting {
                                "waitingForLock".to_string()
                            } else {
                                "active".to_string()
                            },
                            duration_ms,
                            wait_event: ns,
                            command: cmd_preview,
                            cancellable: false,
                            terminable: true,
                        });
                    }
                }
                entries
            }
            Err(e) => {
                warnings.push(format!(
                    "Could not inspect currentOp: {}",
                    self.sanitize(&e.to_string())
                ));
                Vec::new()
            }
        };

        // Replica set status
        let replication = match admin.run_command(doc! { "replSetGetStatus": 1 }).await {
            Ok(rs_doc) => {
                let set_name = rs_doc.get_str("set").unwrap_or("replicaSet");
                let members = rs_doc.get_array("members").ok();
                let member_count = members.map(|m| m.len() as u64);
                let my_role = members
                    .and_then(|arr| {
                        arr.iter().find_map(|m| {
                            let d = m.as_document()?;
                            if d.get_bool("self").unwrap_or(false) {
                                d.get_str("stateStr").ok().map(|s| s.to_ascii_lowercase())
                            } else {
                                None
                            }
                        })
                    })
                    .unwrap_or_else(|| "replica".to_string());
                Some(MonitorReplicationInfo {
                    role: my_role,
                    replica_count: member_count,
                    lag_seconds: None,
                    details: Some(format!("Replica Set: {set_name}")),
                })
            }
            Err(_) => Some(MonitorReplicationInfo {
                role: "standalone".to_string(),
                replica_count: None,
                lag_seconds: None,
                details: None,
            }),
        };

        if status == MonitorHealthStatus::Online && !warnings.is_empty() && uptime_seconds.is_none() {
            status = MonitorHealthStatus::Degraded;
        }

        Ok(MonitorSnapshot {
            connection_id: connection_id.to_string(),
            engine: EngineKind::Mongo,
            collected_at: utc_now_rfc3339(),
            status,
            latency_ms,
            server_version,
            uptime_seconds,
            tls_active: self.profile.tls.mode != TlsMode::Disable,
            ssh_tunnel_active: self.profile.ssh.enabled,
            connections,
            memory,
            throughput,
            replication,
            available_databases,
            excluded_databases: Vec::new(),
            databases,
            activities,
            locks: Vec::new(),
            warnings,
        })
    }

    async fn terminate_activity(
        &self,
        activity_id: &str,
        mode: crate::monitor::MonitorTerminateMode,
    ) -> RiftResult<crate::monitor::MonitorTerminateResponse> {
        let opid = activity_id
            .trim()
            .parse::<i64>()
            .map_err(|_| RiftError::Validation(format!("Invalid MongoDB opid '{activity_id}'.")))?;
        let admin = self.client.database("admin");
        admin
            .run_command(doc! { "killOp": 1, "op": opid })
            .await
            .map_err(|e| RiftError::QueryExecution(self.sanitize(&e.to_string())))?;

        Ok(crate::monitor::MonitorTerminateResponse {
            connection_id: self.profile.id.clone(),
            activity_id: opid.to_string(),
            mode,
            succeeded: true,
            message: format!("Sent killOp for MongoDB operation {opid}."),
        })
    }

    async fn close(&self) -> RiftResult<()> {
        Ok(())
    }
}

fn simple_col(name: &str, data_type: &str) -> ColumnMeta {
    ColumnMeta {
        name: name.to_string(),
        data_type: data_type.to_string(),
        nullable: true,
        is_primary_key: false,
        is_foreign_key: false,
        default_value: None,
    }
}

fn single_metric_result(name: &str, value: CellValue, started: Instant) -> QueryResult {
    QueryResult {
        statement_index: 0,
        columns: vec![simple_col(name, "int64")],
        rows: vec![vec![value]],
        affected_rows: None,
        duration_ms: started.elapsed().as_millis() as u64,
        truncated: false,
        notices: Vec::new(),
    }
}

fn update_summary_result(
    matched_count: u64,
    modified_count: u64,
    upserted_id: Option<&Bson>,
    started: Instant,
) -> QueryResult {
    QueryResult {
        statement_index: 0,
        columns: vec![
            simple_col("matched_count", "int64"),
            simple_col("modified_count", "int64"),
            simple_col("upserted_id", "mixed"),
        ],
        rows: vec![vec![
            CellValue::from_u64(matched_count),
            CellValue::from_u64(modified_count),
            upserted_id
                .map(bson_to_cell_value)
                .unwrap_or(CellValue::Null),
        ]],
        affected_rows: Some(modified_count),
        duration_ms: started.elapsed().as_millis() as u64,
        truncated: false,
        notices: Vec::new(),
    }
}

fn delete_summary_result(deleted_count: u64, started: Instant) -> QueryResult {
    QueryResult {
        statement_index: 0,
        columns: vec![simple_col("deleted_count", "int64")],
        rows: vec![vec![CellValue::from_u64(deleted_count)]],
        affected_rows: Some(deleted_count),
        duration_ms: started.elapsed().as_millis() as u64,
        truncated: false,
        notices: Vec::new(),
    }
}

fn bson_as_u64(val: &Bson) -> Option<u64> {
    match val {
        Bson::Int32(n) => u64::try_from(*n).ok(),
        Bson::Int64(n) => u64::try_from(*n).ok(),
        Bson::Double(f) if *f >= 0.0 && f.is_finite() => Some(*f as u64),
        _ => None,
    }
}

fn bson_as_i64(val: &Bson) -> Option<i64> {
    match val {
        Bson::Int32(n) => Some(i64::from(*n)),
        Bson::Int64(n) => Some(*n),
        Bson::Double(f) if f.is_finite() => Some(*f as i64),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::drivers::ConnectionManager;
    use crate::models::{EnvironmentTag, SshConfig, TlsConfig};
    use secrecy::SecretString;

    fn sample_mongo_profile(tls_mode: TlsMode) -> ConnectionProfile {
        ConnectionProfile {
            id: "conn-mg-1".to_string(),
            workspace_id: "ws-1".to_string(),
            folder_id: None,
            name: "Local Mongo".to_string(),
            engine: EngineKind::Mongo,
            environment: EnvironmentTag::Local,
            host: "127.0.0.1".to_string(),
            port: 27018,
            database_name: Some("riftdb_test".to_string()),
            username: Some("riftdb".to_string()),
            tls: TlsConfig {
                mode: tls_mode,
                ca_cert_path: None,
                client_cert_path: None,
                has_client_key: false,
            },
            ssh: SshConfig::default(),
            read_only: false,
            secret_ref: None,
            options: serde_json::json!({ "auth_source": "admin" }),
            sort_order: 0,
            created_at: String::new(),
            updated_at: String::new(),
        }
    }

    #[test]
    fn builds_mongo_client_options_and_registers_factory() {
        let manager = ConnectionManager::with_default_drivers();
        assert!(manager.has_factory(EngineKind::Mongo));

        let profile = sample_mongo_profile(TlsMode::Require);
        let secrets = SecretBundle {
            db_password: Some(SecretString::from("pw123")),
            ..Default::default()
        };
        let opts = build_client_options(&profile, Some(&secrets), "127.0.0.1", 27018)
            .expect("client options");
        assert_eq!(opts.direct_connection, Some(true));
        assert_eq!(opts.default_database.as_deref(), Some("riftdb_test"));
        assert!(matches!(opts.tls, Some(Tls::Enabled(_))));
        let cred = opts.credential.expect("credential");
        assert_eq!(cred.username.as_deref(), Some("riftdb"));
        assert_eq!(cred.source.as_deref(), Some("admin"));
    }

    #[tokio::test]
    #[ignore = "Requires docker-compose.dev.yml mongo running and RIFTDB_INTEGRATION=1"]
    async fn mongo_integration_smoke() {
        if std::env::var("RIFTDB_INTEGRATION").ok().as_deref() != Some("1") {
            return;
        }
        let mut profile = sample_mongo_profile(TlsMode::Disable);
        profile.port = 27018;
        let secrets = SecretBundle {
            db_password: Some(SecretString::from("riftdb_dev_password")),
            ..Default::default()
        };

        let driver = MongoDriver::connect(profile, Some(secrets))
            .await
            .expect("connect mongo");
        let info = driver.test_connection().await.expect("test connection");
        assert!(info.server_version.contains("MongoDB"));
        let dbs = driver.list_databases().await.expect("list dbs");
        assert!(!dbs.is_empty());
    }
}
