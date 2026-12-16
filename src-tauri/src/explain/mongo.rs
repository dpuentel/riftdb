use serde_json::Value;

use crate::error::{RiftError, RiftResult};
use crate::models::{EngineKind, ExplainPlanNode, ExplainPlanResponse};

use super::{annotate_hotspots, json_f64, json_u64};

pub fn parse_mongo_explain(
    raw_json: &str,
    analyzed: bool,
    query_id: String,
) -> RiftResult<ExplainPlanResponse> {
    let parsed: Value = serde_json::from_str(raw_json).map_err(|e| {
        RiftError::QueryExecution(format!("Failed parsing MongoDB explain JSON: {e}"))
    })?;

    let mut counter = 0usize;
    let ns = parsed
        .pointer("/queryPlanner/namespace")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);

    let (mut root, execution_time_ms) = if let Some(stages) =
        parsed.get("stages").and_then(|v| v.as_array())
    {
        parse_mongo_aggregate_stages(stages, ns.as_deref(), &mut counter)
    } else if let Some(exec_stats) = parsed.get("executionStats") {
        let exec_ms = json_f64(exec_stats.get("executionTimeMillis"));
        let root_stage = exec_stats
            .get("executionStages")
            .or_else(|| parsed.pointer("/queryPlanner/winningPlan"));
        let mut node = match root_stage {
            Some(stage_val) => parse_mongo_stage(stage_val, ns.as_deref(), &mut counter),
            None => empty_mongo_node("Mongo Plan", ns.as_deref(), &mut counter),
        };
        if node.keys_examined.is_none() {
            node.keys_examined = json_u64(exec_stats.get("totalKeysExamined"));
        }
        if node.docs_examined.is_none() {
            node.docs_examined = json_u64(exec_stats.get("totalDocsExamined"));
        }
        if node.actual_rows.is_none() {
            node.actual_rows = json_f64(exec_stats.get("nReturned"));
        }
        if node.actual_time_ms.is_none() {
            node.actual_time_ms = exec_ms;
        }
        (node, exec_ms)
    } else if let Some(winning) = parsed.pointer("/queryPlanner/winningPlan") {
        let node = parse_mongo_stage(winning, ns.as_deref(), &mut counter);
        (node, None)
    } else {
        return Err(RiftError::QueryExecution(
            "MongoDB explain output missing 'queryPlanner', 'executionStats', and 'stages'."
                .to_string(),
        ));
    };

    annotate_hotspots(&mut root, execution_time_ms, None);
    let pretty_raw = serde_json::to_string_pretty(&parsed).unwrap_or_else(|_| raw_json.to_string());

    Ok(ExplainPlanResponse {
        query_id,
        engine: EngineKind::Mongo,
        analyzed,
        rolled_back: false,
        planning_time_ms: None,
        execution_time_ms,
        total_cost: None,
        root,
        raw_json: pretty_raw,
        warnings: Vec::new(),
        safety: None,
    })
}

fn next_id(counter: &mut usize) -> String {
    *counter += 1;
    format!("mg-node-{}", *counter)
}

fn empty_mongo_node(label: &str, ns: Option<&str>, counter: &mut usize) -> ExplainPlanNode {
    ExplainPlanNode {
        id: next_id(counter),
        node_type: label.to_string(),
        relation: ns.map(ToString::to_string),
        alias: None,
        index_name: None,
        scan_type: None,
        filter: None,
        startup_cost: None,
        total_cost: None,
        plan_rows: None,
        actual_rows: None,
        actual_time_ms: None,
        self_time_ms: None,
        actual_loops: None,
        keys_examined: None,
        docs_examined: None,
        buffers: None,
        hotspots: Vec::new(),
        extra: Vec::new(),
        children: Vec::new(),
    }
}

