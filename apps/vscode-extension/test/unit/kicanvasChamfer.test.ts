import { createRequire } from 'node:module';

type Point = [number, number];
type Pad = {
  size: { x: number; y: number };
  chamfer_ratio: number;
  roundrect_rratio?: number;
  chamfer: Record<string, boolean>;
};
const load = createRequire(__filename);
const contour = load('../../scripts/kicanvas-chamfer.js') as (
  pad: Pad
) => Point[] | null;
const allCorners = {
  top_left: true,
  top_right: true,
  bottom_left: true,
  bottom_right: true
};
const base: Pad = {
  size: { x: 4, y: 4 },
  chamfer_ratio: 0.25,
  chamfer: allCorners
};

describe('KiCanvas local chamfer contour', () => {
  it('cuts all four requested corners by the shorter dimension times the ratio', () => {
    expect(contour(base)).toEqual([
      [-2, -1],
      [-1, -2],
      [1, -2],
      [2, -1],
      [2, 1],
      [1, 2],
      [-1, 2],
      [-2, 1]
    ]);
  });

  it('deduplicates touching vertices at a half-size chamfer', () => {
    expect(contour({ ...base, chamfer_ratio: 0.5 })).toEqual([
      [-2, 0],
      [0, -2],
      [2, 0],
      [0, 2]
    ]);
  });

  it('preserves a rounded corner while cutting the other three', () => {
    const points = contour({
      ...base,
      roundrect_rratio: 0.25,
      chamfer: { ...allCorners, bottom_left: false }
    })!;
    expect(points.slice(0, 6)).toEqual([
      [-2, -1],
      [-1, -2],
      [1, -2],
      [2, -1],
      [2, 1],
      [1, 2]
    ]);
    expect(points.length).toBeGreaterThan(8);
    for (const [x, y] of points.slice(6)) {
      expect(Math.hypot(x + 1, y - 1)).toBeCloseTo(1, 10);
    }
  });

  it.each([0, -0.1, 0.51, Infinity, NaN])(
    'leaves unsupported ratio %s on the existing painter path',
    (ratio) => {
      expect(contour({ ...base, chamfer_ratio: ratio })).toBeNull();
    }
  );

  it('does not change ordinary roundrects or accept invalid dimensions', () => {
    expect(contour({ ...base, chamfer: {} })).toBeNull();
    expect(contour({ ...base, size: { x: 0, y: 4 } })).toBeNull();
    expect(contour({ ...base, size: { x: Infinity, y: 4 } })).toBeNull();
  });

  it('bounds rounded-corner tessellation for very large pads', () => {
    const points = contour({
      ...base,
      size: { x: 1e9, y: 1e9 },
      chamfer: { top_left: true },
      roundrect_rratio: 0.5
    })!;
    expect(points.length).toBeLessThanOrEqual(197);
    expect(points.length).toBeGreaterThan(4);
    expect(points.every((p) => p.every(Number.isFinite))).toBe(true);
  });
});
