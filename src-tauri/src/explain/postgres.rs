use serde_json::Value;

use crate::error::{RiftError, RiftResult};
use crate::models::{EngineKind, ExplainBuffers, ExplainPlanNode, ExplainPlanResponse};

use super::{annotate_hotspots, json_f64, json_u64};

pub fn parse_postgres_explain(
    raw_json: &str,
    analyzed: bool,
    rolled_back: bool,
    query_id: String,
) -> RiftResult<ExplainPlanResponse> {
    let parsed: Value = serde_json::from_str(raw_json).map_err(|e| {
        RiftError::QueryExecution(format!("Failed parsing PostgreSQL EXPLAIN JSON: {e}"))
    })?;

    let root_obj = match &parsed {
        Value::Array(items) => items.first().ok_or_else(|| {
            RiftError::QueryExecution("PostgreSQL EXPLAIN JSON returned an empty array.".to_string())
        })?,
        Value::Object(_) => &parsed,
        _ => {
            return Err(RiftError::QueryExecution(
                "Unexpected PostgreSQL EXPLAIN JSON format.".to_string(),
            ));
        }
    };

    let plan_val = root_obj.get("Plan").ok_or_else(|| {
        RiftError::QueryExecution("PostgreSQL EXPLAIN JSON missing 'Plan' object.".to_string())
    })?;

    let planning_time_ms = json_f64(root_obj.get("Planning Time"));
    let execution_time_ms = json_f64(root_obj.get("Execution Time"));

    let mut counter = 0usize;
    let mut root = build_pg_node(plan_val, &mut counter)?;
    let root_exec = execution_time_ms.or(root.actual_time_ms);
    let root_cost = root.total_cost;
    annotate_hotspots(&mut root, root_exec, root_cost);

    let pretty_raw = serde_json::to_string_pretty(&parsed).unwrap_or_else(|_| raw_json.to_string());

    Ok(ExplainPlanResponse {
        query_id,
        engine: EngineKind::Postgres,
        analyzed,
        rolled_back,
        planning_time_ms,
        execution_time_ms,
        total_cost: root_cost,
        root,
        raw_json: pretty_raw,
        warnings: Vec::new(),
        safety: None,
    })
}

