import { expect, it } from "vitest";
import { FIT_FLOOR, fitViewport, revealNode } from "./dagViewport";

it("Fit of 812x858 into 400x500 uses 16px padding, may go below 0.5, and never exceeds 1", () => {
  const fitted = fitViewport(812, 858, 400, 500);
  const expected = Math.min(1, (400 - 32) / 812, (500 - 32) / 858);
  expect(fitted.scale).toBeCloseTo(expected);
  expect(fitted.scale).toBeLessThanOrEqual(1);
  expect(fitted.scale).toBeLessThan(0.5);
  expect(fitted.panX).toBeCloseTo((400 - 812 * fitted.scale) / 2);
  expect(fitted.panY).toBeCloseTo((500 - 858 * fitted.scale) / 2);
  expect(fitted.panX).toBeCloseTo(16);
  expect(fitViewport(200, 100, 800, 600).scale).toBe(1);
});

it("Fit of a zero or padded-away viewport floors at 0.1", () => {
  expect(fitViewport(0, 858, 400, 500)).toEqual({ scale: FIT_FLOOR, panX: 0, panY: 0 });
  expect(fitViewport(812, 0, 400, 500)).toEqual({ scale: FIT_FLOOR, panX: 0, panY: 0 });
  expect(fitViewport(812, 858, 0, 500)).toEqual({ scale: FIT_FLOOR, panX: 0, panY: 0 });
  expect(fitViewport(812, 858, 20, 20)).toEqual({ scale: FIT_FLOOR, panX: 0, panY: 0 });
});

it("revealNode pans the minimum amount that brings a focused node into view", () => {
  const node = { x: 0, y: 0, width: 100, height: 40 };
  const visible = revealNode({ scale: 1, panX: 20, panY: 20 }, node, 400, 300);
  expect(visible).toEqual({ scale: 1, panX: 20, panY: 20 });
  const clipped = revealNode({ scale: 1, panX: -30, panY: -10 }, node, 400, 300);
  expect(clipped.panX).toBe(0);
  expect(clipped.panY).toBe(0);
});
