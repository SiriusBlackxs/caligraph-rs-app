import type { StrokeLineStyle, StrokePoint } from './types';

export interface DrawRibbonOptions {
  isHighlighter?: boolean;
  compositeOp?: GlobalCompositeOperation;
  lineStyle?: StrokeLineStyle;
}

interface RibbonPolygon {
  left: Array<{ x: number; y: number }>;
  right: Array<{ x: number; y: number }>;
  triangleCount: number;
}

function computeRibbonOffsets(
  deduped: readonly StrokePoint[],
  baseWidth: number,
  zoom: number,
): RibbonPolygon {
  const n = deduped.length;
  if (n === 0) return { left: [], right: [], triangleCount: 0 };

  if (n === 1) {
    const p = deduped[0];
    return {
      left: [{ x: p.x, y: p.y }],
      right: [{ x: p.x, y: p.y }],
      triangleCount: 10,
    };
  }

  let minP = deduped[0].pressure;
  let maxP = deduped[0].pressure;
  for (let i = 1; i < n; i++) {
    const pr = deduped[i].pressure;
    if (pr < minP) minP = pr;
    if (pr > maxP) maxP = pr;
  }
  const hasPressureVariation = maxP - minP >= 0.045;

  const left: Array<{ x: number; y: number }> = new Array(n);
  const right: Array<{ x: number; y: number }> = new Array(n);

  for (let i = 0; i < n; i++) {
    const p = deduped[i];
    let tx = 0;
    let ty = 0;

    if (i === 0) {
      tx = deduped[1].x - p.x;
      ty = deduped[1].y - p.y;
    } else if (i === n - 1) {
      tx = p.x - deduped[n - 2].x;
      ty = p.y - deduped[n - 2].y;
    } else {
      const bx = p.x - deduped[i - 1].x;
      const by = p.y - deduped[i - 1].y;
      const bLen = Math.max(Math.hypot(bx, by), 1e-4);
      const fx = deduped[i + 1].x - p.x;
      const fy = deduped[i + 1].y - p.y;
      const fLen = Math.max(Math.hypot(fx, fy), 1e-4);
      tx = bx / bLen + fx / fLen;
      ty = by / bLen + fy / fLen;
      if (Math.hypot(tx, ty) < 1e-3) {
        tx = fx / fLen;
        ty = fy / fLen;
      }
    }

    const len = Math.max(Math.hypot(tx, ty), 1e-4);
    const nx = -ty / len;
    const ny = tx / len;
    const taper = hasPressureVariation && n >= 4 && (i === 0 || i === n - 1) ? 0.72 : 1.0;
    const halfW = Math.max(baseWidth * p.pressure * 0.5 * zoom * taper, 0.45);

    left[i] = { x: p.x + nx * halfW, y: p.y + ny * halfW };
    right[i] = { x: p.x - nx * halfW, y: p.y - ny * halfW };
  }

  return {
    left,
    right,
    triangleCount: Math.max((n - 1) * 2 + 16, 0),
  };
}

/**
 * Generates left/right normal-offset ribbon contours (analogous to GPU triangle-strip
 * mesh vertices in `mesh.rs`) for crisp variable-width fountain-pen rendering.
 */
export function buildRibbonContour(
  points: readonly StrokePoint[],
  baseWidth: number,
  zoom: number,
): RibbonPolygon {
  const deduped: StrokePoint[] = [];
  for (const p of points) {
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const prev = deduped[deduped.length - 1];
    if (!prev || Math.hypot(p.x - prev.x, p.y - prev.y) >= 0.25) {
      deduped.push(p);
    }
  }
  if (deduped.length === 0 && points.length > 0 && Number.isFinite(points[0].x)) {
    deduped.push(points[0]);
  }
  return computeRibbonOffsets(deduped, baseWidth, zoom);
}

