import type { StrokePoint, StrokeSemanticHint } from './types';

export interface PendingStrokeEntry {
  id: number;
  points: StrokePoint[];
  completedAtMs: number;
}

export function boundingBox(pts: readonly StrokePoint[]): [number, number, number, number] {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
  }
  return [minX, minY, maxX, maxY];
}

function boxesNearWord(
  a: [number, number, number, number],
  b: [number, number, number, number],
): boolean {
  const margin = 60;
  const nearStandard = !(
    a[2] + margin < b[0] ||
    b[2] + margin < a[0] ||
    a[3] + margin < b[1] ||
    b[3] + margin < a[1]
  );
  if (nearStandard) return true;

  const maxH = Math.max(a[3] - a[1], b[3] - b[1], 24);
  const maxXGap = Math.min(Math.max(maxH * 1.15, 86), 280);
  const xGap = Math.max(b[0] - a[2], a[0] - b[2], 0);
  if (xGap > maxXGap) return false;
  const yOverlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  const aCy = 0.5 * (a[1] + a[3]);
  const bCy = 0.5 * (b[1] + b[3]);
  return yOverlap >= -24 || Math.abs(aCy - bCy) <= Math.max(maxH * 0.75, 40);
}

export function extractSettledClusterGroups(
  pending: Map<number, PendingStrokeEntry>,
  nowMs: number,
  settleDelayMs: number,
): PendingStrokeEntry[][] {
  const items = Array.from(pending.values());
  const n = items.length;
  if (n === 0) return [];

  const boxes = items.map((s) => boundingBox(s.points));
  const visited = new Array<boolean>(n).fill(false);
  const ready: PendingStrokeEntry[][] = [];

  for (let i = 0; i < n; i++) {
    if (visited[i]) continue;
    const stack = [i];
    const component: number[] = [];
    visited[i] = true;

    while (stack.length > 0) {
      const u = stack.pop()!;
      component.push(u);
      for (let v = 0; v < n; v++) {
        if (!visited[v] && boxesNearWord(boxes[u], boxes[v])) {
          visited[v] = true;
          stack.push(v);
        }
      }
    }

    let newest = 0;
    for (const idx of component) {
      if (items[idx].completedAtMs > newest) newest = items[idx].completedAtMs;
    }

    if (nowMs - newest >= settleDelayMs) {
      const group: PendingStrokeEntry[] = [];
      for (const idx of component) {
        const item = items[idx];
        if (pending.delete(item.id)) {
          group.push(item);
        }
      }
      group.sort((a, b) => a.id - b.id);
      ready.push(group);
    }
  }

  return ready;
}

export function medianOf(vals: number[]): number | null {
  if (vals.length === 0) return null;
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

export function computeRobustSmallAnchorXHeight(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const len = sorted.length;
  if (len === 1) return sorted[0];
  if (len === 2) {
    return sorted[1] > sorted[0] * 1.85 ? sorted[0] : 0.5 * (sorted[0] + sorted[1]);
  }
  const qLow = sorted[Math.floor(len * 0.25)];
  if (sorted[len - 1] <= qLow * 1.90) {
    return medianOf(sorted);
  }
  const minClusterCount = Math.max(2, Math.ceil(len * 0.35));
  for (let i = 0; i < len; i++) {
    const upper = sorted[i] * 1.65;
    let j = i;
    while (j + 1 < len && sorted[j + 1] <= upper) j++;
    if (j - i + 1 >= minClusterCount) {
      return medianOf(sorted.slice(i, j + 1));
    }
  }
  const anchor = sorted[Math.floor(len * 0.28)];
  const trimmed = sorted.filter((h) => h <= anchor * 1.65);
  return medianOf(trimmed.length > 0 ? trimmed : sorted);
}

/**
 * Estimates the canonical x-height across existing calligraphy strokes on the page,
 * ignoring tiny punctuation/crossbar marks while keeping giant outliers from inflating normal writing.
 */
export function estimateReferenceXHeight(
  strokes: ReadonlyArray<{
    points: readonly StrokePoint[];
    displayPoints?: readonly StrokePoint[];
    semanticHint?: StrokeSemanticHint;
  }>,
): number | undefined {
  const candidates: Array<{
    h: number;
    aspect: number;
    role?: StrokeSemanticHint['role'];
  }> = [];
  const wideNormalHeights: number[] = [];
  let maxRawH = 0;

  for (const s of strokes) {
    const pts = s.displayPoints && s.displayPoints.length >= 2 ? s.displayPoints : s.points;
    if (pts.length < 2) continue;

    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of pts) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = maxX - minX;
    const h = maxY - minY;
    if (h < 10) continue;
    if (h > maxRawH) maxRawH = h;

    const role = s.semanticHint?.role;
    if (role === 'diagram' || role === 'accent_dot' || role === 'operator') {
      continue;
    }
    const aspect = w / Math.max(h, 1);
    if (!s.semanticHint && aspect > 3.2) continue;

    candidates.push({ h, aspect, role });
    if (role === 'x_height' || (!role && aspect >= 0.28 && h >= 12)) {
      wideNormalHeights.push(h);
    }
  }

  const wideMedian = wideNormalHeights.length >= 2 ? medianOf(wideNormalHeights) : null;
  const sortedCandH = candidates.map((c) => c.h).sort((a, b) => a - b);
  const p85H =
    sortedCandH.length > 0
      ? sortedCandH[Math.min(sortedCandH.length - 1, Math.floor(sortedCandH.length * 0.85))]
      : maxRawH;
  const refHighH = Math.max(p85H, sortedCandH.length < 4 ? maxRawH : 0);
  const minAcceptedH = refHighH >= 24 ? Math.max(14, refHighH * 0.28) : 10;
  const normalizedHeights: number[] = [];

  for (const item of candidates) {
    if (item.role !== 'x_height' && item.h < minAcceptedH) continue;
    if (item.role === 'ascender' || item.role === 'descender' || item.role === 'cap') {
      normalizedHeights.push(
        wideMedian !== null && item.h < wideMedian * 1.15 ? item.h : item.h / 1.52,
      );
    } else if (!item.role && item.aspect < 0.28) {
      normalizedHeights.push(
        wideMedian === null || item.h > wideMedian * 1.24 ? item.h / 1.48 : item.h,
      );
    } else {
      normalizedHeights.push(item.h);
    }
  }

  if (normalizedHeights.length < 3) return undefined;
  const est = computeRobustSmallAnchorXHeight(normalizedHeights);
  return est !== null ? Math.max(est, 16) : undefined;
}

