import type { CanvasStroke, StrokePoint } from './types';

export type BoundsTuple = [number, number, number, number];

const boundsCache = new WeakMap<readonly StrokePoint[], BoundsTuple>();

/**
 * Computes and memoizes the axis-aligned bounding box of a stroke's points array.
 * Because stroke edits create new point arrays, WeakMap caching gives O(1) repeated
 * lookups during pan/zoom/selection/guide rendering with zero risk of stale entries.
 */
export function getCachedBounds(points: readonly StrokePoint[]): BoundsTuple {
  const cached = boundsCache.get(points);
  if (cached) return cached;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const result: BoundsTuple = Number.isFinite(minX)
    ? [minX, minY, maxX, maxY]
    : [0, 0, 0, 0];
  boundsCache.set(points, result);
  return result;
}

/**
 * Returns true when all samples share effectively uniform pressure (geometric lines,
 * rectangles, circles, straight/curved/double arrows).
 */
export function isUniformPressureStroke(
  points: readonly StrokePoint[],
  tolerance = 0.045,
): boolean {
  if (points.length === 0) return true;
  let minP = points[0].pressure;
  let maxP = points[0].pressure;
  if (!Number.isFinite(minP)) return false;
  for (let i = 1; i < points.length; i++) {
    const pr = points[i].pressure;
    if (!Number.isFinite(pr)) return false;
    if (pr < minP) minP = pr;
    if (pr > maxP) maxP = pr;
    if (maxP - minP >= tolerance) return false;
  }
  return true;
}

/**
 * Detects geometric shapes (explicitly tagged via `isShape` or legacy saved shapes
 * with uniform pressure drawn in freehand pen mode) so Beautify never warps them.
 */
export function isGeometricShapeStroke(
  stroke: Pick<CanvasStroke, 'isShape' | 'mode' | 'tool' | 'rawPoints' | 'displayPoints'>,
): boolean {
  if (stroke.isShape) return true;
  if (stroke.tool === 'highlighter' || stroke.mode !== 'freehand') return false;
  const pts = stroke.rawPoints.length >= 2 ? stroke.rawPoints : stroke.displayPoints;
  if (pts.length < 2) return false;
  return isUniformPressureStroke(pts, 0.045);
}
