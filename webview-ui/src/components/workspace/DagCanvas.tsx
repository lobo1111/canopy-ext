import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { GraphTopology } from "@shared/protocol";
import { computeDAGLayout, dagLayoutMemoKey, pointsToPath } from "./dagLayout";
import { fitViewport, revealNode, type ViewportState } from "./dagViewport";

const useIsoLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

function visibleGroupTitle(title: string, groupWidth: number): string {
  return title.length * 7 <= groupWidth - 32 ? title : truncate(title, 16);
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

function sameView(a: ViewportState, b: ViewportState): boolean {
  return a.scale === b.scale && a.panX === b.panX && a.panY === b.panY;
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
  const layoutKey = dagLayoutMemoKey(topology);
  const layout = useMemo(
    () => computeDAGLayout(topology.nodes, topology.edges, topology.groups ?? []),
    [layoutKey],
  );
  const viewport = useRef<HTMLDivElement>(null);
  const liveIds = currentNodeIds ?? (currentNodeId ? [currentNodeId] : []);
  const live = new Set(liveIds);
  const [view, setView] = useState<ViewportState>({ scale: 1, panX: 0, panY: 0 });

  useIsoLayoutEffect(() => {
    const pane = viewport.current;
    if (!pane) {
      return;
    }
    const applyFit = () => {
      if (pane.clientWidth <= 0 || pane.clientHeight <= 0) {
        return;
      }
      const next = fitViewport(layout.width, layout.height, pane.clientWidth, pane.clientHeight);
      setView((current) => (sameView(current, next) ? current : next));
    };
    applyFit();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(applyFit);
    observer.observe(pane);
    return () => observer.disconnect();
  }, [layout.width, layout.height]);

  return (
    <div
      className="dag-viewport"
      ref={viewport}
      tabIndex={0}
      aria-label="Graph visualization"
    >
      <div
        className="dag-stage"
        style={{ transform: `translate(${view.panX}px, ${view.panY}px) scale(${view.scale})` }}
      >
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
              markerUnits="userSpaceOnUse"
              refX="6"
              refY="3"
              orient="auto"
            >
              <path d="M0,0 L6,3 L0,6 Z" className="dag-arrow" />
            </marker>
          </defs>
          {(layout.groups ?? []).map((group) => (
            <g key={group.id} className="dag-group">
              <title>{group.title}</title>
              <rect
                className="dag-group-rect"
                x={group.x}
                y={group.y}
                width={group.width}
                height={group.height}
                rx={8}
              />
              <text
                className="dag-group-title"
                x={group.x + group.width / 2}
                y={group.y + 14}
                textAnchor="middle"
              >
                {visibleGroupTitle(group.title, group.width)}
              </text>
            </g>
          ))}
          {layout.edges.map((edge) => {
            const takenKey = edge.sourceNodeId ?? edge.from;
            const taken = typeof edge.route === "string" && edge.route.length > 0
              && (takenRoutes?.[takenKey] ?? []).includes(edge.route);
            return (
              <path
                key={edge.id}
                d={pointsToPath(edge.points)}
                className={["dag-edge", edge.internal ? "internal" : "", edge.isBackEdge ? "back" : "", taken ? "taken" : ""].filter(Boolean).join(" ")}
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
                onFocus={() => {
                  const pane = viewport.current;
                  if (!pane || pane.clientWidth <= 0 || pane.clientHeight <= 0) {
                    return;
                  }
                  setView((currentView) => revealNode(currentView, node, pane.clientWidth, pane.clientHeight));
                }}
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
    </div>
  );
}