export function drawRibbonOnCanvas(
  ctx: CanvasRenderingContext2D,
  points: readonly StrokePoint[],
  baseWidth: number,
  color: string,
  zoom: number,
  panX: number,
  panY: number,
  centerX: number,
  centerY: number,
  alpha = 1,
  viewW?: number,
  viewH?: number,
  options?: DrawRibbonOptions,
): number {
  if (points.length === 0) return 0;

  // Fast viewport culling so off-screen strokes incur zero allocation or draw calls during pan/zoom
  if (viewW !== undefined && viewH !== undefined && viewW > 0 && viewH > 0) {
    let minSx = Infinity;
    let minSy = Infinity;
    let maxSx = -Infinity;
    let maxSy = -Infinity;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      const sx = centerX + p.x * zoom + panX;
      const sy = centerY + p.y * zoom + panY;
      if (sx < minSx) minSx = sx;
      if (sy < minSy) minSy = sy;
      if (sx > maxSx) maxSx = sx;
      if (sy > maxSy) maxSy = sy;
    }
    const pad = Math.max(baseWidth * zoom, 8) + 8;
    if (
      !Number.isFinite(minSx) ||
      maxSx < -pad ||
      minSx > viewW + pad ||
      maxSy < -pad ||
      minSy > viewH + pad
    ) {
      return 0;
    }
  }

  const minDistSq = 0.35 * 0.35;
  const screenPts: StrokePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
    const sx = centerX + p.x * zoom + panX;
    const sy = centerY + p.y * zoom + panY;
    const prev = screenPts[screenPts.length - 1];
    if (!prev) {
      screenPts.push({ x: sx, y: sy, pressure: p.pressure, t_s: p.t_s });
      continue;
    }
    const dx = sx - prev.x;
    const dy = sy - prev.y;
    if (dx * dx + dy * dy >= minDistSq) {
      screenPts.push({ x: sx, y: sy, pressure: p.pressure, t_s: p.t_s });
    }
  }
  if (screenPts.length === 0) return 0;

  const isHl = Boolean(options?.isHighlighter || alpha < 0.72);
  const lineStyle = options?.lineStyle ?? 'solid';

  ctx.save();
  ctx.fillStyle = color;
  ctx.strokeStyle = color;
  ctx.globalAlpha = alpha;
  if (options?.compositeOp) {
    ctx.globalCompositeOperation = options.compositeOp;
  }

  if (screenPts.length === 1) {
    const p = screenPts[0];
    if (isHl) {
      const halfW = Math.max(baseWidth * 0.5 * zoom, 3);
      ctx.fillRect(p.x - halfW * 0.45, p.y - halfW, halfW * 0.9, halfW * 2);
      ctx.restore();
      return 6;
    }
    const r = Math.max(baseWidth * p.pressure * 0.5 * zoom, 0.75);
    ctx.beginPath();
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    return 10;
  }

  // Authentic Xournal++ chisel highlighter: flat marker ends, uniform band width, zero overlap seams
  if (isHl) {
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'round';
    ctx.lineWidth = Math.max(baseWidth * zoom, 4);
    ctx.beginPath();
    ctx.moveTo(screenPts[0].x, screenPts[0].y);
    for (let i = 1; i < screenPts.length; i++) {
      ctx.lineTo(screenPts[i].x, screenPts[i].y);
    }
    ctx.stroke();
    ctx.restore();
    return Math.max((screenPts.length - 1) * 2, 2);
  }

  // Uniform-pressure solid strokes (geometric lines, rectangles, circles, straight/curved/double arrows)
  // render via native Canvas2D stroke() so edges stay mathematically straight, ends never pinch,
  // and corners stay crisp without protruding cap blobs.
  let minP = screenPts[0].pressure;
  let maxP = screenPts[0].pressure;
  let sumP = screenPts[0].pressure;
  for (let i = 1; i < screenPts.length; i++) {
    const pr = screenPts[i].pressure;
    sumP += pr;
    if (pr < minP) minP = pr;
    if (pr > maxP) maxP = pr;
  }
  const avgP = sumP / Math.max(screenPts.length, 1);
  const isUniformPressure = maxP - minP < 0.045;

  if (lineStyle !== 'solid' || isUniformPressure) {
    const strokeW = Math.max(baseWidth * avgP * zoom, lineStyle === 'solid' ? 0.9 : 1.1);
    ctx.lineWidth = strokeW;
    ctx.lineCap = lineStyle === 'dashed' ? 'butt' : 'round';
    ctx.lineJoin = 'round';
    if (lineStyle !== 'solid') {
      ctx.setLineDash(
        lineStyle === 'dashed'
          ? [Math.max(strokeW * 3.4, 8), Math.max(strokeW * 2.2, 6)]
          : [0.5, Math.max(strokeW * 2.4, 5)],
      );
    }
    const first = screenPts[0];
    const last = screenPts[screenPts.length - 1];
    const isClosed =
      screenPts.length >= 4 && Math.hypot(last.x - first.x, last.y - first.y) <= Math.max(strokeW * 0.35, 1.5);
    ctx.beginPath();
    ctx.moveTo(first.x, first.y);
    const limit = isClosed ? screenPts.length - 1 : screenPts.length;
    for (let i = 1; i < limit; i++) {
      ctx.lineTo(screenPts[i].x, screenPts[i].y);
    }
    if (isClosed) {
      ctx.closePath();
    }
    ctx.stroke();
    ctx.restore();
    return Math.max((screenPts.length - 1) * 2, 2);
  }

  const { left, right, triangleCount } = computeRibbonOffsets(screenPts, baseWidth, zoom);
  const segCount = Math.min(left.length, screenPts.length);

  // Batch all segment quads into a single nonzero-wound path (prevents tight-loop holes while
  // cutting Canvas2D fill calls by ~20–40x per stroke).
  ctx.beginPath();
  for (let i = 0; i < segCount - 1; i++) {
    ctx.moveTo(left[i].x, left[i].y);
    ctx.lineTo(left[i + 1].x, left[i + 1].y);
    ctx.lineTo(right[i + 1].x, right[i + 1].y);
    ctx.lineTo(right[i].x, right[i].y);
    ctx.closePath();
  }
  ctx.fill('nonzero');

  // Batch all CCW round vertex cap discs into a single Canvas2D fill call
  ctx.beginPath();
  for (let i = 0; i < segCount; i++) {
    const p = screenPts[i];
    const taper = segCount >= 4 && (i === 0 || i === segCount - 1) ? 0.72 : 1.0;
    const r = Math.max(baseWidth * p.pressure * 0.5 * zoom * taper, 0.45);
    ctx.moveTo(p.x + r, p.y);
    ctx.arc(p.x, p.y, r, 0, Math.PI * 2);
  }
  ctx.fill();

  ctx.restore();
  return triangleCount;
}
