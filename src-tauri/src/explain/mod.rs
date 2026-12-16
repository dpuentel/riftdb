pub mod mongo;
pub mod mysql;
pub mod postgres;

use sqlparser::dialect::{MySqlDialect, PostgreSqlDialect};
use sqlparser::parser::Parser;

use crate::error::{RiftError, RiftResult};
use crate::models::{EngineKind, ExplainHotspotKind, ExplainPlanNode};

pub fn extract_single_explain_sql(engine: EngineKind, raw_sql: &str) -> RiftResult<String> {
    let (inner, _) = crate::safety::sql::strip_leading_explain(raw_sql);
    let candidate = if inner.is_empty() {
        raw_sql.trim()
    } else {
        inner
    };
    let trimmed = candidate.trim().trim_end_matches(';').trim();
    if trimmed.is_empty() {
        return Err(RiftError::Validation(
            "Enter a single SQL statement to explain.".to_string(),
        ));
    }

    let parsed = match engine {
        EngineKind::Postgres => Parser::parse_sql(&PostgreSqlDialect {}, trimmed),
        EngineKind::Mysql | EngineKind::Mariadb => Parser::parse_sql(&MySqlDialect {}, trimmed),
        _ => Parser::parse_sql(&PostgreSqlDialect {}, trimmed),
    };

    if let Ok(stmts) = parsed {
        if stmts.len() > 1 {
            return Err(RiftError::Validation(
                "EXPLAIN supports one SQL statement at a time. Select the statement you want to inspect."
                    .to_string(),
            ));
        }
    }

    Ok(trimmed.to_string())
}

fn push_unique_hotspot(hotspots: &mut Vec<ExplainHotspotKind>, kind: ExplainHotspotKind) {
    if !hotspots.contains(&kind) {
        hotspots.push(kind);
    }
}

pub fn annotate_hotspots(
    node: &mut ExplainPlanNode,
    root_exec_ms: Option<f64>,
    root_cost: Option<f64>,
) {
    let node_upper = node.node_type.to_ascii_uppercase();
    let scan_upper = node
        .scan_type
        .as_deref()
        .unwrap_or("")
        .to_ascii_uppercase();

    if node_upper.contains("SEQ SCAN")
        || node_upper.contains("TABLE SCAN")
        || node_upper.contains("COLLSCAN")
        || scan_upper == "ALL"
        || scan_upper == "COLLSCAN"
    {
        push_unique_hotspot(&mut node.hotspots, ExplainHotspotKind::SeqScan);
    }

    if let (Some(plan), Some(actual)) = (node.plan_rows, node.actual_rows) {
        let max_rows = plan.max(actual);
        if max_rows >= 100.0 {
            let denom = plan.max(1.0);
            let num = actual.max(1.0);
            let ratio = (num / denom).max(denom / num);
            if ratio >= 10.0 {
                push_unique_hotspot(&mut node.hotspots, ExplainHotspotKind::RowEstimateSkew);
            }
        }
    }

    let stage_ms = node.self_time_ms.or(node.actual_time_ms);
    if let Some(ms) = stage_ms {
        let high_abs = ms >= 50.0;
        let high_share = root_exec_ms
            .filter(|root| *root >= 2.0)
            .is_some_and(|root| ms / root >= 0.40);
        if high_abs || high_share {
            push_unique_hotspot(&mut node.hotspots, ExplainHotspotKind::SlowStage);
        }
    }

    if let (Some(total_root), Some(node_cost)) = (root_cost, node.total_cost) {
        if total_root >= 100.0 {
            let children_cost: f64 = node
                .children
                .iter()
                .filter_map(|c| c.total_cost)
                .sum();
            let self_cost = if node.children.is_empty() {
                node_cost
            } else {
                (node_cost - children_cost).max(0.0)
            };
            if self_cost / total_root >= 0.50 {
                push_unique_hotspot(&mut node.hotspots, ExplainHotspotKind::HighCost);
            }
        }
    }

    for child in &mut node.children {
        annotate_hotspots(child, root_exec_ms, root_cost);
    }
}

pub(crate) fn json_f64(val: Option<&serde_json::Value>) -> Option<f64> {
    match val? {
        serde_json::Value::Number(n) => n.as_f64(),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok(),
        _ => None,
    }
}

pub(crate) fn json_u64(val: Option<&serde_json::Value>) -> Option<u64> {
    match val? {
        serde_json::Value::Number(n) => n
            .as_u64()
            .or_else(|| n.as_f64().map(|f| f.max(0.0).round() as u64)),
        serde_json::Value::String(s) => s.trim().parse::<f64>().ok().map(|f| f.max(0.0).round() as u64),
        _ => None,
    }
}
