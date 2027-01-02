import type { StrokePoint } from './types';

export interface EraserSizeOption {
  label: string;
  title: string;
  radius: number;
}

export const ERASER_SIZE_OPTIONS: readonly EraserSizeOption[] = [
  { label: 'S', title: 'Piccola (8 px)', radius: 8 },
  { label: 'M', title: 'Media (16 px)', radius: 16 },
  { label: 'L', title: 'Grande (26 px)', radius: 26 },
  { label: 'XL', title: 'Extra grande (40 px)', radius: 40 },
];

export interface SplitResult {
  hit: boolean;
  segments: StrokePoint[][];
}

function distSq(ax: number, ay: number, bx: number, by: number): number {
  const dx = ax - bx;
  const dy = ay - by;
  return dx * dx + dy * dy;
}

function lerpPoint(a: StrokePoint, b: StrokePoint, t: number): StrokePoint {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    pressure: a.pressure + (b.pressure - a.pressure) * t,
    t_s: a.t_s + (b.t_s - a.t_s) * t,
  };
}

/**
 * Splits a single line segment (a -> b) by removing the portion inside the
 * circle (cx, cy, r). Returns 0, 1, or 2 remaining sub-segments, plus whether
 * the circle intersected or enclosed any part of the segment.
 */
function clipSegmentOutsideCircle(
  a: StrokePoint,
  b: StrokePoint,
  cx: number,
  cy: number,
  rSq: number,
): { hit: boolean; pieces: Array<[StrokePoint, StrokePoint]> } {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const fx = a.x - cx;
  const fy = a.y - cy;

  const A = dx * dx + dy * dy;
  if (A < 1e-9) {
    const inside = fx * fx + fy * fy <= rSq;
    return { hit: inside, pieces: inside ? [] : [[a, b]] };
  }

  const B = 2 * (fx * dx + fy * dy);
  const C = fx * fx + fy * fy - rSq;

  const disc = B * B - 4 * A * C;
  if (disc <= 0) {
    // No crossing; either completely outside or completely tangent at a point
    const insideA = C <= 0;
    const insideB = distSq(b.x, b.y, cx, cy) <= rSq;
    if (insideA && insideB) {
      return { hit: true, pieces: [] };
    }
    return { hit: false, pieces: [[a, b]] };
  }

  const sqrtDisc = Math.sqrt(disc);
  const t1 = (-B - sqrtDisc) / (2 * A);
  const t2 = (-B + sqrtDisc) / (2 * A);

  // Segment completely outside the circle's chord interval [t1, t2]
  if (t2 <= 0 || t1 >= 1) {
    return { hit: false, pieces: [[a, b]] };
  }

  // Entire segment lies inside the circle
  if (t1 <= 0 && t2 >= 1) {
    return { hit: true, pieces: [] };
  }

  const pieces: Array<[StrokePoint, StrokePoint]> = [];
  const eps = 1e-4;

  if (t1 > eps) {
    const exit = lerpPoint(a, b, Math.min(t1, 1));
    if (distSq(a.x, a.y, exit.x, exit.y) > 0.01) {
      pieces.push([a, exit]);
    }
  }

  if (t2 < 1 - eps) {
    const enter = lerpPoint(a, b, Math.max(t2, 0));
    if (distSq(enter.x, enter.y, b.x, b.y) > 0.01) {
      pieces.push([enter, b]);
    }
  }

  return { hit: true, pieces };
}

/**
 * Removes all portions of a polyline that fall inside the circle (cx, cy, radius),
 * computing exact chord-circle intersections so sparse strokes, straight lines,
 * rectangles, and dense freehand drawings all split cleanly right at the edge.
 */
