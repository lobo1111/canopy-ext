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
  condition?: string;
}

export interface DagLayoutGroupInput {
  id: string;
  name: string;
  kind?: string;
  joinNodeId?: string;
  memberNodeIds: string[];
}

export type GroupEdgeClass =
  | "internal"
  | "external-enter"
  | "external-leave"
  | "ungrouped"
  | "group-to-group";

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
  condition?: string;
  internal?: boolean;
  sourceNodeId?: string;
  points: Array<{ x: number; y: number }>;
}

export interface DagLayoutGroup {
  id: string;
  name: string;
  kind?: string;
  title: string;
  x: number;
  y: number;
  width: number;
  height: number;
  layer?: number;
}

export interface DagLayoutResult {
  nodes: DagLayoutNode[];
  edges: DagLayoutEdge[];
  groups: DagLayoutGroup[];
  width: number;
  height: number;
}

const NODE_WIDTH = 132;
const NODE_HEIGHT = 38;
const H_GAP = 56;
const V_GAP = 32;
const PAD = 24;
const APPROACH = 16;
const PORT_PITCH = 16;
const CHANNEL_PITCH = 16;
const LANE_PITCH = 32;
const INTERIOR_GAP = 32;
const CLEAR = 8;
const SIDE_INSET = 4;

type Point = { x: number; y: number };
type Segment = { a: Point; b: Point; id: string };
type ChannelJob = { key: string; x1: number; x2: number; leave: number[]; arrive: number[] };
type YBand = { yMin: number; yMax: number };

function inYBand(y: number, band?: YBand) {
  return !band || (y >= band.yMin && y <= band.yMax);
}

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

function aligned(a: number, b: number) {
  return Math.abs(a - b) <= 1;
}

function pushPoint(points: Point[], point: Point) {
  while (points.length) {
    const last = points[points.length - 1];
    if (last.x === point.x && last.y === point.y) return;
    if (points.length >= 2) {
      const prev = points[points.length - 2];
      if ((prev.x === last.x && last.x === point.x) || (prev.y === last.y && last.y === point.y)) {
        points.pop();
        continue;
      }
    }
    break;
  }
  points.push(point);
}

function gutterSize(channels: number) {
  return Math.max(V_GAP, APPROACH + Math.max(0, channels - 1) * CHANNEL_PITCH + APPROACH);
}

function overlap(a1: number, a2: number, b1: number, b2: number) {
  return Math.min(a1, a2) <= Math.max(b1, b2) && Math.min(b1, b2) <= Math.max(a1, a2);
}

function covers(job: { x1: number; x2: number }, x: number) {
  return x >= Math.min(job.x1, job.x2) && x <= Math.max(job.x1, job.x2);
}

function assignChannels(jobs: ChannelJob[]) {
  const items = jobs.slice().sort((a, b) => a.key.localeCompare(b.key));
  const before = items.map(() => new Set<number>());
  for (let i = 0; i < items.length; i++) {
    for (let j = 0; j < items.length; j++) {
      if (i === j) continue;
      if (items[j].leave.some(x => covers(items[i], x))) before[i].add(j);
      if (items[j].arrive.some(x => covers(items[i], x))) before[j].add(i);
    }
  }
  const assigned = new Map<string, number>();
  const channels: ChannelJob[][] = [];
  const pending = new Set(items.map((_, i) => i));
  const channelOf = items.map(() => -1);
  while (pending.size) {
    const ready = [...pending].filter(i => [...before[i]].every(j => !pending.has(j)))
      .sort((a, b) => items[a].key.localeCompare(items[b].key));
    const index = ready[0] ?? [...pending].sort((a, b) => items[a].key.localeCompare(items[b].key))[0];
    const job = items[index];
    const minChannel = Math.max(-1, ...[...before[index]].map(j => channelOf[j])) + 1;
    let channel = minChannel;
    for (;;) {
      if (!channels[channel]) channels[channel] = [];
      const clash = channels[channel].some(other => overlap(job.x1, job.x2, other.x1, other.x2));
      if (!clash) break;
      channel++;
    }
    channels[channel].push(job);
    channelOf[index] = channel;
    assigned.set(job.key, channel);
    pending.delete(index);
  }
  return { assigned, count: Math.max(1, channels.length) };
}

function clampPort(nodeX: number, x: number, width = NODE_WIDTH) {
  const inset = APPROACH;
  return Math.min(nodeX + width - inset, Math.max(nodeX + inset, x));
}

function clampSidePort(node: DagLayoutNode, y: number) {
  return Math.min(node.y + node.height - SIDE_INSET, Math.max(node.y + SIDE_INSET, y));
}

function turn(p: Point, q: Point, r: Point) {
  return (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
}

function intersects(a: Point, b: Point, c: Point, d: Point) {
  return (["x", "y"] as const).every(k =>
    Math.max(a[k], b[k]) >= Math.min(c[k], d[k]) && Math.max(c[k], d[k]) >= Math.min(a[k], b[k]))
    && turn(a, b, c) * turn(a, b, d) <= 0 && turn(c, d, a) * turn(c, d, b) <= 0;
}

function hitsNode(a: Point, b: Point, node: DagLayoutNode) {
  const left = node.x;
  const right = node.x + node.width;
  const top = node.y;
  const bottom = node.y + node.height;
  if (a.x === b.x) {
    return a.x >= left && a.x <= right && overlap(a.y, b.y, top + 0.01, bottom - 0.01);
  }
  if (a.y === b.y) {
    return a.y >= top && a.y <= bottom && overlap(a.x, b.x, left + 0.01, right - 0.01);
  }
  return true;
}

function segmentClear(a: Point, b: Point, nodes: DagLayoutNode[], blocked: Segment[], self: string) {
  if (a.x !== b.x && a.y !== b.y) return false;
  if (nodes.some(node => hitsNode(a, b, node))) return false;
  return !blocked.some(segment => segment.id !== self && intersects(a, b, segment.a, segment.b));
}

function projectionOverlap(a1: number, a2: number, b1: number, b2: number) {
  return Math.min(Math.max(a1, a2), Math.max(b1, b2)) - Math.max(Math.min(a1, a2), Math.min(b1, b2));
}

function collinearOverlapSpan(a: Point, b: Point, c: Point, d: Point) {
  if (a.x === b.x && c.x === d.x && a.x === c.x) return Math.max(0, projectionOverlap(a.y, b.y, c.y, d.y));
  if (a.y === b.y && c.y === d.y && a.y === c.y) return Math.max(0, projectionOverlap(a.x, b.x, c.x, d.x));
  return 0;
}

function parallelTooClose(a: Point, b: Point, c: Point, d: Point) {
  if (a.x === b.x && c.x === d.x && a.x !== c.x) {
    return projectionOverlap(a.y, b.y, c.y, d.y) > 0.5 && Math.abs(a.x - c.x) < CHANNEL_PITCH;
  }
  if (a.y === b.y && c.y === d.y && a.y !== c.y) {
    return projectionOverlap(a.x, b.x, c.x, d.x) > 0.5 && Math.abs(a.y - c.y) < CHANNEL_PITCH;
  }
  return false;
}

function segmentsConflict(a: Point, b: Point, c: Point, d: Point) {
  return collinearOverlapSpan(a, b, c, d) > 0.5 || parallelTooClose(a, b, c, d);
}

function polylineSeparated(points: Point[], blocked: Segment[], self: string) {
  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    if (a.x !== b.x && a.y !== b.y) return false;
    for (const segment of blocked) {
      if (segment.id === self) continue;
      if (segmentsConflict(a, b, segment.a, segment.b)) return false;
    }
  }
  return true;
}

function polylineHitsNodes(points: Point[], nodes: DagLayoutNode[]) {
  for (let i = 0; i < points.length - 1; i++) {
    if (nodes.some(node => hitsNode(points[i], points[i + 1], node))) return true;
  }
  return false;
}

function approachOk(points: Point[]) {
  if (points.length < 2) return false;
  const first = Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
  const lastA = points[points.length - 2];
  const lastB = points[points.length - 1];
  const last = Math.hypot(lastB.x - lastA.x, lastB.y - lastA.y);
  return first >= APPROACH && last >= APPROACH;
}

function compress(points: Point[]) {
  const out: Point[] = [];
  for (const point of points) pushPoint(out, point);
  return out;
}

type Occupancy = {
  xs: Float64Array;
  ys: Float64Array;
  nx: number;
  ny: number;
  xIndex: Map<number, number>;
  yIndex: Map<number, number>;
  nodes: DagLayoutNode[];
  blocked: Segment[];
  generation: number;
  indexGeneration: number;
  walkable: Uint8Array;
  eastClear: Uint8Array;
  southClear: Uint8Array;
  staticEast: Uint8Array;
  staticSouth: Uint8Array;
};

type SearchPool = {
  best: Float64Array;
  seen: Int32Array;
  prev: Int32Array;
  heapCost: Float64Array;
  heapXi: Int32Array;
  heapYi: Int32Array;
  heapDir: Int32Array;
  heapSize: number;
  stamp: number;
  cellSeen: Int32Array;
  cellQueue: Int32Array;
  cellStamp: number;
};

const SEARCH_PREALLOC = 65536;
const searchPool: SearchPool = {
  best: new Float64Array(SEARCH_PREALLOC),
  seen: new Int32Array(SEARCH_PREALLOC),
  prev: new Int32Array(SEARCH_PREALLOC),
  heapCost: new Float64Array(SEARCH_PREALLOC),
  heapXi: new Int32Array(SEARCH_PREALLOC),
  heapYi: new Int32Array(SEARCH_PREALLOC),
  heapDir: new Int32Array(SEARCH_PREALLOC),
  heapSize: 0,
  stamp: 1,
  cellSeen: new Int32Array(16384),
  cellQueue: new Int32Array(16384),
  cellStamp: 1,
};

