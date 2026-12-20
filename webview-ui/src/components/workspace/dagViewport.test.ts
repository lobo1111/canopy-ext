import { expect, it } from "vitest";
import {
  DRAG_THRESHOLD,
  FIT_FLOOR,
  MAX_SCALE,
  MIN_SCALE,
  buttonZoom,
  clampScale,
  defaultStartPan,
  fitViewport,
  followPan,
  isEmptyCanvas,
  movedPastDragThreshold,
  panBy,
  revealNode,
  wheelZoom,
  zoomToward,
  type ViewportState,
} from "./dagViewport";

const origin: ViewportState = { scale: 1, panX: 40, panY: 20 };

it("clamps interactive scale to 0.5 and 2.0", () => {
  expect(clampScale(0.49)).toBe(MIN_SCALE);
  expect(clampScale(2.1)).toBe(MAX_SCALE);
  expect(clampScale(1)).toBe(1);
});

it("wheel deltaY < 0 at scale 1 yields 1.1 and keeps the pointer world point fixed", () => {
  const pointerX = 120;
  const pointerY = 80;
  const worldX = (pointerX - origin.panX) / origin.scale;
  const worldY = (pointerY - origin.panY) / origin.scale;
  const next = wheelZoom(origin, -40, pointerX, pointerY);
  expect(next.scale).toBeCloseTo(1.1);
  expect(next.panX + worldX * next.scale).toBeCloseTo(pointerX);
  expect(next.panY + worldY * next.scale).toBeCloseTo(pointerY);
});

it("wheel zoom clamps at 0.5 and 2.0 and leaves pan when scale cannot change", () => {
  const atMax: ViewportState = { scale: 2, panX: 10, panY: 12 };
  expect(wheelZoom(atMax, -20, 50, 50)).toEqual(atMax);
  const atMin: ViewportState = { scale: 0.5, panX: 8, panY: 6 };
  expect(wheelZoom(atMin, 20, 50, 50)).toEqual(atMin);
});

it("button zoom toward center changes scale by 0.1 and clamps", () => {
  const zoomed = buttonZoom(origin, 400, 300, 0.1);
  expect(zoomed.scale).toBeCloseTo(1.1);
  expect(zoomed.panX + ((200 - origin.panX) / origin.scale) * zoomed.scale).toBeCloseTo(200);
  expect(buttonZoom({ scale: 2, panX: 0, panY: 0 }, 400, 300, 0.1).scale).toBe(2);
  expect(buttonZoom({ scale: 0.5, panX: 0, panY: 0 }, 400, 300, -0.1).scale).toBe(0.5);
});

it("Fit of 812x858 into 400x500 uses 16px padding, may go below 0.5, and never exceeds 1", () => {
  const fitted = fitViewport(812, 858, 400, 500);
  const expected = Math.min(1, (400 - 32) / 812, (500 - 32) / 858);
  expect(fitted.scale).toBeCloseTo(expected);
  expect(fitted.scale).toBeLessThan(0.5);
  expect(fitted.panX).toBeCloseTo((400 - 812 * fitted.scale) / 2);
  expect(fitted.panY).toBeCloseTo((500 - 858 * fitted.scale) / 2);
  expect(fitViewport(200, 100, 800, 600).scale).toBe(1);
});

it("Fit of a zero or padded-away viewport floors at 0.1", () => {
  expect(fitViewport(0, 858, 400, 500)).toEqual({ scale: FIT_FLOOR, panX: 0, panY: 0 });
  expect(fitViewport(812, 858, 20, 20)).toEqual({ scale: FIT_FLOOR, panX: 0, panY: 0 });
});

it("keeps Fit scale on wheel zoom-out and still adds 0.1 on wheel zoom-in", () => {
  const fitted: ViewportState = { scale: 0.45, panX: 10, panY: 8 };
  expect(wheelZoom(fitted, 30, 40, 40).scale).toBeCloseTo(0.45);
  expect(wheelZoom(fitted, -30, 40, 40).scale).toBeCloseTo(0.55);
});

it("pan delta (10, -4) adds to pan at scale 1 and at scale 2", () => {
  const atOne = panBy({ scale: 1, panX: 3, panY: 7 }, 10, -4);
  expect(atOne).toEqual({ scale: 1, panX: 13, panY: 3 });
  const atTwo = panBy({ scale: 2, panX: 3, panY: 7 }, 10, -4);
  expect(atTwo).toEqual({ scale: 2, panX: 13, panY: 3 });
});

it("treats hypot(3,0) as a click and hypot(4,0) as a drag", () => {
  expect(movedPastDragThreshold(3, 0)).toBe(false);
  expect(movedPastDragThreshold(4, 0)).toBe(true);
  expect(DRAG_THRESHOLD).toBe(4);
});

it("default Start pan centers a node at (528, 56)", () => {
  const start = { x: 528, y: 56, width: 132, height: 38 };
  const pan = defaultStartPan(start, 400, 300, 1);
  expect(pan.panX + (start.x + start.width / 2)).toBeCloseTo(200);
  expect(pan.panY + (start.y + start.height / 2)).toBeCloseTo(150);
  expect(defaultStartPan(undefined, 400, 300)).toEqual({ panX: 0, panY: 0 });
  expect(defaultStartPan(start, 0, 300)).toEqual({ panX: 0, panY: 0 });
});

it("follow pan centers a node at the current scale", () => {
  const node = { x: 100, y: 40, width: 132, height: 38 };
  const pan = followPan(node, 400, 300, 2);
  expect(pan.panX + (node.x + node.width / 2) * 2).toBeCloseTo(200);
  expect(pan.panY + (node.y + node.height / 2) * 2).toBeCloseTo(150);
});

it("revealNode pans the minimum amount that brings a focused node into view", () => {
  const node = { x: 0, y: 0, width: 100, height: 40 };
  const visible = revealNode({ scale: 1, panX: 20, panY: 20 }, node, 400, 300);
  expect(visible).toEqual({ scale: 1, panX: 20, panY: 20 });
  const clipped = revealNode({ scale: 1, panX: -30, panY: -10 }, node, 400, 300);
  expect(clipped.panX).toBe(0);
  expect(clipped.panY).toBe(0);
});

it("zoomToward keeps the origin world point when scale is unchanged or zero", () => {
  expect(zoomToward(origin, 1, 10, 10)).toBe(origin);
  expect(zoomToward({ scale: 0, panX: 1, panY: 2 }, 1, 10, 10)).toEqual({
    scale: 1,
    panX: 1,
    panY: 2,
  });
});

it("isEmptyCanvas is true unless the target is inside .dag-node", () => {
  expect(isEmptyCanvas(null)).toBe(true);
  expect(isEmptyCanvas({ closest: () => null })).toBe(true);
  expect(isEmptyCanvas({ closest: () => ({}) })).toBe(false);
});