fn parse_mongo_aggregate_stages(
    stages: &[Value],
    ns: Option<&str>,
    counter: &mut usize,
) -> (ExplainPlanNode, Option<f64>) {
    let mut current_child: Option<ExplainPlanNode> = None;
    let mut total_exec_ms: Option<f64> = None;

    for stage_entry in stages {
        let Some(obj) = stage_entry.as_object() else {
            continue;
        };

        if let Some(cursor_val) = obj.get("$cursor") {
            let cursor_ns = cursor_val
                .pointer("/queryPlanner/namespace")
                .and_then(|v| v.as_str())
                .or(ns);
            let mut node = if let Some(exec_stats) = cursor_val.get("executionStats") {
                let exec_ms = json_f64(exec_stats.get("executionTimeMillis"));
                if let Some(ms) = exec_ms {
                    total_exec_ms = Some(total_exec_ms.unwrap_or(0.0).max(ms));
                }
                let mut n = exec_stats
                    .get("executionStages")
                    .or_else(|| cursor_val.pointer("/queryPlanner/winningPlan"))
                    .map(|s| parse_mongo_stage(s, cursor_ns, counter))
                    .unwrap_or_else(|| empty_mongo_node("$cursor", cursor_ns, counter));
                if n.actual_rows.is_none() {
                    n.actual_rows = json_f64(exec_stats.get("nReturned"));
                }
                if n.actual_time_ms.is_none() {
                    n.actual_time_ms = exec_ms;
                }
                n
            } else if let Some(winning) = cursor_val.pointer("/queryPlanner/winningPlan") {
                parse_mongo_stage(winning, cursor_ns, counter)
            } else {
                empty_mongo_node("$cursor", cursor_ns, counter)
            };
            if let Some(prev) = current_child.take() {
                node.children.push(prev);
            }
            current_child = Some(node);
            continue;
        }

        let stage_name = obj
            .keys()
            .find(|k| k.starts_with('$'))
            .cloned()
            .unwrap_or_else(|| "Pipeline Stage".to_string());
        let stage_ms = json_f64(obj.get("executionTimeMillisEstimate"));
        if let Some(ms) = stage_ms {
            total_exec_ms = Some(total_exec_ms.unwrap_or(0.0).max(ms));
        }
        let mut node = empty_mongo_node(&stage_name, ns, counter);
        node.actual_rows = json_f64(obj.get("nReturned"));
        node.actual_time_ms = stage_ms;
        if let Some(spec) = obj.get(&stage_name) {
            if let Ok(compact) = serde_json::to_string(spec) {
                if compact.len() <= 240 {
                    node.filter = Some(compact);
                }
            }
        }
        if let Some(prev) = current_child.take() {
            node.children.push(prev);
        }
        current_child = Some(node);
    }

    let root = current_child.unwrap_or_else(|| empty_mongo_node("Aggregate Pipeline", ns, counter));
    (root, total_exec_ms)
}

