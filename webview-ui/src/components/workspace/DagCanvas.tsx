import { useEffect, useMemo, useRef } from "react";
import type { GraphTopology } from "@shared/protocol";
import { computeDAGLayout, pointsToPath } from "./dagLayout";

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function polylineMidpoint(points: Array<{ x: number; y: number }>): { x: number; y: number } | undefined {
  if (points.length === 0) {
    return undefined;
  }
  if (points.length === 1) {
    return points[0];
  }
  let total = 0;
  const lengths: number[] = [];
  for (let i = 1; i < points.length; i += 1) {
    const len = Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y);
    lengths.push(len);
    total += len;
  }
  if (total === 0) {
    return points[0];
  }
  let remaining = total / 2;
  for (let i = 0; i < lengths.length; i += 1) {
    if (remaining <= lengths[i] || i === lengths.length - 1) {
      const t = lengths[i] === 0 ? 0 : remaining / lengths[i];
      return {
        x: points[i].x + (points[i + 1].x - points[i].x) * t,
        y: points[i].y + (points[i + 1].y - points[i].y) * t,
      };
    }
    remaining -= lengths[i];
  }
  return points[points.length - 1];
}

export function DagCanvas({
  topology, statuses, currentNodeId, currentNodeIds, takenRoutes, selectedNodeId, select,
}: {
  topology: GraphTopology;
  statuses?: ReadonlyMap<string, string>;
  currentNodeId?: string;
  currentNodeIds?: readonly string[];
  takenRoutes?: Readonly<Record<string, readonly string[]>>;
  selectedNodeId?: string;
  select: (id: string) => void;
}) {
  const layout = useMemo(() => computeDAGLayout(topology.nodes, topology.edges), [topology]);
  const viewport = useRef<HTMLDivElement>(null);
  const liveIds = currentNodeIds ?? (currentNodeId ? [currentNodeId] : []);
  const live = new Set(liveIds);
  const currentNode = layout.nodes.find(n => n.id === currentNodeId);
  const x = currentNode?.x;
  const y = currentNode?.y;
  useEffect(() => {
    const pane = viewport.current;
    if (!pane || x === undefined || y === undefined || pane.contains(document.activeElement)) return;
    // Follow step changes inside the canvas only. Polls and completion preserve manual scroll.
    pane.scrollLeft = x + (currentNode?.width ?? 0) / 2 - pane.clientWidth / 2;
    pane.scrollTop = y + (currentNode?.height ?? 0) / 2 - pane.clientHeight / 2;
  }, [x, y, currentNode?.width, currentNode?.height]);

  return (
    <div className="dag-viewport" ref={viewport}>
      <svg
        width={layout.width}
        height={layout.height}
        className="dag-svg"
      >
        <defs>
          <marker
            id="dag-arrow"
            markerWidth="8"
            markerHeight="8"
            refX="6"
            refY="3"
            orient="auto"
          >
            <path d="M0,0 L6,3 L0,6 Z" className="dag-arrow" />
          </marker>
        </defs>
        {layout.edges.map((edge) => {
          const taken = typeof edge.route === "string" && edge.route.length > 0
            && (takenRoutes?.[edge.from] ?? []).includes(edge.route);
          return (
            <path
              key={edge.id}
              d={pointsToPath(edge.points)}
              className={["dag-edge", edge.isBackEdge ? "back" : "", taken ? "taken" : ""].filter(Boolean).join(" ")}
              markerEnd="url(#dag-arrow)"
              fill="none"
            />
          );
        })}
        {layout.edges.map((edge) => {
          if (typeof edge.route !== "string" || edge.route.length === 0) {
            return null;
          }
          const mid = polylineMidpoint(edge.points);
          if (!mid) {
            return null;
          }
          return (
            <text
              key={`${edge.id}-route`}
              className="dag-edge-label"
              x={mid.x}
              y={mid.y - 6}
              textAnchor="middle"
            >
              {edge.route}
            </text>
          );
        })}
        {layout.nodes.slice().sort((a, b) => a.y - b.y || a.x - b.x).map((node) => {
          const meta = topology?.nodes.find((n) => n.id === node.id);
          // Run-scoped maps never paint "unknown"; missing key → pending (filled upstream too).
          const status = (statuses ? statuses.get(node.id) ?? "pending" : meta?.lastStatus) ?? "unknown";
          const current = live.has(node.id);
          const selected = node.id === selectedNodeId;
          return (
            <g
              key={node.id}
              className="dag-node"
              role="button" tabIndex={0}
              aria-label={`${node.label} · ${status} · Select step`}
              aria-pressed={selected}
              aria-current={current ? "step" : undefined}
              onFocus={event => event.currentTarget.scrollIntoView?.({ block: "nearest", inline: "nearest" })}
              onKeyDown={event => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  select(node.id);
                }
              }}
              onClick={() => select(node.id)}
              style={{ cursor: "pointer" }}
            >
              <title>{`${node.label} · ${status}`}</title>
              {current && <rect className="dag-current" x={node.x - 4} y={node.y - 4}
                width={node.width + 8} height={node.height + 8} rx={9} />}
              <rect
                x={node.x}
                y={node.y}
                width={node.width}
                height={node.height}
                rx={6}
                className={`dag-node-rect kind-${meta?.kind ?? "other"} ${
                  selected ? "selected" : ""
                } status-${status.toLowerCase()}`}
              />
              <text
                x={node.x + node.width / 2}
                y={node.y + 15}
                textAnchor="middle"
                className="dag-node-label"
              >
                {truncate(node.label, 16)}
              </text>
              <text className="dag-node-label" textAnchor="middle"
                x={node.x + node.width / 2} y={node.y + 30}>{truncate(status, 16)}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}
