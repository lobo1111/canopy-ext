export interface DagLayoutInputNode {
  id: string;
  label: string;
}

export interface DagLayoutInputEdge {
  id: string;
  from: string;
  to: string;
  isBackEdge?: boolean;
  route?: string;
}

export interface DagLayoutNode {
  id: string;
  label: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
}

export interface DagLayoutEdge {
  id: string;
  from: string;
  to: string;
  isBackEdge: boolean;
  route?: string;
  points: Array<{ x: number; y: number }>;
}

export interface DagLayoutResult {
  nodes: DagLayoutNode[];
  edges: DagLayoutEdge[];
  width: number;
  height: number;
}

const NODE_WIDTH = 132;
const NODE_HEIGHT = 38;
const H_GAP = 56;
const V_GAP = 28;
const PAD = 24;

// Alternate stable barycenter sweeps. Retain the best ordering because a
// sweep that improves one gap can introduce crossings in the opposite gap.
function orderLayers(rows: string[][], layer: Map<string, number>, edges: DagLayoutInputEdge[]) {
  const parents = new Map<string, string[]>();
  const children = new Map<string, string[]>();
  const rank = new Map<string, number>();
  for (const row of rows) row.forEach((id, i) => {
    parents.set(id, []);
    children.set(id, []);
    rank.set(id, i);
  });
  for (const { from, to } of edges) {
    if (layer.get(to)! !== layer.get(from)! + 1) continue;
    parents.get(to)!.push(from);
    children.get(from)!.push(to);
  }

  // Count inversions against earlier sources only, excluding shared endpoints.
  function crossings(columns = rows) {
    let count = 0;
    for (const row of columns) {
      const seen = new Map<number, number>();
      for (const id of row) {
        const targets = children.get(id)!.map(to => rank.get(to)!);
        for (const target of targets) {
          for (const [prior, n] of seen) if (prior > target) count += n;
        }
        for (const target of targets) seen.set(target, (seen.get(target) ?? 0) + 1);
      }
    }
    return count;
  }

  let minimum = crossings();
  if (!minimum) return;
  let best = rows.map(row => row.slice());
  let stable = 0;
  for (let pass = 0; pass < 12 && minimum && stable < 2; pass++) {
    const neighbors = pass % 2 ? children : parents;
    let changed = false;
    for (const row of pass % 2 ? rows.slice().reverse() : rows) {
      const center = new Map<string, number>();
      for (const id of row) {
        const adjacent = neighbors.get(id)!;
        center.set(id, adjacent.length
          ? adjacent.reduce((sum, other) => sum + rank.get(other)!, 0) / adjacent.length
          : rank.get(id)!);
      }
      row.sort((a, b) => center.get(a)! - center.get(b)! || a.localeCompare(b));
      row.forEach((id, i) => {
        if (rank.get(id) !== i) changed = true;
        rank.set(id, i);
      });
    }
    stable = changed ? 0 : stable + 1;
    const score = crossings();
    if (score < minimum) {
      minimum = score;
      best = rows.map(row => row.slice());
    }
  }
  // Sweeps can stall on tied barycenters. Search small layers together,
  // pruning as soon as the already fixed gaps cannot improve the result.
  let budget = 10000;
  function search(column: number, offset: number, score: number): void {
    if (!minimum || --budget < 0 || score >= minimum) return;
    if (column === rows.length) {
      minimum = score;
      best = rows.map(row => row.slice());
      return;
    }
    const row = rows[column];
    if (offset === row.length) {
      row.forEach((id, i) => rank.set(id, i));
      const gap = column ? crossings([rows[column - 1]]) : 0;
      search(column + 1, 0, score + gap);
      return;
    }
    for (let i = offset; i < row.length && minimum && budget > 0; i++) {
      [row[offset], row[i]] = [row[i], row[offset]];
      rank.set(row[offset], offset);
      rank.set(row[i], i);
      search(column, offset + 1, score);
      [row[offset], row[i]] = [row[i], row[offset]];
      rank.set(row[offset], offset);
      rank.set(row[i], i);
    }
  }
  if (minimum && layer.size <= 40 && edges.length <= 80) search(0, 0, 0);
  rows.forEach((row, i) => row.splice(0, row.length, ...best[i]));
}

