use serde::{Deserialize, Serialize};

use super::connection::EngineKind;
use super::query::SafetyAssessment;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ExplainRequest {
    pub connection_id: String,
    pub database: Option<String>,
    pub query: String,
    pub analyze: bool,
    #[serde(default)]
    pub rollback_dry_run: bool,
    pub query_id: Option<String>,
    pub confirmed_destructive_hash: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct ExplainBuffers {
    pub shared_hit: Option<u64>,
    pub shared_read: Option<u64>,
    pub shared_dirtied: Option<u64>,
    pub shared_written: Option<u64>,
    pub temp_read: Option<u64>,
    pub temp_written: Option<u64>,
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "snake_case")]
pub enum ExplainHotspotKind {
    SeqScan,
    RowEstimateSkew,
    SlowStage,
    HighCost,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExplainPlanNode {
    pub id: String,
    pub node_type: String,
    pub relation: Option<String>,
    pub alias: Option<String>,
    pub index_name: Option<String>,
    pub scan_type: Option<String>,
    pub filter: Option<String>,
    pub startup_cost: Option<f64>,
    pub total_cost: Option<f64>,
    pub plan_rows: Option<f64>,
    pub actual_rows: Option<f64>,
    pub actual_time_ms: Option<f64>,
    pub self_time_ms: Option<f64>,
    pub actual_loops: Option<u64>,
    pub keys_examined: Option<u64>,
    pub docs_examined: Option<u64>,
    pub buffers: Option<ExplainBuffers>,
    #[serde(default)]
    pub hotspots: Vec<ExplainHotspotKind>,
    #[serde(default)]
    pub extra: Vec<String>,
    #[serde(default)]
    pub children: Vec<ExplainPlanNode>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct ExplainPlanResponse {
    pub query_id: String,
    pub engine: EngineKind,
    pub analyzed: bool,
    pub rolled_back: bool,
    pub planning_time_ms: Option<f64>,
    pub execution_time_ms: Option<f64>,
    pub total_cost: Option<f64>,
    pub root: ExplainPlanNode,
    pub raw_json: String,
    #[serde(default)]
    pub warnings: Vec<String>,
    pub safety: Option<SafetyAssessment>,
}
