import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import type { GraphTopology } from "@shared/protocol";
import { computeDAGLayout, dagLayoutMemoKey, pointsToPath } from "./dagLayout";
import {
  MAX_SCALE,
  MIN_SCALE,
  ZOOM_STEP,
  buttonZoom,
  defaultStartPan,
  fitViewport,
  followPan,
  isEmptyCanvas,
  movedPastDragThreshold,
  panBy,
  revealNode,
  wheelZoom,
  type ViewportState,
} from "./dagViewport";

const useIsoLayoutEffect = typeof document !== "undefined" ? useLayoutEffect : useEffect;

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
  const layoutKey = dagLayoutMemoKey(topology);
  const layout = useMemo(() => computeDAGLayout(topology.nodes, topology.edges), [layoutKey]);
  const viewport = useRef<HTMLDivElement>(null);
  const liveIds = currentNodeIds ?? (currentNodeId ? [currentNodeId] : []);
  const live = new Set(liveIds);
  const currentNode = layout.nodes.find(n => n.id === currentNodeId);
  const x = currentNode?.x;
  const y = currentNode?.y;
  const [view, setView] = useState<ViewportState>({ scale: 1, panX: 0, panY: 0 });
  const [panning, setPanning] = useState(false);
  const viewRef = useRef(view);
  const layoutRef = useRef(layout);
  const didDefaultPan = useRef(false);
  const drag = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
    fromNode: boolean;
    panning: boolean;
  } | null>(null);
  const suppressSelect = useRef(false);
  viewRef.current = view;
  layoutRef.current = layout;

  useIsoLayoutEffect(() => {
    const pane = viewport.current;
    if (!pane) {
      return;
    }
    const applyDefault = () => {
      if (didDefaultPan.current || pane.clientWidth <= 0 || pane.clientHeight <= 0) {
        return;
      }
      const current = currentNodeId
        ? layoutRef.current.nodes.find((node) => node.id === currentNodeId)
        : undefined;
      const start = layoutRef.current.nodes.find((node) => node.label === "Start");
      const pan = current
        ? followPan(current, pane.clientWidth, pane.clientHeight, 1)
        : defaultStartPan(start, pane.clientWidth, pane.clientHeight, 1);
      didDefaultPan.current = true;
      setView((current) => ({ ...current, panX: pan.panX, panY: pan.panY }));
    };
    applyDefault();
    if (didDefaultPan.current || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(applyDefault);
    observer.observe(pane);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const pane = viewport.current;
    if (!pane || x === undefined || y === undefined || pane.contains(document.activeElement)) {
      return;
    }
    if (pane.clientWidth <= 0 || pane.clientHeight <= 0 || !currentNode) {
      return;
    }
    const pan = followPan(currentNode, pane.clientWidth, pane.clientHeight, viewRef.current.scale);
    setView((current) => ({ ...current, panX: pan.panX, panY: pan.panY }));
  }, [x, y, currentNode?.width, currentNode?.height]);

  useEffect(() => {
    const pane = viewport.current;
    if (!pane) {
      return;
    }
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = pane.getBoundingClientRect();
      setView((current) => wheelZoom(current, event.deltaY, event.clientX - rect.left, event.clientY - rect.top));
    };
    pane.addEventListener("wheel", onWheel, { passive: false });
    return () => pane.removeEventListener("wheel", onWheel);
  }, []);

  const zoomBy = (delta: number) => {
    const pane = viewport.current;
    if (!pane) {
      return;
    }
    setView((current) => buttonZoom(current, pane.clientWidth, pane.clientHeight, delta));
  };

  const fit = () => {
    const pane = viewport.current;
    if (!pane || pane.clientWidth <= 0 || pane.clientHeight <= 0) {
      return;
    }
    setView(fitViewport(layout.width, layout.height, pane.clientWidth, pane.clientHeight));
  };

  const endPan = (pointerId?: number) => {
    const pane = viewport.current;
    const active = drag.current;
    if (!active) {
      setPanning(false);
      return;
    }
    if (pointerId !== undefined && active.pointerId !== pointerId) {
      return;
    }
    if (pane?.hasPointerCapture?.(active.pointerId)) {
      pane.releasePointerCapture(active.pointerId);
    }
    drag.current = null;
    setPanning(false);
  };

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) {
      return;
    }
    suppressSelect.current = false;
    const fromNode = !isEmptyCanvas(event.target as { closest?: (selector: string) => unknown });
    drag.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      lastX: event.clientX,
      lastY: event.clientY,
      fromNode,
      panning: !fromNode,
    };
    if (!fromNode) {
      event.currentTarget.setPointerCapture(event.pointerId);
      setPanning(true);
    }
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) {
      return;
    }
    const dx = event.clientX - active.startX;
    const dy = event.clientY - active.startY;
    if (!active.panning) {
      if (!movedPastDragThreshold(dx, dy)) {
        return;
      }
      active.panning = true;
      suppressSelect.current = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      setPanning(true);
    }
    const moveX = event.clientX - active.lastX;
    const moveY = event.clientY - active.lastY;
    active.lastX = event.clientX;
    active.lastY = event.clientY;
    if (moveX !== 0 || moveY !== 0) {
      setView((current) => panBy(current, moveX, moveY));
    }
  };

  const onViewportKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (event.key === "+" || event.key === "=") {
      event.preventDefault();
      zoomBy(ZOOM_STEP);
    } else if (event.key === "-") {
      event.preventDefault();
      zoomBy(-ZOOM_STEP);
    } else if (event.key === "0") {
      event.preventDefault();
      fit();
    }
  };

  const selectNode = (id: string) => {
    if (suppressSelect.current) {
      suppressSelect.current = false;
      return;
    }
    select(id);
  };

  return (
    <>
      <div className="dag-toolbar">
        <button type="button" className="btn secondary" disabled={view.scale >= MAX_SCALE} onClick={() => zoomBy(ZOOM_STEP)}>
          Zoom in
        </button>
        <button type="button" className="btn secondary" disabled={view.scale <= MIN_SCALE} onClick={() => zoomBy(-ZOOM_STEP)}>
          Zoom out
        </button>
        <button type="button" className="btn secondary" onClick={fit}>
          Fit
        </button>
      </div>
      <div
        className={panning ? "dag-viewport is-panning" : "dag-viewport"}
        ref={viewport}
        tabIndex={0}
        aria-label="Graph visualization"
        aria-keyshortcuts="+ = - 0"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={(event) => endPan(event.pointerId)}
        onPointerCancel={(event) => endPan(event.pointerId)}
        onLostPointerCapture={() => endPan()}
        onKeyDown={onViewportKeyDown}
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
                  onClick={() => selectNode(node.id)}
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
    </>
  );
}
