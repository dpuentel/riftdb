use serde_json::Value;

use crate::error::{RiftError, RiftResult};
use crate::models::{EngineKind, ExplainPlanNode, ExplainPlanResponse};

use super::{annotate_hotspots, json_f64, json_u64};

pub fn parse_mysql_explain(
    engine: EngineKind,
    raw_json: &str,
    analyzed: bool,
    rolled_back: bool,
    query_id: String,
    warnings: Vec<String>,
) -> RiftResult<ExplainPlanResponse> {
    let parsed: Value = serde_json::from_str(raw_json).map_err(|e| {
        RiftError::QueryExecution(format!("Failed parsing MySQL/MariaDB EXPLAIN JSON: {e}"))
    })?;

    let mut counter = 0usize;
    let mut root = if let Some(qb) = parsed.get("query_block") {
        parse_query_block(qb, &mut counter)
    } else {
        ExplainPlanNode {
            id: "my-node-1".to_string(),
            node_type: "Query Plan".to_string(),
            relation: None,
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
    };

    let root_exec = root.actual_time_ms;
    let root_cost = root.total_cost;
    annotate_hotspots(&mut root, root_exec, root_cost);

    let pretty_raw = serde_json::to_string_pretty(&parsed).unwrap_or_else(|_| raw_json.to_string());

    Ok(ExplainPlanResponse {
        query_id,
        engine,
        analyzed,
        rolled_back,
        planning_time_ms: None,
        execution_time_ms: root_exec,
        total_cost: root_cost,
        root,
        raw_json: pretty_raw,
        warnings,
        safety: None,
    })
}

fn next_id(counter: &mut usize) -> String {
    *counter += 1;
    format!("my-node-{}", *counter)
}

fn parse_query_block(qb: &Value, counter: &mut usize) -> ExplainPlanNode {
    let id = next_id(counter);
    let select_id = qb.get("select_id").and_then(|v| v.as_u64());
    let cost_info = qb.get("cost_info");
    let total_cost = cost_info.and_then(|c| json_f64(c.get("query_cost")));
    let actual_time_ms = json_f64(qb.get("r_total_time_ms"));

    let mut children = Vec::new();
    let mut current_op_nodes: Vec<(&str, &Value)> = Vec::new();
    for key in [
        "ordering_operation",
        "grouping_operation",
        "duplicates_removal",
        "buffer_result",
        "filesort",
        "temporary_table",
    ] {
        if let Some(op_val) = qb.get(key) {
            current_op_nodes.push((key, op_val));
        }
    }

    // Extract inner plan children from the innermost wrapper or directly from query_block
    let inner_source = current_op_nodes
        .last()
        .map(|(_, v)| *v)
        .unwrap_or(qb);

    collect_mysql_children(inner_source, &mut children, counter);
    if inner_source != qb {
        collect_mysql_children(qb, &mut children, counter);
    }

    // Wrap with any outer operation nodes (e.g. ordering_operation / filesort)
    if !current_op_nodes.is_empty() {
        let (first_key, first_val) = current_op_nodes[0];
        let mut op_node = build_operation_node(first_key, first_val, children, counter);
        if op_node.total_cost.is_none() {
            op_node.total_cost = total_cost;
        }
        if op_node.actual_time_ms.is_none() {
            op_node.actual_time_ms = actual_time_ms;
        }
        return op_node;
    }

    if children.len() == 1 {
        let mut only = children.remove(0);
        if only.total_cost.is_none() {
            only.total_cost = total_cost;
        }
        if only.actual_time_ms.is_none() {
            only.actual_time_ms = actual_time_ms;
        }
        return only;
    }

    let mut extra = Vec::new();
    if let Some(sid) = select_id {
        extra.push(format!("select_id: {sid}"));
    }

    ExplainPlanNode {
        id,
        node_type: select_id
            .map(|sid| format!("Query Block #{sid}"))
            .unwrap_or_else(|| "Query Block".to_string()),
        relation: None,
        alias: None,
        index_name: None,
        scan_type: None,
        filter: None,
        startup_cost: None,
        total_cost,
        plan_rows: None,
        actual_rows: json_f64(qb.get("r_rows")),
        actual_time_ms,
        self_time_ms: None,
        actual_loops: json_u64(qb.get("r_loops")),
        keys_examined: None,
        docs_examined: None,
        buffers: None,
        hotspots: Vec::new(),
        extra,
        children,
    }
}

fn build_operation_node(
    key: &str,
    val: &Value,
    children: Vec<ExplainPlanNode>,
    counter: &mut usize,
) -> ExplainPlanNode {
    let uses_temp = val
        .get("using_temporary_table")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let uses_filesort = val
        .get("using_filesort")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let node_type = match key {
        "ordering_operation" | "filesort" => {
            if uses_temp {
                "Sort (Temp Table + Filesort)".to_string()
            } else if uses_filesort || key == "filesort" {
                "Sort (Filesort)".to_string()
            } else {
                "Ordering Operation".to_string()
            }
        }
        "grouping_operation" => "Aggregate / Group By".to_string(),
        "duplicates_removal" => "Distinct / Duplicate Removal".to_string(),
        "temporary_table" => "Materialize Temporary Table".to_string(),
        "buffer_result" => "Buffer Result".to_string(),
        other => other.to_string(),
    };

    let mut extra = Vec::new();
    if uses_temp {
        extra.push("Using temporary table".to_string());
    }
    if uses_filesort {
        extra.push("Using filesort".to_string());
    }

    let cost_info = val.get("cost_info");
    let total_cost = cost_info.and_then(|c| {
        json_f64(c.get("sort_cost")).or_else(|| json_f64(c.get("query_cost")))
    });

    ExplainPlanNode {
        id: next_id(counter),
        node_type,
        relation: None,
        alias: None,
        index_name: None,
        scan_type: None,
        filter: None,
        startup_cost: None,
        total_cost,
        plan_rows: None,
        actual_rows: json_f64(val.get("r_rows")),
        actual_time_ms: json_f64(val.get("r_total_time_ms")),
        self_time_ms: None,
        actual_loops: json_u64(val.get("r_loops")),
        keys_examined: None,
        docs_examined: None,
        buffers: None,
        hotspots: Vec::new(),
        extra,
        children,
    }
}

fn collect_mysql_children(
    container: &Value,
    out: &mut Vec<ExplainPlanNode>,
    counter: &mut usize,
) {
    if let Some(table_val) = container.get("table") {
        out.push(parse_table_node(table_val, counter));
    }

    if let Some(nested) = container.get("nested_loop").and_then(|v| v.as_array()) {
        let mut loop_children = Vec::new();
        for item in nested {
            if let Some(tbl) = item.get("table") {
                loop_children.push(parse_table_node(tbl, counter));
            } else if item.get("query_block").is_some() {
                loop_children.push(parse_query_block(&item["query_block"], counter));
            }
        }
        if loop_children.len() > 1 {
            let total_time = loop_children
                .iter()
                .filter_map(|c| c.actual_time_ms)
                .reduce(f64::max);
            let total_cost = loop_children
                .iter()
                .filter_map(|c| c.total_cost)
                .max_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
            out.push(ExplainPlanNode {
                id: next_id(counter),
                node_type: "Nested Loop Join".to_string(),
                relation: None,
                alias: None,
                index_name: None,
                scan_type: None,
                filter: None,
                startup_cost: None,
                total_cost,
                plan_rows: None,
                actual_rows: None,
                actual_time_ms: total_time,
                self_time_ms: None,
                actual_loops: None,
                keys_examined: None,
                docs_examined: None,
                buffers: None,
                hotspots: Vec::new(),
                extra: Vec::new(),
                children: loop_children,
            });
        } else {
            out.extend(loop_children);
        }
    }

    if let Some(union_res) = container.get("union_result") {
        let mut union_children = Vec::new();
        if let Some(specs) = union_res.get("query_specifications").and_then(|v| v.as_array()) {
            for spec in specs {
                if let Some(qb) = spec.get("query_block") {
                    union_children.push(parse_query_block(qb, counter));
                }
            }
        }
        out.push(ExplainPlanNode {
            id: next_id(counter),
            node_type: "Union Result".to_string(),
            relation: None,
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
            children: union_children,
        });
    }

    if let Some(subqueries) = container
        .get("attached_subqueries")
        .and_then(|v| v.as_array())
    {
        for sub in subqueries {
            if let Some(qb) = sub.get("query_block") {
                out.push(parse_query_block(qb, counter));
            }
        }
    }
}

fn parse_table_node(tbl: &Value, counter: &mut usize) -> ExplainPlanNode {
    let id = next_id(counter);
    let table_name = tbl
        .get("table_name")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let access_type = tbl
        .get("access_type")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let key = tbl
        .get("key")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);

    let node_type = match access_type.as_deref() {
        Some("ALL") => "Table Scan (ALL)".to_string(),
        Some("index") => "Full Index Scan (index)".to_string(),
        Some("range") => "Index Range Scan (range)".to_string(),
        Some("ref") | Some("eq_ref") | Some("const") | Some("system") => {
            format!("Index Lookup ({})", access_type.as_deref().unwrap_or("ref"))
        }
        Some(other) => format!("Table Access ({other})"),
        None => "Table Access".to_string(),
    };

    let cost_info = tbl.get("cost_info");
    let read_cost = cost_info.and_then(|c| json_f64(c.get("read_cost")));
    let eval_cost = cost_info.and_then(|c| json_f64(c.get("eval_cost")));
    let prefix_cost = cost_info.and_then(|c| json_f64(c.get("prefix_cost")));
    let total_cost = prefix_cost.or_else(|| match (read_cost, eval_cost) {
        (Some(r), Some(e)) => Some(r + e),
        (Some(r), None) => Some(r),
        _ => json_f64(tbl.get("cost")),
    });

    let plan_rows = json_f64(tbl.get("rows_examined_per_scan"))
        .or_else(|| json_f64(tbl.get("rows_produced_per_join")))
        .or_else(|| json_f64(tbl.get("rows")));
    let actual_rows = json_f64(tbl.get("r_rows"));
    let actual_loops = json_u64(tbl.get("r_loops"));
    let actual_time_ms = json_f64(tbl.get("r_total_time_ms"));

    let mut filter_parts = Vec::new();
    if let Some(cond) = tbl.get("attached_condition").and_then(|v| v.as_str()) {
        filter_parts.push(cond.to_string());
    }
    if let Some(refs) = tbl.get("ref").and_then(|v| v.as_array()) {
        let ref_strs: Vec<&str> = refs.iter().filter_map(|v| v.as_str()).collect();
        if !ref_strs.is_empty() {
            filter_parts.push(format!("ref: {}", ref_strs.join(", ")));
        }
    }
    let filter = if filter_parts.is_empty() {
        None
    } else {
        Some(filter_parts.join(" | "))
    };

    let mut extra = Vec::new();
    if let Some(filtered) = json_f64(tbl.get("filtered")) {
        extra.push(format!("Filtered: {filtered:.1}%"));
    }
    if let Some(r_filtered) = json_f64(tbl.get("r_filtered")) {
        extra.push(format!("Actual Filtered: {r_filtered:.1}%"));
    }
    if let Some(possible) = tbl.get("possible_keys").and_then(|v| v.as_array()) {
        let keys: Vec<&str> = possible.iter().filter_map(|v| v.as_str()).collect();
        if !keys.is_empty() {
            extra.push(format!("Possible Keys: {}", keys.join(", ")));
        }
    }
    if tbl
        .get("using_index")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
    {
        extra.push("Using index (covering)".to_string());
    }

    let mut children = Vec::new();
    if let Some(mat) = tbl.get("materialized_from_subquery") {
        if let Some(qb) = mat.get("query_block") {
            children.push(parse_query_block(qb, counter));
        }
    }

    ExplainPlanNode {
        id,
        node_type,
        relation: table_name,
        alias: None,
        index_name: key,
        scan_type: access_type,
        filter,
        startup_cost: read_cost,
        total_cost,
        plan_rows,
        actual_rows,
        actual_time_ms,
        self_time_ms: actual_time_ms,
        actual_loops,
        keys_examined: None,
        docs_examined: None,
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
    fn parses_mysql8_and_mariadb_explain_json_fixtures() {
        let mysql_fixture = r#"{
          "query_block": {
            "select_id": 1,
            "cost_info": { "query_cost": "184.50" },
            "ordering_operation": {
              "using_filesort": true,
              "nested_loop": [
                {
                  "table": {
                    "table_name": "orders",
                    "access_type": "ALL",
                    "rows_examined_per_scan": 1200,
                    "filtered": "10.00",
                    "cost_info": {
                      "read_cost": "10.00",
                      "eval_cost": "120.00",
                      "prefix_cost": "130.00"
                    },
                    "attached_condition": "(`orders`.`status` = 'pending')"
                  }
                },
                {
                  "table": {
                    "table_name": "users",
                    "access_type": "eq_ref",
                    "possible_keys": ["PRIMARY"],
                    "key": "PRIMARY",
                    "ref": ["app.orders.user_id"],
                    "rows_examined_per_scan": 1,
                    "filtered": "100.00",
                    "cost_info": {
                      "read_cost": "20.00",
                      "eval_cost": "10.00",
                      "prefix_cost": "184.50"
                    }
                  }
                }
              ]
            }
          }
        }"#;

        let mysql_resp = parse_mysql_explain(
            EngineKind::Mysql,
            mysql_fixture,
            false,
            false,
            "q-my".to_string(),
            Vec::new(),
        )
        .expect("parse mysql explain");
        assert_eq!(mysql_resp.total_cost, Some(184.5));
        assert_eq!(mysql_resp.root.node_type, "Sort (Filesort)");
        let join = &mysql_resp.root.children[0];
        assert_eq!(join.node_type, "Nested Loop Join");
        let orders = &join.children[0];
        assert_eq!(orders.node_type, "Table Scan (ALL)");
        assert!(orders.hotspots.contains(&ExplainHotspotKind::SeqScan));

        let mariadb_fixture = r#"{
          "query_block": {
            "select_id": 1,
            "r_loops": 1,
            "r_total_time_ms": 82.4,
            "table": {
              "table_name": "events",
              "access_type": "ALL",
              "rows": 20,
              "r_loops": 1,
              "r_rows": 4500,
              "r_total_time_ms": 81.9,
              "r_filtered": 45.0,
              "attached_condition": "events.kind = 'click'"
            }
          }
        }"#;

        let ma_resp = parse_mysql_explain(
            EngineKind::Mariadb,
            mariadb_fixture,
            true,
            false,
            "q-ma".to_string(),
            Vec::new(),
        )
        .expect("parse mariadb analyze");
        assert!(ma_resp.analyzed);
        assert_eq!(ma_resp.execution_time_ms, Some(81.9));
        assert_eq!(ma_resp.root.actual_rows, Some(4500.0));
        assert!(ma_resp.root.hotspots.contains(&ExplainHotspotKind::SeqScan));
        assert!(ma_resp
            .root
            .hotspots
            .contains(&ExplainHotspotKind::RowEstimateSkew));
        assert!(ma_resp
            .root
            .hotspots
            .contains(&ExplainHotspotKind::SlowStage));
    }
}