function createOccupancy(xs: number[], ys: number[], nodes: DagLayoutNode[], blocked: Segment[]): Occupancy {
  const nx = xs.length;
  const ny = ys.length;
  const xsArr = Float64Array.from(xs);
  const ysArr = Float64Array.from(ys);
  const walkable = new Uint8Array(nx * ny);
  walkable.fill(1);
  for (const node of nodes) {
    let xi0 = lowerBound(xsArr, node.x);
    while (xi0 < nx && xsArr[xi0] <= node.x) xi0++;
    const xi1 = lowerBound(xsArr, node.x + node.width);
    let yi0 = lowerBound(ysArr, node.y);
    while (yi0 < ny && ysArr[yi0] <= node.y) yi0++;
    const yi1 = lowerBound(ysArr, node.y + node.height);
    for (let yi = yi0; yi < yi1; yi++) {
      for (let xi = xi0; xi < xi1; xi++) walkable[yi * nx + xi] = 0;
    }
  }
  const occupancy: Occupancy = {
    xs: xsArr, ys: ysArr, nx, ny,
    xIndex: new Map(xs.map((x, i) => [x, i])),
    yIndex: new Map(ys.map((y, i) => [y, i])),
    nodes, blocked, generation: 1, indexGeneration: 0,
    walkable,
    eastClear: new Uint8Array(Math.max(0, nx - 1) * ny),
    southClear: new Uint8Array(nx * Math.max(0, ny - 1)),
    staticEast: new Uint8Array(Math.max(0, nx - 1) * ny),
    staticSouth: new Uint8Array(nx * Math.max(0, ny - 1)),
  };
  paintStaticClearance(occupancy);
  return occupancy;
}