export function splitPointsByCircle(
  points: readonly StrokePoint[],
  cx: number,
  cy: number,
  radius: number,
): SplitResult {
  if (points.length === 0 || radius <= 0) {
    return { hit: false, segments: points.length > 0 ? [[...points]] : [] };
  }

  const rSq = radius * radius;

  if (points.length === 1) {
    const p = points[0];
    if (distSq(p.x, p.y, cx, cy) <= rSq) {
      return { hit: true, segments: [] };
    }
    return { hit: false, segments: [[p]] };
  }

  let anyHit = false;
  const segments: StrokePoint[][] = [];
  let current: StrokePoint[] = [];

  const flush = () => {
    if (current.length >= 2) {
      segments.push(current);
    } else if (current.length === 1 && !anyHit) {
      segments.push(current);
    }
    current = [];
  };

  for (let i = 0; i < points.length - 1; i++) {
    const a = points[i];
    const b = points[i + 1];
    const { hit, pieces } = clipSegmentOutsideCircle(a, b, cx, cy, rSq);
    if (hit) anyHit = true;

    if (pieces.length === 0) {
      flush();
      continue;
    }

    for (let k = 0; k < pieces.length; k++) {
      const [p0, p1] = pieces[k];
      if (current.length === 0) {
        current.push(p0, p1);
      } else {
        const last = current[current.length - 1];
        if (distSq(last.x, last.y, p0.x, p0.y) <= 0.04) {
          if (distSq(last.x, last.y, p1.x, p1.y) > 0.01) {
            current.push(p1);
          }
        } else {
          flush();
          current.push(p0, p1);
        }
      }
      // If a single segment split into two pieces, the middle was erased -> flush first piece
      if (pieces.length === 2 && k === 0) {
        flush();
      }
    }
  }
  flush();

  if (!anyHit) {
    return { hit: false, segments: [[...points]] };
  }

  // Filter out microscopic sub-pixel dust fragments created when grazing an endpoint
  const cleaned = segments.filter((seg) => {
    if (seg.length < 2) return false;
    let totalLen = 0;
    for (let i = 0; i < seg.length - 1; i++) {
      totalLen += Math.hypot(seg[i + 1].x - seg[i].x, seg[i + 1].y - seg[i].y);
      if (totalLen >= 1.5) return true;
    }
    return false;
  });

  return { hit: true, segments: cleaned };
}

/**
 * Erases along the swept capsule path from (x0, y0) to (x1, y1) with the given
 * radius, preventing gaps when the user drags the precision eraser quickly.
 */
export function splitStrokeByCapsule(
  points: readonly StrokePoint[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  radius: number,
): SplitResult {
  if (points.length === 0 || radius <= 0) {
    return { hit: false, segments: points.length > 0 ? [[...points]] : [] };
  }

  const dist = Math.hypot(x1 - x0, y1 - y0);
  const stepSize = Math.max(2, radius * 0.45);
  const steps = Math.min(512, Math.max(1, Math.ceil(dist / stepSize)));

  // Fast bounding-box rejection before running exact intersections
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of points) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  const capMinX = Math.min(x0, x1) - radius;
  const capMinY = Math.min(y0, y1) - radius;
  const capMaxX = Math.max(x0, x1) + radius;
  const capMaxY = Math.max(y0, y1) + radius;
  if (maxX < capMinX || minX > capMaxX || maxY < capMinY || minY > capMaxY) {
    return { hit: false, segments: [[...points]] };
  }

  let currentList: StrokePoint[][] = [[...points]];
  let anyHit = false;

  for (let s = 0; s <= steps; s++) {
    const t = steps === 0 ? 1 : s / steps;
    const cx = x0 + (x1 - x0) * t;
    const cy = y0 + (y1 - y0) * t;
    const nextList: StrokePoint[][] = [];

    for (const seg of currentList) {
      const res = splitPointsByCircle(seg, cx, cy, radius);
      if (res.hit) anyHit = true;
      for (const piece of res.segments) {
        nextList.push(piece);
      }
    }

    currentList = nextList;
    if (currentList.length === 0) break;
  }

  return anyHit ? { hit: true, segments: currentList } : { hit: false, segments: [[...points]] };
}
