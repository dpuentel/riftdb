import type {
  ColumnMeta,
  ErCardinality,
  SchemaGraph,
  TableStructure,
} from "@/types";

export interface ErLayoutOptions {
  compactKeysOnly?: boolean;
  maxVisibleCols?: number;
}

export interface ErLayoutColumn {
  name: string;
  dataType: string;
  isPrimaryKey: boolean;
  isForeignKey: boolean;
  nullable: boolean;
  yOffset: number;
}

export interface ErLayoutNode {
  id: string;
  table: TableStructure;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  columns: ErLayoutColumn[];
  hiddenColumnCount: number;
  rowCountEstimate: number | null;
}

export interface ErLayoutEdge {
  id: string;
  constraintName: string;
  fromTable: string;
  toTable: string;
  fromColumns: string[];
  toColumns: string[];
  cardinality: ErCardinality;
  onDelete: string | null;
  path: string;
  startX: number;
  startY: number;
  endX: number;
  endY: number;
  labelX: number;
  labelY: number;
  labelText: string;
  isSelfRef: boolean;
}

export interface ErLayoutResult {
  nodes: ErLayoutNode[];
  edges: ErLayoutEdge[];
  width: number;
  height: number;
  autoShowLabels: boolean;
}

const CARD_WIDTH = 248;
const HEADER_HEIGHT = 32;
const ROW_HEIGHT = 21;
const CARD_PADDING_BOTTOM = 8;
const TRUNCATED_FOOTER_HEIGHT = 20;
const LAYER_GAP = 128;
const VERT_GAP = 42;
const CANVAS_PAD = 44;

function selectVisibleColumns(
  columns: ColumnMeta[],
  compactKeysOnly: boolean,
  maxVisibleCols: number,
): { visible: ColumnMeta[]; hiddenCount: number } {
  const filtered = compactKeysOnly
    ? columns.filter((c) => c.is_primary_key || c.is_foreign_key)
    : columns;
  const source = filtered.length > 0 ? filtered : columns.slice(0, 3);
  if (source.length <= maxVisibleCols) {
    return {
      visible: source,
      hiddenCount: Math.max(0, columns.length - source.length),
    };
  }
  const visible = source.slice(0, maxVisibleCols);
  return {
    visible,
    hiddenCount: Math.max(0, columns.length - visible.length),
  };
}

function getColumnAnchorY(node: ErLayoutNode, columnName: string | undefined): number {
  if (columnName) {
    const lower = columnName.toLowerCase();
    const match = node.columns.find((c) => c.name.toLowerCase() === lower);
    if (match) {
      return node.y + match.yOffset;
    }
  }
  return node.y + HEADER_HEIGHT / 2;
}