function lowerBound(values: ArrayLike<number>, target: number) {
  let lo = 0;
  let hi = values.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (values[mid] < target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function markHorizontalHits(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  nx: number,
  eastClear: Uint8Array,
  y: number,
  x1: number,
  x2: number,
) {
  const yi = lowerBound(ys, y);
  if (yi >= ys.length || ys[yi] !== y) return;
  const lo = Math.min(x1, x2);
  const hi = Math.max(x1, x2);
  const start = Math.max(0, lowerBound(xs, lo) - 1);
  for (let xi = start; xi < nx - 1; xi++) {
    if (xs[xi] > hi) break;
    if (overlap(xs[xi], xs[xi + 1], lo, hi)) eastClear[yi * (nx - 1) + xi] = 0;
  }
}

function markVerticalHits(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  nx: number,
  ny: number,
  southClear: Uint8Array,
  x: number,
  y1: number,
  y2: number,
) {
  const xi = lowerBound(xs, x);
  if (xi >= nx || xs[xi] !== x) return;
  const lo = Math.min(y1, y2);
  const hi = Math.max(y1, y2);
  const start = Math.max(0, lowerBound(ys, lo) - 1);
  for (let yi = start; yi < ny - 1; yi++) {
    if (ys[yi] > hi) break;
    if (overlap(ys[yi], ys[yi + 1], lo, hi)) southClear[yi * nx + xi] = 0;
  }
}

function markCrossingHorizontal(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  nx: number,
  ny: number,
  southClear: Uint8Array,
  y: number,
  x1: number,
  x2: number,
) {
  const lo = Math.min(x1, x2);
  const hi = Math.max(x1, x2);
  const xStart = lowerBound(xs, lo);
  const yStart = Math.max(0, lowerBound(ys, y) - 1);
  for (let xi = xStart; xi < nx; xi++) {
    if (xs[xi] > hi) break;
    for (let yi = yStart; yi < ny - 1; yi++) {
      if (ys[yi] > y) break;
      if (y <= ys[yi + 1]) southClear[yi * nx + xi] = 0;
    }
  }
}

function markCrossingVertical(
  xs: ArrayLike<number>,
  ys: ArrayLike<number>,
  nx: number,
  ny: number,
  eastClear: Uint8Array,
  x: number,
  y1: number,
  y2: number,
) {
  const lo = Math.min(y1, y2);
  const hi = Math.max(y1, y2);
  const yStart = lowerBound(ys, lo);
  const xStart = Math.max(0, lowerBound(xs, x) - 1);
  for (let yi = yStart; yi < ny; yi++) {
    if (ys[yi] > hi) break;
    for (let xi = xStart; xi < nx - 1; xi++) {
      if (xs[xi] > x) break;
      if (x <= xs[xi + 1]) eastClear[yi * (nx - 1) + xi] = 0;
    }
  }
}

function paintStaticClearance(occupancy: Occupancy) {
  const { xs, ys, nx, ny, nodes, walkable, staticEast, staticSouth } = occupancy;
  for (let yi = 0; yi < ny; yi++) {
    for (let xi = 0; xi < nx - 1; xi++) {
      staticEast[yi * (nx - 1) + xi] = walkable[yi * nx + xi + 1];
    }
  }
  for (let yi = 0; yi < ny - 1; yi++) {
    for (let xi = 0; xi < nx; xi++) {
      staticSouth[yi * nx + xi] = walkable[(yi + 1) * nx + xi];
    }
  }
  for (const node of nodes) {
    const left = node.x + 0.01;
    const right = node.x + node.width - 0.01;
    const top = node.y + 0.01;
    const bottom = node.y + node.height - 0.01;
    let yi0 = lowerBound(ys, node.y);
    while (yi0 < ny && ys[yi0] <= node.y) yi0++;
    const yi1 = lowerBound(ys, node.y + node.height);
    for (let yi = yi0; yi < yi1; yi++) {
      for (let xi = 0; xi < nx - 1; xi++) {
        if (Math.min(xs[xi], xs[xi + 1]) <= right && Math.min(left, right) <= Math.max(xs[xi], xs[xi + 1])) {
          staticEast[yi * (nx - 1) + xi] = 0;
        }
      }
    }
    let xi0 = lowerBound(xs, node.x);
    while (xi0 < nx && xs[xi0] <= node.x) xi0++;
    const xi1 = lowerBound(xs, node.x + node.width);
    for (let xi = xi0; xi < xi1; xi++) {
      for (let yi = 0; yi < ny - 1; yi++) {
        if (Math.min(ys[yi], ys[yi + 1]) <= bottom && Math.min(top, bottom) <= Math.max(ys[yi], ys[yi + 1])) {
          staticSouth[yi * nx + xi] = 0;
        }
      }
    }
  }
}

function markBlockedSegment(occupancy: Occupancy, segment: Segment) {
  const { xs, ys, nx, ny, eastClear, southClear } = occupancy;
  if (segment.a.y === segment.b.y) {
    markHorizontalHits(xs, ys, nx, eastClear, segment.a.y, segment.a.x, segment.b.x);
    markCrossingHorizontal(xs, ys, nx, ny, southClear, segment.a.y, segment.a.x, segment.b.x);
  } else if (segment.a.x === segment.b.x) {
    markVerticalHits(xs, ys, nx, ny, southClear, segment.a.x, segment.a.y, segment.b.y);
    markCrossingVertical(xs, ys, nx, ny, eastClear, segment.a.x, segment.a.y, segment.b.y);
  }
}

function ensureOccupancyIndex(occupancy: Occupancy) {
  if (occupancy.indexGeneration === occupancy.generation) return;
  occupancy.eastClear.set(occupancy.staticEast);
  occupancy.southClear.set(occupancy.staticSouth);
  for (const segment of occupancy.blocked) markBlockedSegment(occupancy, segment);
  occupancy.indexGeneration = occupancy.generation;
}

function occupyIndex(occupancy: Occupancy | undefined, from: number) {
  if (!occupancy) return;
  if (occupancy.indexGeneration === occupancy.generation) {
    for (let i = from; i < occupancy.blocked.length; i++) markBlockedSegment(occupancy, occupancy.blocked[i]);
    occupancy.generation++;
    occupancy.indexGeneration = occupancy.generation;
    return;
  }
  occupancy.generation++;
}

function ensureSearchPool(states: number) {
  if (searchPool.best.length < states) {
    searchPool.best = new Float64Array(states);
    searchPool.seen = new Int32Array(states);
    searchPool.prev = new Int32Array(states);
  }
  const heapCap = Math.max(64, states);
  if (searchPool.heapCost.length < heapCap) {
    searchPool.heapCost = new Float64Array(heapCap);
    searchPool.heapXi = new Int32Array(heapCap);
    searchPool.heapYi = new Int32Array(heapCap);
    searchPool.heapDir = new Int32Array(heapCap);
  }
  if (searchPool.stamp >= 0x7ffffffe) {
    searchPool.seen.fill(0);
    searchPool.stamp = 1;
  } else {
    searchPool.stamp++;
  }
  searchPool.heapSize = 0;
}

function cellsConnected(
  occupancy: Occupancy,
  startXi: number,
  startYi: number,
  endXi: number,
  endYi: number,
  band?: YBand,
) {
  const { nx, ny, ys, eastClear, southClear } = occupancy;
  if (!inYBand(ys[startYi], band) || !inYBand(ys[endYi], band)) return false;
  if (startXi === endXi && startYi === endYi) return true;
  const cells = nx * ny;
  if (searchPool.cellSeen.length < cells) {
    searchPool.cellSeen = new Int32Array(cells);
    searchPool.cellQueue = new Int32Array(cells);
  }
  if (searchPool.cellStamp >= 0x7ffffffe) {
    searchPool.cellSeen.fill(0);
    searchPool.cellStamp = 1;
  } else {
    searchPool.cellStamp++;
  }
  const seen = searchPool.cellSeen;
  const queue = searchPool.cellQueue;
  const stamp = searchPool.cellStamp;
  const start = startYi * nx + startXi;
  const goal = endYi * nx + endXi;
  let head = 0;
  let tail = 0;
  queue[tail++] = start;
  seen[start] = stamp;
  const eastStride = nx - 1;
  while (head < tail) {
    const cell = queue[head++];
    if (cell === goal) return true;
    const xi = cell % nx;
    const yi = (cell / nx) | 0;
    if (xi + 1 < nx && eastClear[yi * eastStride + xi]) {
      const next = cell + 1;
      if (seen[next] !== stamp) {
        seen[next] = stamp;
        queue[tail++] = next;
      }
    }
    if (xi > 0 && eastClear[yi * eastStride + xi - 1]) {
      const next = cell - 1;
      if (seen[next] !== stamp) {
        seen[next] = stamp;
        queue[tail++] = next;
      }
    }
    if (yi + 1 < ny && southClear[yi * nx + xi] && inYBand(ys[yi + 1], band)) {
      const next = cell + nx;
      if (seen[next] !== stamp) {
        seen[next] = stamp;
        queue[tail++] = next;
      }
    }
    if (yi > 0 && southClear[(yi - 1) * nx + xi] && inYBand(ys[yi - 1], band)) {
      const next = cell - nx;
      if (seen[next] !== stamp) {
        seen[next] = stamp;
        queue[tail++] = next;
      }
    }
  }
  return false;
}

function growSearchHeap() {
  const next = searchPool.heapCost.length * 2;
  const cost = new Float64Array(next);
  const xi = new Int32Array(next);
  const yi = new Int32Array(next);
  const dir = new Int32Array(next);
  cost.set(searchPool.heapCost);
  xi.set(searchPool.heapXi);
  yi.set(searchPool.heapYi);
  dir.set(searchPool.heapDir);
  searchPool.heapCost = cost;
  searchPool.heapXi = xi;
  searchPool.heapYi = yi;
  searchPool.heapDir = dir;
}

function heapBefore(
  costA: number, xiA: number, yiA: number, dirA: number,
  costB: number, xiB: number, yiB: number, dirB: number,
) {
  return costA < costB || costA === costB && (xiA < xiB || xiA === xiB && (yiA < yiB || yiA === yiB && dirA < dirB));
}

function searchOccupancy(
  occupancy: Occupancy,
  startXi: number,
  startYi: number,
  endXi: number,
  endYi: number,
  band?: YBand,
): Point[] | undefined {
  const { xs, ys, nx, ny, eastClear, southClear } = occupancy;
  if (!inYBand(ys[startYi], band) || !inYBand(ys[endYi], band)) return undefined;
  const stateCount = nx * ny * 5;
  ensureSearchPool(stateCount);
  const best = searchPool.best;
  const seen = searchPool.seen;
  const prev = searchPool.prev;
  const stamp = searchPool.stamp;
  let heapCost = searchPool.heapCost;
  let heapXi = searchPool.heapXi;
  let heapYi = searchPool.heapYi;
  let heapDir = searchPool.heapDir;
  let heapSize = 0;
  const eastStride = nx - 1;

  const startState = (startYi * nx + startXi) * 5;
  seen[startState] = stamp;
  best[startState] = 0;
  prev[startState] = -1;
  heapCost[0] = 0;
  heapXi[0] = startXi;
  heapYi[0] = startYi;
  heapDir[0] = 0;
  heapSize = 1;

  while (heapSize) {
    const currentCost = heapCost[0];
    const currentXi = heapXi[0];
    const currentYi = heapYi[0];
    const currentDir = heapDir[0];
    const last = --heapSize;
    if (last > 0) {
      const cost = heapCost[last];
      const xi = heapXi[last];
      const yi = heapYi[last];
      const dir = heapDir[last];
      let i = 0;
      for (;;) {
        const left = i * 2 + 1;
        if (left >= last) break;
        const right = left + 1;
        let child = left;
        if (right < last && heapBefore(
          heapCost[right], heapXi[right], heapYi[right], heapDir[right],
          heapCost[left], heapXi[left], heapYi[left], heapDir[left],
        )) child = right;
        if (!heapBefore(heapCost[child], heapXi[child], heapYi[child], heapDir[child], cost, xi, yi, dir)) break;
        heapCost[i] = heapCost[child];
        heapXi[i] = heapXi[child];
        heapYi[i] = heapYi[child];
        heapDir[i] = heapDir[child];
        i = child;
      }
      heapCost[i] = cost;
      heapXi[i] = xi;
      heapYi[i] = yi;
      heapDir[i] = dir;
    }
    const currentState = (currentYi * nx + currentXi) * 5 + currentDir;
    if (seen[currentState] !== stamp || currentCost !== best[currentState]) continue;
    if (currentXi === endXi && currentYi === endYi) {
      searchPool.heapSize = heapSize;
      const points: Point[] = [];
      let cursor = currentState;
      while (cursor >= 0) {
        const cell = (cursor / 5) | 0;
        points.push({ x: xs[cell % nx], y: ys[(cell / nx) | 0] });
        cursor = prev[cursor];
      }
      return compress(points.reverse());
    }
    const currentX = xs[currentXi];
    const currentY = ys[currentYi];
    // Neighbor order stays east, west, south, north.
    for (let neighbor = 0; neighbor < 4; neighbor++) {
      const nextXi = neighbor === 0 ? currentXi + 1 : neighbor === 1 ? currentXi - 1 : currentXi;
      const nextYi = neighbor === 2 ? currentYi + 1 : neighbor === 3 ? currentYi - 1 : currentYi;
      const dir = neighbor + 1;
      if (nextXi < 0 || nextYi < 0 || nextXi >= nx || nextYi >= ny) continue;
      if (!inYBand(ys[nextYi], band)) continue;
      let clear = 0;
      if (neighbor === 0) clear = eastClear[currentYi * eastStride + currentXi];
      else if (neighbor === 1) clear = eastStride > 0 ? eastClear[currentYi * eastStride + nextXi] : 0;
      else if (neighbor === 2) clear = southClear[currentYi * nx + currentXi];
      else clear = ny > 1 ? southClear[nextYi * nx + currentXi] : 0;
      if (!clear) continue;
      const step = Math.abs(xs[nextXi] - currentX) + Math.abs(ys[nextYi] - currentY);
      const cost = currentCost + step + (currentDir && currentDir !== dir ? 24 : 0);
      const nextState = (nextYi * nx + nextXi) * 5 + dir;
      if (seen[nextState] === stamp && cost >= best[nextState]) continue;
      seen[nextState] = stamp;
      best[nextState] = cost;
      prev[nextState] = currentState;
      if (heapSize === heapCost.length) {
        searchPool.heapSize = heapSize;
        growSearchHeap();
        heapCost = searchPool.heapCost;
        heapXi = searchPool.heapXi;
        heapYi = searchPool.heapYi;
        heapDir = searchPool.heapDir;
      }
      let i = heapSize++;
      while (i > 0) {
        const parent = (i - 1) >> 1;
        if (!heapBefore(cost, nextXi, nextYi, dir, heapCost[parent], heapXi[parent], heapYi[parent], heapDir[parent])) break;
        heapCost[i] = heapCost[parent];
        heapXi[i] = heapXi[parent];
        heapYi[i] = heapYi[parent];
        heapDir[i] = heapDir[parent];
        i = parent;
      }
      heapCost[i] = cost;
      heapXi[i] = nextXi;
      heapYi[i] = nextYi;
      heapDir[i] = dir;
    }
  }
  searchPool.heapSize = 0;
  return undefined;
}

function routeGrid(
  start: Point,
  end: Point,
  occupancy: Occupancy,
  band?: YBand,
): Point[] | undefined {
  const { nx, xIndex, yIndex, walkable } = occupancy;
  if (!inYBand(start.y, band) || !inYBand(end.y, band)) return undefined;
  const startXi = xIndex.get(start.x);
  const startYi = yIndex.get(start.y);
  const endXi = xIndex.get(end.x);
  const endYi = yIndex.get(end.y);
  if (startXi === undefined || startYi === undefined || endXi === undefined || endYi === undefined) {
    return undefined;
  }
  ensureOccupancyIndex(occupancy);
  if (!walkable[startYi * nx + startXi] || !walkable[endYi * nx + endXi]) return undefined;
  if (!cellsConnected(occupancy, startXi, startYi, endXi, endYi, band)) return undefined;
  return searchOccupancy(occupancy, startXi, startYi, endXi, endYi, band);
}

export function dagLayoutMemoKey(topology: {
  nodes: ReadonlyArray<{ id: string; label: string }>;
  edges: ReadonlyArray<{ id: string; from: string; to: string; isBackEdge?: boolean; route?: string }>;
  groups?: ReadonlyArray<DagLayoutGroupInput>;
}): string {
  const nodes = topology.nodes
    .map(node => node.id + "\0" + node.label)
    .sort()
    .join("\n");
  const edges = topology.edges
    .map(edge => [edge.id, edge.from, edge.to, edge.isBackEdge ? "1" : "0", edge.route ?? ""].join("\0"))
    .sort()
    .join("\n");
  const groups = (topology.groups ?? [])
    .map(group => [
      group.id,
      group.name,
      group.kind ?? "",
      group.joinNodeId ?? "",
      group.memberNodeIds.join(","),
    ].join("\0"))
    .sort()
    .join("\n");
  return nodes + "\n\n" + edges + "\n\n" + groups;
}

/**
 * Deterministic layered DAG layout (Sugiyama-lite):
 * - topological layers with retry branches pulled toward their joins, drawn top to bottom
 * - left-to-right rows within a layer
 * - centered face ports and exterior left/right return lanes
 * - skip-rank forwards drop through one vertical corridor
 */
export function groupPaintId(groupId: string) {
  return "ensemble:" + groupId;
}

export function groupTitle(name: string, kind?: string) {
  return kind ? `${name} · ${kind}` : name;
}

function membershipMap(groups: DagLayoutGroupInput[]) {
  const ofNode = new Map<string, string>();
  for (const group of groups) {
    for (const id of group.memberNodeIds) {
      if (!ofNode.has(id)) ofNode.set(id, group.id);
    }
    if (group.joinNodeId && !ofNode.has(group.joinNodeId)) ofNode.set(group.joinNodeId, group.id);
  }
  return ofNode;
}

export function classifyGroupEdge(
  edge: Pick<DagLayoutInputEdge, "from" | "to">,
  groups: DagLayoutGroupInput[],
): GroupEdgeClass {
  const ofNode = membershipMap(groups);
  const fromGroup = ofNode.get(edge.from);
  const toGroup = ofNode.get(edge.to);
  if (fromGroup && toGroup && fromGroup === toGroup) return "internal";
  if (!fromGroup && toGroup) return "external-enter";
  if (fromGroup && !toGroup) return "external-leave";
  if (fromGroup && toGroup && fromGroup !== toGroup) return "group-to-group";
  return "ungrouped";
}

export function collapseExternalGroupEdges(
  edges: DagLayoutInputEdge[],
  groups: DagLayoutGroupInput[],
): DagLayoutInputEdge[] {
  if (!groups.length) return edges.slice();
  const ofNode = membershipMap(groups);
  const painted: DagLayoutInputEdge[] = [];
  const seen = new Map<string, DagLayoutInputEdge>();
  for (const edge of edges) {
    const kind = classifyGroupEdge(edge, groups);
    if (kind === "internal" || kind === "ungrouped") {
      painted.push({ ...edge });
      continue;
    }
    const fromGroup = ofNode.get(edge.from);
    const toGroup = ofNode.get(edge.to);
    const source = kind === "external-enter" ? edge.from : groupPaintId(fromGroup!);
    const target = kind === "external-leave" ? edge.to : groupPaintId(toGroup!);
    const prefix = kind === "external-enter" ? "enter" : kind === "external-leave" ? "leave" : "cross";
    const key = [prefix, source, target, edge.condition ?? "", edge.route ?? ""].join("\0");
    const existing = seen.get(key);
    if (existing) {
      existing.isBackEdge = Boolean(existing.isBackEdge || edge.isBackEdge);
      continue;
    }
    const collapsed: DagLayoutInputEdge = {
      id: key.replaceAll("\0", "|"),
      from: source,
      to: target,
      isBackEdge: Boolean(edge.isBackEdge),
      route: edge.route,
      condition: edge.condition,
    };
    seen.set(key, collapsed);
    painted.push(collapsed);
  }
  return painted;
}

function groupUnitSize(group: DagLayoutGroupInput) {
  const members = Math.max(1, group.memberNodeIds.length);
  const inner = members * NODE_WIDTH + Math.max(0, members - 1) * H_GAP;
  return {
    width: inner + 32,
    height: 20 + 16 + NODE_HEIGHT + 32 + (group.joinNodeId ? NODE_HEIGHT + 16 : 16),
  };
}

export function computeDAGLayout(
  nodes: DagLayoutInputNode[],
  edges: DagLayoutInputEdge[],
  groups: DagLayoutGroupInput[] = [],
): DagLayoutResult {
  const resolved = groups.filter(group => group.memberNodeIds.length > 0 || group.joinNodeId);
  if (!resolved.length) {
    const first = placeGraph(nodes, edges, false);
    const layout = !first.alternative ? first.layout : (() => {
      const second = placeGraph(nodes, edges, true);
      const a = drawingScore(first.layout);
      const b = drawingScore(second.layout);
      return b.conflicts < a.conflicts || (a.conflicts === b.conflicts &&
        (b.length < a.length || (a.length === b.length && b.crossings < a.crossings)))
        ? second.layout : first.layout;
    })();
    return { ...layout, groups: [] };
  }
  return layoutGroupedGraph(nodes, edges, resolved);
}

function drawingScore(layout: DagLayoutResult) {
  let length = 0;
  let crossings = 0;
  let conflicts = 0;
  const segments: Segment[] = [];
  for (const { id, points } of layout.edges) {
    if (!approachOk(points) || polylineHitsNodes(points, layout.nodes)) conflicts++;
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i];
      length += Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      for (const other of segments) {
        if (other.id === id) continue;
        if (segmentsConflict(a, b, other.a, other.b)) conflicts++;
        else if (intersects(a, b, other.a, other.b)) crossings++;
      }
      segments.push({ id, a, b });
    }
  }
  return { length, crossings, conflicts };
}

