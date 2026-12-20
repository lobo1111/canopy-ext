export const MIN_SCALE = 0.5;
export const MAX_SCALE = 2;
export const ZOOM_STEP = 0.1;
export const FIT_PADDING = 16;
export const FIT_FLOOR = 0.1;
export const DRAG_THRESHOLD = 4;

export type ViewportState = {
  scale: number;
  panX: number;
  panY: number;
};

export type ViewportNode = {
  x: number;
  y: number;
  width: number;
  height: number;
};

export function clampScale(scale: number): number {
  return Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale));
}

export function nextInteractiveScale(current: number, delta: number): number {
  const raw = current + delta;
  if (current < MIN_SCALE) {
    if (delta <= 0) {
      return current;
    }
    if (raw < MIN_SCALE) {
      return Math.max(FIT_FLOOR, raw);
    }
    return clampScale(raw);
  }
  return clampScale(raw);
}

export function zoomToward(
  state: ViewportState,
  nextScale: number,
  originX: number,
  originY: number,
): ViewportState {
  if (state.scale === 0 || nextScale === state.scale) {
    return nextScale === state.scale ? state : { ...state, scale: nextScale };
  }
  const worldX = (originX - state.panX) / state.scale;
  const worldY = (originY - state.panY) / state.scale;
  return {
    scale: nextScale,
    panX: originX - worldX * nextScale,
    panY: originY - worldY * nextScale,
  };
}

export function buttonZoom(
  state: ViewportState,
  viewportW: number,
  viewportH: number,
  delta: number,
): ViewportState {
  return zoomToward(
    state,
    nextInteractiveScale(state.scale, delta),
    viewportW / 2,
    viewportH / 2,
  );
}

export function wheelZoom(
  state: ViewportState,
  deltaY: number,
  pointerX: number,
  pointerY: number,
): ViewportState {
  const delta = deltaY < 0 ? ZOOM_STEP : -ZOOM_STEP;
  return zoomToward(
    state,
    nextInteractiveScale(state.scale, delta),
    pointerX,
    pointerY,
  );
}

export function panBy(state: ViewportState, dx: number, dy: number): ViewportState {
  return {
    ...state,
    panX: state.panX + dx,
    panY: state.panY + dy,
  };
}

export function fitViewport(
  layoutW: number,
  layoutH: number,
  viewW: number,
  viewH: number,
): ViewportState {
  const innerW = viewW - 2 * FIT_PADDING;
  const innerH = viewH - 2 * FIT_PADDING;
  if (layoutW <= 0 || layoutH <= 0 || innerW <= 0 || innerH <= 0) {
    return { scale: FIT_FLOOR, panX: 0, panY: 0 };
  }
  const scale = Math.max(FIT_FLOOR, Math.min(1, innerW / layoutW, innerH / layoutH));
  return {
    scale,
    panX: (viewW - layoutW * scale) / 2,
    panY: (viewH - layoutH * scale) / 2,
  };
}

export function defaultStartPan(
  start: ViewportNode | undefined,
  viewW: number,
  viewH: number,
  scale = 1,
): { panX: number; panY: number } {
  if (!start || viewW <= 0 || viewH <= 0) {
    return { panX: 0, panY: 0 };
  }
  return {
    panX: viewW / 2 - (start.x + start.width / 2) * scale,
    panY: viewH / 2 - (start.y + start.height / 2) * scale,
  };
}

export function followPan(
  node: ViewportNode,
  viewW: number,
  viewH: number,
  scale: number,
): { panX: number; panY: number } {
  return defaultStartPan(node, viewW, viewH, scale);
}

export function revealNode(
  state: ViewportState,
  node: ViewportNode,
  viewW: number,
  viewH: number,
): ViewportState {
  const left = state.panX + node.x * state.scale;
  const top = state.panY + node.y * state.scale;
  const right = left + node.width * state.scale;
  const bottom = top + node.height * state.scale;
  let panX = state.panX;
  let panY = state.panY;
  if (node.width * state.scale > viewW) {
    panX -= left;
  } else if (left < 0) {
    panX -= left;
  } else if (right > viewW) {
    panX -= right - viewW;
  }
  if (node.height * state.scale > viewH) {
    panY -= top;
  } else if (top < 0) {
    panY -= top;
  } else if (bottom > viewH) {
    panY -= bottom - viewH;
  }
  return { ...state, panX, panY };
}

export function movedPastDragThreshold(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_THRESHOLD;
}

export function isEmptyCanvas(
  target: { closest?: (selector: string) => unknown } | null | undefined,
): boolean {
  return !target?.closest?.(".dag-node");
}
