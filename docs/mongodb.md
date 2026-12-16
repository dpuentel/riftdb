# MongoDB Workflow

RiftDB connects natively using the official Rust `mongodb` driver — no external `mongosh` binary required.

## Browsing & Schema Sampling

- Expand databases and collections inside the sidebar explorer to inspect document counts, inferred field paths, and BSON types sampled natively from the collection.
- Open a collection to browse documents with paginated filters, projections, sort specifications, and limit controls.

## Native Rust MQL Parser

Queries typed into the MongoDB editor support familiar shell-like collection calls parsed natively in Rust:

```js
db.users.find({ status: "active", age: { $gte: 18 } }).sort({ createdAt: -1 }).limit(50)
db.orders.aggregate([{ $match: { paid: true } }, { $group: { _id: "$currency", total: { $sum: "$amount" } } }])
db.sessions.countDocuments({ expired: false })
```

Both single-statement queries and relaxed JSON/MQL object literals are normalized, classified against Read-Only / Destructive safety policies in Rust, and executed with cancellation support.

## Result Views & `_id`-Anchored Staging

Switch instantaneously between three result presentations for any MongoDB response:

- **Table View:** Flattens top-level BSON fields into aligned DataGrid columns while keeping nested objects/arrays inspectable.
- **JSON Tree:** Collapsible hierarchical viewer preserving BSON types (`ObjectId`, `ISODate`, `Decimal128`, `Long`, `Binary`).
- **Raw EJSON:** Formatted Extended JSON ready for clipboard copy or export.

When editing documents inline, changes are anchored strictly by `_id` and queued in the **Staging Drawer**, previewed as structured `$set` / `insertOne` / `deleteOne` operations before committing.

## Visual Explain (`queryPlanner` & `executionStats`)

Click **Explain** in the MongoDB query toolbar to inspect `explain` output as a visual stage tree:

- Supports `find`, `findOne`, `aggregate`, `countDocuments`, `distinct`, `updateOne`/`updateMany`, and `deleteOne`/`deleteMany`.
- Choose **Explain (Plan Only)** (`queryPlanner`) or **Explain Analyze (Execute)** (`executionStats` with `keysExamined`, `docsExamined`, `nReturned`, and `executionTimeMillisEstimate`), highlighting `COLLSCAN` and slow stages while enforcing `Read-Only` and `Staging`/`Prod` guardrails.