fn build_pg_node(val: &Value, counter: &mut usize) -> RiftResult<ExplainPlanNode> {
    let obj = val.as_object().ok_or_else(|| {
        RiftError::QueryExecution("PostgreSQL EXPLAIN Plan node is not an object.".to_string())
    })?;

    *counter += 1;
    let id = format!("pg-node-{}", *counter);

    let node_type = obj
        .get("Node Type")
        .and_then(|v| v.as_str())
        .unwrap_or("Unknown")
        .to_string();

    let schema = obj.get("Schema").and_then(|v| v.as_str());
    let relation_name = obj.get("Relation Name").and_then(|v| v.as_str());
    let relation = match (schema, relation_name) {
        (Some(s), Some(t)) => Some(format!("{s}.{t}")),
        (None, Some(t)) => Some(t.to_string()),
        _ => None,
    };

    let alias = obj
        .get("Alias")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let index_name = obj
        .get("Index Name")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let scan_type = obj
        .get("Scan Direction")
        .and_then(|v| v.as_str())
        .map(|dir| format!("{node_type} ({dir})"))
        .or_else(|| Some(node_type.clone()));

    let mut filter_parts = Vec::new();
    for key in [
        "Filter",
        "Index Cond",
        "Hash Cond",
        "Merge Cond",
        "Join Filter",
        "Recheck Cond",
        "One-Time Filter",
    ] {
        if let Some(s) = obj.get(key).and_then(|v| v.as_str()) {
            filter_parts.push(format!("{key}: {s}"));
        }
    }
    let filter = if filter_parts.is_empty() {
        None
    } else {
        Some(filter_parts.join(" | "))
    };

    let startup_cost = json_f64(obj.get("Startup Cost"));
    let total_cost = json_f64(obj.get("Total Cost"));
    let plan_rows = json_f64(obj.get("Plan Rows"));
    let actual_rows = json_f64(obj.get("Actual Rows"));
    let actual_loops = json_u64(obj.get("Actual Loops"));
    let raw_actual_time = json_f64(obj.get("Actual Total Time"));
    let total_time_with_loops = raw_actual_time.map(|t| t * (actual_loops.unwrap_or(1).max(1) as f64));

    let shared_hit = json_u64(obj.get("Shared Hit Blocks"));
    let shared_read = json_u64(obj.get("Shared Read Blocks"));
    let shared_dirtied = json_u64(obj.get("Shared Dirtied Blocks"));
    let shared_written = json_u64(obj.get("Shared Written Blocks"));
    let temp_read = json_u64(obj.get("Temp Read Blocks"));
    let temp_written = json_u64(obj.get("Temp Written Blocks"));

    let has_buffers = [
        shared_hit,
        shared_read,
        shared_dirtied,
        shared_written,
        temp_read,
        temp_written,
    ]
    .iter()
    .any(Option::is_some);

    let buffers = if has_buffers {
        Some(ExplainBuffers {
            shared_hit,
            shared_read,
            shared_dirtied,
            shared_written,
            temp_read,
            temp_written,
        })
    } else {
        None
    };

    let mut extra = Vec::new();
    if let Some(join_type) = obj.get("Join Type").and_then(|v| v.as_str()) {
        extra.push(format!("Join Type: {join_type}"));
    }
    if let Some(sort_key) = obj.get("Sort Key").and_then(|v| v.as_array()) {
        let keys: Vec<&str> = sort_key.iter().filter_map(|v| v.as_str()).collect();
        if !keys.is_empty() {
            extra.push(format!("Sort Key: {}", keys.join(", ")));
        }
    }
    if let Some(sort_method) = obj.get("Sort Method").and_then(|v| v.as_str()) {
        let space = obj
            .get("Sort Space Used")
            .and_then(|v| v.as_u64())
            .map(|kb| format!(" ({kb} kB)"))
            .unwrap_or_default();
        extra.push(format!("Sort Method: {sort_method}{space}"));
    }
    if obj
        .get("Parallel Aware")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        let workers = obj
            .get("Workers Launched")
            .and_then(|v| v.as_u64())
            .map(|w| format!(" ({w} workers)"))
            .unwrap_or_default();
        extra.push(format!("Parallel Aware{workers}"));
    }
    if let Some(rows_removed) = json_u64(obj.get("Rows Removed by Filter")) {
        if rows_removed > 0 {
            extra.push(format!("Rows Removed by Filter: {rows_removed}"));
        }
    }

    let mut children = Vec::new();
    if let Some(plans) = obj.get("Plans").and_then(|v| v.as_array()) {
        for child_val in plans {
            children.push(build_pg_node(child_val, counter)?);
        }
    }

    let self_time_ms = total_time_with_loops.map(|total| {
        let child_sum: f64 = children.iter().filter_map(|c| c.actual_time_ms).sum();
        (total - child_sum).max(0.0)
    });

    Ok(ExplainPlanNode {
        id,
        node_type,
        relation,
        alias,
        index_name,
        scan_type,
        filter,
        startup_cost,
        total_cost,
        plan_rows,
        actual_rows,
        actual_time_ms: total_time_with_loops,
        self_time_ms,
        actual_loops,
        keys_examined: None,
        docs_examined: None,
        buffers,
        hotspots: Vec::new(),
        extra,
        children,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ExplainHotspotKind;

    #[test]
    fn parses_postgres_explain_analyze_buffers_and_flags_hotspots() {
        let fixture = r#"[
          {
            "Plan": {
              "Node Type": "Hash Join",
              "Parallel Aware": false,
              "Join Type": "Inner",
              "Startup Cost": 38.50,
              "Total Cost": 450.25,
              "Plan Rows": 120,
              "Plan Width": 48,
              "Actual Startup Time": 1.20,
              "Actual Total Time": 64.50,
              "Actual Rows": 115,
              "Actual Loops": 1,
              "Hash Cond": "(o.user_id = u.id)",
              "Shared Hit Blocks": 412,
              "Shared Read Blocks": 25,
              "Plans": [
                {
                  "Node Type": "Seq Scan",
                  "Parent Relationship": "Outer",
                  "Relation Name": "orders",
                  "Schema": "public",
                  "Alias": "o",
                  "Startup Cost": 0.00,
                  "Total Cost": 360.00,
                  "Plan Rows": 50,
                  "Actual Startup Time": 0.05,
                  "Actual Total Time": 58.10,
                  "Actual Rows": 5200,
                  "Actual Loops": 1,
                  "Filter": "(status = 'paid'::text)",
                  "Rows Removed by Filter": 310,
                  "Shared Hit Blocks": 300,
                  "Shared Read Blocks": 25
                },
                {
                  "Node Type": "Hash",
                  "Parent Relationship": "Inner",
                  "Startup Cost": 22.00,
                  "Total Cost": 22.00,
                  "Plan Rows": 1000,
                  "Actual Startup Time": 1.05,
                  "Actual Total Time": 1.05,
                  "Actual Rows": 1000,
                  "Actual Loops": 1,
                  "Plans": [
                    {
                      "Node Type": "Index Scan",
                      "Parent Relationship": "Outer",
                      "Scan Direction": "Forward",
                      "Index Name": "users_pkey",
                      "Relation Name": "users",
                      "Schema": "public",
                      "Alias": "u",
                      "Startup Cost": 0.28,
                      "Total Cost": 22.00,
                      "Plan Rows": 1000,
                      "Actual Startup Time": 0.02,
                      "Actual Total Time": 0.80,
                      "Actual Rows": 1000,
                      "Actual Loops": 1,
                      "Shared Hit Blocks": 112
                    }
                  ]
                }
              ]
            },
            "Planning Time": 0.42,
            "Execution Time": 65.10
          }
        ]"#;

        let resp = parse_postgres_explain(fixture, true, false, "q-pg".to_string())
            .expect("parse pg explain");
        assert!(resp.analyzed);
        assert_eq!(resp.planning_time_ms, Some(0.42));
        assert_eq!(resp.execution_time_ms, Some(65.1));
        assert_eq!(resp.total_cost, Some(450.25));
        assert_eq!(resp.root.node_type, "Hash Join");
        assert_eq!(resp.root.children.len(), 2);

        let seq_scan = &resp.root.children[0];
        assert_eq!(seq_scan.relation.as_deref(), Some("public.orders"));
        assert!(seq_scan.hotspots.contains(&ExplainHotspotKind::SeqScan));
        assert!(seq_scan
            .hotspots
            .contains(&ExplainHotspotKind::RowEstimateSkew));
        assert!(seq_scan.hotspots.contains(&ExplainHotspotKind::SlowStage));
        assert!(seq_scan.hotspots.contains(&ExplainHotspotKind::HighCost));
        assert_eq!(
            seq_scan.buffers.as_ref().and_then(|b| b.shared_read),
            Some(25)
        );
    }
}