export interface OcrRowCandidate {
  clusterId: number;
  bounds: [number, number, number, number];
  isMath?: boolean;
}

/**
 * Groups neighboring non-math clusters that share the same horizontal writing line
 * into left-to-right batches so a single OCR pass amortizes prompt/encoder overhead.
 */
export function groupClustersIntoOcrRows<T extends OcrRowCandidate>(
  items: readonly T[],
  options?: { maxClustersPerRow?: number; maxRowSpanPx?: number },
): T[][] {
  if (items.length <= 1) return items.map((item) => [item]);
  const maxClusters = options?.maxClustersPerRow ?? 6;
  const maxRowSpan = options?.maxRowSpanPx ?? 1600;

  const nonMath: T[] = [];
  const standalone: T[][] = [];
  for (const item of items) {
    if (item.isMath || !Number.isFinite(item.bounds[0]) || !Number.isFinite(item.bounds[1])) {
      standalone.push([item]);
    } else {
      nonMath.push(item);
    }
  }

  // Sort primarily by vertical center, then left-to-right
  const sorted = nonMath.slice().sort((a, b) => {
    const aCy = 0.5 * (a.bounds[1] + a.bounds[3]);
    const bCy = 0.5 * (b.bounds[1] + b.bounds[3]);
    const minH = Math.max(18, Math.min(a.bounds[3] - a.bounds[1], b.bounds[3] - b.bounds[1]));
    if (Math.abs(aCy - bCy) > minH * 0.48) return aCy - bCy;
    return a.bounds[0] - b.bounds[0];
  });

  const rows: T[][] = [];
  for (const item of sorted) {
    const [ix0, iy0, ix1, iy1] = item.bounds;
    const iH = Math.max(16, iy1 - iy0);
    const iCy = 0.5 * (iy0 + iy1);

    let placed = false;
    for (const row of rows) {
      if (row.length >= maxClusters) continue;
      let rMinX = Infinity;
      let rMinY = Infinity;
      let rMaxX = -Infinity;
      let rMaxY = -Infinity;
      for (const m of row) {
        rMinX = Math.min(rMinX, m.bounds[0]);
        rMinY = Math.min(rMinY, m.bounds[1]);
        rMaxX = Math.max(rMaxX, m.bounds[2]);
        rMaxY = Math.max(rMaxY, m.bounds[3]);
      }
      const rH = Math.max(16, rMaxY - rMinY);
      const rCy = 0.5 * (rMinY + rMaxY);
      const minH = Math.min(iH, rH);
      const maxH = Math.max(iH, rH);

      const yOverlap = Math.min(rMaxY, iy1) - Math.max(rMinY, iy0);
      const sameLine = yOverlap >= -minH * 0.15 || Math.abs(rCy - iCy) <= minH * 0.45;
      if (!sameLine) continue;

      const xGap = Math.max(ix0 - rMaxX, rMinX - ix1, 0);
      const maxGap = Math.max(maxH * 3.8, 220);
      const combinedSpan = Math.max(rMaxX, ix1) - Math.min(rMinX, ix0);
      if (xGap <= maxGap && combinedSpan <= maxRowSpan) {
        row.push(item);
        placed = true;
        break;
      }
    }

    if (!placed) {
      rows.push([item]);
    }
  }

  for (const row of rows) {
    row.sort((a, b) => a.bounds[0] - b.bounds[0]);
  }

  return [...rows, ...standalone];
}

