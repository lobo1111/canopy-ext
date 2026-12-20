export const FIT_PADDING = 16;
export const FIT_FLOOR = 0.1;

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