function placeGraph(
  nodes: DagLayoutInputNode[],
  edges: DagLayoutInputEdge[],
  mirror: boolean,
  unitSizes?: Map<string, { width: number; height: number }>,
) {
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

  // Mark the forward backbone first. A component with no true root
  // (a retry into its first step) still needs its forward seed.
  const retries = new Set(allEdges.filter(e => e.isBackEdge).map(e => e.to));
  const roots = nodes.filter(n => !indegree.get(n.id));
  const backbone = new Set(roots.filter(n => !retries.has(n.id) || n.label === "Start").map(n => n.id));
  for (const id of backbone) for (const to of outgoing.get(id)!) backbone.add(to);
  const queue = roots.map(n => n.id);
  const remaining = new Map(indegree);
  const layer = new Map<string, number>();
  for (const id of queue) layer.set(id, 0);
  for (const id of queue) {
    for (const to of outgoing.get(id)!) {
      layer.set(to, Math.max(layer.get(to) ?? 0, layer.get(id)! + 1));
      const next = remaining.get(to)! - 1;
      remaining.set(to, next);
      if (!next) queue.push(to);
    }
  }
  for (const node of nodes) if (!layer.has(node.id)) layer.set(node.id, 0);
  // Reverse topological slack moves the whole retry branch together.
  const movable = new Set<string>();
  for (const id of queue.slice().reverse()) {
    if (backbone.has(id)) continue;
    const children = outgoing.get(id)!;
    const sources = allEdges.filter(e => e.isBackEdge && e.to === id && backbone.has(e.from));
    if (!children.some(to => backbone.has(to) || movable.has(to)) && !sources.length) continue;
    movable.add(id);
    const fixed = children.filter(to => backbone.has(to) || movable.has(to));
    const latest = fixed.length ? Math.min(...fixed.map(to => layer.get(to)! - 1))
      : Math.min(...sources.map(e => layer.get(e.from)!));
    layer.set(id, Math.max(layer.get(id)!, latest));
  }
  if ([...movable].some(id => layer.get(id) === 0)) {
    for (const [id, rank] of layer) if (rank || movable.has(id)) layer.set(id, rank + 1);
  }

  // A retry can also open a new chain with no join on the backbone.
  // Propagate its new lower bound to those otherwise unconstrained nodes.
  for (const id of queue) {
    for (const to of outgoing.get(id)!) layer.set(to, Math.max(layer.get(to)!, layer.get(id)! + 1));
  }

  // A retry group that returns to its source sits beside that source.
  if (unitSizes?.size) {
    for (const edge of allEdges) {
      if (!edge.isBackEdge || !unitSizes.has(edge.to)) continue;
      const feedsSource = allEdges.some(other =>
        !other.isBackEdge && other.from === edge.to && other.to === edge.from);
      if (feedsSource && !backbone.has(edge.to)) layer.set(edge.to, layer.get(edge.from)!);
    }
    const ranks = [...new Set(layer.values())].sort((a, b) => a - b);
    const dense = new Map(ranks.map((rank, index) => [rank, index]));
    for (const [id, rank] of layer) layer.set(id, dense.get(rank)!);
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
      let key = "@" + links.length;
      while (layer.has(key)) key += "@";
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

  // Keep independent retry chains in their own columns until they merge.
  // Direct feeds into a shared fan-out straddle its other parents.
  const branches = new Set<string>();
  for (const edge of forwardEdges) {
    if (movable.has(edge.from) && movable.has(edge.to)) {
      branches.add(edge.from);
      branches.add(edge.to);
    }
  }
  const compact = movable.size > 0;
  let alternative = false;
  for (const row of rows) {
    if (row.some(id => !metadata.has(id))) continue;
    const direct = row.filter(id => movable.has(id) && !branches.has(id));
    const middle = row.filter(id => !movable.has(id));
    const branch = row.filter(id => branches.has(id));
    if (!direct.length && !branch.length) continue;
    if (row.length > 1) alternative = true;
    const split = Math.floor(direct.length / 2);
    const order = [...direct.slice(0, split), ...middle, ...direct.slice(split), ...branch];
    row.splice(0, row.length, ...(mirror ? order.reverse() : order));
  }

  for (const link of links) {
    if (!leaving.has(link.from)) leaving.set(link.from, []);
    if (!incoming.has(link.to)) incoming.set(link.to, []);
    leaving.get(link.from)!.push(link);
    incoming.get(link.to)!.push(link);
  }

  const height = Math.max(NODE_HEIGHT, ...[...incoming.values(), ...leaving.values()].map(list => 14 * list.length + 10));
  const widthOf = (id: string) => unitSizes?.get(id)?.width ?? NODE_WIDTH;
  const heightOf = (id: string) => unitSizes?.get(id)?.height ?? height;
  const colPitch = NODE_WIDTH + (compact ? APPROACH + CLEAR : H_GAP);
  const gap = compact ? APPROACH + CLEAR : H_GAP;
  const width = (n: number) => NODE_WIDTH + (n - 1) * colPitch;
  const rowWidth = (ids: string[]) => ids.reduce((sum, id, i) => sum + widthOf(id) + (i ? gap : 0), 0);
  const branchCount = Math.max(0, ...rows.map(row => row.filter(id => branches.has(id)).length));
  const mainCount = Math.max(1, ...rows.map(row => row.filter(id => !branches.has(id)).length));
  const sharedCount = Math.max(1, ...rows.map(row =>
    row.some(id => branches.has(id)) ? row.filter(id => !branches.has(id)).length : 0));
  const laneGap = 2 * APPROACH + CHANNEL_PITCH - (colPitch - NODE_WIDTH);
  const separation = (sharedCount + branchCount) * colPitch / 2 + laneGap;
  const sized = Boolean(unitSizes?.size);
  const maxMainWidth = Math.max(width(mainCount), ...rows.map(row => rowWidth(row.filter(id => !branches.has(id) && metadata.has(id)))));
  const maxBranchWidth = branchCount
    ? Math.max(width(branchCount), ...rows.map(row => rowWidth(row.filter(id => branches.has(id)))))
    : 0;
  const body = sized
    ? maxMainWidth + (branchCount ? maxBranchWidth + laneGap : 0)
    : width(mainCount) + (branchCount ? branchCount * colPitch + laneGap : 0);
  const laneCount = Math.max(1, returns.length);
  const left = PAD + LANE_PITCH * laneCount;
  const positioned = new Map<string, DagLayoutNode>();
  const mainCenter = sized
    ? left + maxMainWidth / 2 + (mirror && branchCount ? maxBranchWidth + laneGap : 0)
    : left + (mainCount - 1) * colPitch / 2
      + (mirror && branchCount ? branchCount * colPitch + laneGap : 0);
  const branchCenter = sized
    ? mainCenter + (mirror ? -1 : 1) * ((maxMainWidth + maxBranchWidth) / 2 + laneGap)
    : mainCenter + (mirror ? -separation : separation);
  const lastBranch = Math.max(-1, ...[...branches].map(id => layer.get(id)!));
  const spread = Math.floor((NODE_WIDTH / 2 - APPROACH) / PORT_PITCH) * PORT_PITCH;
  rows.forEach((row, l) => {
    const main = row.filter(id => !branches.has(id));
    const branch = row.filter(id => branches.has(id));
    // Align the merge port with the retry chain and leave a pitched
    // corridor between the two facing side ports on the preceding ranks.
    let center = l > lastBranch && branchCount && main.length === 1
      ? branchCenter + (mirror ? spread : -spread) : mainCenter;
    if (compact && !l && main.length === 1 && rows[1]?.length === 2 && outgoing.get(main[0])?.length === 2) {
      center -= colPitch / 2 - spread;
    }
    const place = (ids: string[], origin: number) => {
      if (!sized) {
        for (const id of ids) {
          positioned.set(id, {
            id, label: metadata.get(id)?.label ?? id, layer: l,
            x: origin + (ids.indexOf(id) - (ids.length - 1) / 2) * colPitch,
            y: 0, width: NODE_WIDTH, height,
          });
        }
        return;
      }
      const total = rowWidth(ids);
      let x = origin - total / 2;
      for (const id of ids) {
        positioned.set(id, {
          id, label: metadata.get(id)?.label ?? id, layer: l,
          x, y: 0, width: widthOf(id), height: heightOf(id),
        });
        x += widthOf(id) + gap;
      }
    };
    place(main, sized ? center : center);
    if (branch.length) place(branch, branchCenter);
    if (!sized) {
      for (const id of row) {
        if (positioned.has(id)) continue;
        const group = branches.has(id) ? branch : main;
        const origin = group === branch ? branchCenter : center;
        positioned.set(id, {
          id, label: metadata.get(id)?.label ?? id, layer: l,
          x: origin + (group.indexOf(id) - (group.length - 1) / 2) * colPitch,
          y: 0, width: NODE_WIDTH, height,
        });
      }
    } else {
      for (const id of row) {
        if (positioned.has(id)) continue;
        positioned.set(id, {
          id, label: metadata.get(id)?.label ?? id, layer: l,
          x: center, y: 0, width: widthOf(id), height: heightOf(id),
        });
      }
    }
  });

  function ports(groups: Map<string, DagLayoutInputEdge[]>, opposite: "from" | "to") {
    const result = new Map<string, number>();
    for (const [id, group] of groups) {
      if (!metadata.has(id)) continue;
      group.sort((a, b) => positioned.get(a[opposite])!.x - positioned.get(b[opposite])!.x
        || a.id.localeCompare(b.id));
      const nodeX = positioned.get(id)!.x;
      const nodeW = positioned.get(id)!.width;
      const n = group.length;
      // When all peers lie on one side, pack the ports toward that
      // side. Otherwise spread the outside ports toward their peers.
      const center = nodeX + nodeW / 2;
      const adjustable = compact && n > 1 && n <= 3;
      const right = adjustable && positioned.get(group[0][opposite])!.x > nodeX;
      const left = adjustable && positioned.get(group[n - 1][opposite])!.x < nodeX;
      const pitch = adjustable ? 2 * spread / (n - 1) : PORT_PITCH;
      group.forEach((edge, i) => {
        const x = right ? center + spread - PORT_PITCH * (n - 1 - i)
          : left ? center - spread + PORT_PITCH * i
          : center + pitch * (i - (n - 1) / 2);
        result.set(edge.id, clampPort(nodeX, x, nodeW));
      });
    }
    return result;
  }
  const starts = ports(leaving, "to");
  const ends = ports(incoming, "from");
  function portInRange(nodeX: number, x: number, nodeW = NODE_WIDTH) {
    return clampPort(nodeX, x, nodeW) === x;
  }
  function siblingsStayPitched(
    groups: Map<string, DagLayoutInputEdge[]>,
    assigned: Map<string, number>,
    nodeId: string,
    edgeId: string,
    next: number,
  ) {
    const group = groups.get(nodeId) ?? [];
    for (const other of group) {
      if (other.id === edgeId) continue;
      const ox = assigned.get(other.id);
      if (ox !== undefined && Math.abs(ox - next) < PORT_PITCH) return false;
    }
    return true;
  }
  for (const edge of allEdges) {
    const path = paths.get(edge.id);
    if (!path || path.length !== 2) continue;
    const sx = starts.get(edge.id);
    const tx = ends.get(edge.id);
    if (sx === undefined || tx === undefined || sx === tx) continue;
    if (Math.abs(sx - tx) > PORT_PITCH) continue;
    const source = positioned.get(edge.from)!;
    const target = positioned.get(edge.to)!;
    if (leaving.get(edge.from)?.length === 1 && incoming.get(edge.to)?.length === 1) continue;
    const shared = leaving.get(edge.from)?.length === 1 ? sx
      : incoming.get(edge.to)?.length === 1 ? tx
      : portInRange(target.x, sx, target.width) ? sx
      : portInRange(source.x, tx, source.width) ? tx
      : (sx + tx) / 2;
    if (!portInRange(source.x, shared, source.width) || !portInRange(target.x, shared, target.width)) continue;
    if (!siblingsStayPitched(leaving, starts, edge.from, edge.id, shared)) continue;
    if (!siblingsStayPitched(incoming, ends, edge.to, edge.id, shared)) continue;
    starts.set(edge.id, shared);
    ends.set(edge.id, shared);
  }

  function skippedRankHit(x: number, fromLayer: number, toLayer: number) {
    for (let l = fromLayer + 1; l < toLayer; l++) {
      for (const id of rows[l] ?? []) {
        if (!metadata.has(id)) continue;
        const node = positioned.get(id)!;
        if (x >= node.x && x <= node.x + node.width) return true;
      }
    }
    return false;
  }

  function pickSkipCorridor(
    edge: DagLayoutInputEdge,
    sx: number,
    tx: number,
    blockedSegs: Segment[],
    nodes: DagLayoutNode[],
  ) {
    const source = positioned.get(edge.from)!;
    const target = positioned.get(edge.to)!;
    const candidates = new Set<number>([sx, tx]);
    for (const node of positioned.values()) {
      if (!metadata.has(node.id)) continue;
      candidates.add(node.x - CLEAR);
      candidates.add(node.x + node.width + CLEAR);
      candidates.add(node.x - INTERIOR_GAP);
      candidates.add(node.x + node.width + INTERIOR_GAP);
    }
    for (const segment of blockedSegs) {
      candidates.add(segment.a.x - CHANNEL_PITCH);
      candidates.add(segment.a.x + CHANNEL_PITCH);
      candidates.add(segment.b.x - CHANNEL_PITCH);
      candidates.add(segment.b.x + CHANNEL_PITCH);
    }
    const clear = (x: number) => {
      if (skippedRankHit(x, source.layer, target.layer)) return false;
      if (!nodes.length || source.y === 0) return true;
      return segmentClear(
        { x, y: source.y + source.height },
        { x, y: target.y },
        nodes,
        blockedSegs,
        edge.id,
      );
    };
    if (clear(sx)) return sx;
    const open = [...candidates].filter(clear)
      .sort((a, b) => Math.abs(a - sx) - Math.abs(b - sx) || a - b);
    return open[0] ?? sx;
  }

  const skipCorridor = new Map<string, number>();
  for (const edge of allEdges) {
    const path = paths.get(edge.id);
    if (!path || path.length <= 2) continue;
    const sx = starts.get(edge.id) ?? positioned.get(edge.from)!.x + positioned.get(edge.from)!.width / 2;
    const tx = ends.get(edge.id) ?? positioned.get(edge.to)!.x + positioned.get(edge.to)!.width / 2;
    skipCorridor.set(edge.id, pickSkipCorridor(edge, sx, tx, [], []));
  }

  const gutterCount = Math.max(0, rows.length - 1);
  const jobs: ChannelJob[][] = Array.from({ length: gutterCount }, () => []);
  for (const edge of allEdges) {
    const path = paths.get(edge.id);
    if (!path) continue;
    const sx = starts.get(edge.id) ?? positioned.get(edge.from)!.x + positioned.get(edge.from)!.width / 2;
    const tx = ends.get(edge.id) ?? positioned.get(edge.to)!.x + positioned.get(edge.to)!.width / 2;
    if (path.length === 2) {
      if (!aligned(sx, tx)) jobs[layer.get(edge.from)!].push({ key: edge.id, x1: sx, x2: tx, leave: [sx], arrive: [tx] });
      continue;
    }
    const corridor = skipCorridor.get(edge.id) ?? sx;
    const firstGutter = layer.get(edge.from)!;
    const lastGutter = layer.get(edge.to)! - 1;
    jobs[firstGutter].push({
      key: edge.id + ":" + firstGutter,
      x1: Math.min(sx, corridor),
      x2: Math.max(sx, corridor),
      leave: [sx],
      arrive: [corridor],
    });
    jobs[lastGutter].push({
      key: edge.id + ":" + lastGutter,
      x1: Math.min(corridor, tx),
      x2: Math.max(corridor, tx),
      leave: [corridor],
      arrive: [tx],
    });
  }
  const packed = jobs.map(slot => assignChannels(slot));
  const topPad = Math.max(PAD, CLEAR + APPROACH + LANE_PITCH);
  const bottomPad = Math.max(PAD, CLEAR + APPROACH + LANE_PITCH);
  const gutters = packed.map(slot => gutterSize(slot.count));
  let y = topPad;
  const rankHeight = (l: number) => Math.max(
    height,
    ...rows[l].filter(id => metadata.has(id)).map(id => positioned.get(id)!.height),
  );
  for (let l = 0; l < rows.length; l++) {
    const maxH = rankHeight(l);
    for (const id of rows[l]) {
      const node = positioned.get(id)!;
      node.y = sized ? y + (maxH - node.height) / 2 : y;
    }
    y += maxH + (l < gutterCount ? gutters[l] : 0);
  }
  const layoutHeight = (rows.length ? y : topPad + height) + bottomPad;
  const layoutWidth = left + body + LANE_PITCH * laneCount + PAD;
  const layoutNodes = [...positioned.values()].filter(node => metadata.has(node.id));

  function rankTop(l: number) {
    return Math.min(...rows[l].map(id => positioned.get(id)!.y));
  }

  function channelY(gutter: number, key: string) {
    const top = rankTop(gutter) + rankHeight(gutter);
    return top + APPROACH + (packed[gutter].assigned.get(key) ?? 0) * CHANNEL_PITCH;
  }

  function buildSkipPoints(edge: DagLayoutInputEdge, corridor: number) {
    const source = positioned.get(edge.from)!;
    const target = positioned.get(edge.to)!;
    const sx = starts.get(edge.id)!;
    const tx = ends.get(edge.id)!;
    const points: Point[] = [];
    pushPoint(points, { x: sx, y: source.y + source.height });
    if (!aligned(sx, corridor)) {
      const cy = channelY(source.layer, edge.id + ":" + source.layer);
      pushPoint(points, { x: sx, y: cy });
      pushPoint(points, { x: corridor, y: cy });
    }
    if (!aligned(corridor, tx)) {
      const cy = channelY(target.layer - 1, edge.id + ":" + (target.layer - 1));
      pushPoint(points, { x: corridor, y: cy });
      pushPoint(points, { x: tx, y: cy });
      pushPoint(points, { x: tx, y: target.y });
    } else {
      pushPoint(points, { x: tx, y: target.y });
    }
    return compress(points);
  }

  function skipPolylineClear(edge: DagLayoutInputEdge, points: Point[]) {
    if (points.length < 2) return false;
    for (let i = 0; i < points.length - 1; i++) {
      if (!segmentClear(points[i], points[i + 1], layoutNodes, blocked, edge.id)) return false;
    }
    return approachOk(points) && polylineSeparated(points, blocked, edge.id);
  }

  function gutterChannels(gutter: number) {
    const top = rankTop(gutter) + rankHeight(gutter);
    const bottom = top + gutters[gutter];
    const ys: number[] = [];
    for (let cy = top + APPROACH; cy <= bottom - APPROACH; cy += CHANNEL_PITCH) ys.push(cy);
    return ys;
  }

  function adjacentOk(edge: DagLayoutInputEdge, points: Point[]) {
    return approachOk(points)
      && !polylineHitsNodes(points, layoutNodes)
      && polylineSeparated(points, blocked, edge.id);
  }

  function buildAdjacent(edge: DagLayoutInputEdge, cy: number | undefined) {
    const source = positioned.get(edge.from)!;
    const target = positioned.get(edge.to)!;
    const sx = starts.get(edge.id)!;
    const tx = ends.get(edge.id)!;
    const points: Point[] = [];
    pushPoint(points, { x: sx, y: source.y + source.height });
    if (cy === undefined || aligned(sx, tx)) {
      pushPoint(points, { x: tx, y: target.y });
      return compress(points);
    }
    pushPoint(points, { x: sx, y: cy });
    pushPoint(points, { x: tx, y: cy });
    pushPoint(points, { x: tx, y: target.y });
    return compress(points);
  }

  function buildDetour(edge: DagLayoutInputEdge, vx: number, cy1: number, cy2: number) {
    const source = positioned.get(edge.from)!;
    const target = positioned.get(edge.to)!;
    const sx = starts.get(edge.id)!;
    const tx = ends.get(edge.id)!;
    const points: Point[] = [];
    pushPoint(points, { x: sx, y: source.y + source.height });
    pushPoint(points, { x: sx, y: cy1 });
    pushPoint(points, { x: vx, y: cy1 });
    pushPoint(points, { x: vx, y: cy2 });
    pushPoint(points, { x: tx, y: cy2 });
    pushPoint(points, { x: tx, y: target.y });
    return compress(points);
  }

  function routeAdjacent(edge: DagLayoutInputEdge) {
    const source = positioned.get(edge.from)!;
    const sx = starts.get(edge.id)!;
    const tx = ends.get(edge.id)!;
    if (aligned(sx, tx)) {
      const straight = buildAdjacent(edge, undefined);
      if (adjacentOk(edge, straight)) return straight;
    }
    const preferred = channelY(source.layer, edge.id);
    const preferredPoints = buildAdjacent(edge, preferred);
    if (adjacentOk(edge, preferredPoints)) return preferredPoints;
    const channels = gutterChannels(source.layer);
    for (const cy of channels) {
      const points = buildAdjacent(edge, cy);
      if (adjacentOk(edge, points)) return points;
    }
    const candidates = new Set<number>([
      sx - CHANNEL_PITCH, sx + CHANNEL_PITCH, tx - CHANNEL_PITCH, tx + CHANNEL_PITCH,
    ]);
    for (const node of layoutNodes) {
      candidates.add(node.x - CLEAR);
      candidates.add(node.x + node.width + CLEAR);
      candidates.add(node.x - INTERIOR_GAP);
      candidates.add(node.x + node.width + INTERIOR_GAP);
    }
    for (const segment of blocked) {
      candidates.add(segment.a.x - CHANNEL_PITCH);
      candidates.add(segment.a.x + CHANNEL_PITCH);
      candidates.add(segment.b.x - CHANNEL_PITCH);
      candidates.add(segment.b.x + CHANNEL_PITCH);
    }
    const reserved = new Set<number>();
    for (const [id, x] of starts) if (id !== edge.id) reserved.add(x);
    for (const [id, x] of ends) if (id !== edge.id) reserved.add(x);
    const ordered = [...candidates].sort((a, b) =>
      Math.abs(a - sx) + Math.abs(a - tx) - (Math.abs(b - sx) + Math.abs(b - tx)) || a - b);
    for (const cy1 of channels) {
      for (const cy2 of channels) {
        if (cy1 === cy2) continue;
        for (const vx of ordered) {
          if (vx === sx || vx === tx || reserved.has(vx)) continue;
          const points = buildDetour(edge, vx, cy1, cy2);
          if (adjacentOk(edge, points)) return points;
        }
      }
    }
    return preferredPoints;
  }

  function pickClearSkipCorridor(edge: DagLayoutInputEdge, sx: number, tx: number) {
    const source = positioned.get(edge.from)!;
    const target = positioned.get(edge.to)!;
    const candidates = new Set<number>([sx, tx, skipCorridor.get(edge.id) ?? sx]);
    for (const node of layoutNodes) {
      candidates.add(node.x - CLEAR);
      candidates.add(node.x + node.width + CLEAR);
      candidates.add(node.x - INTERIOR_GAP);
      candidates.add(node.x + node.width + INTERIOR_GAP);
    }
    for (const segment of blocked) {
      candidates.add(segment.a.x - CHANNEL_PITCH);
      candidates.add(segment.a.x + CHANNEL_PITCH);
      candidates.add(segment.b.x - CHANNEL_PITCH);
      candidates.add(segment.b.x + CHANNEL_PITCH);
    }
    const ordered = [...candidates].sort((a, b) =>
      Number(b === sx) - Number(a === sx)
      || Math.abs(a - sx) - Math.abs(b - sx)
      || a - b);
    for (const x of ordered) {
      if (skippedRankHit(x, source.layer, target.layer)) continue;
      if (skipPolylineClear(edge, buildSkipPoints(edge, x))) return x;
    }
    return sx;
  }

  const layoutEdges: DagLayoutEdge[] = [];
  const blocked: Segment[] = [];
  let occupancy: Occupancy | undefined;
  function occupy(id: string, points: Point[]) {
    const from = blocked.length;
    for (let i = 0; i < points.length - 1; i++) blocked.push({ a: points[i], b: points[i + 1], id });
    occupyIndex(occupancy, from);
  }

  function routeForward(edge: DagLayoutInputEdge) {
    const path = paths.get(edge.id)!;
    if (path.length === 2) return routeAdjacent(edge);
    const sx = starts.get(edge.id)!;
    const tx = ends.get(edge.id)!;
    const corridor = pickClearSkipCorridor(edge, sx, tx);
    skipCorridor.set(edge.id, corridor);
    return buildSkipPoints(edge, corridor);
  }

  const forwardOrder = allEdges.filter(edge => paths.get(edge.id)).slice().sort((a, b) => {
    const aStraight = (paths.get(a.id)?.length === 2 && aligned(starts.get(a.id)!, ends.get(a.id)!)) ? 0 : 1;
    const bStraight = (paths.get(b.id)?.length === 2 && aligned(starts.get(b.id)!, ends.get(b.id)!)) ? 0 : 1;
    return aStraight - bStraight || a.id.localeCompare(b.id);
  });
  for (const edge of forwardOrder) {
    const points = routeForward(edge);
    occupy(edge.id, points);
    layoutEdges.push({ ...edge, isBackEdge: false, points });
  }

  const span = (edge: DagLayoutInputEdge) => Math.abs(layer.get(edge.from)! - layer.get(edge.to)!);
  const orderedReturns = returns.slice().sort((a, b) => span(a) - span(b) || a.id.localeCompare(b.id));
  function realRow(layerIndex: number) {
    return rows[layerIndex].filter(id => metadata.has(id));
  }
  function exterior(id: string, side: number) {
    const node = positioned.get(id)!;
    const row = realRow(node.layer);
    return row[side ? row.length - 1 : 0] === id;
  }
  function faceX(id: string, side: number) {
    const node = positioned.get(id)!;
    return node.x + side * node.width;
  }
  function laneX(side: number, track: number) {
    return left + side * body + (side ? 1 : -1) * LANE_PITCH * (track + 1);
  }
  function gapX(id: string, side: number) {
    const dir = side ? 1 : -1;
    const face = faceX(id, side);
    const node = positioned.get(id)!;
    const neighbor = side
      ? Math.min(...layoutNodes.filter(other => other.layer === node.layer && other.x > node.x).map(other => other.x), node.x + node.width + H_GAP)
      : Math.max(...layoutNodes.filter(other => other.layer === node.layer && other.x < node.x).map(other => other.x + other.width), node.x - H_GAP);
    const preferred = face + dir * INTERIOR_GAP;
    const lo = side ? face + APPROACH : neighbor + APPROACH;
    const hi = side ? neighbor - APPROACH : face - APPROACH;
    if (preferred >= lo && preferred <= hi) return preferred;
    return (lo + hi) / 2;
  }

  const xs = new Set<number>([CLEAR, layoutWidth - CLEAR]);
  const ys = new Set<number>([CLEAR, layoutHeight - CLEAR, topPad - APPROACH, layoutHeight - bottomPad + APPROACH]);
  for (const node of [...positioned.values()]) {
    xs.add(node.x - CLEAR);
    xs.add(node.x + node.width + CLEAR);
    xs.add(node.x + node.width / 2);
    xs.add(node.x - INTERIOR_GAP);
    xs.add(node.x + node.width + INTERIOR_GAP);
    ys.add(node.y - CLEAR);
    ys.add(node.y + node.height + CLEAR);
    ys.add(node.y + node.height / 2);
    ys.add(node.y - APPROACH);
    ys.add(node.y + node.height + APPROACH);
  }
  for (let g = 0; g < gutterCount; g++) {
    const top = rankTop(g) + rankHeight(g);
    for (let channel = 0; channel < packed[g].count + 2; channel++) {
      ys.add(top + APPROACH + channel * CHANNEL_PITCH);
    }
    ys.add(top + CLEAR);
    ys.add(top + gutters[g] - CLEAR);
    ys.add(top + gutters[g] / 2);
  }
  for (let track = 0; track < laneCount; track++) {
    xs.add(laneX(0, track));
    xs.add(laneX(1, track));
    ys.add(CLEAR + track * CHANNEL_PITCH);
    ys.add(layoutHeight - CLEAR - track * CHANNEL_PITCH);
  }
  for (const segment of blocked) {
    xs.add(segment.a.x);
    xs.add(segment.b.x);
    xs.add(segment.a.x - CHANNEL_PITCH);
    xs.add(segment.a.x + CHANNEL_PITCH);
    xs.add(segment.b.x - CHANNEL_PITCH);
    xs.add(segment.b.x + CHANNEL_PITCH);
    ys.add(segment.a.y);
    ys.add(segment.b.y);
    ys.add(segment.a.y - CHANNEL_PITCH);
    ys.add(segment.a.y + CHANNEL_PITCH);
    ys.add(segment.b.y - CHANNEL_PITCH);
    ys.add(segment.b.y + CHANNEL_PITCH);
  }
  const returnById = new Map(returns.map(edge => [edge.id, edge]));
  const chosenSides = new Map<string, number>();
  const facing = new Set<string>();
  const lanes = [0, 0];
  for (const edge of returns) {
    const source = positioned.get(edge.from)!;
    const target = positioned.get(edge.to)!;
    const dx = target.x - source.x;
    const left = source.x < target.x ? source : target;
    const right = source.x < target.x ? target : source;
    const adjacent = source.layer === target.layer && !layoutNodes.some(node =>
      node.id !== source.id && node.id !== target.id && node.layer === source.layer
      && node.x > left.x && node.x < right.x);
    if (adjacent) facing.add(edge.id);
    const side = dx === 0 ? Number(lanes[0] > lanes[1]) : Number(dx > 0);
    chosenSides.set(edge.id, side);
    lanes[side]++;
  }
  function assignSidePorts(sideOf: Map<string, number>) {
    const groups = new Map<string, Array<{ edgeId: string; end: "from" | "to"; nodeId: string }>>();
    for (const edge of returns) {
      const side = sideOf.get(edge.id) ?? 0;
      for (const end of ["from", "to"] as const) {
        const nodeId = edge[end];
        const face = end === "to" && facing.has(edge.id) ? 1 - side : side;
        const key = nodeId + "\0" + face;
        const list = groups.get(key) ?? [];
        list.push({ edgeId: edge.id, end, nodeId });
        groups.set(key, list);
      }
    }
    const result = new Map<string, number>();
    for (const group of groups.values()) {
      const node = positioned.get(group[0].nodeId)!;
      group.sort((a, b) => {
        const edgeA = returnById.get(a.edgeId)!;
        const edgeB = returnById.get(b.edgeId)!;
        const oppA = positioned.get(a.end === "from" ? edgeA.to : edgeA.from)!;
        const oppB = positioned.get(b.end === "from" ? edgeB.to : edgeB.from)!;
        return oppB.y - oppA.y || a.edgeId.localeCompare(b.edgeId);
      });
      const n = group.length;
      const center = node.y + node.height / 2;
      group.forEach((item, i) => {
        const y = n === 1 ? center : center + PORT_PITCH * (i - (n - 1) / 2);
        result.set(item.edgeId + "\0" + item.end, clampSidePort(node, y));
      });
    }
    return result;
  }

  let sidePorts = assignSidePorts(chosenSides);
  for (const node of layoutNodes) {
    const center = node.y + node.height / 2;
    ys.add(clampSidePort(node, center));
    ys.add(clampSidePort(node, node.y + SIDE_INSET));
    ys.add(clampSidePort(node, node.y + node.height - SIDE_INSET));
    for (let n = 2; n <= Math.max(2, returns.length); n++) {
      for (let i = 0; i < n; i++) {
        ys.add(clampSidePort(node, center + PORT_PITCH * (i - (n - 1) / 2)));
      }
    }
  }
  for (const edge of orderedReturns) {
    for (const side of [0, 1]) {
      xs.add(gapX(edge.from, side));
      xs.add(gapX(edge.to, side));
      xs.add(faceX(edge.from, side) + (side ? APPROACH : -APPROACH));
      xs.add(faceX(edge.to, side) + (side ? APPROACH : -APPROACH));
    }
  }
  for (const y of sidePorts.values()) ys.add(y);
  const gridX = [...xs].filter(x => x >= CLEAR && x <= layoutWidth - CLEAR).sort((a, b) => a - b);
  const gridY = [...ys].filter(v => v >= CLEAR && v <= layoutHeight - CLEAR).sort((a, b) => a - b);
  function routingOccupancy() {
    return occupancy ??= createOccupancy(gridX, gridY, layoutNodes, blocked);
  }

  function finishReturn(points: Point[], edge: DagLayoutInputEdge) {
    const compact = compress(points);
    if (!polylineSeparated(compact, blocked, edge.id) || compact.length < 2) return undefined;
    for (let i = 0; i < compact.length - 1; i++) {
      if (!segmentClear(compact[i], compact[i + 1], layoutNodes, blocked, edge.id)) return undefined;
    }
    const first = Math.hypot(compact[1].x - compact[0].x, compact[1].y - compact[0].y);
    const lastA = compact[compact.length - 2];
    const lastB = compact[compact.length - 1];
    const last = Math.hypot(lastB.x - lastA.x, lastB.y - lastA.y);
    if (first < APPROACH || last < APPROACH) return undefined;
    if (compact[0].y !== compact[1].y || compact[compact.length - 2].y !== compact[compact.length - 1].y) {
      return undefined;
    }
    return compact;
  }

  const minRealY = layoutNodes.length ? Math.min(...layoutNodes.map(node => node.y)) : 0;
  function returnBand(edge: DagLayoutInputEdge): YBand {
    const source = positioned.get(edge.from)!;
    const target = positioned.get(edge.to)!;
    const upper = source.y <= target.y ? source : target;
    const lower = source.y <= target.y ? target : source;
    return {
      yMin: Math.max(minRealY, upper.y - V_GAP),
      yMax: lower.y + lower.height + V_GAP,
    };
  }
  function polylineInBand(points: Point[], band: YBand) {
    return points.every(point => point.y >= band.yMin && point.y <= band.yMax);
  }
  function acceptReturn(points: Point[] | undefined, edge: DagLayoutInputEdge, band: YBand) {
    if (!points) return undefined;
    const compact = finishReturn(points, edge);
    return compact && polylineInBand(compact, band) ? compact : undefined;
  }

  function localReturn(edge: DagLayoutInputEdge, side: number, band: YBand) {
    const startY = sidePorts.get(edge.id + "\0" + "from")!;
    const endY = sidePorts.get(edge.id + "\0" + "to")!;
    const start = { x: faceX(edge.from, side), y: startY };
    if (facing.has(edge.id)) {
      const end = { x: faceX(edge.to, 1 - side), y: endY };
      const direct = [start, end];
      if (startY === endY && polylineSeparated(direct, blocked, edge.id)) return direct;
      if (startY !== endY) {
        const dir = side ? 1 : -1;
        const startOut = { x: start.x + dir * APPROACH, y: startY };
        const endOut = { x: end.x - dir * APPROACH, y: endY };
        const dogleg = [start, startOut, { x: startOut.x, y: endY }, endOut, end];
        if (polylineInBand(dogleg, band) && !polylineHitsNodes(dogleg, layoutNodes)
          && polylineSeparated(dogleg, blocked, edge.id)
          && Math.abs(end.x - endOut.x) >= APPROACH) return dogleg;
      }
      return undefined;
    }
    const end = { x: faceX(edge.to, side), y: endY };
    if (startY === endY) return undefined;
    const dir = side ? 1 : -1;
    const near = side ? Math.max(start.x, end.x) : Math.min(start.x, end.x);
    for (let i = 1; i <= returns.length + 2; i++) {
      const x = near + dir * i * CHANNEL_PITCH;
      const candidate = [start, { x, y: startY }, { x, y: endY }, end];
      if (x < CLEAR || x > layoutWidth - CLEAR) break;
      const source = positioned.get(edge.from)!;
      const bend = startY > endY ? source.y - APPROACH : source.y + source.height + APPROACH;
      const exit = start.x + dir * APPROACH;
      const dogleg = [start, { x: exit, y: startY }, { x: exit, y: bend },
        { x, y: bend }, { x, y: endY }, end];
      for (const path of [candidate, dogleg]) {
        if (polylineInBand(path, band) && !polylineHitsNodes(path, layoutNodes)
          && polylineSeparated(path, blocked, edge.id)) return path;
      }
    }
    return undefined;
  }

  function routeReturn(edge: DagLayoutInputEdge, side: number, track: number, band: YBand) {
    const direction = side ? 1 : -1;
    const rail = laneX(side, track);
    const start = { x: faceX(edge.from, side), y: sidePorts.get(edge.id + "\0" + "from")! };
    const end = { x: faceX(edge.to, side), y: sidePorts.get(edge.id + "\0" + "to")! };
    const startOut = { x: start.x + direction * APPROACH, y: start.y };
    const endOut = { x: end.x + direction * APPROACH, y: end.y };
    const startJoin = exterior(edge.from, side) ? startOut : { x: gapX(edge.from, side), y: start.y };
    const endJoin = exterior(edge.to, side) ? endOut : { x: gapX(edge.to, side), y: end.y };
    const railStart = { x: rail, y: startJoin.y };
    const railEnd = { x: rail, y: endJoin.y };
    const hops: Array<[Point, Point]> = [
      [startJoin, railStart],
      [railStart, railEnd],
      [railEnd, endJoin],
    ];
    const points: Point[] = [start];
    if (startJoin.x !== startOut.x) pushPoint(points, startOut);
    pushPoint(points, startJoin);
    for (const [from, to] of hops) {
      const straight = (from.x === to.x || from.y === to.y)
        && inYBand(from.y, band) && inYBand(to.y, band)
        && segmentClear(from, to, layoutNodes, blocked, edge.id);
      const routed = straight ? [from, to] : routeGrid(from, to, routingOccupancy(), band);
      if (!routed) return undefined;
      for (const point of routed) pushPoint(points, point);
    }
    pushPoint(points, endJoin);
    if (endJoin.x !== endOut.x) pushPoint(points, endOut);
    pushPoint(points, end);
    return acceptReturn(points, edge, band);
  }

  const forwardSegments = blocked.length;

  function fallbackReturn(edge: DagLayoutInputEdge, side: number, band: YBand) {
    const direction = side ? 1 : -1;
    const startY = sidePorts.get(edge.id + "\0" + "from")
      ?? positioned.get(edge.from)!.y + positioned.get(edge.from)!.height / 2;
    const endY = sidePorts.get(edge.id + "\0" + "to")
      ?? positioned.get(edge.to)!.y + positioned.get(edge.to)!.height / 2;
    const start = { x: faceX(edge.from, side), y: startY };
    const end = { x: faceX(edge.to, side), y: endY };
    const startOut = { x: start.x + direction * APPROACH, y: start.y };
    const endOut = { x: end.x + direction * APPROACH, y: end.y };
    const mid = routeGrid(startOut, endOut, routingOccupancy(), band);
    return mid ? acceptReturn([start, ...mid, end], edge, band) : undefined;
  }

  // Flipping a side changes the centering of every port on that face.
  // Rebuild from the forward snapshot before retrying with the new ports.
  const flipped = new Set<string>();
  for (;;) {
    blocked.length = forwardSegments;
    if (occupancy) occupancy.generation++;
    sidePorts = assignSidePorts(chosenSides);
    const routed: DagLayoutEdge[] = [];
    for (const edge of orderedReturns) {
      const side = chosenSides.get(edge.id)!;
      const band = returnBand(edge);
      let points = localReturn(edge, side, band);
      if (!points && facing.delete(edge.id)) break;
      points ??= fallbackReturn(edge, side, band)
        ?? routeReturn(edge, side, routed.length, band);
      if (!points && !flipped.has(edge.id)) {
        flipped.add(edge.id);
        chosenSides.set(edge.id, 1 - side);
        break;
      }
      if (!points) {
        const rail = laneX(side, routed.length);
        const start = { x: faceX(edge.from, side), y: sidePorts.get(edge.id + "\0from")! };
        const end = { x: faceX(edge.to, side), y: sidePorts.get(edge.id + "\0to")! };
        // Escape interior faces through the adjacent gutters. A direct
        // horizontal run to an exterior rail would cut through siblings.
        const exit = start.x + (side ? APPROACH : -APPROACH);
        const entry = end.x + (side ? APPROACH : -APPROACH);
        const source = positioned.get(edge.from)!;
        const target = positioned.get(edge.to)!;
        const top = Math.min(source.y, target.y) - APPROACH;
        const bottom = Math.max(source.y + source.height, target.y + target.height) + APPROACH;
        const y1 = source.y <= target.y && top >= band.yMin ? top : bottom;
        const y2 = target.y <= source.y && top >= band.yMin ? top : bottom;
        points = compress([start, { x: exit, y: start.y }, { x: exit, y: y1 },
          { x: rail, y: y1 }, { x: rail, y: y2 }, { x: entry, y: y2 },
          { x: entry, y: end.y }, end]);
      }
      occupy(edge.id, points);
      routed.push({ ...edge, isBackEdge: true, points });
    }
    if (routed.length === orderedReturns.length) {
      layoutEdges.push(...routed);
      break;
    }
  }

  const byId = new Map(layoutEdges.map(edge => [edge.id, edge]));
  const layout: DagLayoutResult = {
    nodes: layoutNodes,
    edges: allEdges.map(edge => byId.get(edge.id)!).filter(Boolean),
    groups: [],
    width: layoutWidth,
    height: layoutHeight,
  };
  return { alternative, layout };
}

function layoutGroupedGraph(
  nodes: DagLayoutInputNode[],
  edges: DagLayoutInputEdge[],
  groups: DagLayoutGroupInput[],
): DagLayoutResult {
  const nodeIds = new Set(nodes.map(node => node.id));
  const ofNode = membershipMap(groups);
  const groupedIds = new Set(ofNode.keys());
  const superNodes: DagLayoutInputNode[] = [
    ...nodes.filter(node => !groupedIds.has(node.id)),
    ...groups.map(group => ({ id: groupPaintId(group.id), label: group.name })),
  ];
  const superIds = new Set(superNodes.map(node => node.id));
  const superEdges = collapseExternalGroupEdges(
    edges.filter(edge => nodeIds.has(edge.from) && nodeIds.has(edge.to)),
    groups,
  ).filter(edge => superIds.has(edge.from) && superIds.has(edge.to));
  const unitSizes = new Map(groups.map(group => [groupPaintId(group.id), groupUnitSize(group)]));
  const first = placeGraph(superNodes, superEdges, false, unitSizes);
  const chosen = !first.alternative ? first.layout : (() => {
    const second = placeGraph(superNodes, superEdges, true, unitSizes);
    const a = drawingScore(first.layout);
    const b = drawingScore(second.layout);
    return b.conflicts < a.conflicts || (a.conflicts === b.conflicts &&
      (b.length < a.length || (a.length === b.length && b.crossings < a.crossings)))
      ? second.layout : first.layout;
  })();

  const byId = new Map(nodes.map(node => [node.id, node]));
  const layoutNodes: DagLayoutNode[] = [];
  const layoutGroups: DagLayoutGroup[] = [];
  for (const group of groups) {
    const box = chosen.nodes.find(node => node.id === groupPaintId(group.id));
    if (!box) continue;
    const title = groupTitle(group.name, group.kind);
    layoutGroups.push({
      id: group.id,
      name: group.name,
      kind: group.kind,
      title,
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      layer: box.layer,
    });
    const memberIds = group.memberNodeIds.filter(id => byId.has(id));
    const innerWidth = memberIds.length * NODE_WIDTH + Math.max(0, memberIds.length - 1) * H_GAP;
    let memberX = box.x + (box.width - innerWidth) / 2;
    const memberY = box.y + 20 + 16;
    for (const id of memberIds) {
      const meta = byId.get(id)!;
      layoutNodes.push({
        id, label: meta.label, x: memberX, y: memberY,
        width: NODE_WIDTH, height: NODE_HEIGHT, layer: box.layer,
      });
      memberX += NODE_WIDTH + H_GAP;
    }
    if (group.joinNodeId && byId.has(group.joinNodeId)) {
      const meta = byId.get(group.joinNodeId)!;
      layoutNodes.push({
        id: group.joinNodeId,
        label: meta.label,
        x: box.x + (box.width - NODE_WIDTH) / 2,
        y: memberY + NODE_HEIGHT + 32,
        width: NODE_WIDTH,
        height: NODE_HEIGHT,
        layer: box.layer,
      });
    }
  }
  for (const node of chosen.nodes) {
    if (node.id.startsWith("ensemble:")) continue;
    const meta = byId.get(node.id);
    if (!meta) continue;
    layoutNodes.push({
      ...node,
      label: meta.label,
    });
  }

  const internals = edges.filter(edge =>
    nodeIds.has(edge.from) && nodeIds.has(edge.to) && classifyGroupEdge(edge, groups) === "internal");
  const internalLaid = routeInternalEdges(internals, layoutNodes);
  const collapsedById = new Map(superEdges.map(edge => [edge.id, edge]));
  const externalLaid = chosen.edges.map(edge => ({
    ...edge,
    isBackEdge: Boolean(collapsedById.get(edge.id)?.isBackEdge),
    sourceNodeId: edge.from.startsWith("ensemble:")
      ? groups.find(group => groupPaintId(group.id) === edge.from)?.joinNodeId
        ?? groups.find(group => groupPaintId(group.id) === edge.from)?.memberNodeIds[0]
      : edge.from,
  }));

  const maxX = Math.max(
    chosen.width,
    ...layoutGroups.map(group => group.x + group.width + PAD),
    ...layoutNodes.map(node => node.x + node.width + PAD),
  );
  const maxY = Math.max(
    chosen.height,
    ...layoutGroups.map(group => group.y + group.height + PAD),
    ...layoutNodes.map(node => node.y + node.height + PAD),
  );
  return {
    nodes: layoutNodes.slice().sort((a, b) => a.id.localeCompare(b.id)),
    edges: [...externalLaid, ...internalLaid].slice().sort((a, b) => a.id.localeCompare(b.id)),
    groups: layoutGroups.slice().sort((a, b) => a.id.localeCompare(b.id)),
    width: maxX,
    height: maxY,
  };
}

function routeInternalEdges(
  edges: DagLayoutInputEdge[],
  nodes: DagLayoutNode[],
): DagLayoutEdge[] {
  const byId = new Map(nodes.map(node => [node.id, node]));
  const incoming = new Map<string, DagLayoutInputEdge[]>();
  for (const edge of edges) {
    const list = incoming.get(edge.to) ?? [];
    list.push(edge);
    incoming.set(edge.to, list);
  }
  for (const list of incoming.values()) {
    list.sort((a, b) => (byId.get(a.from)?.x ?? 0) - (byId.get(b.from)?.x ?? 0) || a.id.localeCompare(b.id));
  }
  return edges.flatMap(edge => {
    const source = byId.get(edge.from);
    const target = byId.get(edge.to);
    if (!source || !target) return [];
    const peers = incoming.get(edge.to) ?? [edge];
    const index = peers.findIndex(item => item.id === edge.id);
    const pitch = peers.length === 1 ? 0 : PORT_PITCH * (index - (peers.length - 1) / 2);
    const sx = source.x + source.width / 2;
    const tx = clampPort(target.x, target.x + target.width / 2 + pitch, target.width);
    const sy = source.y + source.height;
    const ty = target.y;
    const mid = sy + Math.max(APPROACH, (ty - sy) / 2);
    const points = sx === tx
      ? [{ x: sx, y: sy }, { x: tx, y: ty }]
      : [{ x: sx, y: sy }, { x: sx, y: mid }, { x: tx, y: mid }, { x: tx, y: ty }];
    return [{
      id: edge.id,
      from: edge.from,
      to: edge.to,
      isBackEdge: Boolean(edge.isBackEdge),
      route: edge.route,
      condition: edge.condition,
      internal: true,
      sourceNodeId: edge.from,
      points,
    }];
  });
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