/**
 * Deterministic layered DAG layout (Sugiyama-lite):
 * - topological layers ignoring back-edges, drawn top to bottom
 * - left-to-right rows within a layer
 * - ordered ports and exterior left/right return lanes
 */
export function computeDAGLayout(
  nodes: DagLayoutInputNode[],
  edges: DagLayoutInputEdge[],
): DagLayoutResult {
  const nodeIds = new Set(nodes.map((n) => n.id));
  const forwardEdges = edges.filter(
    (e) => nodeIds.has(e.from) && nodeIds.has(e.to) && !e.isBackEdge,
  );
  const allEdges = edges.filter((e) => nodeIds.has(e.from) && nodeIds.has(e.to));

  const indegree = new Map<string, number>();
  const outgoing = new Map<string, string[]>();
  for (const node of nodes) {
    indegree.set(node.id, 0);
    outgoing.set(node.id, []);
  }
  for (const edge of forwardEdges) {
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1);
    outgoing.get(edge.from)?.push(edge.to);
  }

  const layer = new Map<string, number>();
  const queue = nodes
    .filter((n) => (indegree.get(n.id) ?? 0) === 0)
    .map((n) => n.id);
  for (const id of queue) {
    layer.set(id, 0);
  }

  const remaining = new Map(indegree);
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++];
    const nextLayer = (layer.get(id) ?? 0) + 1;
    for (const to of outgoing.get(id) ?? []) {
      const next = (remaining.get(to) ?? 1) - 1;
      remaining.set(to, next);
      layer.set(to, Math.max(layer.get(to) ?? 0, nextLayer));
      if (next === 0) {
        queue.push(to);
      }
    }
  }

  // Cycles / unreachable nodes fall into layer 0+.
  for (const node of nodes) {
    if (!layer.has(node.id)) {
      layer.set(node.id, 0);
    }
  }

  const byLayer = new Map<number, string[]>();
  for (const node of nodes) {
    const l = layer.get(node.id) ?? 0;
    const list = byLayer.get(l) ?? [];
    list.push(node.id);
    byLayer.set(l, list);
  }

  const rows = [...byLayer.entries()].sort(([a], [b]) => a - b).map(([, ids]) => ids);
  const metadata = new Map(nodes.map(node => [node.id, node]));
  for (const row of rows) {
    row.sort((a, b) => metadata.get(a)!.label.localeCompare(metadata.get(b)!.label) || a.localeCompare(b));
  }

  // Reserve a vertical corridor in each skipped row. Only the ordering
  // pass sees the extra vertices, never the canvas or inspector.
  allEdges.sort((a, b) => a.id.localeCompare(b.id));
  const links: DagLayoutInputEdge[] = [];
  const paths = new Map<string, string[]>();
  const returns: DagLayoutInputEdge[] = [];
  const incoming = new Map<string, DagLayoutInputEdge[]>();
  const leaving = new Map<string, DagLayoutInputEdge[]>();
  for (const edge of allEdges) {
    const start = layer.get(edge.from)!;
    const end = layer.get(edge.to)!;
    if (edge.isBackEdge || end <= start) {
      returns.push(edge);
      continue;
    }
    const path = [edge.from];
    for (let l = start + 1; l < end; l++) {
      let key = '@' + links.length;
      while (layer.has(key)) key += '@';
      layer.set(key, l);
      rows[l].push(key);
      path.push(key);
      links.push({ id: edge.id, from: path[path.length - 2], to: key });
    }
    links.push({ id: edge.id, from: path[path.length - 1], to: edge.to });
    path.push(edge.to);
    paths.set(edge.id, path);
  }
  orderLayers(rows, layer, links);
  for (const link of links) {
    if (!leaving.has(link.from)) leaving.set(link.from, []);
    if (!incoming.has(link.to)) incoming.set(link.to, []);
    leaving.get(link.from)!.push(link);
    incoming.get(link.to)!.push(link);
  }

  const height = Math.max(NODE_HEIGHT, ...[...incoming.values(), ...leaving.values()].map(list => 14 * list.length + 10));
  const colPitch = NODE_WIDTH + H_GAP;
  const rowPitch = height + V_GAP;
  const count = Math.max(1, ...rows.map(row => row.length));
  const body = count * colPitch - H_GAP;
  const lanes = [0, 0];
  const sides = new Map<string, number>();
  for (const edge of returns) {
    // Prefer exposed faces, balancing equally clear routes on the left and right.
    const costs = lanes.map((_, side) => [edge.from, edge.to].reduce((cost, id) => {
      const row = rows[layer.get(id)!];
      const index = row.indexOf(id);
      return cost + (side ? row.length - index - 1 : index);
    }, 0));
    const side = costs[0] === costs[1] ? Number(lanes[0] > lanes[1]) : Number(costs[0] > costs[1]);
    sides.set(edge.id, side);
    lanes[side]++;
  }
  const left = PAD + 20 * lanes[0];
  const positioned = new Map<string, DagLayoutNode>();
  rows.forEach((row, l) => row.forEach((id, i) => {
    positioned.set(id, {
      id, label: metadata.get(id)?.label ?? id, layer: l,
      x: left + ((count - row.length) / 2 + i) * colPitch,
      y: PAD + l * rowPitch,
      width: NODE_WIDTH, height,
    });
  }));

  function ports(groups: Map<string, DagLayoutInputEdge[]>, opposite: 'from' | 'to') {
    const result = new Map<string, number>();
    for (const [id, group] of groups) {
      if (!metadata.has(id)) continue;
      group.sort((a, b) => positioned.get(a[opposite])!.x - positioned.get(b[opposite])!.x
        || a.id.localeCompare(b.id));
      group.forEach((edge, i) => result.set(edge.id,
        positioned.get(id)!.x + NODE_WIDTH / 2 + 14 * (i - (group.length - 1) / 2)));
    }
    return result;
  }
  const starts = ports(leaving, 'to');
  const ends = ports(incoming, 'from');
  const layoutEdges: DagLayoutEdge[] = [];
  for (const edge of allEdges) {
    const path = paths.get(edge.id);
    if (!path) continue;
    const points = [{ x: starts.get(edge.id)!, y: positioned.get(edge.from)!.y + height + 7 }];
    for (const id of path.slice(1, -1)) {
      const node = positioned.get(id)!;
      const x = node.x + NODE_WIDTH / 2;
      points.push({ x, y: node.y - 7 }, { x, y: node.y + height + 7 });
    }
    points.push({ x: ends.get(edge.id)!, y: positioned.get(edge.to)!.y - 7 });
    layoutEdges.push({ ...edge, isBackEdge: false, points });
  }

  // Shorter loops occupy the inner tracks so shared endpoints fan outward.
  const span = (edge: DagLayoutInputEdge) => Math.abs(layer.get(edge.from)! - layer.get(edge.to)!);
  returns.sort((a, b) => span(a) - span(b));
  const used = [0, 0];
  for (const edge of returns) {
    const side = sides.get(edge.id)!;
    const direction = side ? 1 : -1;
    const track = used[side]++;
    const x = left + side * body + direction * 20 * (track + 1);
    function branch(id: string, source: boolean) {
      const node = positioned.get(id)!;
      const row = rows[node.layer];
      const sign = source ? 1 : -1;
      const y = node.y + height / 2 + sign * (track + 1) * 50 * height / NODE_WIDTH / lanes[side];
      const face = node.x + side * NODE_WIDTH;
      const points = [{ x: face + direction * 7, y }];
      // An interior member must exit through the row gap before turning.
      if (row[side ? row.length - 1 : 0] !== id) {
        const gap = face + direction * (12 + 8 * track / lanes[side]);
        const outside = node.y + (source ? height : 0) + sign * (12 + 8 * track / lanes[side]);
        points.push({ x: gap, y }, { x: gap, y: outside }, { x, y: outside });
      } else {
        points.push({ x, y });
      }
      return points;
    }
    layoutEdges.push({ ...edge, isBackEdge: true,
      points: [...branch(edge.from, true), ...branch(edge.to, false).reverse()] });
  }
  return {
    nodes: [...positioned.values()].filter(node => metadata.has(node.id)),
    edges: layoutEdges,
    width: left + body + lanes[1] * 20 + PAD,
    height: PAD * 2 + Math.max(1, rows.length) * rowPitch - V_GAP,
  };
}

export function pointsToPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) {
    return "";
  }
  if (points.length === 1) {
    return `M ${points[0].x} ${points[0].y}`;
  }
  let d = `M ${points[0].x} ${points[0].y}`;
  for (let i = 1; i < points.length; i += 1) {
    d += ` L ${points[i].x} ${points[i].y}`;
  }
  return d;
}
