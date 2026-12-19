import type { StrokePoint } from './types';

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function pushSegment(
  out: StrokePoint[],
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  pressure: number,
  t_s: number,
  skipFirst: boolean,
): void {
  const dist = Math.hypot(x1 - x0, y1 - y0);
  const steps = Math.min(Math.max(Math.ceil(dist / 12), 2), 48);
  const startIdx = skipFirst ? 1 : 0;
  for (let i = startIdx; i <= steps; i++) {
    const t = i / steps;
    out.push({
      x: lerp(x0, x1, t),
      y: lerp(y0, y1, t),
      pressure,
      t_s,
    });
  }
}

export function buildLinePoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  t_s = 0,
): StrokePoint[] {
  const out: StrokePoint[] = [];
  pushSegment(out, x0, y0, x1, y1, 0.58, t_s, false);
  return out;
}

export function buildArrowPoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  t_s = 0,
): StrokePoint[] {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len = Math.hypot(dx, dy);
  if (len < 4) {
    return buildLinePoints(x0, y0, x1, y1, t_s);
  }

  const ux = dx / len;
  const uy = dy / len;
  const nx = -uy;
  const ny = ux;

  const headLen = Math.min(Math.max(len * 0.24, 12), 26);
  const halfW = headLen * 0.42;
  const baseX = x1 - ux * headLen * 0.85;
  const baseY = y1 - uy * headLen * 0.85;

  const leftX = x1 - ux * headLen + nx * halfW;
  const leftY = y1 - uy * headLen + ny * halfW;
  const rightX = x1 - ux * headLen - nx * halfW;
  const rightY = y1 - uy * headLen - ny * halfW;

  const out: StrokePoint[] = [];
  pushSegment(out, x0, y0, baseX, baseY, 0.58, t_s, false);
  pushSegment(out, baseX, baseY, leftX, leftY, 0.56, t_s, true);
  pushSegment(out, leftX, leftY, x1, y1, 0.6, t_s, true);
  pushSegment(out, x1, y1, rightX, rightY, 0.58, t_s, true);
  pushSegment(out, rightX, rightY, baseX, baseY, 0.56, t_s, true);
  return out;
}

export function buildRectPoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  t_s = 0,
): StrokePoint[] {
  const minX = Math.min(x0, x1);
  const maxX = Math.max(x0, x1);
  const minY = Math.min(y0, y1);
  const maxY = Math.max(y0, y1);
  const corners: Array<[number, number]> = [
    [minX, minY],
    [maxX, minY],
    [maxX, maxY],
    [minX, maxY],
    [minX, minY],
  ];

  const out: StrokePoint[] = [];
  for (let i = 0; i < corners.length - 1; i++) {
    const [ax, ay] = corners[i];
    const [bx, by] = corners[i + 1];
    const segLen = Math.hypot(bx - ax, by - ay);
    if (segLen > 6) {
      const ux = (bx - ax) / segLen;
      const uy = (by - ay) / segLen;
      const anchor = Math.min(segLen * 0.12, 2.5);
      if (i === 0) {
        out.push({ x: ax, y: ay, pressure: 0.58, t_s });
      }
      out.push({ x: ax + ux * anchor, y: ay + uy * anchor, pressure: 0.58, t_s });
      pushSegment(
        out,
        ax + ux * anchor,
        ay + uy * anchor,
        bx - ux * anchor,
        by - uy * anchor,
        0.58,
        t_s,
        true,
      );
      out.push({ x: bx, y: by, pressure: 0.58, t_s });
    } else {
      pushSegment(out, ax, ay, bx, by, 0.58, t_s, i > 0);
    }
  }
  return out;
}

export function buildEllipsePoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  t_s = 0,
): StrokePoint[] {
  const cx = (x0 + x1) * 0.5;
  const cy = (y0 + y1) * 0.5;
  const rx = Math.max(Math.abs(x1 - x0) * 0.5, 2);
  const ry = Math.max(Math.abs(y1 - y0) * 0.5, 2);
  const segments = 56;
  const out: StrokePoint[] = [];
  for (let i = 0; i <= segments; i++) {
    const theta = (i / segments) * Math.PI * 2;
    out.push({
      x: cx + rx * Math.cos(theta),
      y: cy + ry * Math.sin(theta),
      pressure: 0.58,
      t_s,
    });
  }
  const overlap = 0.04;
  out.push({
    x: cx + rx * Math.cos(overlap),
    y: cy + ry * Math.sin(overlap),
    pressure: 0.58,
    t_s,
  });
  return out;
}

export function hitTestStroke(
  points: readonly StrokePoint[],
  wx: number,
  wy: number,
  threshold: number,
): boolean {
  if (points.length === 0) return false;
  if (points.length === 1) {
    return Math.hypot(points[0].x - wx, points[0].y - wy) <= threshold;
  }

  const threshSq = threshold * threshold;
  for (let i = 0; i < points.length - 1; i++) {
    const ax = points[i].x;
    const ay = points[i].y;
    const bx = points[i + 1].x;
    const by = points[i + 1].y;
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;
    const t =
      lenSq > 1e-9 ? Math.min(Math.max(((wx - ax) * dx + (wy - ay) * dy) / lenSq, 0), 1) : 0;
    const px = ax + t * dx;
    const py = ay + t * dy;
    const distSq = (wx - px) * (wx - px) + (wy - py) * (wy - py);
    if (distSq <= threshSq) {
      return true;
    }
  }
  return false;
}
