import type { StrokePoint } from './types';

export interface Point2D {
  x: number;
  y: number;
}

/**
 * Ray-casting point-in-polygon check (handles concave lasso loops cleanly).
 */
export function pointInPolygon(x: number, y: number, polygon: readonly Point2D[]): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(y) || polygon.length < 3) return false;
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    if (
      !Number.isFinite(xi) ||
      !Number.isFinite(yi) ||
      !Number.isFinite(xj) ||
      !Number.isFinite(yj)
    ) {
      continue;
    }
    const intersects =
      yi > y !== yj > y &&
      x < ((xj - xi) * (y - yi)) / (yj - yi === 0 ? 1e-9 : yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

/**
 * Checks whether a stroke has a significant share of points inside a lasso polygon
 * (or at least one point for tiny strokes/dots).
 */
export function polygonContainsStroke(
  points: readonly StrokePoint[],
  polygon: readonly Point2D[],
): boolean {
  if (points.length === 0 || polygon.length < 3) return false;
  const cleanPoly: Point2D[] = [];
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const v of polygon) {
    if (!Number.isFinite(v.x) || !Number.isFinite(v.y)) continue;
    cleanPoly.push(v);
    if (v.x < minX) minX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.x > maxX) maxX = v.x;
    if (v.y > maxY) maxY = v.y;
  }
  if (cleanPoly.length < 3) return false;

  let insideCount = 0;
  let validCount = 0;
  const stride = points.length > 96 ? Math.ceil(points.length / 96) : 1;
  for (let i = 0; i < points.length; i += stride) {
    const pt = points[i];
    if (!Number.isFinite(pt.x) || !Number.isFinite(pt.y)) continue;
    validCount++;
    if (pt.x < minX || pt.x > maxX || pt.y < minY || pt.y > maxY) continue;
    if (pointInPolygon(pt.x, pt.y, cleanPoly)) {
      insideCount++;
    }
  }
  if (validCount === 0) return false;
  if (validCount <= 3) return insideCount >= 1;
  return insideCount / validCount >= 0.35;
}

/**
 * Appends a lasso vertex only when separated enough from the previous vertex
 * to keep hit-testing fast and avoid degenerate duplicate points.
 */
export function appendLassoPoint(
  polygon: readonly Point2D[],
  x: number,
  y: number,
  minStep = 3,
): Point2D[] {
  if (!Number.isFinite(x) || !Number.isFinite(y)) return [...polygon];
  const last = polygon[polygon.length - 1];
  if (last && Math.hypot(x - last.x, y - last.y) < minStep) {
    return [...polygon];
  }
  return [...polygon, { x, y }];
}
