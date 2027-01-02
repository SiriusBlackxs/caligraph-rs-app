import type { ArrowStyle, StrokePoint } from './types';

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

function pushQuadraticCurve(
  out: StrokePoint[],
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  pressureAt: (t: number) => number,
  t_s: number,
  skipFirst: boolean,
  maxSteps = 44,
): void {
  const approxLen = Math.hypot(cx - x0, cy - y0) + Math.hypot(x1 - cx, y1 - cy);
  const steps = Math.min(Math.max(Math.ceil(approxLen / 8), 8), maxSteps);
  const startIdx = skipFirst ? 1 : 0;
  for (let i = startIdx; i <= steps; i++) {
    const t = i / steps;
    const inv = 1 - t;
    out.push({
      x: inv * inv * x0 + 2 * inv * t * cx + t * t * x1,
      y: inv * inv * y0 + 2 * inv * t * cy + t * t * y1,
      pressure: pressureAt(t),
      t_s,
    });
  }
}

function pushOpenChevron(
  out: StrokePoint[],
  tipX: number,
  tipY: number,
  dirX: number,
  dirY: number,
  headLen: number,
  spreadRad: number,
  pressure: number,
  t_s: number,
  organicCurve = false,
): void {
  const baseAngle = Math.atan2(dirY, dirX);
  const backAngleL = baseAngle + Math.PI - spreadRad;
  const backAngleR = baseAngle + Math.PI + spreadRad;
  const lx = tipX + Math.cos(backAngleL) * headLen;
  const ly = tipY + Math.sin(backAngleL) * headLen;
  const rx = tipX + Math.cos(backAngleR) * headLen;
  const ry = tipY + Math.sin(backAngleR) * headLen;

  if (organicCurve) {
    const lCx = (tipX + lx) * 0.5 + (tipY - ly) * 0.08;
    const lCy = (tipY + ly) * 0.5 + (lx - tipX) * 0.08;
    const rCx = (tipX + rx) * 0.5 - (tipY - ry) * 0.08;
    const rCy = (tipY + ry) * 0.5 - (lx - tipX) * 0.08;
    pushQuadraticCurve(out, tipX, tipY, lCx, lCy, lx, ly, (t) => pressure * (1 - 0.28 * t), t_s, true, 12);
    pushQuadraticCurve(out, lx, ly, lCx, lCy, tipX, tipY, (t) => pressure * (0.72 + 0.22 * t), t_s, true, 10);
    pushQuadraticCurve(out, tipX, tipY, rCx, rCy, rx, ry, (t) => pressure * (0.98 - 0.30 * t), t_s, true, 12);
  } else {
    pushSegment(out, tipX, tipY, lx, ly, pressure, t_s, true);
    pushSegment(out, lx, ly, tipX, tipY, pressure, t_s, true);
    pushSegment(out, tipX, tipY, rx, ry, pressure, t_s, true);
  }
}

export function buildArrowPoints(
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  t_s = 0,
  style: ArrowStyle = 'straight',
  curveFlip = false,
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
  const out: StrokePoint[] = [];

  if (style === 'note') {
    // Aesthetic hand-drawn curved notebook arrow with gentle nib swell and open curved chevron
    const sign = curveFlip ? -1 : 1;
    const bend = Math.min(Math.max(len * 0.22, 16), 72) * sign;
    const cx = (x0 + x1) * 0.5 + nx * bend;
    const cy = (y0 + y1) * 0.5 + ny * bend;
    // Slight organic start pressure taper -> fuller middle -> crisp light tip
    pushQuadraticCurve(
      out,
      x0,
      y0,
      cx,
      cy,
      x1,
      y1,
      (t) => 0.44 + 0.20 * Math.sin(t * Math.PI),
      t_s,
      false,
    );
    const tdx = x1 - cx;
    const tdy = y1 - cy;
    const tLen = Math.max(Math.hypot(tdx, tdy), 1e-4);
    const headLen = Math.min(Math.max(len * 0.20, 12), 26);
    pushOpenChevron(out, x1, y1, tdx / tLen, tdy / tLen, headLen, 0.52, 0.56, t_s, true);
    return out;
  }

  if (style === 'curved') {
    // Clean sweeping arc arrow ideal for concept maps and margin callouts
    const sign = curveFlip ? -1 : 1;
    const bend = Math.min(Math.max(len * 0.34, 24), 115) * sign;
    const cx = (x0 + x1) * 0.5 + nx * bend;
    const cy = (y0 + y1) * 0.5 + ny * bend;
    pushQuadraticCurve(out, x0, y0, cx, cy, x1, y1, () => 0.56, t_s, false);
    const tdx = x1 - cx;
    const tdy = y1 - cy;
    const tLen = Math.max(Math.hypot(tdx, tdy), 1e-4);
    const headLen = Math.min(Math.max(len * 0.20, 12), 25);
    pushOpenChevron(out, x1, y1, tdx / tLen, tdy / tLen, headLen, 0.48, 0.56, t_s, false);
    return out;
  }

  if (style === 'double') {
    // Crisp bidirectional arrow with open chevron heads on both ends
    const headLen = Math.min(Math.max(len * 0.18, 11), 24);
    const lx0 = x0 + ux * headLen + nx * (headLen * 0.48);
    const ly0 = y0 + uy * headLen + ny * (headLen * 0.48);
    const rx0 = x0 + ux * headLen - nx * (headLen * 0.48);
    const ry0 = y0 + uy * headLen - ny * (headLen * 0.48);
    pushSegment(out, lx0, ly0, x0, y0, 0.56, t_s, false);
    pushSegment(out, x0, y0, rx0, ry0, 0.56, t_s, true);
    pushSegment(out, rx0, ry0, x0, y0, 0.56, t_s, true);
    pushSegment(out, x0, y0, x1, y1, 0.56, t_s, true);
    pushOpenChevron(out, x1, y1, ux, uy, headLen, 0.48, 0.56, t_s, false);
    return out;
  }

  const headLen = Math.min(Math.max(len * 0.24, 12), 26);
  const halfW = headLen * 0.42;
  const baseX = x1 - ux * headLen * 0.85;
  const baseY = y1 - uy * headLen * 0.85;

  const leftX = x1 - ux * headLen + nx * halfW;
  const leftY = y1 - uy * headLen + ny * halfW;
  const rightX = x1 - ux * headLen - nx * halfW;
  const rightY = y1 - uy * headLen - ny * halfW;

  pushSegment(out, x0, y0, baseX, baseY, 0.58, t_s, false);
  pushSegment(out, baseX, baseY, leftX, leftY, 0.58, t_s, true);
  pushSegment(out, leftX, leftY, x1, y1, 0.58, t_s, true);
  pushSegment(out, x1, y1, rightX, rightY, 0.58, t_s, true);
  pushSegment(out, rightX, rightY, baseX, baseY, 0.58, t_s, true);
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
    pushSegment(out, ax, ay, bx, by, 0.58, t_s, i > 0);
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
  // Ramanujan approximation for ellipse perimeter
  const h = ((rx - ry) * (rx - ry)) / ((rx + ry) * (rx + ry));
  const perimeter = Math.PI * (rx + ry) * (1 + (3 * h) / (10 + Math.sqrt(Math.max(0, 4 - 3 * h))));
  const segments = Math.min(Math.max(Math.ceil(perimeter / 10), 24), 96);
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