export function computeErLayout(
  graph: SchemaGraph,
  options: ErLayoutOptions = {},
): ErLayoutResult {
  const compactKeysOnly = options.compactKeysOnly ?? false;
  const maxVisibleCols = options.maxVisibleCols ?? 14;

  const tables = [...graph.tables].sort((a, b) =>
    a.name.toLowerCase().localeCompare(b.name.toLowerCase()),
  );
  const tableByLower = new Map<string, TableStructure>();
  for (const t of tables) {
    tableByLower.set(t.name.toLowerCase(), t);
  }

  // Only keep edges whose both endpoints exist inside this SchemaGraph
  const validRelationships = graph.relationships.filter(
    (rel) =>
      tableByLower.has(rel.from_table.toLowerCase()) &&
      tableByLower.has(rel.to_table.toLowerCase()),
  );

  // Build undirected adjacency and directed parent->child graph (to_table -> from_table)
  const degree = new Map<string, number>();
  const parentsOf = new Map<string, Set<string>>();
  const childrenOf = new Map<string, Set<string>>();
  for (const t of tables) {
    const k = t.name.toLowerCase();
    degree.set(k, 0);
    parentsOf.set(k, new Set());
    childrenOf.set(k, new Set());
  }

  for (const rel of validRelationships) {
    const fromKey = rel.from_table.toLowerCase();
    const toKey = rel.to_table.toLowerCase();
    degree.set(fromKey, (degree.get(fromKey) ?? 0) + 1);
    degree.set(toKey, (degree.get(toKey) ?? 0) + 1);
    if (fromKey !== toKey) {
      parentsOf.get(fromKey)?.add(toKey);
      childrenOf.get(toKey)?.add(fromKey);
    }
  }

  const connectedKeys = tables
    .map((t) => t.name.toLowerCase())
    .filter((k) => (degree.get(k) ?? 0) > 0);
  const isolatedKeys = tables
    .map((t) => t.name.toLowerCase())
    .filter((k) => (degree.get(k) ?? 0) === 0);

  // Compute topological layers (referenced parents at lower layers, children to the right)
  const layerByKey = new Map<string, number>();
  const inDegree = new Map<string, number>();
  const queue: string[] = [];

  for (const key of connectedKeys) {
    const count = parentsOf.get(key)?.size ?? 0;
    inDegree.set(key, count);
    if (count === 0) {
      layerByKey.set(key, 0);
      queue.push(key);
    }
  }

  let head = 0;
  while (head < queue.length) {
    const curr = queue[head++]!;
    const currLayer = layerByKey.get(curr) ?? 0;
    for (const child of childrenOf.get(curr) ?? []) {
      const nextLayer = Math.max(layerByKey.get(child) ?? 0, currLayer + 1);
      layerByKey.set(child, nextLayer);
      const rem = (inDegree.get(child) ?? 0) - 1;
      inDegree.set(child, rem);
      if (rem === 0) {
        queue.push(child);
      }
    }
  }

  // Assign cycle members cleanly if any cycle remains
  for (const key of connectedKeys) {
    if (!layerByKey.has(key)) {
      const parentLayers = Array.from(parentsOf.get(key) ?? [])
        .map((p) => layerByKey.get(p))
        .filter((v): v is number => v !== undefined);
      const layer =
        parentLayers.length > 0 ? Math.max(...parentLayers) + 1 : 1;
      layerByKey.set(key, layer);
    }
  }

  // Group into layer buckets and sort within each layer by parent/barycenter order to reduce crossings
  const maxLayer = connectedKeys.reduce(
    (acc, k) => Math.max(acc, layerByKey.get(k) ?? 0),
    0,
  );
  const layers: string[][] = Array.from(
    { length: connectedKeys.length > 0 ? maxLayer + 1 : 0 },
    () => [],
  );
  for (const k of connectedKeys) {
    const l = layerByKey.get(k) ?? 0;
    layers[l]?.push(k);
  }

  // Track Y-order index per layer for barycenter sorting
  const orderInLayer = new Map<string, number>();
  if (layers[0]) {
    layers[0].sort((a, b) => a.localeCompare(b));
    layers[0].forEach((k, idx) => orderInLayer.set(k, idx));
  }
  for (let l = 1; l < layers.length; l += 1) {
    const bucket = layers[l]!;
    bucket.sort((a, b) => {
      const avgOrder = (key: string) => {
        const ps = Array.from(parentsOf.get(key) ?? []).filter((p) =>
          orderInLayer.has(p),
        );
        if (ps.length === 0) return Number.MAX_SAFE_INTEGER;
        return (
          ps.reduce((sum, p) => sum + (orderInLayer.get(p) ?? 0), 0) / ps.length
        );
      };
      const diff = avgOrder(a) - avgOrder(b);
      return diff !== 0 ? diff : a.localeCompare(b);
    });
    bucket.forEach((k, idx) => orderInLayer.set(k, idx));
  }

  // Pre-compute node dimensions & column row offsets
  const prebuildNode = (
    table: TableStructure,
    x: number,
    y: number,
    layer: number,
  ): ErLayoutNode => {
    const { visible, hiddenCount } = selectVisibleColumns(
      table.columns,
      compactKeysOnly,
      maxVisibleCols,
    );
    const cols: ErLayoutColumn[] = visible.map((c, idx) => ({
      name: c.name,
      dataType: c.data_type,
      isPrimaryKey: c.is_primary_key,
      isForeignKey: c.is_foreign_key,
      nullable: c.nullable,
      yOffset: HEADER_HEIGHT + idx * ROW_HEIGHT + ROW_HEIGHT / 2,
    }));
    const height =
      HEADER_HEIGHT +
      Math.max(cols.length, 1) * ROW_HEIGHT +
      (hiddenCount > 0 ? TRUNCATED_FOOTER_HEIGHT : 0) +
      CARD_PADDING_BOTTOM;

    return {
      id: table.name,
      table,
      x,
      y,
      width: CARD_WIDTH,
      height,
      layer,
      columns: cols,
      hiddenColumnCount: hiddenCount,
      rowCountEstimate: table.row_count_estimate,
    };
  };

  // Position connected nodes in layer columns; split very tall columns into sub-columns if needed (> 8 tables)
  const MAX_PER_COLUMN = 8;
  const columnBuckets: string[][] = [];
  for (const layerKeys of layers) {
    for (let i = 0; i < layerKeys.length; i += MAX_PER_COLUMN) {
      columnBuckets.push(layerKeys.slice(i, i + MAX_PER_COLUMN));
    }
  }

  const nodeByLower = new Map<string, ErLayoutNode>();
  const nodes: ErLayoutNode[] = [];
  let maxConnectedBottom = CANVAS_PAD;
  let maxRight = CANVAS_PAD + CARD_WIDTH;

  columnBuckets.forEach((bucket, colIdx) => {
    const x = CANVAS_PAD + colIdx * (CARD_WIDTH + LAYER_GAP);
    let y = CANVAS_PAD;
    for (const key of bucket) {
      const table = tableByLower.get(key)!;
      const node = prebuildNode(table, x, y, layerByKey.get(key) ?? colIdx);
      nodes.push(node);
      nodeByLower.set(key, node);
      y += node.height + VERT_GAP;
      maxConnectedBottom = Math.max(maxConnectedBottom, y - VERT_GAP);
      maxRight = Math.max(maxRight, x + CARD_WIDTH);
    }
  });

  // Arrange isolated tables cleanly in a compact grid below connected components
  if (isolatedKeys.length > 0) {
    const gridCols = Math.max(
      4,
      Math.min(6, Math.ceil(Math.sqrt(isolatedKeys.length))),
    );
    let gridY =
      nodes.length > 0 ? maxConnectedBottom + VERT_GAP * 1.4 : CANVAS_PAD;

    for (let rowStart = 0; rowStart < isolatedKeys.length; rowStart += gridCols) {
      const slice = isolatedKeys.slice(rowStart, rowStart + gridCols);
      let rowHeight = 0;
      slice.forEach((key, colOffset) => {
        const table = tableByLower.get(key)!;
        const x = CANVAS_PAD + colOffset * (CARD_WIDTH + 64);
        const node = prebuildNode(table, x, gridY, -1);
        nodes.push(node);
        nodeByLower.set(key, node);
        rowHeight = Math.max(rowHeight, node.height);
        maxRight = Math.max(maxRight, x + CARD_WIDTH);
      });
      gridY += rowHeight + VERT_GAP;
    }
  }

  const maxBottom = nodes.reduce(
    (acc, n) => Math.max(acc, n.y + n.height),
    CANVAS_PAD + 200,
  );

  // Count parallel relationships between unordered pairs for clean offset spacing
  const pairCounts = new Map<string, number>();
  for (const rel of validRelationships) {
    const a = rel.from_table.toLowerCase();
    const b = rel.to_table.toLowerCase();
    const pairKey = a < b ? `${a}::${b}` : `${b}::${a}`;
    pairCounts.set(pairKey, (pairCounts.get(pairKey) ?? 0) + 1);
  }
  const pairSeen = new Map<string, number>();

  const edges: ErLayoutEdge[] = validRelationships.map((rel) => {
    const fromNode = nodeByLower.get(rel.from_table.toLowerCase())!;
    const toNode = nodeByLower.get(rel.to_table.toLowerCase())!;
    const a = rel.from_table.toLowerCase();
    const b = rel.to_table.toLowerCase();
    const pairKey = a < b ? `${a}::${b}` : `${b}::${a}`;
    const totalParallel = pairCounts.get(pairKey) ?? 1;
    const slot = pairSeen.get(pairKey) ?? 0;
    pairSeen.set(pairKey, slot + 1);
    const spread = (slot - (totalParallel - 1) / 2) * 16;

    const rawStartY = getColumnAnchorY(fromNode, rel.from_columns[0]);
    const rawEndY = getColumnAnchorY(toNode, rel.to_columns[0]);
    const isSelfRef = fromNode.id === toNode.id;

    let startX: number;
    let startY: number;
    let endX: number;
    let endY: number;
    let path: string;
    let labelX: number;
    let labelY: number;

    if (isSelfRef) {
      startX = fromNode.x + fromNode.width;
      startY = rawStartY;
      endX = toNode.x + toNode.width;
      endY = rawEndY === rawStartY ? rawStartY + 18 : rawEndY;
      const loopOut = 48 + Math.abs(spread);
      path = `M ${startX} ${startY} C ${startX + loopOut} ${startY}, ${endX + loopOut} ${endY}, ${endX} ${endY}`;
      labelX = startX + loopOut - 6;
      labelY = (startY + endY) / 2;
    } else if (toNode.x + toNode.width <= fromNode.x) {
      // Target is cleanly to the left of source
      startX = fromNode.x;
      startY = rawStartY + spread * 0.35;
      endX = toNode.x + toNode.width;
      endY = rawEndY + spread * 0.35;
      const dx = Math.max(44, Math.abs(startX - endX) * 0.48);
      path = `M ${startX} ${startY} C ${startX - dx} ${startY}, ${endX + dx} ${endY}, ${endX} ${endY}`;
      labelX = (startX + endX) / 2;
      labelY = (startY + endY) / 2 + spread * 0.65 - 6;
    } else if (fromNode.x + fromNode.width <= toNode.x) {
      // Source is to the left of target
      startX = fromNode.x + fromNode.width;
      startY = rawStartY + spread * 0.35;
      endX = toNode.x;
      endY = rawEndY + spread * 0.35;
      const dx = Math.max(44, Math.abs(endX - startX) * 0.48);
      path = `M ${startX} ${startY} C ${startX + dx} ${startY}, ${endX - dx} ${endY}, ${endX} ${endY}`;
      labelX = (startX + endX) / 2;
      labelY = (startY + endY) / 2 + spread * 0.65 - 6;
    } else {
      // Same vertical column: arc cleanly around the right side so curves don't pass through cards
      startX = fromNode.x + fromNode.width;
      startY = rawStartY;
      endX = toNode.x + toNode.width;
      endY = rawEndY;
      const bow = 48 + Math.min(80, Math.abs(endY - startY) * 0.25) + slot * 16;
      path = `M ${startX} ${startY} C ${startX + bow} ${startY}, ${endX + bow} ${endY}, ${endX} ${endY}`;
      labelX = startX + bow * 0.72;
      labelY = (startY + endY) / 2;
    }

    const cardinalityBadge = rel.cardinality === "one_to_one" ? "1:1" : "N:1";
    const colLabel =
      rel.from_columns.length > 0 ? `${rel.from_columns[0]} (${cardinalityBadge})` : cardinalityBadge;

    return {
      id: rel.id,
      constraintName: rel.constraint_name,
      fromTable: rel.from_table,
      toTable: rel.to_table,
      fromColumns: rel.from_columns,
      toColumns: rel.to_columns,
      cardinality: rel.cardinality,
      onDelete: rel.on_delete,
      path,
      startX,
      startY,
      endX,
      endY,
      labelX,
      labelY,
      labelText: colLabel,
      isSelfRef,
    };
  });

  const width = Math.max(760, maxRight + CANVAS_PAD + 64);
  const height = Math.max(500, maxBottom + CANVAS_PAD);

  return {
    nodes,
    edges,
    width,
    height,
    autoShowLabels: edges.length <= 25,
  };
}