fn parse_mongo_stage(stage: &Value, ns: Option<&str>, counter: &mut usize) -> ExplainPlanNode {
    let id = next_id(counter);
    let stage_name = stage
        .get("stage")
        .and_then(|v| v.as_str())
        .unwrap_or("STAGE")
        .to_string();

    let index_name = stage
        .get("indexName")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);

    let mut filter_parts = Vec::new();
    if let Some(f) = stage.get("filter") {
        if let Ok(s) = serde_json::to_string(f) {
            filter_parts.push(format!("filter: {s}"));
        }
    }
    if let Some(bounds) = stage.get("indexBounds") {
        if let Ok(s) = serde_json::to_string(bounds) {
            filter_parts.push(format!("bounds: {s}"));
        }
    }
    let filter = if filter_parts.is_empty() {
        None
    } else {
        Some(filter_parts.join(" | "))
    };

    let mut children = Vec::new();
    if let Some(input) = stage.get("inputStage") {
        children.push(parse_mongo_stage(input, ns, counter));
    }
    if let Some(inputs) = stage.get("inputStages").and_then(|v| v.as_array()) {
        for sub in inputs {
            children.push(parse_mongo_stage(sub, ns, counter));
        }
    }
    if let Some(shards) = stage.get("shards").and_then(|v| v.as_array()) {
        for shard in shards {
            if let Some(exec_stages) = shard.get("executionStages") {
                children.push(parse_mongo_stage(exec_stages, ns, counter));
            }
        }
    }

    let actual_rows = json_f64(stage.get("nReturned"));
    let actual_time_ms = json_f64(stage.get("executionTimeMillisEstimate"));
    let keys_examined = json_u64(stage.get("keysExamined"));
    let docs_examined = json_u64(stage.get("docsExamined"));

    let mut extra = Vec::new();
    if let Some(dir) = stage.get("direction").and_then(|v| v.as_str()) {
        extra.push(format!("Direction: {dir}"));
    }
    if let Some(works) = json_u64(stage.get("works")) {
        extra.push(format!("Works: {works}"));
    }
    if let Some(mem) = json_u64(stage.get("memUsage")) {
        extra.push(format!("Memory: {mem} B"));
    }

    let self_time_ms = actual_time_ms.map(|total| {
        let child_sum: f64 = children.iter().filter_map(|c| c.actual_time_ms).sum();
        (total - child_sum).max(0.0)
    });

    ExplainPlanNode {
        id,
        node_type: stage_name.clone(),
        relation: ns.map(ToString::to_string),
        alias: None,
        index_name,
        scan_type: Some(stage_name),
        filter,
        startup_cost: None,
        total_cost: None,
        plan_rows: None,
        actual_rows,
        actual_time_ms,
        self_time_ms,
        actual_loops: None,
        keys_examined,
        docs_examined,
        buffers: None,
        hotspots: Vec::new(),
        extra,
        children,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::ExplainHotspotKind;

    #[test]
    fn parses_mongo_find_collscan_and_aggregate_explain_fixtures() {
        let find_fixture = r#"{
          "queryPlanner": {
            "namespace": "app.events",
            "winningPlan": {
              "stage": "SORT",
              "inputStage": { "stage": "COLLSCAN" }
            }
          },
          "executionStats": {
            "nReturned": 40,
            "executionTimeMillis": 72,
            "totalKeysExamined": 0,
            "totalDocsExamined": 12500,
            "executionStages": {
              "stage": "SORT",
              "nReturned": 40,
              "executionTimeMillisEstimate": 70,
              "memUsage": 16384,
              "inputStage": {
                "stage": "COLLSCAN",
                "filter": { "kind": "checkout" },
                "nReturned": 40,
                "executionTimeMillisEstimate": 62,
                "docsExamined": 12500
              }
            }
          }
        }"#;

        let find_resp =
            parse_mongo_explain(find_fixture, true, "q-mg-1".to_string()).expect("parse find");
        assert!(find_resp.analyzed);
        assert_eq!(find_resp.execution_time_ms, Some(72.0));
        assert_eq!(find_resp.root.node_type, "SORT");
        assert_eq!(find_resp.root.docs_examined, Some(12500));
        let collscan = &find_resp.root.children[0];
        assert_eq!(collscan.node_type, "COLLSCAN");
        assert!(collscan.hotspots.contains(&ExplainHotspotKind::SeqScan));
        assert!(collscan.hotspots.contains(&ExplainHotspotKind::SlowStage));

        let agg_fixture = r#"{
          "stages": [
            {
              "$cursor": {
                "queryPlanner": {
                  "namespace": "app.orders",
                  "winningPlan": {
                    "stage": "IXSCAN",
                    "indexName": "status_1",
                    "direction": "forward"
                  }
                },
                "executionStats": {
                  "nReturned": 300,
                  "executionTimeMillis": 8,
                  "totalKeysExamined": 300,
                  "totalDocsExamined": 300,
                  "executionStages": {
                    "stage": "FETCH",
                    "nReturned": 300,
                    "executionTimeMillisEstimate": 7,
                    "inputStage": {
                      "stage": "IXSCAN",
                      "indexName": "status_1",
                      "keysExamined": 300,
                      "nReturned": 300,
                      "executionTimeMillisEstimate": 2
                    }
                  }
                }
              }
            },
            {
              "$group": { "_id": "$status", "total": { "$sum": 1 } },
              "nReturned": 4,
              "executionTimeMillisEstimate": 9
            }
          ]
        }"#;

        let agg_resp =
            parse_mongo_explain(agg_fixture, true, "q-mg-2".to_string()).expect("parse agg");
        assert_eq!(agg_resp.root.node_type, "$group");
        assert_eq!(agg_resp.root.children[0].node_type, "FETCH");
        assert_eq!(
            agg_resp.root.children[0].children[0].index_name.as_deref(),
            Some("status_1")
        );
    }
}
