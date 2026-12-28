import {
  classifyStrokeCandidates,
  classifyStrokeOffline,
  getGlyphDefinition,
  hasGlyphTemplate,
  hasMultiStrokeTemplate,
  instantiateGlyphStrokes,
  normalizeGlyphChar,
  pickAcceptedGuess,
  type OfflineGlyphGuess,
} from './glyphs';
import { decodeWordFromCandidates } from './lexicon';
import type {
  AiContextResult,
  BeautifyStrength,
  StrokePoint,
  StrokeSemanticHint,
} from './types';

export interface ClusterInputStroke {
  id: number;
  points: StrokePoint[];
}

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

function rdpSimplify(points: readonly StrokePoint[], epsilon: number): StrokePoint[] {
  if (points.length <= 2) return [...points];

  const first = points[0];
  const last = points[points.length - 1];
  let maxDist = 0;
  let index = 0;

  for (let i = 1; i < points.length - 1; i++) {
    const d = perpendicularDistance(points[i], first, last);
    if (d > maxDist) {
      maxDist = d;
      index = i;
    }
  }

  if (maxDist > epsilon) {
    const left = rdpSimplify(points.slice(0, index + 1), epsilon);
    const right = rdpSimplify(points.slice(index), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function perpendicularDistance(p: StrokePoint, a: StrokePoint, b: StrokePoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-9) return Math.hypot(p.x - a.x, p.y - a.y);
  return Math.abs(dy * p.x - dx * p.y + b.x * a.y - b.y * a.x) / Math.sqrt(lenSq);
}

interface StrengthProfile {
  maxTiltDeg: number;
  deskewGain: number;
  slantGain: number;
  baselineGain: number;
  heightGain: number;
  outlierGain: number;
  spacingGain: number;
  glyphSynthGain: number;
  offlineMaxDist: number;
  idealizeOvalGain: number;
  fairingPasses: number;
  rdpEps: number;
  subdiv: number;
  nibContrast: number;
  taperTips: number;
}

const STRENGTH_PROFILES: Record<BeautifyStrength, StrengthProfile> = {
  weak: {
    maxTiltDeg: 14,
    deskewGain: 0.40,
    slantGain: 0.22,
    baselineGain: 0.34,
    heightGain: 0.28,
    outlierGain: 0.62,
    spacingGain: 0.24,
    glyphSynthGain: 0,
    offlineMaxDist: 0,
    idealizeOvalGain: 0.28,
    fairingPasses: 1,
    rdpEps: 0.38,
    subdiv: 10,
    nibContrast: 0.22,
    taperTips: 0.16,
  },
  strong: {
    maxTiltDeg: 28,
    deskewGain: 0.96,
    slantGain: 0.88,
    baselineGain: 0.96,
    heightGain: 0.90,
    outlierGain: 0.98,
    spacingGain: 0.94,
    glyphSynthGain: 1.0,
    offlineMaxDist: 0.255,
    idealizeOvalGain: 0.92,
    fairingPasses: 2,
    rdpEps: 0.50,
    subdiv: 12,
    nibContrast: 0.62,
    taperTips: 0.44,
  },
};

function resamplePolylineForMorph(pts: readonly StrokePoint[], n: number): StrokePoint[] {
  if (pts.length === 0) return [];
  if (pts.length === 1 || n <= 1) return [{ ...pts[0] }];
  const cumLen = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) {
    cumLen[i] = cumLen[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
  }
  const totalLen = cumLen[pts.length - 1];
  if (totalLen < 1e-6) {
    return Array.from({ length: n }, () => ({ ...pts[0] }));
  }
  const out = new Array<StrokePoint>(n);
  let seg = 0;
  for (let i = 0; i < n; i++) {
    const target = (i / (n - 1)) * totalLen;
    while (seg + 1 < pts.length - 1 && cumLen[seg + 1] < target) seg++;
    const d0 = cumLen[seg];
    const d1 = cumLen[seg + 1];
    const t = d1 > d0 ? (target - d0) / (d1 - d0) : 0;
    const a = pts[seg];
    const b = pts[seg + 1];
    out[i] = {
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      pressure: a.pressure + (b.pressure - a.pressure) * t,
      t_s: a.t_s + (b.t_s - a.t_s) * t,
    };
  }
  return out;
}

function alignUserStrokeToTemplateBounds(
  userPts: readonly StrokePoint[],
  tplPts: readonly StrokePoint[],
  prof: StrengthProfile,
): StrokePoint[] {
  const [uMinX, uMinY, uMaxX, uMaxY] = boundingBox(userPts);
  const [tMinX, tMinY, tMaxX, tMaxY] = boundingBox(tplPts);
  const uH = Math.max(uMaxY - uMinY, 4);
  const tH = Math.max(tMaxY - tMinY, 4);
  const uCx = 0.5 * (uMinX + uMaxX);
  const tCx = 0.5 * (tMinX + tMaxX);

  const isOutlier = uH > tH * 1.35 || tH > uH * 1.45;
  const hGain = isOutlier ? prof.outlierGain : prof.heightGain;
  const desiredRatio = Math.min(Math.max(tH / uH, 0.2), 1.8);
  const scale = 1 + (desiredRatio - 1) * hGain;
  const shiftY = (tMaxY - uMaxY) * Math.max(prof.baselineGain, isOutlier ? prof.outlierGain : 0);
  const anchorY = uMaxY + shiftY;
  const targetCx = uCx + (tCx - uCx) * prof.spacingGain;

  return userPts.map((p) => ({
    x: targetCx + (p.x - uCx) * scale,
    y: anchorY + (p.y + shiftY - anchorY) * scale,
    pressure: p.pressure,
    t_s: p.t_s,
  }));
}

/**
 * Progressively morphs user handwriting toward a target calligraphic template without
 * twisting multi-loop strokes (supports cyclic alignment for closed loops and returns null
 * when correspondence diverges so Medium mode preserves the user's authentic letterform).
 */
function morphStrokeTowardTemplate(
  userPts: readonly StrokePoint[],
  tplPts: readonly StrokePoint[],
  prof: StrengthProfile,
  xHeight: number,
): StrokePoint[] | null {
  if (prof.glyphSynthGain >= 0.95) return tplPts.map((p) => ({ ...p }));
  if (prof.glyphSynthGain <= 0.05 || userPts.length < 3 || tplPts.length < 3) return null;

  const alignedUser = fairPolyline(alignUserStrokeToTemplateBounds(userPts, tplPts, prof), 1);

  const N = 28;
  const a = resamplePolylineForMorph(alignedUser, N);
  const b = resamplePolylineForMorph(tplPts, N);

  const isClosed = (arr: readonly StrokePoint[]): boolean => {
    const [bx0, by0, bx1, by1] = boundingBox(arr);
    const diag = Math.max(Math.hypot(bx1 - bx0, by1 - by0), 1);
    const endDist = Math.hypot(arr[arr.length - 1].x - arr[0].x, arr[arr.length - 1].y - arr[0].y);
    return endDist / diag <= 0.30;
  };
  const useCyclic = isClosed(a) && isClosed(b);

  let bestErr = Infinity;
  let bestShift = 0;
  let bestRev = false;
  const maxShift = useCyclic ? N : 1;

  for (let shift = 0; shift < maxShift; shift++) {
    let fwdErr = 0;
    let revErr = 0;
    for (let i = 0; i < N; i++) {
      const bf = b[(i + shift) % N];
      const dxF = a[i].x - bf.x;
      const dyF = a[i].y - bf.y;
      fwdErr += dxF * dxF + dyF * dyF;
      const br = b[(N - 1 - i + shift) % N];
      const dxR = a[i].x - br.x;
      const dyR = a[i].y - br.y;
      revErr += dxR * dxR + dyR * dyR;
    }
    if (fwdErr < bestErr) {
      bestErr = fwdErr;
      bestShift = shift;
      bestRev = false;
    }
    if (revErr < bestErr) {
      bestErr = revErr;
      bestShift = shift;
      bestRev = true;
    }
  }

  const rms = Math.sqrt(bestErr / N);
  const maxRmsRatio = prof.glyphSynthGain <= 0.75 ? 0.52 : 0.56;
  if (rms > Math.max(xHeight, 16) * maxRmsRatio) {
    return null;
  }

  const g = prof.glyphSynthGain;
  const morphed = new Array<StrokePoint>(N);
  for (let i = 0; i < N; i++) {
    const u = a[i];
    const t = b[bestRev ? (N - 1 - i + bestShift) % N : (i + bestShift) % N];
    morphed[i] = {
      x: u.x + (t.x - u.x) * g,
      y: u.y + (t.y - u.y) * g,
      pressure: u.pressure + (t.pressure - u.pressure) * g,
      t_s: u.t_s,
    };
  }
  return morphed;
}

interface DeskewedCluster {
  cx: number;
  cy: number;
  strokes: Array<{ id: number; points: StrokePoint[] }>;
}

function deskewClusterStrokes(
  strokes: readonly ClusterInputStroke[],
  prof: StrengthProfile,
): DeskewedCluster | null {
  let sumX = 0;
  let sumY = 0;
  let minCx = Infinity;
  let maxCx = -Infinity;
  let minCy = Infinity;
  let maxCy = -Infinity;
  let count = 0;
  for (const s of strokes) {
    for (const p of s.points) {
      sumX += p.x;
      sumY += p.y;
      if (p.x < minCx) minCx = p.x;
      if (p.x > maxCx) maxCx = p.x;
      if (p.y < minCy) minCy = p.y;
      if (p.y > maxCy) maxCy = p.y;
      count++;
    }
  }
  if (count < 2) return null;

  const cx = sumX / count;
  const cy = sumY / count;
  const spanX = Math.max(maxCx - minCx, 1);
  const spanY = Math.max(maxCy - minCy, 1);

  let rawAngle = 0;
  if (strokes.length >= 2 && spanX > spanY * 0.55) {
    const anchors = strokes
      .filter((s) => s.points.length >= 2)
      .map((s) => {
        const [bx0, by0, bx1, by1] = boundingBox(s.points);
        return { x: 0.5 * (bx0 + bx1), y: by1, h: by1 - by0 };
      })
      .filter((a) => a.h >= 8);
    if (anchors.length >= 2) {
      const medH = computeRobustSmallAnchorXHeight(anchors.map((a) => a.h)) ?? 28;
      const baseAnchors = anchors.filter((a) => a.h <= medH * 1.25);
      const pool = baseAnchors.length >= 2 ? baseAnchors : anchors;
      const medY = medianOf(pool.map((a) => a.y)) ?? cy;
      const inBand = pool.filter((a) => Math.abs(a.y - medY) <= Math.max(medH * 0.42, 11));
      const pts = inBand.length >= 2 ? inBand : pool;
      const ax = pts.reduce((acc, p) => acc + p.x, 0) / pts.length;
      const ay = pts.reduce((acc, p) => acc + p.y, 0) / pts.length;
      let bNum = 0;
      let bDen = 0;
      for (const p of pts) {
        const dx = p.x - ax;
        const dy = p.y - ay;
        bNum += dx * dy;
        bDen += dx * dx;
      }
      if (bDen > 1e-3) rawAngle = Math.atan(bNum / bDen);
    }
  } else if (strokes.length >= 2) {
    let num = 0;
    let den = 0;
    for (const s of strokes) {
      for (const p of s.points) {
        const dx = p.x - cx;
        const dy = p.y - cy;
        num += dx * dy;
        den += dx * dx;
      }
    }
    rawAngle = den > 1e-3 && spanX > spanY * 0.65 ? Math.atan(num / den) : 0;
  }

  const maxTilt = (prof.maxTiltDeg * Math.PI) / 180;
  const deskewAngle = Math.abs(rawAngle) <= maxTilt ? -rawAngle * prof.deskewGain : 0;
  const sinA = Math.sin(deskewAngle);
  const cosA = Math.cos(deskewAngle);

  const deskewed = strokes.map((s) => ({
    id: s.id,
    points: s.points.map((p) => {
      const dx = p.x - cx;
      const dy = p.y - cy;
      return {
        x: cx + dx * cosA - dy * sinA,
        y: cy + dx * sinA + dy * cosA,
        pressure: p.pressure,
        t_s: p.t_s,
      };
    }),
  }));

  return { cx, cy, strokes: deskewed };
}

function medianOf(vals: number[]): number | null {
  if (vals.length === 0) return null;
  const sorted = [...vals].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : 0.5 * (sorted[mid - 1] + sorted[mid]);
}

function tryIdealizeStraightOperator(
  pts: readonly StrokePoint[],
  gain: number,
  isExplicitOperator: boolean,
): StrokePoint[] | null {
  if (gain <= 0.05 || pts.length < 2) return null;
  const a = pts[0];
  const b = pts[pts.length - 1];
  const chord = Math.hypot(b.x - a.x, b.y - a.y);
  if (chord < 10) return null;

  let arc = 0;
  let maxD = 0;
  for (let i = 1; i < pts.length; i++) {
    arc += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
    maxD = Math.max(maxD, perpendicularDistance(pts[i], a, b));
  }
  // Strict straightness check so curved letters are NEVER flattened into random lines
  const isHorizontalish = (() => {
    const angle = Math.atan2(b.y - a.y, b.x - a.x);
    const snapThresh = (12 * Math.PI) / 180;
    return Math.abs(angle) <= snapThresh || Math.abs(Math.abs(angle) - Math.PI) <= snapThresh;
  })();
  const maxArcRatio = isHorizontalish ? 1.045 : 1.028;
  const maxDistRatio = isHorizontalish ? 0.06 : 0.048;
  const straightEnough = arc / chord <= maxArcRatio && maxD <= chord * maxDistRatio;
  if (!straightEnough && !isExplicitOperator) return null;
  if (arc / chord > 1.08 || maxD > chord * 0.1) return null;

  let endX = b.x;
  let endY = b.y;
  if (isHorizontalish) {
    const dir = b.x >= a.x ? 1 : -1;
    endX = a.x + dir * chord * gain + (b.x - (a.x + dir * chord)) * (1 - gain);
    endY = a.y * gain + b.y * (1 - gain);
  }

  const steps = 8;
  const out: StrokePoint[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const srcIdx = Math.min(Math.round((pts.length - 1) * t), pts.length - 1);
    const src = pts[srcIdx];
    const lx = a.x + (endX - a.x) * t;
    const ly = a.y + (endY - a.y) * t;
    out.push({
      x: src.x * (1 - gain) + lx * gain,
      y: src.y * (1 - gain) + ly * gain,
      pressure: src.pressure,
      t_s: a.t_s + (b.t_s - a.t_s) * t,
    });
  }
  return out;
}

function tryIdealizeOval(pts: readonly StrokePoint[], gain: number): StrokePoint[] | null {
  if (gain <= 0.05 || pts.length < 5) return null;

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
  const diag = Math.hypot(w, h);
  if (w < 8 || h < 8) return null;

  const lastPt = pts[pts.length - 1];
  const startEndDist = Math.hypot(lastPt.x - pts[0].x, lastPt.y - pts[0].y);
  if (startEndDist > diag * 0.34) return null;

  const ox = 0.5 * (minX + maxX);
  const oy = 0.5 * (minY + maxY);
  let totalAngle = 0;
  let prevTheta = Math.atan2(pts[0].y - oy, pts[0].x - ox);
  for (let i = 1; i < pts.length; i++) {
    const theta = Math.atan2(pts[i].y - oy, pts[i].x - ox);
    let d = theta - prevTheta;
    while (d > Math.PI) d -= Math.PI * 2;
    while (d < -Math.PI) d += Math.PI * 2;
    totalAngle += d;
    prevTheta = theta;
  }
  if (Math.abs(totalAngle) < 4.3) return null;

  const rx = Math.max(w * 0.5, 4);
  const ry = Math.max(h * 0.5, 4);
  const shear = -Math.tan((8 * Math.PI) / 180) * gain;

  const out: StrokePoint[] = pts.map((p) => {
    const theta = Math.atan2(p.y - oy, p.x - ox);
    const ey = ry * Math.sin(theta);
    const ex = rx * Math.cos(theta) + ey * shear;
    return {
      x: p.x * (1 - gain) + (ox + ex) * gain,
      y: p.y * (1 - gain) + (oy + ey) * gain,
      pressure: p.pressure,
      t_s: p.t_s,
    };
  });

  const first = out[0];
  const last = out[out.length - 1];
  last.x = last.x * (1 - gain) + first.x * gain;
  last.y = last.y * (1 - gain) + first.y * gain;
  return out;
}

function fairPolyline(pts: readonly StrokePoint[], passes: number): StrokePoint[] {
  if (pts.length < 3 || passes <= 0) return pts.map((p) => ({ ...p }));
  let curr = pts.map((p) => ({ ...p }));
  for (let pass = 0; pass < passes; pass++) {
    const next = curr.map((p) => ({ ...p }));
    for (let i = 1; i < curr.length - 1; i++) {
      const prev = curr[i - 1];
      const p = curr[i];
      const nxt = curr[i + 1];
      const bx = p.x - prev.x;
      const by = p.y - prev.y;
      const fx = nxt.x - p.x;
      const fy = nxt.y - p.y;
      const denom = Math.max(Math.hypot(bx, by) * Math.hypot(fx, fy), 1e-5);
      const cosTurn = (bx * fx + by * fy) / denom;
      const weight = cosTurn < 0.2 ? 0.1 : 0.42;
      const avgX = 0.25 * prev.x + 0.5 * p.x + 0.25 * nxt.x;
      const avgY = 0.25 * prev.y + 0.5 * p.y + 0.25 * nxt.y;
      next[i].x = p.x * (1 - weight) + avgX * weight;
      next[i].y = p.y * (1 - weight) + avgY * weight;
    }
    curr = next;
  }
  return curr;
}

function reconstructCalligraphicBezier(
  pts: readonly StrokePoint[],
  subdivisionsPerSeg = 12,
  nibContrast = 0.55,
  taperTips = 0.45,
): StrokePoint[] {
  if (pts.length < 2) return [...pts];
  if (pts.length === 2) {
    const [a, b] = pts;
    return [0, 0.25, 0.5, 0.75, 1].map((t) => ({
      x: a.x + (b.x - a.x) * t,
      y: a.y + (b.y - a.y) * t,
      pressure: a.pressure + (b.pressure - a.pressure) * t,
      t_s: a.t_s + (b.t_s - a.t_s) * t,
    }));
  }

  const nibAngle = (35 * Math.PI) / 180;
  const nibNx = Math.cos(nibAngle);
  const nibNy = Math.sin(nibAngle);

  const out: StrokePoint[] = [];
  const n = pts.length;
  const steps = Math.max(subdivisionsPerSeg, 4);
  const contrast = Math.min(Math.max(nibContrast, 0), 0.92);

  // Pre-detect sharp corners so Catmull-Rom never balloons/rounds corners on A/E/F/H/K/M/N/V/W/X/Z/v/w/z
  const isCorner = new Uint8Array(n);
  for (let i = 1; i < n - 1; i++) {
    const bx = pts[i].x - pts[i - 1].x;
    const by = pts[i].y - pts[i - 1].y;
    const fx = pts[i + 1].x - pts[i].x;
    const fy = pts[i + 1].y - pts[i].y;
    const bLen = Math.hypot(bx, by);
    const fLen = Math.hypot(fx, fy);
    if (bLen > 1e-4 && fLen > 1e-4) {
      const cosTurn = (bx * fx + by * fy) / (bLen * fLen);
      // Only clamp true sharp corners (> ~99°) so coarse mouse ovals stay silky smooth
      if (cosTurn < -0.15) isCorner[i] = 1;
    }
  }

  for (let i = 0; i < n - 1; i++) {
    const p0 = pts[Math.max(i - 1, 0)];
    const p1 = pts[i];
    const p2 = pts[i + 1];
    const p3 = pts[Math.min(i + 2, n - 1)];

    const c1x = isCorner[i] ? p1.x : p1.x + (p2.x - p0.x) / 6;
    const c1y = isCorner[i] ? p1.y : p1.y + (p2.y - p0.y) / 6;
    const c2x = isCorner[i + 1] ? p2.x : p2.x - (p3.x - p1.x) / 6;
    const c2y = isCorner[i + 1] ? p2.y : p2.y - (p3.y - p1.y) / 6;

    const startS = i === 0 ? 0 : 1;
    for (let s = startS; s <= steps; s++) {
      const t = s / steps;
      const omt = 1 - t;

      const x =
        omt * omt * omt * p1.x +
        3 * omt * omt * t * c1x +
        3 * omt * t * t * c2x +
        t * t * t * p2.x;
      const y =
        omt * omt * omt * p1.y +
        3 * omt * omt * t * c1y +
        3 * omt * t * t * c2y +
        t * t * t * p2.y;

      const dx =
        3 * omt * omt * (c1x - p1.x) +
        6 * omt * t * (c2x - c1x) +
        3 * t * t * (p2.x - c2x);
      const dy =
        3 * omt * omt * (c1y - p1.y) +
        6 * omt * t * (c2y - c1y) +
        3 * t * t * (p2.y - c2y);

      const len = Math.max(Math.hypot(dx, dy), 1e-5);
      const tx = dx / len;
      const ty = dy / len;

      const cross = Math.abs(tx * nibNy - ty * nibNx);
      const nibTarget = Math.min(Math.max(0.34 + 0.42 * cross + 0.36 * ty, 0.2), 1.0);
      const baseP = p1.pressure * omt + p2.pressure * t;
      const modulated = Math.min(Math.max(baseP * (1 - contrast) + nibTarget * contrast, 0.18), 1.0);

      out.push({
        x,
        y,
        pressure: modulated,
        t_s: p1.t_s + (p2.t_s - p1.t_s) * t,
      });
    }
  }

  const total = out.length;
  if (taperTips > 0.05 && total >= 8) {
    const ramp = Math.max(Math.floor(total / 7), 2);
    for (let idx = 0; idx < total; idx++) {
      if (idx < ramp) {
        const f = idx / ramp;
        const mul = 1 - taperTips * 0.52 * (1 - f);
        out[idx].pressure = Math.max(out[idx].pressure * mul, 0.16);
      } else if (idx >= total - ramp) {
        const f = (total - 1 - idx) / ramp;
        const mul = 1 - taperTips * 0.55 * (1 - f);
        out[idx].pressure = Math.max(out[idx].pressure * mul, 0.16);
      }
    }
  }

  return out;
}

function computeRobustSmallAnchorXHeight(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const len = sorted.length;
  if (len === 1) return sorted[0];
  if (len === 2) {
    return sorted[1] > sorted[0] * 1.85 ? sorted[0] : 0.5 * (sorted[0] + sorted[1]);
  }
  const qLow = sorted[Math.floor(len * 0.25)];
  // Uniform or normal handwriting without giant size-10 outliers: preserve true median.
  if (sorted[len - 1] <= qLow * 1.90) {
    return medianOf(sorted);
  }
  // Anchor on the smallest cohesive band [v, v * 1.65] containing at least ~35% of strokes
  // so 1-2 tiny punctuation/stem marks never collapse the page reference while giant outliers trim out.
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
  const minAcceptedH = maxRawH >= 24 ? Math.max(14, maxRawH * 0.25) : 10;
  const normalizedHeights: number[] = [];

  for (const item of candidates) {
    if (item.role !== 'x_height' && item.h < minAcceptedH) continue;
    if (item.role === 'ascender' || item.role === 'descender' || item.role === 'cap') {
      // Protect compact hinted multi-letter cursive words from getting divided below x-height
      normalizedHeights.push(
        wideMedian !== null && item.h < wideMedian * 1.15 ? item.h : item.h / 1.52,
      );
    } else if (!item.role && item.aspect < 0.28) {
      // Only treat unhinted vertical stems as ascenders when taller than the page x-height band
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

function computeWordTrimmedXHeight(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const len = sorted.length;
  if (len === 1) return sorted[0];
  if (len === 2) {
    return sorted[1] > sorted[0] * 2.15 ? sorted[0] : 0.5 * (sorted[0] + sorted[1]);
  }
  if (sorted[len - 1] <= sorted[0] * 1.85) {
    return medianOf(sorted);
  }
  const minClusterCount = Math.max(2, Math.ceil(len * 0.35));
  for (let i = 0; i < len; i++) {
    const upper = sorted[i] * 1.75;
    let j = i;
    while (j + 1 < len && sorted[j + 1] <= upper) j++;
    if (j - i + 1 >= minClusterCount) {
      return medianOf(sorted.slice(i, j + 1));
    }
  }
  const anchor = sorted[Math.floor(len * 0.28)];
  const trimmed = sorted.filter((h) => h <= anchor * 1.75);
  return medianOf(trimmed.length > 0 ? trimmed : sorted);
}

function estimateWordMetrics(
  strokes: Array<{ id: number; points: StrokePoint[] }>,
  hintMap: Map<number, StrokeSemanticHint>,
  fallbackCy: number,
  referenceXHeight?: number,
  outlierGain = 0.85,
): { xHeight: number; rawXHeight: number; baselineY: number } {
  const allHeights: number[] = [];
  const xHeightCandidates: number[] = [];
  const baselineCandidates: number[] = [];
  const hintBaselineCandidates: number[] = [];

  const strokeBoxes: Array<{
    s: ClusterInputStroke;
    w: number;
    h: number;
    maxY: number;
  }> = [];
  let maxStrokeH = 0;
  for (const s of strokes) {
    if (s.points.length < 2) continue;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const p of s.points) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const w = maxX - minX;
    const h = maxY - minY;
    if (h > maxStrokeH) maxStrokeH = h;
    strokeBoxes.push({ s, w, h, maxY });
  }

  const candidateItems: Array<{
    h: number;
    aspect: number;
    maxY: number;
    hint?: StrokeSemanticHint;
  }> = [];
  const wideNormalHeights: number[] = [];

  const minSmallH = maxStrokeH >= 24 ? Math.max(15, maxStrokeH * 0.26) : 15;
  for (const { s, w, h, maxY } of strokeBoxes) {
    if (h < 10) continue;
    const hint = hintMap.get(s.id);
    const aspect = w / Math.max(h, 1);
    if (
      hint?.role !== 'x_height' &&
      ((maxStrokeH >= 20 && h < minSmallH) || (aspect > 2.4 && h < 18))
    ) {
      continue;
    }

    if (hint) {
      if (hint.role === 'x_height' && !hint.oversizedOrMisplaced) {
        xHeightCandidates.push(h);
        hintBaselineCandidates.push(maxY);
      } else if ((hint.role === 'ascender' || hint.role === 'cap') && !hint.oversizedOrMisplaced) {
        hintBaselineCandidates.push(maxY);
      }
    }

    if (!hint && aspect >= 0.28 && h >= 12) {
      wideNormalHeights.push(h);
    }
    candidateItems.push({ h, aspect, maxY, hint });
    baselineCandidates.push(maxY);
  }

  const wideMedian = wideNormalHeights.length >= 2 ? medianOf(wideNormalHeights) : wideNormalHeights[0] ?? null;
  const anchorScale =
    wideMedian ??
    (typeof referenceXHeight === 'number' && Number.isFinite(referenceXHeight) && referenceXHeight >= 14
      ? referenceXHeight
      : null);

  let narrowXAnchor: number | null = anchorScale;
  if (narrowXAnchor === null) {
    const narrowHeights = candidateItems
      .filter((it) => !it.hint && it.aspect < 0.28)
      .map((it) => it.h)
      .sort((a, b) => a - b);
    if (
      narrowHeights.length >= 2 &&
      narrowHeights[narrowHeights.length - 1] >= narrowHeights[0] * 1.32
    ) {
      narrowXAnchor = narrowHeights[0];
    } else if (narrowHeights.length >= 1 && narrowHeights[0] <= 34) {
      narrowXAnchor = narrowHeights[0];
    }
  }

  for (const item of candidateItems) {
    if (item.hint && (item.hint.role === 'ascender' || item.hint.role === 'descender' || item.hint.role === 'cap')) {
      allHeights.push(anchorScale !== null && item.h < anchorScale * 1.15 ? item.h : item.h / 1.52);
    } else if (!item.hint && item.aspect < 0.28) {
      allHeights.push(narrowXAnchor === null || item.h > narrowXAnchor * 1.24 ? item.h / 1.48 : item.h);
    } else {
      allHeights.push(item.h);
    }
  }

  let rawXHeight = 28;
  if (xHeightCandidates.length > 0) {
    rawXHeight = Math.max(
      computeWordTrimmedXHeight(xHeightCandidates) ?? medianOf(xHeightCandidates) ?? 28,
      16,
    );
  } else if (allHeights.length > 0) {
    rawXHeight = Math.max(
      computeWordTrimmedXHeight(allHeights) ?? medianOf(allHeights) ?? 28,
      16,
    );
  }

  let xHeight = rawXHeight;
  if (
    typeof referenceXHeight === 'number' &&
    Number.isFinite(referenceXHeight) &&
    referenceXHeight >= 14
  ) {
    // Only pull true giant outliers (>1.62x) DOWN toward page scale; stabilize normal words without inflating small size-3 text against 90px
    if (rawXHeight > referenceXHeight * 1.62) {
      const pull = Math.min(Math.max(outlierGain, 0.35), 1.0);
      xHeight = Math.max(rawXHeight * (1 - pull) + referenceXHeight * pull, 16);
    } else if (rawXHeight >= referenceXHeight * 0.68) {
      xHeight = rawXHeight * 0.72 + referenceXHeight * 0.28;
    }
  }

  let baselineY = fallbackCy + xHeight * 0.45;
  if (hintBaselineCandidates.length > 0) {
    baselineY = medianOf(hintBaselineCandidates) ?? baselineY;
  } else if (baselineCandidates.length > 0) {
    const filteredBottoms: number[] = [];
    for (const { h, maxY } of strokeBoxes) {
      if (h >= 10 && h <= xHeight * 1.65) {
        filteredBottoms.push(maxY);
      }
    }
    baselineY = medianOf(filteredBottoms.length > 0 ? filteredBottoms : baselineCandidates) ?? baselineY;
  }

  return { xHeight, rawXHeight, baselineY };
}

function regularizeHorizontalWordSpacing(
  strokes: Array<{ id: number; points: StrokePoint[] }>,
  xHeight: number,
  rawXHeight: number,
  gain: number,
  hintMap: Map<number, StrokeSemanticHint>,
  origSpansX: Map<number, [number, number]>,
  slotGroups?: ReadonlyArray<readonly number[]>,
): void {
  if (gain <= 0.05 || strokes.length < 2) return;
  if (strokes.some((s) => hintMap.get(s.id)?.role === 'diagram')) return;

  interface Span {
    idx: number;
    minX: number;
    maxX: number;
    origMinX: number;
    origMaxX: number;
  }

  const spans: Span[] = [];
  const spanByIdx = new Map<number, Span>();
  let origGlobalMinX = Infinity;
  let origGlobalMaxX = -Infinity;

  for (let idx = 0; idx < strokes.length; idx++) {
    const pts = strokes[idx].points;
    if (pts.length === 0) continue;
    const [bx0, , bx1] = boundingBox(pts);
    const orig = origSpansX.get(strokes[idx].id) ?? [bx0, bx1];
    const sp: Span = { idx, minX: bx0, maxX: bx1, origMinX: orig[0], origMaxX: orig[1] };
    spans.push(sp);
    spanByIdx.set(idx, sp);
    if (bx0 < origGlobalMinX) origGlobalMinX = bx0;
    if (bx1 > origGlobalMaxX) origGlobalMaxX = bx1;
  }
  if (spans.length < 2) return;

  const columns: Span[][] = [];
  const groupedIndices = new Set<number>();

  // Keep every multi-stroke glyph slot (e.g. 'm', 'e', 't', 'i', 'H', 'a', 'k') as one atomic column
  if (slotGroups) {
    for (const grp of slotGroups) {
      if (grp.length < 2) continue;
      const col: Span[] = [];
      for (const idx of grp) {
        if (groupedIndices.has(idx)) continue;
        const sp = spanByIdx.get(idx);
        if (sp) {
          col.push(sp);
          groupedIndices.add(idx);
        }
      }
      if (col.length > 0) columns.push(col);
    }
  }

  const remainingSpans = spans
    .filter((sp) => !groupedIndices.has(sp.idx))
    .sort((a, b) => a.minX - b.minX);

  const singleCols: Span[][] = [];
  for (const sp of remainingSpans) {
    const prevCol = singleCols[singleCols.length - 1];
    if (prevCol) {
      let colMinX = Infinity;
      let colMaxX = -Infinity;
      for (const item of prevCol) {
        if (item.minX < colMinX) colMinX = item.minX;
        if (item.maxX > colMaxX) colMaxX = item.maxX;
      }
      const overlap = Math.min(colMaxX, sp.maxX) - Math.max(colMinX, sp.minX);
      const minW = Math.max(Math.min(colMaxX - colMinX, sp.maxX - sp.minX), 1);
      if (overlap / minW >= 0.36) {
        prevCol.push(sp);
        continue;
      }
    }
    singleCols.push([sp]);
  }
  columns.push(...singleCols);
  if (columns.length < 2) return;

  const colBounds = columns
    .map((col) => {
      let minX = Infinity;
      let maxX = -Infinity;
      let origMinX = Infinity;
      let origMaxX = -Infinity;
      for (const s of col) {
        if (s.minX < minX) minX = s.minX;
        if (s.maxX > maxX) maxX = s.maxX;
        if (s.origMinX < origMinX) origMinX = s.origMinX;
        if (s.origMaxX > origMaxX) origMaxX = s.origMaxX;
      }
      return { col, minX, maxX, origMinX, origMaxX };
    })
    .sort((a, b) => a.minX - b.minX);

  const minGap = Math.max(xHeight * 0.08, 2.5);
  const maxIntraWordGap = Math.max(xHeight * 0.20, 6);
  const wordSpaceThreshold = Math.max(xHeight * 1.45, 34);
  const origWordSpaceThreshold = Math.max(rawXHeight * 1.45, wordSpaceThreshold);

  const shifts = new Array<number>(colBounds.length).fill(0);
  let cursorX = colBounds[0].maxX;

  for (let i = 1; i < colBounds.length; i++) {
    const prev = colBounds[i - 1];
    const curr = colBounds[i];
    const currentGap = curr.minX - cursorX;
    const origGap = curr.origMinX - prev.origMaxX;
    const isSameWord =
      currentGap <= wordSpaceThreshold || origGap <= origWordSpaceThreshold;
    let targetGap = currentGap;
    if (currentGap < minGap) {
      targetGap = minGap;
    } else if (isSameWord && currentGap > maxIntraWordGap) {
      targetGap = maxIntraWordGap;
    } else if (!isSameWord && currentGap > wordSpaceThreshold) {
      targetGap = Math.min(currentGap, Math.max(xHeight * 1.15, 28));
    }
    const desiredMinX = cursorX + targetGap;
    const gapAdjustGain =
      isSameWord && origGap <= origWordSpaceThreshold && currentGap > maxIntraWordGap
        ? Math.min(1.0, gain + 0.14)
        : gain;
    shifts[i] = (desiredMinX - curr.minX) * gapAdjustGain;
    const newMinX = curr.minX + shifts[i];
    cursorX = newMinX + (curr.maxX - curr.minX);
  }

  const origCenterX = 0.5 * (origGlobalMinX + origGlobalMaxX);
  let newGlobalMinX = Infinity;
  let newGlobalMaxX = -Infinity;
  for (let i = 0; i < colBounds.length; i++) {
    const cMin = colBounds[i].minX + shifts[i];
    const cMax = colBounds[i].maxX + shifts[i];
    if (cMin < newGlobalMinX) newGlobalMinX = cMin;
    if (cMax > newGlobalMaxX) newGlobalMaxX = cMax;
  }
  const centerFix = origCenterX - 0.5 * (newGlobalMinX + newGlobalMaxX);

  for (let i = 0; i < colBounds.length; i++) {
    const dx = shifts[i] + centerFix;
    if (Math.abs(dx) < 0.1) continue;
    for (const sp of colBounds[i].col) {
      for (const p of strokes[sp.idx].points) {
        p.x += dx;
      }
    }
  }
}

/**
 * Transformative, Context-Aware & Standardized Calligraphic Engine:
 * - Never collapses curved letters into random straight lines.
 * - Weak: preserves raw handwriting with light 1€ / Catmull-Rom smoothing.
 * - Medium / Strong: recognizes characters via Gemini semantic context OR
 *   offline normalized stroke classifier, replaces messy glyphs with crisp
 *   standardized Chancery Italic calligraphic vector letters aligned to the
 *   word's x-height & baseline, regularizes word kerning, and modulates nib shading.
 */
export function beautifyCluster(
  strokes: readonly ClusterInputStroke[],
  strength: BeautifyStrength = 'weak',
  semanticHints?: readonly StrokeSemanticHint[],
  referenceXHeight?: number,
): Array<{ id: number; points: StrokePoint[] }> {
  return beautifyClusterInternal(strokes, strength, semanticHints, referenceXHeight, false).updates;
}

export function beautifyClusterWithGlyphs(
  strokes: readonly ClusterInputStroke[],
  strength: BeautifyStrength = 'weak',
  semanticHints?: readonly StrokeSemanticHint[],
  referenceXHeight?: number,
  extraWords?: ReadonlySet<string>,
): { updates: Array<{ id: number; points: StrokePoint[] }>; recognized: string } {
  return beautifyClusterInternal(strokes, strength, semanticHints, referenceXHeight, true, extraWords);
}

function beautifyClusterInternal(
  strokes: readonly ClusterInputStroke[],
  strength: BeautifyStrength = 'weak',
  semanticHints?: readonly StrokeSemanticHint[],
  referenceXHeight?: number,
  collectRecognized = false,
  extraWords?: ReadonlySet<string>,
): { updates: Array<{ id: number; points: StrokePoint[] }>; recognized: string } {
  if (strokes.length === 0) return { updates: [], recognized: '' };

  const prof = STRENGTH_PROFILES[strength];
  const hintMap = new Map<number, StrokeSemanticHint>();
  if (semanticHints) {
    for (const h of semanticHints) {
      hintMap.set(h.id, h);
    }
  }

  const deskewed = deskewClusterStrokes(strokes, prof);
  if (!deskewed || deskewed.strokes.reduce((acc, s) => acc + s.points.length, 0) < 3) {
    return {
      updates: strokes.map((s) => ({ id: s.id, points: [...s.points] })),
      recognized: '',
    };
  }
  const { cy, strokes: deskewedStrokes } = deskewed;

  let slantDx = 0;
  let slantDy = 0;
  for (const s of deskewedStrokes) {
    const pts = s.points;
    for (let idx = 1; idx < pts.length; idx++) {
      const dx = pts[idx].x - pts[idx - 1].x;
      const dy = pts[idx].y - pts[idx - 1].y;
      if (Math.abs(dy) > Math.abs(dx) * 0.55) {
        const sign = dy >= 0 ? 1 : -1;
        slantDx += dx * sign;
        slantDy += Math.abs(dy);
      }
    }
  }

  const currentSlope =
    slantDy > 12 ? Math.min(Math.max(slantDx / slantDy, -0.55), 0.55) : 0;
  const targetItalicSlope = -Math.tan((8.5 * Math.PI) / 180);
  const deltaShear =
    Math.min(Math.max(targetItalicSlope - currentSlope, -0.42), 0.42) * prof.slantGain;

  // Capture pre-shear spans so italic slanting does not artificially widen gaps
  const origSpansX = new Map<number, [number, number]>();
  for (const s of deskewedStrokes) {
    if (s.points.length > 0) {
      const [bx0, , bx1] = boundingBox(s.points);
      origSpansX.set(s.id, [bx0, bx1]);
    }
  }

  const estimatedMetrics = estimateWordMetrics(
    deskewedStrokes,
    hintMap,
    cy,
    referenceXHeight,
    prof.outlierGain,
  );
  let xHeight = estimatedMetrics.xHeight;
  const { rawXHeight, baselineY } = estimatedMetrics;

  // Standardized Calligraphic Glyph Synthesis (Medium & Strong)
  const synthesizedIds = new Set<number>();
  const slotGroups: number[][] = [];
  let recognizedText = '';
  const doSynth = prof.glyphSynthGain > 0.1;
  if (doSynth || collectRecognized) {
    const isDiagramCluster = deskewedStrokes.some(
      (s) => hintMap.get(s.id)?.role === 'diagram',
    );

    if (!isDiagramCluster) {
      // 1. Group strokes that belong to the same recognized character (e.g. two strokes of 't', 'i', 'e', 'm')
      interface GlyphSlot {
        glyph: string;
        indices: number[];
        candidates?: OfflineGlyphGuess[];
        fromHint?: boolean;
        fromMulti?: boolean;
      }

      const slots: GlyphSlot[] = [];
      const usedIdx = new Set<number>();

      // Group strokes with explicit Gemini hints sharing the same adjacent glyph character
      for (let i = 0; i < deskewedStrokes.length; i++) {
        if (usedIdx.has(i)) continue;
        const s = deskewedStrokes[i];
        const hint = hintMap.get(s.id);
        const hintGlyph = hint?.glyph?.trim();
        if (hint && hint.role !== 'diagram' && hintGlyph && hasGlyphTemplate(hintGlyph)) {
          let [gx0, , gx1] = boundingBox(s.points);
          const groupIndices = [i];
          usedIdx.add(i);
          for (let j = i + 1; j < deskewedStrokes.length; j++) {
            if (usedIdx.has(j)) continue;
            const sj = deskewedStrokes[j];
            const hj = hintMap.get(sj.id);
            if (hj?.glyph?.trim() === hintGlyph) {
              const [bx0, , bx1] = boundingBox(sj.points);
              const overlap = Math.min(gx1, bx1) - Math.max(gx0, bx0);
              const minW = Math.max(Math.min(gx1 - gx0, bx1 - bx0), 1);
              const canShareGlyph =
                overlap / minW >= 0.22 ||
                (hasMultiStrokeTemplate(hintGlyph) && Math.max(bx0 - gx1, gx0 - bx1, 0) <= xHeight * 0.42);
              if (canShareGlyph) {
                groupIndices.push(j);
                usedIdx.add(j);
                gx0 = Math.min(gx0, bx0);
                gx1 = Math.max(gx1, bx1);
              }
            }
          }
          slots.push({ glyph: hintGlyph, indices: groupIndices, fromHint: true });
        }
      }

      // 2. Offline detection of multi-stroke letters & symbols (=, +, i, j, t, T, f, x, X, a, d, q, b, p, H, A, k, ?, !, 4, accents)
      const remainingIndices: number[] = [];
      for (let i = 0; i < deskewedStrokes.length; i++) {
        if (!usedIdx.has(i)) remainingIndices.push(i);
      }

      const isStraightish = (pts: readonly StrokePoint[], tol = 0.14): boolean => {
        if (pts.length < 2) return false;
        const a = pts[0];
        const b = pts[pts.length - 1];
        const chord = Math.hypot(b.x - a.x, b.y - a.y);
        if (chord < 6) return false;
        let maxD = 0;
        for (let k = 1; k < pts.length - 1; k++) {
          maxD = Math.max(maxD, perpendicularDistance(pts[k], a, b));
        }
        return maxD <= chord * tol;
      };

      const isHorizontalBar = (w: number, h: number, pts: readonly StrokePoint[]): boolean => {
        if (w < 8 || h >= Math.max(xHeight * 0.44, 13)) return false;
        const dx = Math.abs(pts[pts.length - 1].x - pts[0].x);
        const dy = Math.abs(pts[pts.length - 1].y - pts[0].y);
        return w / Math.max(h, 1) >= 1.38 && dx >= dy * 1.45 && isStraightish(pts, 0.22);
      };

      const isVerticalStem = (w: number, h: number, pts: readonly StrokePoint[]): boolean =>
        h >= xHeight * 0.58 && w < xHeight * 0.65 && h / Math.max(w, 1) >= 1.65 && isStraightish(pts, 0.18);

      // 2a. 3-stroke 'H': two tall vertical stems + horizontal crossbar
      for (let aPos = 0; aPos < remainingIndices.length; aPos++) {
        const i = remainingIndices[aPos];
        if (usedIdx.has(i)) continue;
        const ptsA = deskewedStrokes[i].points;
        const [ax0, ay0, ax1, ay1] = boundingBox(ptsA);
        const aw = ax1 - ax0;
        const ah = ay1 - ay0;
        if (!isVerticalStem(aw, ah, ptsA) || ah < xHeight * 1.1) continue;

        for (let bPos = aPos + 1; bPos < remainingIndices.length; bPos++) {
          const j = remainingIndices[bPos];
          if (usedIdx.has(j)) continue;
          const ptsB = deskewedStrokes[j].points;
          const [bx0, by0, bx1, by1] = boundingBox(ptsB);
          const bw = bx1 - bx0;
          const bh = by1 - by0;
          if (!isVerticalStem(bw, bh, ptsB) || bh < xHeight * 1.1) continue;

          const leftStemMaxX = Math.min(ax1, bx1);
          const rightStemMinX = Math.max(ax0, bx0);
          const leftX = Math.min(ax0, bx0);
          const rightX = Math.max(ax1, bx1);
          const pairSpanX = rightX - leftX;
          if (pairSpanX < xHeight * 0.35 || pairSpanX > xHeight * 1.45) continue;
          if (Math.abs(ay0 - by0) > xHeight * 0.4 || Math.abs(ay1 - by1) > xHeight * 0.4) continue;

          const midY = 0.25 * (ay0 + ay1 + by0 + by1);
          for (let cPos = 0; cPos < remainingIndices.length; cPos++) {
            const k = remainingIndices[cPos];
            if (k === i || k === j || usedIdx.has(k)) continue;
            const ptsC = deskewedStrokes[k].points;
            const [cx0, cy0, cx1, cy1] = boundingBox(ptsC);
            if (!isHorizontalBar(cx1 - cx0, cy1 - cy0, ptsC)) continue;
            const barCy = 0.5 * (cy0 + cy1);
            if (
              cx0 <= leftStemMaxX + 6 &&
              cx1 >= rightStemMinX - 6 &&
              Math.abs(barCy - midY) <= Math.max(ah, bh) * 0.28
            ) {
              usedIdx.add(i);
              usedIdx.add(j);
              usedIdx.add(k);
              // Keep left stem first so Medium-mode alignment never swaps left/right stems
              slots.push({ glyph: 'H', indices: ax0 <= bx0 ? [i, j, k] : [j, i, k] });
              break;
            }
          }
          if (usedIdx.has(i)) break;
        }
      }

      // 2a-tri. 3-stroke 'A' (left slash '/' + right backslash '\' meeting near apex + crossbar),
      //         4-stroke 'E' (left stem + 3 bars), and 3-stroke 'F' (left stem + top & mid bars)
      for (let aPos = 0; aPos < remainingIndices.length; aPos++) {
        const i = remainingIndices[aPos];
        if (usedIdx.has(i)) continue;
        const ptsA = deskewedStrokes[i].points;
        const [ax0, ay0, ax1, ay1] = boundingBox(ptsA);
        const aw = ax1 - ax0;
        const ah = ay1 - ay0;

        // 4-stroke 'E' / 3-stroke 'F': tall vertical stem on left + horizontal bars attached on right
        if (isVerticalStem(aw, ah, ptsA) && ah >= xHeight * 1.1) {
          const matchedBars: Array<{ idx: number; midY: number }> = [];
          for (const k of remainingIndices) {
            if (k === i || usedIdx.has(k)) continue;
            const ptsK = deskewedStrokes[k].points;
            const [kx0, ky0, kx1, ky1] = boundingBox(ptsK);
            const kw = kx1 - kx0;
            const kh = ky1 - ky0;
            if (!isHorizontalBar(kw, kh, ptsK)) continue;
            const barMidY = 0.5 * (ky0 + ky1);
            if (
              kx0 >= ax0 - 5 &&
              kx0 <= ax1 + xHeight * 0.25 &&
              kx1 >= ax1 + xHeight * 0.20 &&
              barMidY >= ay0 - 4 &&
              barMidY <= ay1 + 4
            ) {
              matchedBars.push({ idx: k, midY: barMidY });
            }
          }
          if (matchedBars.length >= 2) {
            matchedBars.sort((u, v) => u.midY - v.midY);
            const topRel = (matchedBars[0].midY - ay0) / Math.max(ah, 1);
            if (matchedBars.length >= 3) {
              const midRel = (matchedBars[1].midY - ay0) / Math.max(ah, 1);
              const botRel = (matchedBars[2].midY - ay0) / Math.max(ah, 1);
              if (topRel <= 0.22 && midRel >= 0.30 && midRel <= 0.70 && botRel >= 0.78) {
                usedIdx.add(i);
                usedIdx.add(matchedBars[0].idx);
                usedIdx.add(matchedBars[1].idx);
                usedIdx.add(matchedBars[2].idx);
                slots.push({
                  glyph: 'E',
                  indices: [i, matchedBars[0].idx, matchedBars[1].idx, matchedBars[2].idx],
                  fromMulti: true,
                });
                continue;
              }
            }
            const secondRel = (matchedBars[1].midY - ay0) / Math.max(ah, 1);
            if (topRel <= 0.22 && secondRel >= 0.32 && secondRel <= 0.70) {
              usedIdx.add(i);
              usedIdx.add(matchedBars[0].idx);
              usedIdx.add(matchedBars[1].idx);
              slots.push({
                glyph: 'F',
                indices: [i, matchedBars[0].idx, matchedBars[1].idx],
                fromMulti: true,
              });
              continue;
            }
          }
        }

        // 3-stroke 'A': '/' + '\' sharing apex near top + horizontal crossbar
        if (ah < xHeight * 0.95 || aw < xHeight * 0.16 || !isStraightish(ptsA, 0.20)) continue;
        const aTop = ptsA[0].y <= ptsA[ptsA.length - 1].y ? ptsA[0] : ptsA[ptsA.length - 1];
        const aBot = ptsA[0].y <= ptsA[ptsA.length - 1].y ? ptsA[ptsA.length - 1] : ptsA[0];
        if (aBot.x >= aTop.x) continue; // need '/' left leg

        for (let bPos = 0; bPos < remainingIndices.length; bPos++) {
          const j = remainingIndices[bPos];
          if (j === i || usedIdx.has(j)) continue;
          const ptsB = deskewedStrokes[j].points;
          const [bx0, by0, bx1, by1] = boundingBox(ptsB);
          const bw = bx1 - bx0;
          const bh = by1 - by0;
          if (bh < xHeight * 0.95 || bw < xHeight * 0.16 || !isStraightish(ptsB, 0.20)) continue;
          const bTop = ptsB[0].y <= ptsB[ptsB.length - 1].y ? ptsB[0] : ptsB[ptsB.length - 1];
          const bBot = ptsB[0].y <= ptsB[ptsB.length - 1].y ? ptsB[ptsB.length - 1] : ptsB[0];
          if (bBot.x <= bTop.x) continue; // need '\' right leg
          const apexDist = Math.hypot(aTop.x - bTop.x, aTop.y - bTop.y);
          const legSpanX = bBot.x - aBot.x;
          if (
            apexDist > xHeight * 0.42 ||
            legSpanX < xHeight * 0.42 ||
            legSpanX > xHeight * 1.65 ||
            Math.abs(aBot.y - bBot.y) > xHeight * 0.42
          ) {
            continue;
          }
          const apexY = 0.5 * (aTop.y + bTop.y);
          const baseY = 0.5 * (aBot.y + bBot.y);
          for (const k of remainingIndices) {
            if (k === i || k === j || usedIdx.has(k)) continue;
            const ptsC = deskewedStrokes[k].points;
            const [cx0, cy0, cx1, cy1] = boundingBox(ptsC);
            if (!isHorizontalBar(cx1 - cx0, cy1 - cy0, ptsC)) continue;
            const barMidY = 0.5 * (cy0 + cy1);
            const relBarY = (barMidY - apexY) / Math.max(baseY - apexY, 1);
            if (
              relBarY >= 0.34 &&
              relBarY <= 0.78 &&
              cx0 <= Math.max(aBot.x, ax0) + xHeight * 0.48 &&
              cx1 >= Math.min(bBot.x, bx1) - xHeight * 0.48
            ) {
              usedIdx.add(i);
              usedIdx.add(j);
              usedIdx.add(k);
              slots.push({ glyph: 'A', indices: [i, j, k], fromMulti: true });
              break;
            }
          }
          if (usedIdx.has(i)) break;
        }
      }

      // 2a-dot. Best-match stem + dot pairing for 'i' / 'j' (prefer nearest dot and x-height stem over adjacent tall 'l')
      const maxDotH = Math.max(xHeight * 0.36, 7);
      const maxDotW = Math.max(xHeight * 0.46, 8);
      const dotCandidates: Array<{
        stemIdx: number;
        dotIdx: number;
        isJ: boolean;
        cost: number;
      }> = [];
      for (const stemIdx of remainingIndices) {
        if (usedIdx.has(stemIdx)) continue;
        const stemPts = deskewedStrokes[stemIdx].points;
        const [sx0, sy0, sx1, sy1] = boundingBox(stemPts);
        const sw = sx1 - sx0;
        const sh = sy1 - sy0;
        if (sh < xHeight * 0.55 || sw >= xHeight * 0.58) continue;
        const stemCx = 0.5 * (sx0 + sx1);
        const isTallAscender = sh > xHeight * 1.32 && baselineY - sy0 > xHeight * 1.32;
        const lastPt = stemPts[stemPts.length - 1];
        const isJ =
          (sy1 > baselineY + xHeight * 0.24 && lastPt.x < stemCx - xHeight * 0.12) ||
          (lastPt.x < stemCx - xHeight * 0.16 && lastPt.y >= sy1 - sh * 0.18 && sw >= sh * 0.16);

        for (const dotIdx of remainingIndices) {
          if (dotIdx === stemIdx || usedIdx.has(dotIdx)) continue;
          const dotPts = deskewedStrokes[dotIdx].points;
          const [dx0, dy0, dx1, dy1] = boundingBox(dotPts);
          const dw = dx1 - dx0;
          const dh = dy1 - dy0;
          if (dh > maxDotH || dw > maxDotW) continue;
          // Preserve compact diagonal accents (grave `\` / acute `/`) for the accent rule below
          if (
            dw >= 4 &&
            dh >= 4 &&
            Math.hypot(dw, dh) >= 6 &&
            Math.min(dw, dh) / Math.max(dw, dh) >= 0.35 &&
            isStraightish(dotPts, 0.20)
          ) {
            continue;
          }
          const dotCx = 0.5 * (dx0 + dx1);
          const horizDist = Math.abs(stemCx - dotCx);
          if (horizDist > xHeight * 0.58) continue;
          if (dy1 > sy0 + 10 || dy0 < sy0 - xHeight * 1.15) continue;

          const cost =
            horizDist +
            (isTallAscender ? xHeight * 0.65 : 0) +
            Math.max(0, sy0 - dy1) * 0.25;
          dotCandidates.push({ stemIdx, dotIdx, isJ, cost });
        }
      }
      dotCandidates.sort((a, b) => a.cost - b.cost);
      for (const cand of dotCandidates) {
        if (usedIdx.has(cand.stemIdx) || usedIdx.has(cand.dotIdx)) continue;
        usedIdx.add(cand.stemIdx);
        usedIdx.add(cand.dotIdx);
        slots.push({ glyph: cand.isJ ? 'j' : 'i', indices: [cand.stemIdx, cand.dotIdx] });
      }

      // Priority pass A: 2-stroke 'A' (inverted V + horizontal crossbar) so it is never stolen as 't'
      for (let aPos = 0; aPos < remainingIndices.length; aPos++) {
        const i = remainingIndices[aPos];
        if (usedIdx.has(i)) continue;
        const ptsA = deskewedStrokes[i].points;
        const [ax0, ay0, ax1, ay1] = boundingBox(ptsA);
        const aw = ax1 - ax0;
        const ah = ay1 - ay0;

        for (let bPos = aPos + 1; bPos < remainingIndices.length; bPos++) {
          const j = remainingIndices[bPos];
          if (usedIdx.has(j)) continue;
          const ptsB = deskewedStrokes[j].points;
          const [bx0, by0, bx1, by1] = boundingBox(ptsB);
          const bw = bx1 - bx0;
          const bh = by1 - by0;
          const xOverlap = Math.min(ax1, bx1) - Math.max(ax0, bx0);

          const apexCrossA =
            ah >= xHeight * 0.95 &&
            aw >= xHeight * 0.45 &&
            isHorizontalBar(bw, bh, ptsB) &&
            !isStraightish(ptsA, 0.15);
          const apexCrossB =
            bh >= xHeight * 0.95 &&
            bw >= xHeight * 0.45 &&
            isHorizontalBar(aw, ah, ptsA) &&
            !isStraightish(ptsB, 0.15);
          if (apexCrossA || apexCrossB) {
            const bodyPts = apexCrossA ? ptsA : ptsB;
            const bodyMinY = apexCrossA ? ay0 : by0;
            const bodyMaxY = apexCrossA ? ay1 : by1;
            const barMidY = apexCrossA ? 0.5 * (by0 + by1) : 0.5 * (ay0 + ay1);
            const relBarY = (barMidY - bodyMinY) / Math.max(bodyMaxY - bodyMinY, 1);
            const midPt = bodyPts[Math.floor(bodyPts.length / 2)];
            if (
              xOverlap > 4 &&
              relBarY >= 0.35 &&
              relBarY <= 0.78 &&
              midPt.y <= bodyMinY + (bodyMaxY - bodyMinY) * 0.32
            ) {
              usedIdx.add(i);
              usedIdx.add(j);
              slots.push({ glyph: 'A', indices: apexCrossA ? [i, j] : [j, i] });
              break;
            }
          }
        }
      }

      // Priority pass B: 2-stroke 'e' (open C-bowl + internal horizontal crossbar) so 'l' never steals the bowl as 'b'
      for (let aPos = 0; aPos < remainingIndices.length; aPos++) {
        const i = remainingIndices[aPos];
        if (usedIdx.has(i)) continue;
        const ptsA = deskewedStrokes[i].points;
        const [ax0, ay0, ax1, ay1] = boundingBox(ptsA);
        const aw = ax1 - ax0;
        const ah = ay1 - ay0;

        for (let bPos = aPos + 1; bPos < remainingIndices.length; bPos++) {
          const j = remainingIndices[bPos];
          if (usedIdx.has(j)) continue;
          const ptsB = deskewedStrokes[j].points;
          const [bx0, by0, bx1, by1] = boundingBox(ptsB);
          const bw = bx1 - bx0;
          const bh = by1 - by0;

          const bowlCrossA =
            !isVerticalStem(aw, ah, ptsA) &&
            ah >= xHeight * 0.5 &&
            ah <= xHeight * 1.45 &&
            aw >= xHeight * 0.34 &&
            isHorizontalBar(bw, bh, ptsB);
          const bowlCrossB =
            !isVerticalStem(bw, bh, ptsB) &&
            bh >= xHeight * 0.5 &&
            bh <= xHeight * 1.45 &&
            bw >= xHeight * 0.34 &&
            isHorizontalBar(aw, ah, ptsA);
          if (bowlCrossA || bowlCrossB) {
            const bowlPts = bowlCrossA ? ptsA : ptsB;
            const [ox0, oy0, ox1, oy1] = bowlCrossA ? [ax0, ay0, ax1, ay1] : [bx0, by0, bx1, by1];
            const [rx0, ry0, rx1, ry1] = bowlCrossA ? [bx0, by0, bx1, by1] : [ax0, ay0, ax1, ay1];
            const ow = ox1 - ox0;
            const oh = oy1 - oy0;
            const barMidY = 0.5 * (ry0 + ry1);
            const midPt = bowlPts[Math.floor(bowlPts.length / 2)];
            const bFirst = bowlPts[0];
            const bLast = bowlPts[bowlPts.length - 1];
            const endAvgX = 0.5 * (bFirst.x + bLast.x);
            const isCShape =
              midPt.x < endAvgX - ow * 0.16 &&
              bFirst.x >= ox0 + ow * 0.42 &&
              bLast.x >= ox0 + ow * 0.42;
            if (
              isCShape &&
              barMidY >= oy0 + oh * 0.2 &&
              barMidY <= oy1 - oh * 0.2 &&
              rx1 >= ox0 + ow * 0.12 &&
              rx0 <= ox1 + xHeight * 0.18
            ) {
              usedIdx.add(i);
              usedIdx.add(j);
              slots.push({
                glyph: 'e',
                indices: bowlCrossA ? [i, j] : [j, i],
                fromMulti: true,
              });
              break;
            }
          }
        }
      }

      for (let aPos = 0; aPos < remainingIndices.length; aPos++) {
        const i = remainingIndices[aPos];
        if (usedIdx.has(i)) continue;
        const ptsA = deskewedStrokes[i].points;
        const [ax0, ay0, ax1, ay1] = boundingBox(ptsA);
        const aw = ax1 - ax0;
        const ah = ay1 - ay0;

        for (let bPos = aPos + 1; bPos < remainingIndices.length; bPos++) {
          const j = remainingIndices[bPos];
          if (usedIdx.has(j)) continue;
          const ptsB = deskewedStrokes[j].points;
          const [bx0, by0, bx1, by1] = boundingBox(ptsB);
          const bw = bx1 - bx0;
          const bh = by1 - by0;
          const xOverlap = Math.min(ax1, bx1) - Math.max(ax0, bx0);
          const yOverlap = Math.min(ay1, by1) - Math.max(ay0, by0);
          const minW = Math.max(Math.min(aw, bw), 1);
          const minH = Math.max(Math.min(ah, bh), 1);

          // Pair of horizontal bars -> '='
          if (
            isHorizontalBar(aw, ah, ptsA) &&
            isHorizontalBar(bw, bh, ptsB) &&
            xOverlap / minW >= 0.35 &&
            Math.abs(0.5 * (ay0 + ay1) - 0.5 * (by0 + by1)) <= xHeight * 0.65
          ) {
            usedIdx.add(i);
            usedIdx.add(j);
            slots.push({ glyph: '=', indices: [i, j] });
            break;
          }

          // Dots are compact marks; slanted accents (grave/acute) are larger strokes
          const aIsDot = ah <= maxDotH && aw <= maxDotW;
          const bIsDot = bh <= maxDotH && bw <= maxDotW;

          // Tall stem/curve + dot directly below -> '!' or '?'
          const bodyDotBelowA =
            ah >= xHeight * 0.72 && aw <= xHeight * 0.95 && bIsDot && by0 >= ay1 - 4 && by1 - ay0 <= xHeight * 2.1;
          const bodyDotBelowB =
            bh >= xHeight * 0.72 && bw <= xHeight * 0.95 && aIsDot && ay0 >= by1 - 4 && ay1 - by0 <= xHeight * 2.1;
          if (bodyDotBelowA || bodyDotBelowB) {
            const bodyPts = bodyDotBelowA ? ptsA : ptsB;
            const bodyW = bodyDotBelowA ? aw : bw;
            const bodyCx = bodyDotBelowA ? 0.5 * (ax0 + ax1) : 0.5 * (bx0 + bx1);
            const dotCx = bodyDotBelowA ? 0.5 * (bx0 + bx1) : 0.5 * (ax0 + ax1);
            if (Math.abs(bodyCx - dotCx) <= xHeight * 0.45) {
              const isExcl = bodyW < xHeight * 0.36 && isStraightish(bodyPts, 0.15);
              usedIdx.add(i);
              usedIdx.add(j);
              slots.push({
                glyph: isExcl ? '!' : '?',
                indices: bodyDotBelowA ? [i, j] : [j, i],
              });
              break;
            }
          }

          // Helper: narrow or tall stem (allowing bottom-right exit hook & 'f' top hook) so wide inverted-V 'A' isn't stolen as 't'
          const isTSkewedStem = (w: number, h: number, pts: readonly StrokePoint[]): boolean => {
            if (h < xHeight * 0.55) return false;
            if (h / Math.max(w, 1) >= 2.0) return true;
            if (w >= xHeight * 0.62) return false;
            if (h / Math.max(w, 1) >= 1.55) return true;
            const midPt = pts[Math.floor(pts.length / 2)];
            const [px0, py0, px1, py1] = boundingBox(pts);
            // Reject inverted-V 'A' bodies whose midpoint sits near the top peak
            const isInvertedV =
              midPt.y <= py0 + (py1 - py0) * 0.32 &&
              Math.abs(pts[0].y - pts[pts.length - 1].y) <= (py1 - py0) * 0.35 &&
              px1 - px0 >= xHeight * 0.42;
            return !isInvertedV && pts[0].y < pts[pts.length - 1].y - h * 0.35;
          };

          // Intersecting vertical + horizontal bar -> '+', 'T', 't', or 'f'
          const stemBar =
            isTSkewedStem(aw, ah, ptsA) &&
            isHorizontalBar(bw, bh, ptsB);
          const barStem =
            isTSkewedStem(bw, bh, ptsB) &&
            isHorizontalBar(aw, ah, ptsA);
          if ((stemBar || barStem) && xOverlap >= -0.5) {
            const stemIdx = stemBar ? i : j;
            const barIdx = stemBar ? j : i;
            const stemPts = stemBar ? ptsA : ptsB;
            const stemMinY = stemBar ? ay0 : by0;
            const stemMaxY = stemBar ? ay1 : by1;
            const stemH = stemMaxY - stemMinY;
            const barMidY = stemBar ? 0.5 * (by0 + by1) : 0.5 * (ay0 + ay1);
            const barRelY = (barMidY - stemMinY) / Math.max(stemH, 1);
            const barMinX = stemBar ? bx0 : ax0;
            const barMaxX = stemBar ? bx1 : ax1;
            const stemCx = stemBar ? 0.5 * (ax0 + ax1) : 0.5 * (bx0 + bx1);

            if (barMinX <= stemCx + xHeight * 0.25 && barMaxX >= stemCx - xHeight * 0.25) {
              const hasTopHook =
                stemPts.length >= 3 &&
                stemPts[0].x > stemCx + Math.max(1.5, xHeight * 0.08) &&
                stemPts[1].x < stemPts[0].x - 2 &&
                (stemPts[1].y < stemPts[0].y - 1.5 || stemPts[1].y <= stemMinY + stemH * 0.16);
              const isF = hasTopHook || stemMaxY > baselineY + xHeight * 0.3;
              if (isF) {
                usedIdx.add(i);
                usedIdx.add(j);
                slots.push({ glyph: 'f', indices: [stemIdx, barIdx], fromMulti: true });
                break;
              }
              // Top bar at the very top (<= 16%) is structurally capital 'T' even inside uniform all-caps words
              // where stemH ≈ xHeight; allow up to 24% when the stem is noticeably taller than xHeight.
              if (
                (barRelY <= 0.16 && stemH >= xHeight * 0.72) ||
                (barRelY <= 0.24 && stemH >= xHeight * 1.08)
              ) {
                usedIdx.add(i);
                usedIdx.add(j);
                slots.push({ glyph: 'T', indices: [barIdx, stemIdx], fromMulti: true });
                break;
              }
              // Mid-bar (~38..62% height) with near-symmetric span and no hook -> '+' vs 't'
              const stemTopAboveBase = (baselineY - stemMinY) / Math.max(xHeight, 12);
              const barW = barMaxX - barMinX;
              if (
                barRelY >= 0.36 &&
                barRelY <= 0.68 &&
                stemH <= xHeight * 1.15 &&
                stemTopAboveBase <= 1.22 &&
                Math.abs(barW - stemH) <= Math.max(stemH, barW) * 0.45 &&
                isStraightish(stemPts, 0.14)
              ) {
                usedIdx.add(i);
                usedIdx.add(j);
                slots.push({ glyph: '+', indices: [stemIdx, barIdx], fromMulti: true });
                break;
              }
              if (stemH >= xHeight * 0.85 && barMidY >= stemMinY - 4 && barMidY <= stemMaxY - stemH * 0.15) {
                usedIdx.add(i);
                usedIdx.add(j);
                slots.push({ glyph: 't', indices: [stemIdx, barIdx], fromMulti: true });
                break;
              }
            }
          }

          // Crossing backslash + slash -> 'x' or 'X'
          if (
            aw >= 10 &&
            ah >= 12 &&
            bw >= 10 &&
            bh >= 12 &&
            xOverlap / minW >= 0.45 &&
            yOverlap / minH >= 0.45 &&
            ptsA.length >= 2 &&
            ptsB.length >= 2
          ) {
            const adx = ptsA[ptsA.length - 1].x - ptsA[0].x;
            const ady = ptsA[ptsA.length - 1].y - ptsA[0].y;
            const bdx = ptsB[ptsB.length - 1].x - ptsB[0].x;
            const bdy = ptsB[ptsB.length - 1].y - ptsB[0].y;
            if (Math.abs(ady) > 8 && Math.abs(bdy) > 8 && (adx * ady) * (bdx * bdy) < 0) {
              const pairH = Math.max(ay1, by1) - Math.min(ay0, by0);
              const glyph = pairH >= xHeight * 1.26 ? 'X' : 'x';
              usedIdx.add(i);
              usedIdx.add(j);
              slots.push({ glyph, indices: [i, j] });
              break;
            }
          }

          // 2-stroke 'k' / 'K': vertical stem on left + '<' chevron on right
          const kLeftStem =
            isVerticalStem(aw, ah, ptsA) &&
            bh >= xHeight * 0.55 &&
            bw >= xHeight * 0.25 &&
            bx0 >= ax0 - 4 &&
            bx0 <= ax1 + xHeight * 0.28 &&
            yOverlap >= Math.min(ah, bh) * 0.5;
          const kRightStem =
            isVerticalStem(bw, bh, ptsB) &&
            ah >= xHeight * 0.55 &&
            aw >= xHeight * 0.25 &&
            ax0 >= bx0 - 4 &&
            ax0 <= bx1 + xHeight * 0.28 &&
            yOverlap >= Math.min(ah, bh) * 0.5;
          if (kLeftStem || kRightStem) {
            const chevPts = kLeftStem ? ptsB : ptsA;
            const [cx0, cy0, cx1, cy1] = kLeftStem ? [bx0, by0, bx1, by1] : [ax0, ay0, ax1, ay1];
            const cw = cx1 - cx0;
            const ch = cy1 - cy0;
            let apexIdx = 0;
            for (let pIdx = 1; pIdx < chevPts.length; pIdx++) {
              if (chevPts[pIdx].x < chevPts[apexIdx].x) apexIdx = pIdx;
            }
            const midChev = chevPts[apexIdx];
            const chevFirst = chevPts[0];
            const chevLast = chevPts[chevPts.length - 1];
            const openChevron =
              Math.abs(chevLast.y - chevFirst.y) >= ch * 0.45 &&
              chevFirst.x >= cx0 + cw * 0.4 &&
              chevLast.x >= cx0 + cw * 0.4;
            const legA = chevPts.slice(0, apexIdx + 1);
            let legBEndIdx = apexIdx;
            for (let pIdx = apexIdx; pIdx < chevPts.length; pIdx++) {
              if (chevPts[pIdx].y >= chevPts[legBEndIdx].y) legBEndIdx = pIdx;
            }
            const legB = chevPts.slice(apexIdx, legBEndIdx > apexIdx ? legBEndIdx + 1 : chevPts.length);
            const straightLegs =
              legA.length >= 2 &&
              legB.length >= 2 &&
              isStraightish(legA, 0.22) &&
              isStraightish(legB, 0.22);
            if (
              openChevron &&
              straightLegs &&
              midChev.x <= cx0 + cw * 0.35 &&
              midChev.y > cy0 + ch * 0.2 &&
              midChev.y < cy1 - ch * 0.2
            ) {
              const pairH = Math.max(ay1, by1) - Math.min(ay0, by0);
              const chevRatio = ch / Math.max(pairH, 1);
              const glyph = chevRatio > 0.72 && pairH >= xHeight * 1.15 ? 'K' : 'k';
              usedIdx.add(i);
              usedIdx.add(j);
              slots.push({ glyph, indices: kLeftStem ? [i, j] : [j, i] });
              break;
            }
          }

          // 2-stroke 'a' / 'd' / 'q' (left loop/C-bowl + right vertical/hooked stem) or 'b' / 'p' (left stem + right loop)
          const isHookedStemForBowl = (w: number, h: number, pts: readonly StrokePoint[]): boolean => {
            if (isVerticalStem(w, h, pts)) return true;
            if (h < xHeight * 0.55 || w >= xHeight * 0.65 || h / Math.max(w, 1) < 1.38) return false;
            const first = pts[0];
            const last = pts[pts.length - 1];
            const maxDev = h / Math.max(w, 1) >= 2.2 ? 0.38 : 0.26;
            // Allow serif/exit hook near bottom of narrow right stem (common in handwritten 'a'/'d')
            return last.y > first.y + h * 0.58 && isStraightish(pts, maxDev);
          };
          const gapXAB = Math.max(bx0 - ax1, ax0 - bx1, 0);
          if (gapXAB <= Math.max(xHeight * 0.11, 3) && yOverlap >= Math.min(ah, bh) * 0.4) {
            const aIsStem = isHookedStemForBowl(aw, ah, ptsA);
            const bIsStem = isHookedStemForBowl(bw, bh, ptsB);
            if (aIsStem !== bIsStem) {
              const stemIdx = aIsStem ? i : j;
              const bowlIdx = aIsStem ? j : i;
              const [sx0, sy0, sx1, sy1] = aIsStem ? [ax0, ay0, ax1, ay1] : [bx0, by0, bx1, by1];
              const [ox0, oy0, ox1, oy1] = aIsStem ? [bx0, by0, bx1, by1] : [ax0, ay0, ax1, ay1];
              const oh = oy1 - oy0;
              const ow = ox1 - ox0;
              const stemCx = 0.5 * (sx0 + sx1);
              const bowlCx = 0.5 * (ox0 + ox1);
              if (oh >= xHeight * 0.5 && ow >= xHeight * 0.28 && oh <= xHeight * 1.45) {
                if (stemCx > bowlCx + ow * 0.15) {
                  // Bowl left + stem right -> 'a', 'd', or 'q'
                  const glyph =
                    sy1 > oy1 + oh * 0.28 || sy1 > baselineY + xHeight * 0.25
                      ? 'q'
                      : sy0 < oy0 - oh * 0.32 || (sy1 - sy0) >= xHeight * 1.24
                        ? 'd'
                        : 'a';
                  usedIdx.add(i);
                  usedIdx.add(j);
                  slots.push({ glyph, indices: [bowlIdx, stemIdx] });
                  break;
                } else if (stemCx < bowlCx - ow * 0.15) {
                  // Do not let a preceding left stem (e.g. 'l') steal the bowl of a 2-stroke 'a'/'d'/'q'
                  let bowlHasRightStem = false;
                  const maxGap = Math.max(xHeight * 0.11, 3);
                  for (const candIdx of remainingIndices) {
                    if (candIdx === i || candIdx === j || usedIdx.has(candIdx)) continue;
                    const cPts = deskewedStrokes[candIdx].points;
                    const [cx0, cy0, cx1, cy1] = boundingBox(cPts);
                    const cw = cx1 - cx0;
                    const ch = cy1 - cy0;
                    if (!isHookedStemForBowl(cw, ch, cPts)) continue;
                    const cGap = Math.max(cx0 - ox1, ox0 - cx1, 0);
                    const cYOverlap = Math.min(cy1, oy1) - Math.max(cy0, oy0);
                    const cStemCx = 0.5 * (cx0 + cx1);
                    if (cGap <= maxGap && cYOverlap >= Math.min(ch, oh) * 0.4 && cStemCx > bowlCx + ow * 0.15) {
                      bowlHasRightStem = true;
                      break;
                    }
                  }
                  if (bowlHasRightStem) continue;
                  // Do not steal [stem + m-double-arch] as 'b'/'p'
                  const bowlPts = aIsStem ? ptsB : ptsA;
                  const bMidPt = bowlPts[Math.floor(bowlPts.length / 2)];
                  const bEndPt = bowlPts[bowlPts.length - 1];
                  let bMinY = Infinity;
                  for (let pIdx = 0; pIdx < bowlPts.length; pIdx++) {
                    if (bowlPts[pIdx].y < bMinY) bMinY = bowlPts[pIdx].y;
                  }
                  const looksLikeArch =
                    bMinY <= oy0 + oh * 0.25 &&
                    bMidPt.y <= oy0 + oh * 0.65 &&
                    bEndPt.x >= ox0 + ow * 0.56 &&
                    bEndPt.y >= oy0 + oh * 0.52;
                  if (!looksLikeArch) {
                    const stemH = sy1 - sy0;
                    const isFullHeightCapBow =
                      oh >= stemH * 0.80 &&
                      oy0 <= sy0 + stemH * 0.18 &&
                      oy1 >= sy1 - stemH * 0.18;
                    if (isFullHeightCapBow) continue;
                    const stemStaysAboveBaseline = sy1 <= baselineY + xHeight * 0.20;
                    const isCapP =
                      stemH >= xHeight * 1.25 &&
                      sy0 <= baselineY - xHeight * 1.18 &&
                      stemStaysAboveBaseline &&
                      oy1 <= sy0 + stemH * 0.65;
                    // Stem left + bowl right -> 'P' (upper cap belly on baseline), 'p' (descender), or 'b'
                    const glyph = isCapP
                      ? 'P'
                      : sy1 > oy1 + oh * 0.28 || sy1 > baselineY + xHeight * 0.25
                        ? 'p'
                        : 'b';
                    usedIdx.add(i);
                    usedIdx.add(j);
                    slots.push({ glyph, indices: [stemIdx, bowlIdx] });
                    break;
                  }
                }
              }
            }
          }

          // 2-stroke vowel + accent mark above -> 'à', 'è', 'é', 'ì', 'ò', 'ù'
          const accentAboveA =
            bh < xHeight * 0.62 &&
            bw < xHeight * 0.62 &&
            by1 <= ay0 + 6 &&
            by0 >= ay0 - xHeight * 0.95 &&
            ah >= xHeight * 0.55 &&
            Math.abs(0.5 * (ax0 + ax1) - 0.5 * (bx0 + bx1)) <= xHeight * 0.65;
          const accentAboveB =
            ah < xHeight * 0.62 &&
            aw < xHeight * 0.62 &&
            ay1 <= by0 + 6 &&
            ay0 >= by0 - xHeight * 0.95 &&
            bh >= xHeight * 0.55 &&
            Math.abs(0.5 * (ax0 + ax1) - 0.5 * (bx0 + bx1)) <= xHeight * 0.65;
          if (accentAboveA || accentAboveB) {
            const baseIdx = accentAboveA ? i : j;
            const accIdx = accentAboveA ? j : i;
            const baseCands = classifyStrokeCandidates(
              deskewedStrokes[baseIdx].points,
              xHeight,
              baselineY,
            ).slice(0, 3);
            const vowelCand = baseCands.find(
              (c, idx) =>
                'aeiou'.includes(c.glyph) &&
                (idx === 0 || c.score <= baseCands[0].score + 0.08),
            );
            const accPts = deskewedStrokes[accIdx].points;
            if (vowelCand) {
              let accented: string | null = null;
              if (vowelCand.glyph === 'a') accented = 'à';
              else if (vowelCand.glyph === 'o') accented = 'ò';
              else if (vowelCand.glyph === 'u') accented = 'ù';
              else if (vowelCand.glyph === 'i') accented = 'ì';
              else if (vowelCand.glyph === 'e') {
                const adx = accPts[accPts.length - 1].x - accPts[0].x;
                const ady = accPts[accPts.length - 1].y - accPts[0].y;
                // Grave goes down-right (`\`, adx*ady > 0); acute goes down-left or up-right (`/`, adx*ady < 0)
                accented = adx * ady < 0 ? 'é' : 'è';
              }
              if (accented) {
                usedIdx.add(i);
                usedIdx.add(j);
                slots.push({ glyph: accented, indices: [baseIdx, accIdx] });
                break;
              }
            }
          }
        }
      }

      // 2b. Multi-stroke 'm' (2-stroke: left stem + double arch OR arch + arch; 3-stroke: stem + arch + arch)
      // Run AFTER dot/crossbar/bowl pairs so valid 'i', 't', 'e', 'a', 'd', 'p' keep their parts!
      const isDownwardArchHump = (pts: readonly StrokePoint[], x0: number, y0: number, x1: number, y1: number): boolean => {
        const w = x1 - x0;
        const h = y1 - y0;
        if (w < xHeight * 0.22 || h < xHeight * 0.48 || h > xHeight * 1.42) return false;
        if (pts[0].x > x0 + w * 0.42) return false;
        const midPt = pts[Math.floor(pts.length / 2)];
        let minYIdx = 0;
        for (let k = 1; k < pts.length; k++) {
          if (pts[k].y < pts[minYIdx].y) minYIdx = k;
        }
        const minYInPts = pts[minYIdx].y;
        let minXAfterPeak = pts[minYIdx].x;
        for (let k = minYIdx + 1; k < pts.length; k++) {
          if (pts[k].x < minXAfterPeak) minXAfterPeak = pts[k].x;
        }
        if (minXAfterPeak < pts[minYIdx].x - w * 0.25) return false;
        // Arch rises/stays near top in the first/middle half and ends lower near baseline (not a 'u' cup or 'c'/'o')
        const endPt = pts[pts.length - 1];
        const reachesTop = minYInPts <= y0 + h * 0.2 && midPt.y <= y0 + h * 0.65;
        const endsLow = endPt.y >= y0 + h * 0.55 && endPt.x >= x0 + w * 0.52;
        return reachesTop && endsLow && !isStraightish(pts, 0.12);
      };

      const unusedByX = remainingIndices
        .filter((idx) => !usedIdx.has(idx))
        .map((idx) => {
          const pts = deskewedStrokes[idx].points;
          const [bx0, by0, bx1, by1] = boundingBox(pts);
          return { idx, pts, bx0, by0, bx1, by1, bw: bx1 - bx0, bh: by1 - by0 };
        })
        .sort((a, b) => a.bx0 - b.bx0);

      for (let u = 0; u < unusedByX.length; u++) {
        const a = unusedByX[u];
        if (usedIdx.has(a.idx)) continue;
        if (a.bh < xHeight * 0.48 || a.bh > xHeight * 1.42) continue;

        const aIsStem = isVerticalStem(a.bw, a.bh, a.pts) && a.bh <= xHeight * 1.38;
        const aIsArch = isDownwardArchHump(a.pts, a.bx0, a.by0, a.bx1, a.by1);
        if (!aIsStem && !aIsArch) continue;

        // Check 3-stroke 'm' first: a (stem/arch) + b (arch) + c (arch)
        if (u + 2 < unusedByX.length) {
          const b = unusedByX[u + 1];
          const c = unusedByX[u + 2];
          if (!usedIdx.has(b.idx) && !usedIdx.has(c.idx)) {
            const gapAB = b.bx0 - a.bx1;
            const gapBC = c.bx0 - b.bx1;
            const yOvAB = Math.min(a.by1, b.by1) - Math.max(a.by0, b.by0);
            const yOvBC = Math.min(b.by1, c.by1) - Math.max(b.by0, b.by0);
            const combW = Math.max(a.bx1, b.bx1, c.bx1) - a.bx0;
            const combH = Math.max(a.by1, b.by1, c.by1) - Math.min(a.by0, b.by0);
            if (
              gapAB >= -xHeight * 0.18 &&
              gapAB <= xHeight * 0.08 &&
              gapBC >= -xHeight * 0.18 &&
              gapBC <= xHeight * 0.08 &&
              yOvAB >= Math.min(a.bh, b.bh) * 0.45 &&
              yOvBC >= Math.min(b.bh, c.bh) * 0.45 &&
              combH <= xHeight * 1.42 &&
              combW >= xHeight * 0.78 &&
              combW <= xHeight * 2.15 &&
              isDownwardArchHump(b.pts, b.bx0, b.by0, b.bx1, b.by1) &&
              isDownwardArchHump(c.pts, c.bx0, c.by0, c.bx1, c.by1)
            ) {
              usedIdx.add(a.idx);
              usedIdx.add(b.idx);
              usedIdx.add(c.idx);
              slots.push({ glyph: 'm', indices: [a.idx, b.idx, c.idx], fromMulti: true });
              continue;
            }
          }
        }

        // Check 2-stroke 'm':
        // Case 1: left stem + right double-arch (wide arch or recognized as 'm'/'n')
        // Case 2: two adjacent arch strokes ('n'/'r' + arch) closely overlapping/touching
        if (u + 1 < unusedByX.length) {
          const b = unusedByX[u + 1];
          if (!usedIdx.has(b.idx)) {
            const gapAB = b.bx0 - a.bx1;
            const yOvAB = Math.min(a.by1, b.by1) - Math.max(a.by0, b.by0);
            const combW = Math.max(a.bx1, b.bx1) - a.bx0;
            const combH = Math.max(a.by1, b.by1) - Math.min(a.by0, b.by0);
            const bIsArch = isDownwardArchHump(b.pts, b.bx0, b.by0, b.bx1, b.by1);
            const bWideDouble = b.bw >= xHeight * 0.58 && bIsArch;
            const closeAdjacent =
              gapAB >= -xHeight * 0.2 &&
              gapAB <= xHeight * 0.22 &&
              yOvAB >= Math.min(a.bh, b.bh) * 0.48 &&
              combH <= xHeight * 1.42 &&
              combW >= xHeight * 0.68 &&
              combW <= xHeight * 2.05;

            if (closeAdjacent && ((aIsStem && bWideDouble) || (aIsArch && bIsArch && gapAB <= xHeight * 0.14))) {
              usedIdx.add(a.idx);
              usedIdx.add(b.idx);
              slots.push({ glyph: 'm', indices: [a.idx, b.idx], fromMulti: true });
            }
          }
        }
      }

      // 2c. 2-stroke 'h', 'n', 'u', and 'r' for print / detached handwriting
      const isCupU = (pts: readonly StrokePoint[], x0: number, y0: number, x1: number, y1: number): boolean => {
        const w = x1 - x0;
        const h = y1 - y0;
        if (w < xHeight * 0.22 || h < xHeight * 0.45 || h > xHeight * 1.42) return false;
        const midPt = pts[Math.floor(pts.length / 2)];
        const endPt = pts[pts.length - 1];
        return (
          midPt.y >= y0 + h * 0.56 &&
          endPt.y <= y0 + h * 0.48 &&
          endPt.x >= x0 + w * 0.52 &&
          !isStraightish(pts, 0.12)
        );
      };

      const isRShoulder = (pts: readonly StrokePoint[], x0: number, y0: number, x1: number, y1: number): boolean => {
        const w = x1 - x0;
        const h = y1 - y0;
        if (w < xHeight * 0.16 || h < Math.max(3, xHeight * 0.10) || h > xHeight * 0.92) return false;
        const endPt = pts[pts.length - 1];
        let minYInPts = Infinity;
        for (let k = 0; k < pts.length; k++) {
          if (pts[k].y < minYInPts) minYInPts = pts[k].y;
        }
        return minYInPts <= y0 + h * 0.25 && endPt.x >= x0 + w * 0.52;
      };

      for (let u = 0; u < unusedByX.length; u++) {
        const a = unusedByX[u];
        if (usedIdx.has(a.idx) || u + 1 >= unusedByX.length) continue;
        const b = unusedByX[u + 1];
        if (usedIdx.has(b.idx)) continue;

        const gapAB = b.bx0 - a.bx1;
        const yOvAB = Math.min(a.by1, b.by1) - Math.max(a.by0, b.by0);
        const aIsStem = isVerticalStem(a.bw, a.bh, a.pts);
        const bIsStem = isVerticalStem(b.bw, b.bh, b.pts);

        // 2-stroke 'D' / 'B' / 'R': tall left vertical stem + right bow/double-belly/P-leg (check before h/n!)
        if (
          aIsStem &&
          (a.bh >= xHeight * 1.15 || (b.bh >= a.bh * 0.80 && Math.abs(a.by0 - b.by0) <= a.bh * 0.18)) &&
          b.bw >= xHeight * 0.24 &&
          b.bh >= a.bh * 0.78 &&
          gapAB >= -xHeight * 0.18 &&
          gapAB <= xHeight * 0.22 &&
          Math.abs(a.by0 - b.by0) <= Math.max(xHeight * 0.30, a.bh * 0.20) &&
          b.by1 >= a.by1 - Math.max(xHeight * 0.28, a.bh * 0.20) &&
          !isStraightish(b.pts, 0.16)
        ) {
          const bStart = b.pts[0];
          const bEnd = b.pts[b.pts.length - 1];
          let bMinX = Infinity;
          let bMaxX = -Infinity;
          let bLeftMid = false;
          for (let k = 1; k < b.pts.length - 1; k++) {
            const p = b.pts[k];
            if (p.x < bMinX) bMinX = p.x;
            if (p.x > bMaxX) bMaxX = p.x;
            if (p.y >= b.by0 + b.bh * 0.30 && p.y <= b.by0 + b.bh * 0.70 && p.x <= b.bx0 + b.bw * 0.36) {
              bLeftMid = true;
            }
          }
          const startsTopLeft = bStart.y <= b.by0 + b.bh * 0.25 && bStart.x <= b.bx0 + b.bw * 0.42;
          const endsBottomRight = bEnd.y >= b.by1 - b.bh * 0.25 && bEnd.x >= b.bx1 - b.bw * 0.30;
          const endsBottomLeft = bEnd.y >= b.by1 - b.bh * 0.25 && bEnd.x <= b.bx0 + b.bw * 0.44;
          if (startsTopLeft && bLeftMid && endsBottomRight) {
            usedIdx.add(a.idx);
            usedIdx.add(b.idx);
            slots.push({ glyph: 'R', indices: [a.idx, b.idx], fromMulti: true });
            continue;
          }
          if (startsTopLeft && bLeftMid && endsBottomLeft) {
            usedIdx.add(a.idx);
            usedIdx.add(b.idx);
            slots.push({ glyph: 'B', indices: [a.idx, b.idx], fromMulti: true });
            continue;
          }
          const bMid = b.pts[Math.floor(b.pts.length / 2)];
          if (
            startsTopLeft &&
            endsBottomLeft &&
            !bLeftMid &&
            bMid.x >= b.bx0 + b.bw * 0.58 &&
            bMaxX > bMinX
          ) {
            usedIdx.add(a.idx);
            usedIdx.add(b.idx);
            slots.push({ glyph: 'D', indices: [a.idx, b.idx], fromMulti: true });
            continue;
          }
        }

        // 2-stroke 'h' or 'n': left vertical stem + right downward arch
        if (
          aIsStem &&
          b.bw <= xHeight * 1.05 &&
          gapAB >= -xHeight * 0.2 &&
          gapAB <= xHeight * 0.24 &&
          yOvAB >= Math.min(a.bh, b.bh) * 0.45 &&
          isDownwardArchHump(b.pts, b.bx0, b.by0, b.bx1, b.by1)
        ) {
          const isTallH = a.bh >= xHeight * 1.24 || a.by0 <= b.by0 - xHeight * 0.25;
          usedIdx.add(a.idx);
          usedIdx.add(b.idx);
          slots.push({
            glyph: isTallH ? 'h' : 'n',
            indices: [a.idx, b.idx],
            fromMulti: true,
          });
          continue;
        }

        // 2-stroke 'u': left cup + right vertical stem
        if (
          bIsStem &&
          b.bh <= xHeight * 1.32 &&
          gapAB >= -xHeight * 0.2 &&
          gapAB <= xHeight * 0.22 &&
          yOvAB >= Math.min(a.bh, b.bh) * 0.45 &&
          isCupU(a.pts, a.bx0, a.by0, a.bx1, a.by1)
        ) {
          usedIdx.add(a.idx);
          usedIdx.add(b.idx);
          slots.push({ glyph: 'u', indices: [a.idx, b.idx], fromMulti: true });
          continue;
        }

        // 2-stroke 'r': short left stem + top-right shoulder
        if (
          aIsStem &&
          a.bh <= xHeight * 1.28 &&
          gapAB >= -xHeight * 0.18 &&
          gapAB <= xHeight * 0.22 &&
          b.by0 <= a.by0 + xHeight * 0.35 &&
          isRShoulder(b.pts, b.bx0, b.by0, b.bx1, b.by1)
        ) {
          usedIdx.add(a.idx);
          usedIdx.add(b.idx);
          slots.push({ glyph: 'r', indices: [a.idx, b.idx], fromMulti: true });
          continue;
        }

        // 2-stroke 'v' / 'V': left '\' + right '/' meeting near bottom vertex
        if (
          isStraightish(a.pts, 0.18) &&
          isStraightish(b.pts, 0.18) &&
          a.bh >= xHeight * 0.65 &&
          b.bh >= xHeight * 0.65 &&
          Math.abs(a.by0 - b.by0) <= xHeight * 0.35 &&
          Math.abs(a.by1 - b.by1) <= xHeight * 0.32
        ) {
          const aTop = a.pts[0].y <= a.pts[a.pts.length - 1].y ? a.pts[0] : a.pts[a.pts.length - 1];
          const aBot = a.pts[0].y <= a.pts[a.pts.length - 1].y ? a.pts[a.pts.length - 1] : a.pts[0];
          const bTop = b.pts[0].y <= b.pts[b.pts.length - 1].y ? b.pts[0] : b.pts[b.pts.length - 1];
          const bBot = b.pts[0].y <= b.pts[b.pts.length - 1].y ? b.pts[b.pts.length - 1] : b.pts[0];
          if (
            aBot.x > aTop.x + 2 &&
            bTop.x > bBot.x + 2 &&
            Math.hypot(aBot.x - bBot.x, aBot.y - bBot.y) <= xHeight * 0.36 &&
            bTop.x - aTop.x >= xHeight * 0.38
          ) {
            const pairH = Math.max(a.by1, b.by1) - Math.min(a.by0, b.by0);
            usedIdx.add(a.idx);
            usedIdx.add(b.idx);
            slots.push({
              glyph: pairH >= xHeight * 1.24 ? 'V' : 'v',
              indices: [a.idx, b.idx],
              fromMulti: true,
            });
            continue;
          }
        }
      }

      // 2d. 2-stroke 'g' (x-height bowl + J-tail below) and 'y' (cup/slash + descender slash)
      for (const bowlIdx of remainingIndices) {
        if (usedIdx.has(bowlIdx)) continue;
        const bowlPts = deskewedStrokes[bowlIdx].points;
        const [bx0, by0, bx1, by1] = boundingBox(bowlPts);
        const bw = bx1 - bx0;
        const bh = by1 - by0;
        if (bh < xHeight * 0.50 || bh > xHeight * 1.28 || bw < xHeight * 0.28) continue;
        if (by1 > baselineY + xHeight * 0.22) continue;

        for (const tailIdx of remainingIndices) {
          if (tailIdx === bowlIdx || usedIdx.has(tailIdx)) continue;
          const tailPts = deskewedStrokes[tailIdx].points;
          const [tx0, ty0, tx1, ty1] = boundingBox(tailPts);
          const tw = tx1 - tx0;
          const th = ty1 - ty0;
          if (ty1 <= baselineY + xHeight * 0.28 || th < xHeight * 0.90) continue;
          if (ty0 > by0 + bh * 0.35 || tx0 < bx0 - xHeight * 0.20 || tx1 > bx1 + xHeight * 0.35) continue;

          const bFirst = bowlPts[0];
          const bLast = bowlPts[bowlPts.length - 1];
          const bClosed = Math.hypot(bLast.x - bFirst.x, bLast.y - bFirst.y) / Math.max(Math.hypot(bw, bh), 1) <= 0.38;
          const tEnd = tailPts[tailPts.length - 1];
          const tStart = tailPts[0];
          if (bClosed && tStart.x >= bx0 + bw * 0.48 && tw <= xHeight * 1.0) {
            usedIdx.add(bowlIdx);
            usedIdx.add(tailIdx);
            slots.push({ glyph: 'g', indices: [bowlIdx, tailIdx], fromMulti: true });
            break;
          }
          const tGoesDownLeft = tStart.y < tEnd.y && tEnd.x < tStart.x - tw * 0.25 && isStraightish(tailPts, 0.20);
          if (!bClosed && tGoesDownLeft && tStart.x >= bx0 + bw * 0.35) {
            usedIdx.add(bowlIdx);
            usedIdx.add(tailIdx);
            slots.push({ glyph: 'y', indices: [bowlIdx, tailIdx], fromMulti: true });
            break;
          }
        }
      }

      // 3. Single-stroke offline classification + cursive wide-ligature splitting
      interface SplitSpec {
        side: 'left' | 'right';
        xCenter: number;
        minX: number;
        maxX: number;
      }
      type ExtendedGlyphSlot = GlyphSlot & { splitSpec?: SplitSpec };
      const extSlots: ExtendedGlyphSlot[] = slots;

      const trySplitWideCursive = (
        pts: readonly StrokePoint[],
        wholeBest: OfflineGlyphGuess | null,
      ): {
        leftCands: OfflineGlyphGuess[];
        rightCands: OfflineGlyphGuess[];
        leftCenterX: number;
        rightCenterX: number;
        leftMinX: number;
        leftMaxX: number;
        rightMinX: number;
        rightMaxX: number;
      } | null => {
        if (pts.length < 8) return null;
        const [bx0, by0, bx1, by1] = boundingBox(pts);
        const w = bx1 - bx0;
        const h = by1 - by0;
        if (w <= xHeight * 1.45 || w <= h * 1.25 || h > xHeight * 2.15) return null;
        if (
          wholeBest &&
          wholeBest.score <= 0.145 &&
          ((wholeBest.nnProb ?? 0) >= 0.72 || 'mwMW-'.includes(wholeBest.glyph))
        ) {
          return null;
        }

        const startIdx = Math.max(3, Math.floor(pts.length * 0.22));
        const endIdx = Math.min(pts.length - 4, Math.ceil(pts.length * 0.78));
        const stride = Math.max(1, Math.floor((endIdx - startIdx) / 8));
        const splitIdxSet = new Set<number>();
        for (let k = startIdx; k <= endIdx; k += stride) splitIdxSet.add(k);
        // Include natural cursive ligature valleys (local y extrema & forward x slowdown)
        for (let k = startIdx; k <= endIdx; k++) {
          const prevY = pts[k - 1].y;
          const curY = pts[k].y;
          const nextY = pts[k + 1].y;
          if ((curY >= prevY && curY >= nextY) || (curY <= prevY && curY <= nextY)) {
            splitIdxSet.add(k);
          }
        }

        let bestSplit: {
          avgScore: number;
          leftCands: OfflineGlyphGuess[];
          rightCands: OfflineGlyphGuess[];
          leftCenterX: number;
          rightCenterX: number;
          leftMinX: number;
          leftMaxX: number;
          rightMinX: number;
          rightMaxX: number;
        } | null = null;
        const wholeScore = wholeBest ? wholeBest.score : 0.35;

        for (const k of splitIdxSet) {
          const leftPts = pts.slice(0, k + 1);
          const rightPts = pts.slice(k);
          const [lx0, ly0, lx1, ly1] = boundingBox(leftPts);
          const [rx0, ry0, rx1, ry1] = boundingBox(rightPts);
          const lw = lx1 - lx0;
          const lh = ly1 - ly0;
          const rw = rx1 - rx0;
          const rh = ry1 - ry0;
          if (
            lw < xHeight * 0.24 ||
            lh < xHeight * 0.42 ||
            rw < xHeight * 0.24 ||
            rh < xHeight * 0.42 ||
            rx0 + xHeight * 0.08 < lx0
          ) {
            continue;
          }
          const lCands = classifyStrokeCandidates(leftPts, xHeight, baselineY);
          if (lCands.length === 0 || lCands[0].score > 0.21 || 0.5 * lCands[0].score >= wholeScore - 0.03) {
            continue;
          }
          const rCands = classifyStrokeCandidates(rightPts, xHeight, baselineY);
          if (rCands.length === 0 || rCands[0].score > 0.21) continue;
          const avg = 0.5 * (lCands[0].score + rCands[0].score);
          if (avg < wholeScore - 0.03 && (!bestSplit || avg < bestSplit.avgScore)) {
            bestSplit = {
              avgScore: avg,
              leftCands: lCands,
              rightCands: rCands,
              leftCenterX: 0.5 * (lx0 + lx1),
              rightCenterX: 0.5 * (rx0 + rx1),
              leftMinX: lx0,
              leftMaxX: lx1,
              rightMinX: rx0,
              rightMaxX: rx1,
            };
          }
        }
        return bestSplit;
      };

      for (const i of remainingIndices) {
        if (usedIdx.has(i)) continue;
        const s = deskewedStrokes[i];
        const candidates = classifyStrokeCandidates(s.points, xHeight, baselineY);
        const guess = pickAcceptedGuess(candidates);
        const cursiveSplit = trySplitWideCursive(s.points, guess);
        if (cursiveSplit) {
          usedIdx.add(i);
          extSlots.push({
            glyph: cursiveSplit.leftCands[0].glyph,
            indices: [i],
            candidates: cursiveSplit.leftCands,
            splitSpec: {
              side: 'left',
              xCenter: cursiveSplit.leftCenterX,
              minX: cursiveSplit.leftMinX,
              maxX: cursiveSplit.leftMaxX,
            },
          });
          extSlots.push({
            glyph: cursiveSplit.rightCands[0].glyph,
            indices: [i],
            candidates: cursiveSplit.rightCands,
            splitSpec: {
              side: 'right',
              xCenter: cursiveSplit.rightCenterX,
              minX: cursiveSplit.rightMinX,
              maxX: cursiveSplit.rightMaxX,
            },
          });
          continue;
        }
        if (
          guess &&
          guess.role !== 'accent_dot' &&
          (!doSynth ||
            (guess.score <= prof.offlineMaxDist &&
              (prof.glyphSynthGain >= 0.9 || (guess.nnProb ?? 0) >= 0.36 || guess.score <= 0.16))) &&
          hasGlyphTemplate(guess.glyph)
        ) {
          usedIdx.add(i);
          extSlots.push({ glyph: guess.glyph, indices: [i], candidates });
        }
      }

      // Cache bounding boxes once per deskewed stroke across slotMeta, recognizedText, and synthesis
      const strokeBoxCache = new Map<number, [number, number, number, number]>();
      const slotStrokeBox = (sIdx: number): [number, number, number, number] => {
        let box = strokeBoxCache.get(sIdx);
        if (!box) {
          box = boundingBox(deskewedStrokes[sIdx].points);
          strokeBoxCache.set(sIdx, box);
        }
        return box;
      };

      // 3.5 Word-Grouped Lexicon Viterbi Decoding + Case Consistency
      if (extSlots.length >= 2) {
        const slotMeta = extSlots
          .map((slot, idx) => {
            if (slot.splitSpec) {
              const [, by0, , by1] = slotStrokeBox(slot.indices[0]);
              return {
                slotIdx: idx,
                minX: slot.splitSpec.minX,
                maxX: slot.splitSpec.maxX,
                h: by1 - by0,
                isLetter: /^[a-zA-ZàáèéìíòóùúÀÁÈÉÌÍÒÓÙÚ]$/.test(slot.glyph),
              };
            }
            let minX = Infinity;
            let maxX = -Infinity;
            let minY = Infinity;
            let maxY = -Infinity;
            for (const sIdx of slot.indices) {
              const [bx0, by0, bx1, by1] = slotStrokeBox(sIdx);
              if (bx0 < minX) minX = bx0;
              if (bx1 > maxX) maxX = bx1;
              if (by0 < minY) minY = by0;
              if (by1 > maxY) maxY = by1;
            }
            return {
              slotIdx: idx,
              minX,
              maxX,
              h: maxY - minY,
              isLetter: /^[a-zA-ZàáèéìíòóùúÀÁÈÉÌÍÒÓÙÚ]$/.test(slot.glyph),
            };
          })
          .sort((a, b) => a.minX - b.minX);

        // Partition slots into words by horizontal gap
        const wordGapThreshold = Math.max(xHeight * 0.95, 22);
        const wordGroups: Array<typeof slotMeta> = [];
        for (const m of slotMeta) {
          const prevWord = wordGroups[wordGroups.length - 1];
          const prevItem = prevWord?.[prevWord.length - 1];
          if (prevWord && prevItem && m.minX - prevItem.maxX <= wordGapThreshold) {
            prevWord.push(m);
          } else {
            wordGroups.push([m]);
          }
        }

        // Decode each alphabetical word with Italian/English lexicon + bigram beam search
        for (const word of wordGroups) {
          if (word.length < 2) continue;
          const allUnHintedAlpha = word.every((m) => {
            const sl = extSlots[m.slotIdx];
            return !sl.fromHint && m.isLetter;
          });
          if (!allUnHintedAlpha) continue;

          const rawBest = word.map((m) => extSlots[m.slotIdx].glyph);
          const candLists: OfflineGlyphGuess[][] = word.map((m) => {
            const sl = extSlots[m.slotIdx];
            if (sl.candidates && sl.candidates.length > 0) {
              return sl.candidates;
            }
            const g = sl.glyph;
            const cands: OfflineGlyphGuess[] = [{ glyph: g, role: 'x_height', score: 0.08 }];
            if (g === 't') {
              cands.push({ glyph: 'l', role: 'ascender', score: 0.145 });
              cands.push({ glyph: 'f', role: 'ascender', score: 0.14 });
            }
            else if (g === 'n') cands.push({ glyph: 'u', role: 'x_height', score: 0.155 });
            else if (g === 'u') cands.push({ glyph: 'n', role: 'x_height', score: 0.155 });
            else if (g === 'h') cands.push({ glyph: 'n', role: 'x_height', score: 0.165 });
            return cands;
          });
          const decoded = decodeWordFromCandidates(candLists, rawBest, extraWords);
          word.forEach((m, pos) => {
            const nextG = decoded[pos];
            if (nextG && hasGlyphTemplate(nextG)) {
              extSlots[m.slotIdx].glyph = nextG;
            }
          });
        }

        const letterSlots = slotMeta.filter((m) => m.isLetter);
        const lookalikeCaps = new Set(['C', 'O', 'M', 'S', 'V', 'W', 'X', 'Z', 'K', 'N', 'U', 'Y']);
        let clusterAllCaps = false;
        if (letterSlots.length >= 2) {
          const letterHeights = letterSlots.map((m) => m.h);
          const minLH = Math.min(...letterHeights);
          const maxLH = Math.max(...letterHeights);
          const uniformLetterHeights = maxLH <= Math.max(minLH * 1.38, minLH + 12);
          const upperCount = letterSlots.filter((m) => /^[A-Z]$/.test(extSlots[m.slotIdx].glyph)).length;
          const strictUpperSlots = letterSlots.filter((m) => {
            const g = extSlots[m.slotIdx].glyph;
            return /^[A-Z]$/.test(g) && !lookalikeCaps.has(g);
          });
          const hasOnlyUpper = upperCount === letterSlots.length;
          const isAllCaps =
            (hasOnlyUpper &&
              (letterSlots.every((m) => m.h >= xHeight * 1.32) || uniformLetterHeights)) ||
            (strictUpperSlots.length >= 2 &&
              strictUpperSlots.length / letterSlots.length >= 0.5 &&
              uniformLetterHeights);

          if (isAllCaps) {
            clusterAllCaps = true;
            for (const m of letterSlots) {
              const slot = extSlots[m.slotIdx];
              if (slot.fromHint) continue;
              const upper = slot.glyph.toUpperCase();
              if (
                /^[a-z]$/.test(slot.glyph) &&
                lookalikeCaps.has(upper) &&
                hasGlyphTemplate(upper) &&
                m.h >= maxLH * 0.72
              ) {
                slot.glyph = upper;
              }
            }
          } else {
            const anyLaterLower = letterSlots
              .slice(1)
              .some((m) => /[a-zàáèéìíòóùú]/.test(extSlots[m.slotIdx].glyph));

            for (let li = 0; li < letterSlots.length; li++) {
              const m = letterSlots[li];
              const slot = extSlots[m.slotIdx];
              if (slot.fromHint || !/^[A-Z]$/.test(slot.glyph)) continue;
              // Never downgrade a geometrically verified top-bar 'T' into lowercase 't'
              if (slot.glyph === 'T' && slot.fromMulti) continue;

              const relH = m.h / Math.max(xHeight, 12);
              if (slot.glyph === 'I' && li > 0) {
                const lCand = slot.candidates?.find((c) => c.glyph === 'l');
                const iCand = slot.candidates?.find((c) => c.glyph === 'i');
                if (lCand && (!iCand || relH >= 1.24 || lCand.score <= iCand.score + 0.02)) {
                  slot.glyph = 'l';
                } else if (iCand && relH < 1.32) {
                  slot.glyph = 'i';
                } else if (relH >= 1.24) {
                  slot.glyph = 'l';
                }
                continue;
              }

              const lower = slot.glyph.toLowerCase();
              if (!hasGlyphTemplate(lower)) continue;

              const lowerCand = slot.candidates?.find((c) => c.glyph === lower);
              const bestCand = slot.candidates?.[0];
              const lowerClose =
                Boolean(lowerCand && bestCand && lowerCand.score <= bestCand.score + 0.15);

              if (li > 0) {
                if ((lookalikeCaps.has(slot.glyph) && relH < 1.72) || (lowerClose && relH < 1.55)) {
                  slot.glyph = lower;
                }
              } else {
                if (anyLaterLower && relH < 1.42 && (lookalikeCaps.has(slot.glyph) || lowerClose)) {
                  slot.glyph = lower;
                }
              }
            }
          }
        }

        // Preserve drawn cap height for uniform all-caps clusters instead of inflating by 1.55x
        if (clusterAllCaps && letterSlots.length >= 2) {
          const medCapH = medianOf(letterSlots.map((m) => m.h));
          if (medCapH && medCapH >= 18) {
            xHeight = Math.max(medCapH / 1.55, 16);
          }
        }
      }

      if (collectRecognized && extSlots.length > 0) {
        const ordered = extSlots
          .map((sl) => {
            if (sl.splitSpec) return { minX: sl.splitSpec.minX, maxX: sl.splitSpec.maxX, glyph: sl.glyph };
            let minX = Infinity;
            let maxX = -Infinity;
            for (const idx of sl.indices) {
              const [bx0, , bx1] = slotStrokeBox(idx);
              if (bx0 < minX) minX = bx0;
              if (bx1 > maxX) maxX = bx1;
            }
            return { minX, maxX, glyph: sl.glyph };
          })
          .sort((a, b) => a.minX - b.minX);
        const spaceThresh = Math.max(xHeight * 0.85, 18);
        let prevMaxX: number | null = null;
        for (const item of ordered) {
          if (prevMaxX !== null && item.minX - prevMaxX > spaceThresh) {
            recognizedText += ' ';
          }
          recognizedText += item.glyph;
          prevMaxX = item.maxX;
        }
      }

      if (doSynth) {
      // Instantiate clean standardized calligraphic letters for matched slots
      const splitAccumulator = new Map<number, StrokePoint[][]>();
      for (const slot of extSlots) {
        if (slot.splitSpec) {
          const strokeIdx = slot.indices[0];
          const t0 = deskewedStrokes[strokeIdx].points[0]?.t_s ?? 0;
          const synth = instantiateGlyphStrokes(
            slot.glyph,
            slot.splitSpec.xCenter,
            baselineY,
            xHeight,
            1,
            t0,
          );
          if (!synth) continue;
          const acc = splitAccumulator.get(strokeIdx) ?? [];
          acc.push(synth.strokes[0]);
          splitAccumulator.set(strokeIdx, acc);
          continue;
        }

        let minX = Infinity;
        let maxX = -Infinity;
        let t0 = deskewedStrokes[slot.indices[0]].points[0]?.t_s ?? 0;
        for (const idx of slot.indices) {
          const [bx0, , bx1] = slotStrokeBox(idx);
          if (bx0 < minX) minX = bx0;
          if (bx1 > maxX) maxX = bx1;
          t0 = Math.min(t0, deskewedStrokes[idx].points[0]?.t_s ?? t0);
        }
        const slotCenterX = 0.5 * (minX + maxX);
        const synth = instantiateGlyphStrokes(
          slot.glyph,
          slotCenterX,
          baselineY,
          xHeight,
          slot.indices.length,
          t0,
        );
        if (!synth) continue;

        slot.indices.forEach((strokeIdx, partIdx) => {
          const targetStroke = deskewedStrokes[strokeIdx];
          const tplPts = synth.strokes[partIdx] ?? synth.strokes[0];
          const morphed = morphStrokeTowardTemplate(targetStroke.points, tplPts, prof, xHeight);
          if (morphed) {
            targetStroke.points = morphed;
          } else if (prof.glyphSynthGain >= 0.95) {
            targetStroke.points = tplPts.map((p) => ({ ...p }));
          } else {
            // In Medium mode, keep the user's authentic stroke topology aligned to xHeight/baseline + italic slant
            const aligned = alignUserStrokeToTemplateBounds(targetStroke.points, tplPts, prof);
            if (Math.abs(deltaShear) > 1e-4) {
              for (const p of aligned) p.x += (p.y - baselineY) * deltaShear;
            }
            targetStroke.points = aligned;
          }
          synthesizedIds.add(targetStroke.id);
        });
        if (slot.indices.length >= 2) {
          slotGroups.push([...slot.indices]);
        }
      }

      for (const [strokeIdx, parts] of splitAccumulator.entries()) {
        if (parts.length < 2) continue;
        parts.sort((a, b) => a[0].x - b[0].x);
        const merged: StrokePoint[] = [];
        for (let pIdx = 0; pIdx < parts.length; pIdx++) {
          const part = parts[pIdx];
          if (merged.length > 0 && part.length > 0) {
            const prevEnd = merged[merged.length - 1];
            const nextStart = part[0];
            const dt = Math.max(nextStart.t_s - prevEnd.t_s, 0.02);
            merged.push(
              {
                x: prevEnd.x + (nextStart.x - prevEnd.x) * 0.33,
                y: prevEnd.y + (nextStart.y - prevEnd.y) * 0.33,
                pressure: Math.max(0.18, prevEnd.pressure * 0.55),
                t_s: prevEnd.t_s + dt * 0.33,
              },
              {
                x: prevEnd.x + (nextStart.x - prevEnd.x) * 0.67,
                y: prevEnd.y + (nextStart.y - prevEnd.y) * 0.67,
                pressure: Math.max(0.18, nextStart.pressure * 0.55),
                t_s: prevEnd.t_s + dt * 0.67,
              },
            );
          }
          for (const pt of part) {
            merged.push({ ...pt });
          }
        }
        const targetStroke = deskewedStrokes[strokeIdx];
        targetStroke.points = merged;
        synthesizedIds.add(targetStroke.id);
      }
      }
    }
  }

  // Apply subtle Chancery italic slant and fallback normalization to strokes NOT replaced by glyph templates
  for (const s of deskewedStrokes) {
    if (synthesizedIds.has(s.id)) continue;
    const pts = s.points;
    if (pts.length >= 2 && Math.abs(deltaShear) > 1e-4) {
      for (const p of pts) {
        p.x += (p.y - cy) * deltaShear;
      }
    }
    if (pts.length < 2) continue;
    const [sMinX, sMinY, sMaxX, sMaxY] = boundingBox(pts);
    const w = sMaxX - sMinX;
    const h = sMaxY - sMinY;
    if (h < 4) continue;

    const strokeCx = 0.5 * (sMinX + sMaxX);
    const hint = hintMap.get(s.id);

    if (hint) {
      if (hint.role === 'diagram') continue;
      if (hint.role === 'accent_dot') {
        if (h > xHeight * 0.72) {
          const scale = Math.max((xHeight * 0.35) / h, 0.3) * prof.outlierGain + (1 - prof.outlierGain);
          const anchorY = 0.5 * (sMinY + sMaxY);
          for (const p of pts) {
            p.x = strokeCx + (p.x - strokeCx) * scale;
            p.y = anchorY + (p.y - anchorY) * scale;
          }
        }
        continue;
      }

      const defaultRatio =
        hint.role === 'x_height'
          ? 1.0
          : hint.role === 'operator'
            ? 0.55
            : 1.52;
      const targetH = xHeight * (hint.targetHeightRatio ?? defaultRatio);
      const targetBottomY =
        hint.role === 'descender' ? baselineY + xHeight * 0.45 : baselineY;
      const shiftGain = hint.oversizedOrMisplaced
        ? Math.max(prof.baselineGain, prof.outlierGain)
        : prof.baselineGain;
      const shiftY = (targetBottomY - sMaxY) * shiftGain;
      const anchorY = sMaxY + shiftY;
      const sizeGain = hint.oversizedOrMisplaced ? prof.outlierGain : prof.heightGain;
      const desiredRatio = Math.min(Math.max(targetH / Math.max(h, 4), 0.18), 1.65);
      const scale = 1 + (desiredRatio - 1) * sizeGain;
      const scaleX =
        Boolean(hint.oversizedOrMisplaced) || Math.abs(desiredRatio - 1) > 0.22
          ? scale
          : 1 + (scale - 1) * 0.45;
      for (const p of pts) {
        p.x = strokeCx + (p.x - strokeCx) * scaleX;
        p.y = anchorY + (p.y + shiftY - anchorY) * scale;
      }
      continue;
    }

    const isLikelyDot = h < 10 && w < 14 && sMaxY < baselineY - 0.55 * xHeight;
    if (isLikelyDot || prof.baselineGain <= 0) continue;

    const aspectWOverH = w / Math.max(h, 1);
    // Keep slightly tilted horizontal crossbars (T, A, E, F, H, -) at their drawn height instead of snapping down to the baseline.
    if (aspectWOverH >= 2.2 && h < xHeight * 0.45) continue;
    const isExtremeTallStem = h > xHeight * 1.95 && aspectWOverH < 0.32;
    const isOversizedGlyph =
      (h > xHeight * 1.72 && aspectWOverH >= 0.34) || h > xHeight * 1.95;
    const isUndersizedGlyph = h >= 10 && h < xHeight * 0.62 && aspectWOverH < 2.2;

    const nearWordBand =
      sMaxY >= baselineY - 1.15 * xHeight && sMaxY <= baselineY + 0.85 * xHeight;
    const shiftGain = isOversizedGlyph
      ? Math.max(prof.baselineGain, prof.outlierGain)
      : prof.baselineGain * 0.78;
    const shiftY = nearWordBand ? (baselineY - sMaxY) * shiftGain : 0;
    const anchorY = sMaxY + shiftY;

    let scaleX = 1;
    let scaleY = 1;
    if (isOversizedGlyph) {
      const targetH = isExtremeTallStem ? xHeight * 1.52 : xHeight * 1.04;
      const desiredRatio = Math.min(Math.max(targetH / h, 0.18), 1.0);
      const uniform = 1 + (desiredRatio - 1) * prof.outlierGain;
      scaleX = uniform;
      scaleY = uniform;
    } else if (isUndersizedGlyph) {
      const desiredRatio = Math.min(Math.max(xHeight / h, 1.0), 1.65);
      const uniform = 1 + (desiredRatio - 1) * prof.outlierGain * 0.85;
      scaleX = uniform;
      scaleY = uniform;
    } else if (h >= 0.62 * xHeight && h <= 1.28 * xHeight) {
      const targetH = h * (1 - prof.heightGain * 0.55) + xHeight * (prof.heightGain * 0.55);
      scaleY = Math.min(Math.max(targetH / h, 0.76), 1.38);
      scaleX = 1 + (scaleY - 1) * 0.35;
    }

    for (const p of pts) {
      p.x = strokeCx + (p.x - strokeCx) * scaleX;
      p.y = anchorY + (p.y + shiftY - anchorY) * scaleY;
    }
  }

  // Regularize word letter kerning cleanly in place
  regularizeHorizontalWordSpacing(
    deskewedStrokes,
    xHeight,
    rawXHeight,
    prof.spacingGain,
    hintMap,
    origSpansX,
    slotGroups,
  );

  // Final Catmull-Rom / Copperplate nib rendering (without flattening curves into random lines!)
  const updates = deskewedStrokes.map((s) => {
    const pts = s.points;
    if (pts.length < 2) {
      return { id: s.id, points: [...pts] };
    }

    if (synthesizedIds.has(s.id)) {
      const compact = pts.length > 16 ? rdpSimplify(pts, 0.32) : pts;
      const smoothGlyph = reconstructCalligraphicBezier(
        compact,
        prof.subdiv,
        prof.nibContrast,
        prof.taperTips,
      );
      return { id: s.id, points: smoothGlyph };
    }

    const hint = hintMap.get(s.id);
    const idealBar = tryIdealizeStraightOperator(
      pts,
      hint?.role === 'operator' ? prof.baselineGain : prof.baselineGain * 0.78,
      hint?.role === 'operator',
    );
    if (idealBar) {
      return {
        id: s.id,
        points: reconstructCalligraphicBezier(
          idealBar,
          prof.subdiv,
          prof.nibContrast,
          prof.taperTips,
        ),
      };
    }

    const idealOval = tryIdealizeOval(pts, prof.idealizeOvalGain);
    if (idealOval) {
      const smooth = reconstructCalligraphicBezier(
        idealOval,
        prof.subdiv,
        prof.nibContrast,
        prof.taperTips,
      );
      return { id: s.id, points: smooth };
    }

    const faired = fairPolyline(pts, prof.fairingPasses);
    const simplified = rdpSimplify(faired, prof.rdpEps);
    const smooth = reconstructCalligraphicBezier(
      simplified,
      prof.subdiv,
      prof.nibContrast,
      prof.taperTips,
    );
    return { id: s.id, points: smooth };
  });

  return { updates, recognized: recognizedText };
}

/**
 * Non-destructive Phase 1 geometric smoothing pass used while Gemini Vision reads
 * the handwritten cluster when Context AI is active (avoids flashing wrong offline guesses).
 */
export function smoothClusterWithoutReplacement(
  strokes: readonly ClusterInputStroke[],
  referenceXHeight?: number,
): Array<{ id: number; points: StrokePoint[] }> {
  return beautifyCluster(strokes, 'weak', undefined, referenceXHeight);
}

interface SynthesizedClusterOutput {
  updates: Array<{ id: number; points: StrokePoint[]; hint?: StrokeSemanticHint }>;
  spawnedStrokes: Array<{
    templateStrokeId: number;
    points: StrokePoint[];
    hint?: StrokeSemanticHint;
  }>;
}

/**
 * Holistic Word-First Calligraphic Synthesis from Gemini Context AI:
 * Synthesizes entire recognized words (e.g., "ciao", "casa", "perché", "tutto") in
 * crisp standardized Chancery Italic calligraphy aligned to the trimmed word baseline &
 * x-height — even when the user wrote in 1–2 continuous cursive strokes.
 */
export function synthesizeClusterWordsFromAi(
  strokes: readonly ClusterInputStroke[],
  strength: BeautifyStrength,
  aiResult: AiContextResult,
  referenceXHeight?: number,
): SynthesizedClusterOutput {
  if (strokes.length === 0) {
    return { updates: [], spawnedStrokes: [] };
  }

  const prof = STRENGTH_PROFILES[strength];
  const hints: StrokeSemanticHint[] = aiResult.stroke_corrections.map((c) => {
    const cleanGlyph = normalizeGlyphChar(c.glyph ?? '') ?? (c.glyph ?? '').trim();
    return {
      id: c.id,
      glyph: cleanGlyph.length === 1 ? cleanGlyph : undefined,
      role: c.role,
      oversizedOrMisplaced: c.oversized_or_misplaced,
      targetHeightRatio: c.target_height_ratio,
    };
  });
  const hintMap = new Map<number, StrokeSemanticHint>(hints.map((h) => [h.id, h]));

  // Weak and Medium faithfully polish the user's authentic strokes without replacing
  // letterforms or re-pairing crossbars onto neighboring letters. Full synthetic
  // replacement is reserved for Strong mode.
  if (strength === 'weak') {
    const polished = beautifyCluster(strokes, strength, hints, referenceXHeight);
    return {
      updates: polished.map((r) => ({ id: r.id, points: r.points, hint: hintMap.get(r.id) })),
      spawnedStrokes: [],
    };
  }

  const deskewed = deskewClusterStrokes(strokes, prof);
  if (!deskewed) {
    return {
      updates: strokes.map((s) => ({ id: s.id, points: [...s.points], hint: hintMap.get(s.id) })),
      spawnedStrokes: [],
    };
  }
  const { cy, strokes: deskewedStrokes } = deskewed;
  const strokeById = new Map(deskewedStrokes.map((s) => [s.id, s]));

  // Resolve word spans from aiResult.words (or fallback to recognized_text)
  interface ResolvedWordSpan {
    text: string;
    strokeIds: number[];
    isDiagram: boolean;
  }

  const assignedIds = new Set<number>();
  const resolvedWords: ResolvedWordSpan[] = [];
  const rawWords = Array.isArray(aiResult.words) ? aiResult.words : [];

  for (const w of rawWords) {
    const cleanText = (w.text ?? '').trim();
    const validIds = (w.stroke_ids ?? []).filter(
      (id) => strokeById.has(id) && !assignedIds.has(id),
    );
    if (validIds.length === 0) continue;
    for (const id of validIds) assignedIds.add(id);
    resolvedWords.push({
      text: cleanText,
      strokeIds: validIds,
      isDiagram: Boolean(w.is_diagram) || cleanText.length === 0,
    });
  }

  const unassignedIds = deskewedStrokes
    .map((s) => s.id)
    .filter((id) => !assignedIds.has(id));

  if (resolvedWords.length === 0 && aiResult.context_type !== 'diagram') {
    const cleanWhole = (aiResult.recognized_text ?? '').trim();
    if (cleanWhole.length > 0) {
      const nonDiagIds = unassignedIds.filter((id) => hintMap.get(id)?.role !== 'diagram');
      const diagIds = unassignedIds.filter((id) => hintMap.get(id)?.role === 'diagram');
      if (diagIds.length > 0) {
        resolvedWords.push({ text: '', strokeIds: diagIds, isDiagram: true });
      }
      if (nonDiagIds.length > 0) {
        const tokens = cleanWhole.split(/\s+/).filter(Boolean);
        if (tokens.length <= 1 || nonDiagIds.length < tokens.length) {
          resolvedWords.push({ text: cleanWhole, strokeIds: nonDiagIds, isDiagram: false });
        } else {
          const sortedIds = [...nonDiagIds].sort((a, b) => {
            const ax0 = boundingBox(strokeById.get(a)!.points)[0];
            const bx0 = boundingBox(strokeById.get(b)!.points)[0];
            return ax0 - bx0;
          });
          const totalChars = tokens.reduce((acc, t) => acc + t.length, 0);
          let cursorIdx = 0;
          for (let ti = 0; ti < tokens.length; ti++) {
            const share =
              ti === tokens.length - 1
                ? sortedIds.length - cursorIdx
                : Math.max(
                    1,
                    Math.round((tokens[ti].length / Math.max(totalChars, 1)) * sortedIds.length),
                  );
            const sliceIds = sortedIds.slice(cursorIdx, Math.min(cursorIdx + share, sortedIds.length));
            cursorIdx += sliceIds.length;
            if (sliceIds.length > 0) {
              resolvedWords.push({ text: tokens[ti], strokeIds: sliceIds, isDiagram: false });
            }
          }
        }
      }
    }
  } else if (unassignedIds.length > 0) {
    for (const id of unassignedIds) {
      resolvedWords.push({ text: '', strokeIds: [id], isDiagram: true });
    }
  }

  const hasRenderableTextWord = resolvedWords.some(
    (w) =>
      !w.isDiagram &&
      Array.from(w.text).some((ch) => /\s/.test(ch) || getGlyphDefinition(ch) !== null),
  );
  if (!hasRenderableTextWord || aiResult.context_type === 'diagram') {
    const fallback = beautifyCluster(strokes, strength, hints, referenceXHeight);
    return {
      updates: fallback.map((r) => ({ id: r.id, points: r.points, hint: hintMap.get(r.id) })),
      spawnedStrokes: [],
    };
  }

  const metrics = estimateWordMetrics(
    deskewedStrokes,
    hintMap,
    cy,
    referenceXHeight,
    prof.outlierGain,
  );
  let clusterXHeight = metrics.xHeight;
  const clusterBaselineY = metrics.baselineY;

  // Guard 1-stroke cursive word height without shrinking compact words below the page xHeight
  if (deskewedStrokes.length === 1) {
    const textAll = resolvedWords.map((w) => w.text).join('');
    if (textAll.length >= 2) {
      const [, y0, , y1] = boundingBox(deskewedStrokes[0].points);
      const rawH = Math.max(y1 - y0, 14);
      const hasAsc = /[bdfhkltA-Z0-9?!]/.test(textAll);
      const hasDesc = /[gpqy∫]/.test(textAll);
      const estFactor = hasAsc && hasDesc ? 1.85 : hasAsc || hasDesc ? 1.42 : 1.0;
      const hasRef =
        typeof referenceXHeight === 'number' &&
        Number.isFinite(referenceXHeight) &&
        referenceXHeight >= 14;
      const rawSpansZones = !hasRef || rawH >= referenceXHeight * (estFactor * 0.82);
      let estXHeight = Math.max(rawSpansZones ? rawH / estFactor : rawH, 16);
      if (hasRef) {
        if (estXHeight > referenceXHeight * 1.62) {
          const pull = Math.min(Math.max(prof.outlierGain, 0.35), 1.0);
          estXHeight = Math.max(estXHeight * (1 - pull) + referenceXHeight * pull, 16);
        } else {
          // Anchor compact 1-stroke words reliably to referenceXHeight so they never shrink unexpectedly
          const refWeight = estXHeight < referenceXHeight * 0.58 ? 0.78 : 0.55;
          estXHeight = Math.max(
            estXHeight * (1 - refWeight) + referenceXHeight * refWeight,
            rawH >= referenceXHeight * 0.88 ? referenceXHeight * 0.90 : referenceXHeight * 0.76,
          );
        }
      }
      clusterXHeight = estXHeight;
    }
  }

  interface SynthesizedWordLayout {
    span: ResolvedWordSpan;
    wordBaselineY: number;
    wordXHeight: number;
    centerX: number;
    minX: number;
    maxX: number;
    parts: Array<{ points: StrokePoint[]; ch: string; role: StrokeSemanticHint['role'] }>;
  }

  const synthesizedWords: SynthesizedWordLayout[] = [];
  const diagramStrokeIds = new Set<number>();

  for (const span of resolvedWords) {
    if (span.isDiagram || span.text.trim().length === 0) {
      for (const id of span.strokeIds) diagramStrokeIds.add(id);
      continue;
    }

    const spanStrokes = span.strokeIds
      .map((id) => strokeById.get(id))
      .filter((s): s is { id: number; points: StrokePoint[] } => Boolean(s));
    if (spanStrokes.length === 0) continue;

    let wMinX = Infinity;
    let wMaxX = -Infinity;
    let wMinY = Infinity;
    let wMaxY = -Infinity;
    for (const s of spanStrokes) {
      const [bx0, by0, bx1, by1] = boundingBox(s.points);
      if (bx0 < wMinX) wMinX = bx0;
      if (bx1 > wMaxX) wMaxX = bx1;
      if (by0 < wMinY) wMinY = by0;
      if (by1 > wMaxY) wMaxY = by1;
    }
    const wordCenterX = 0.5 * (wMinX + wMaxX);

    const trimmedSpanText = span.text.trim();
    const isAllCapsSpan =
      trimmedSpanText.length >= 2 &&
      /[A-Z]/.test(trimmedSpanText) &&
      !/[a-zàèéìòù]/.test(trimmedSpanText);
    const localMetrics = estimateWordMetrics(
      spanStrokes,
      hintMap,
      0.5 * (wMinY + wMaxY),
      referenceXHeight,
      prof.outlierGain,
    );
    let wordXHeight =
      spanStrokes.length === 1 && trimmedSpanText.length >= 2
        ? clusterXHeight
        : localMetrics.xHeight > clusterXHeight * 1.42
          ? localMetrics.xHeight * (1 - prof.outlierGain) + clusterXHeight * prof.outlierGain
          : localMetrics.xHeight < clusterXHeight * 0.65
            ? clusterXHeight
            : localMetrics.xHeight * 0.45 + clusterXHeight * 0.55;
    if (isAllCapsSpan && spanStrokes.length >= 2) {
      const spanHeights = spanStrokes
        .map((s) => {
          const [, sy0, , sy1] = boundingBox(s.points);
          return sy1 - sy0;
        })
        .filter((h) => h >= 12);
      if (spanHeights.length > 0) {
        const maxSH = Math.max(...spanHeights);
        const capHeights = spanHeights.filter((h) => h >= maxSH * 0.55);
        const medCapH = medianOf(capHeights.length > 0 ? capHeights : spanHeights);
        if (medCapH && medCapH >= 18) {
          const drawnCapX = Math.max(medCapH / 1.55, 16);
          const hasPageRef =
            typeof referenceXHeight === 'number' &&
            Number.isFinite(referenceXHeight) &&
            referenceXHeight >= 14;
          if (hasPageRef && drawnCapX > referenceXHeight * 1.75) {
            wordXHeight = Math.max(
              drawnCapX * (1 - prof.outlierGain * 0.65) + referenceXHeight * (prof.outlierGain * 0.65),
              16,
            );
          } else if (hasPageRef && drawnCapX < referenceXHeight * 0.52) {
            wordXHeight = Math.max(drawnCapX * 0.5 + referenceXHeight * 0.5, 16);
          } else {
            wordXHeight = drawnCapX;
          }
        }
      }
    }
    wordXHeight = Math.max(wordXHeight, 16);

    const localMidY = 0.5 * (wMinY + wMaxY);
    const clusterMidY = clusterBaselineY - 0.5 * clusterXHeight;
    const sameHorizontalLine = Math.abs(localMidY - clusterMidY) <= clusterXHeight * 1.15;
    const rawWordBase =
      spanStrokes.length === 1 && /[gpqy]/.test(span.text)
        ? wMaxY - wordXHeight * 0.38
        : localMetrics.baselineY;
    const wordBaselineY = sameHorizontalLine
      ? rawWordBase * (1 - prof.baselineGain) + clusterBaselineY * prof.baselineGain
      : rawWordBase;

    let wordText = span.text.trim();
    // Mixed-case plausibility guard against VLM glitches like "POMee", "soIe", "cAsa", "CoMe", "aI"
    if (/^\p{L}{2,}$/u.test(wordText) && /\p{Lu}/u.test(wordText) && /\p{Ll}/u.test(wordText)) {
      const upperIndices: number[] = [];
      for (let ci = 0; ci < wordText.length; ci++) {
        if (/[A-Z]/.test(wordText[ci])) upperIndices.push(ci);
      }
      const hasInternalUpper = upperIndices.some((ci) => ci > 0);
      const heights = spanStrokes.map((s) => {
        const [, sy0, , sy1] = boundingBox(s.points);
        return sy1 - sy0;
      });
      const minSpanH = Math.min(...heights);
      const maxSpanH = Math.max(...heights);
      const largelyUniform = minSpanH >= wordXHeight * 0.55 && maxSpanH <= Math.max(minSpanH * 1.38, wordXHeight * 1.32);
      if (hasInternalUpper && largelyUniform) {
        const firstIsClearlyCap =
          upperIndices[0] === 0 &&
          heights.length >= 2 &&
          heights[0] >= wordXHeight * 1.32 &&
          heights[0] >= heights[1] * 1.24;
        const lower = wordText.toLowerCase().replace(/(.)\1{2,}/g, '$1');
        wordText = firstIsClearlyCap ? lower[0].toUpperCase() + lower.slice(1) : lower;
      }
    }

    const chars = Array.from(wordText);
    const tBase = spanStrokes[0].points[0]?.t_s ?? 0;
    const parts: Array<{ points: StrokePoint[]; ch: string; role: StrokeSemanticHint['role'] }> = [];
    let cursorX = 0;

    for (const rawCh of chars) {
      if (/\s/.test(rawCh)) {
        cursorX += wordXHeight * 0.56;
        continue;
      }
      const normCh = normalizeGlyphChar(rawCh);
      const def = normCh ? getGlyphDefinition(normCh) : null;
      if (!normCh || !def) {
        cursorX += wordXHeight * 0.44;
        continue;
      }

      const preferredParts = def.multiStrokes && def.multiStrokes.length >= 2 ? def.multiStrokes.length : 1;
      const inst = instantiateGlyphStrokes(
        normCh,
        cursorX + def.advance * wordXHeight * 0.5,
        wordBaselineY,
        wordXHeight,
        preferredParts,
        tBase + parts.length * 0.06,
      );
      if (!inst || inst.strokes.length === 0) {
        cursorX += wordXHeight * 0.44;
        continue;
      }

      let gMinX = Infinity;
      let gMaxX = -Infinity;
      for (const st of inst.strokes) {
        for (const p of st) {
          if (p.x < gMinX) gMinX = p.x;
          if (p.x > gMaxX) gMaxX = p.x;
        }
      }
      const shiftToCursor = Number.isFinite(gMinX) ? cursorX - gMinX : 0;
      const glyphW = Number.isFinite(gMinX) ? Math.max(gMaxX - gMinX, wordXHeight * 0.14) : wordXHeight * 0.4;

      for (const rawPart of inst.strokes) {
        const positioned = rawPart.map((p) => ({
          ...p,
          x: p.x + shiftToCursor,
        }));
        const smooth = reconstructCalligraphicBezier(
          positioned,
          prof.subdiv,
          prof.nibContrast,
          prof.taperTips,
        );
        parts.push({ points: smooth, ch: normCh, role: def.role });
      }

      const isNarrow = normCh === "'" || normCh === '.' || normCh === '!' || normCh === 'i' || normCh === 'l' || normCh === 'j' || normCh === 'r' || normCh === 't';
      const isRound = normCh === 'a' || normCh === 'c' || normCh === 'd' || normCh === 'e' || normCh === 'g' || normCh === 'o' || normCh === 'q';
      const kern = isNarrow
        ? wordXHeight * 0.08
        : isRound
          ? wordXHeight * 0.10
          : wordXHeight * 0.12;
      cursorX += glyphW + kern;
    }

    if (parts.length === 0) {
      for (const id of span.strokeIds) diagramStrokeIds.add(id);
      continue;
    }

    let pMinX = Infinity;
    let pMaxX = -Infinity;
    for (const part of parts) {
      for (const p of part.points) {
        if (p.x < pMinX) pMinX = p.x;
        if (p.x > pMaxX) pMaxX = p.x;
      }
    }
    const wordRenderCenter = 0.5 * (pMinX + pMaxX);
    const centerShift = wordCenterX - wordRenderCenter;
    for (const part of parts) {
      for (const p of part.points) p.x += centerShift;
    }

    synthesizedWords.push({
      span,
      wordBaselineY,
      wordXHeight,
      centerX: wordCenterX,
      minX: pMinX + centerShift,
      maxX: pMaxX + centerShift,
      parts,
    });
  }

  // Inter-word horizontal collision guard for words on the same horizontal line
  synthesizedWords.sort((a, b) => a.centerX - b.centerX);
  for (let i = 1; i < synthesizedWords.length; i++) {
    const prev = synthesizedWords[i - 1];
    const curr = synthesizedWords[i];
    if (Math.abs(prev.wordBaselineY - curr.wordBaselineY) > clusterXHeight * 0.85) continue;
    const minWordSpace = Math.max(clusterXHeight * 0.5, 12);
    const deficit = prev.maxX + minWordSpace - curr.minX;
    if (deficit > 0) {
      for (const part of curr.parts) {
        for (const p of part.points) p.x += deficit;
      }
      curr.minX += deficit;
      curr.maxX += deficit;
      curr.centerX += deficit;
    }
  }

  const updatesById = new Map<
    number,
    { id: number; points: StrokePoint[]; hint?: StrokeSemanticHint }
  >();
  const spawnedStrokes: Array<{
    templateStrokeId: number;
    points: StrokePoint[];
    hint?: StrokeSemanticHint;
  }> = [];

  for (const w of synthesizedWords) {
    const strokeIds = [...w.span.strokeIds];
    const parts = w.parts;
    const sameStrokeCount = parts.length === strokeIds.length;

    // Shape-matched & X-normalized assignment when counts match so adjacent letters
    // (e.g. R vs A vs T in "TRATTO") and crossbars/dots never cross-swap across the word.
    const pairedStrokeIds: number[] = new Array<number>(Math.min(strokeIds.length, parts.length));
    const usedStrokeIdx = new Set<number>();
    const strokeFeatures = strokeIds.map((id) => {
      const st = strokeById.get(id);
      if (!st || st.points.length === 0) {
        return { cx: 0, cy: 0, w: 0, h: 0, minY: 0, maxY: 0, minX: 0, maxX: 0, closed: false };
      }
      const [bx0, by0, bx1, by1] = boundingBox(st.points);
      const diag = Math.max(Math.hypot(bx1 - bx0, by1 - by0), 1);
      const endDist = Math.hypot(
        st.points[st.points.length - 1].x - st.points[0].x,
        st.points[st.points.length - 1].y - st.points[0].y,
      );
      return {
        cx: 0.5 * (bx0 + bx1),
        cy: 0.5 * (by0 + by1),
        w: bx1 - bx0,
        h: by1 - by0,
        minY: by0,
        maxY: by1,
        minX: bx0,
        maxX: bx1,
        closed: endDist / diag <= 0.30,
      };
    });

    if (sameStrokeCount && strokeIds.length >= 2) {
      const partFeatures = parts.map((part) => {
        const [bx0, by0, bx1, by1] = boundingBox(part.points);
        const diag = Math.max(Math.hypot(bx1 - bx0, by1 - by0), 1);
        const endDist =
          part.points.length >= 2
            ? Math.hypot(
                part.points[part.points.length - 1].x - part.points[0].x,
                part.points[part.points.length - 1].y - part.points[0].y,
              )
            : diag;
        return {
          cx: 0.5 * (bx0 + bx1),
          cy: 0.5 * (by0 + by1),
          w: bx1 - bx0,
          h: by1 - by0,
          minY: by0,
          maxY: by1,
          minX: bx0,
          maxX: bx1,
          closed: endDist / diag <= 0.30,
        };
      });

      const sSpanMinX = Math.min(...strokeFeatures.map((f) => f.minX));
      const sSpanMaxX = Math.max(...strokeFeatures.map((f) => f.maxX));
      const sSpanW = Math.max(sSpanMaxX - sSpanMinX, 1);
      const pSpanMinX = Math.min(...partFeatures.map((f) => f.minX));
      const pSpanMaxX = Math.max(...partFeatures.map((f) => f.maxX));
      const pSpanW = Math.max(pSpanMaxX - pSpanMinX, 1);

      const pairs: Array<{ si: number; pi: number; cost: number }> = [];
      for (let si = 0; si < strokeIds.length; si++) {
        const sf = strokeFeatures[si];
        const sNormX = (sf.cx - sSpanMinX) / sSpanW;
        const sAspect = Math.min(Math.max(sf.w / Math.max(sf.h, 4), 0.1), 8);
        for (let pi = 0; pi < parts.length; pi++) {
          const pf = partFeatures[pi];
          const pNormX = (pf.cx - pSpanMinX) / pSpanW;
          const pAspect = Math.min(Math.max(pf.w / Math.max(pf.h, 4), 0.1), 8);
          const normHorizCost = Math.abs(sNormX - pNormX) * Math.max(parts.length * 0.75, 2.2);
          const vertCost = Math.abs(sf.cy - pf.cy) / Math.max(w.wordXHeight, 12);
          const aspectPenalty = Math.abs(Math.log(sAspect / pAspect)) * 0.85;
          const sIsFlat = sf.h < Math.max(w.wordXHeight * 0.42, 12) && sf.w >= sf.h * 1.25;
          const pIsFlat = pf.h < Math.max(w.wordXHeight * 0.42, 12) && pf.w >= pf.h * 1.25;
          const sIsDot = sf.h < w.wordXHeight * 0.36 && sf.w < w.wordXHeight * 0.42;
          const pIsDot = pf.h < w.wordXHeight * 0.36 && pf.w < w.wordXHeight * 0.42;
          const sIsTallThin = sf.h >= w.wordXHeight * 0.85 && sf.w <= sf.h * 0.40;
          const pIsTallThin = pf.h >= w.wordXHeight * 0.85 && pf.w <= pf.h * 0.40;
          const shapePenalty =
            (sIsFlat !== pIsFlat ? 3.2 : 0) +
            (sIsDot !== pIsDot ? 3.4 : 0) +
            (sIsTallThin !== pIsTallThin ? 2.2 : 0) +
            (sf.closed !== pf.closed ? 1.4 : 0);
          pairs.push({
            si,
            pi,
            cost: normHorizCost + vertCost * 0.85 + aspectPenalty + shapePenalty,
          });
        }
      }
      pairs.sort((a, b) => a.cost - b.cost);
      const assignedParts = new Set<number>();
      for (const pair of pairs) {
        if (usedStrokeIdx.has(pair.si) || assignedParts.has(pair.pi)) continue;
        usedStrokeIdx.add(pair.si);
        assignedParts.add(pair.pi);
        pairedStrokeIds[pair.pi] = strokeIds[pair.si];
      }
    }

    const sortedStrokeIds = [...strokeIds].sort((a, b) => {
      const sa = strokeById.get(a);
      const sb = strokeById.get(b);
      if (!sa || !sb) return a - b;
      const ax0 = boundingBox(sa.points)[0];
      const bx0 = boundingBox(sb.points)[0];
      return ax0 !== bx0 ? ax0 - bx0 : a - b;
    });

    const orderedStrokeIds =
      sameStrokeCount && strokeIds.length >= 2 && pairedStrokeIds.every((id) => id !== undefined)
        ? pairedStrokeIds
        : sortedStrokeIds;

    // Pre-compute Medium-mode morphs atomically: never mix shifted raw mouse strokes
    // with clean vector templates inside the same word (eliminates Franken-words like ⌇∏∏─TTO).
    let mediumResolvedParts: StrokePoint[][] | null = null;
    if (sameStrokeCount && prof.glyphSynthGain < 0.95) {
      const candidateMorphed: StrokePoint[][] = [];
      let allMatchedCleanly = true;
      for (let i = 0; i < parts.length; i++) {
        const sid = orderedStrokeIds[i];
        const part = parts[i];
        const rawSt = strokeById.get(sid);
        if (!rawSt) {
          allMatchedCleanly = false;
          break;
        }
        const morphed = morphStrokeTowardTemplate(rawSt.points, part.points, prof, w.wordXHeight);
        if (!morphed) {
          allMatchedCleanly = false;
          break;
        }
        candidateMorphed.push(
          reconstructCalligraphicBezier(
            fairPolyline(morphed, 1),
            prof.subdiv,
            prof.nibContrast,
            prof.taperTips,
          ),
        );
      }
      if (allMatchedCleanly) {
        mediumResolvedParts = candidateMorphed;
      }
    }

    for (let i = 0; i < orderedStrokeIds.length; i++) {
      const sid = orderedStrokeIds[i];
      if (i < parts.length) {
        const part = parts[i];
        const outPts = mediumResolvedParts ? mediumResolvedParts[i] : part.points;
        const safeRole = part.role;
        const targetHeightRatio =
          safeRole === 'x_height'
            ? 1.0
            : safeRole === 'operator'
              ? 0.55
              : safeRole === 'accent_dot'
                ? 0.25
                : 1.52;
        updatesById.set(sid, {
          id: sid,
          points: outPts,
          hint: {
            id: sid,
            glyph: part.ch,
            role: safeRole,
            oversizedOrMisplaced: hintMap.get(sid)?.oversizedOrMisplaced,
            targetHeightRatio,
          },
        });
      } else {
        // Excess raw handwriting strokes for this word become cleanly hidden while preserving Undo rawPoints
        updatesById.set(sid, {
          id: sid,
          points: [],
          hint: hintMap.get(sid),
        });
      }
    }

    if (parts.length > sortedStrokeIds.length) {
      const templateStrokeId = sortedStrokeIds[sortedStrokeIds.length - 1];
      for (let i = sortedStrokeIds.length; i < parts.length; i++) {
        const part = parts[i];
        const spawnedTargetHeightRatio =
          part.role === 'x_height'
            ? 1.0
            : part.role === 'operator'
              ? 0.55
              : part.role === 'accent_dot'
                ? 0.25
                : 1.52;
        spawnedStrokes.push({
          templateStrokeId,
          points: part.points,
          hint: {
            id: templateStrokeId,
            glyph: part.ch,
            role: part.role,
            oversizedOrMisplaced: false,
            targetHeightRatio: spawnedTargetHeightRatio,
          },
        });
      }
    }
  }

  // Smooth non-text / diagram strokes cleanly without replacing them
  for (const id of diagramStrokeIds) {
    if (updatesById.has(id)) continue;
    const st = strokeById.get(id);
    if (!st) continue;
    const pts = st.points;
    if (pts.length < 2) {
      updatesById.set(id, { id, points: [...pts], hint: hintMap.get(id) });
      continue;
    }
    const faired = fairPolyline(pts, prof.fairingPasses);
    const simplified = rdpSimplify(faired, prof.rdpEps);
    const smooth = reconstructCalligraphicBezier(
      simplified,
      prof.subdiv,
      prof.nibContrast * 0.65,
      prof.taperTips * 0.6,
    );
    updatesById.set(id, { id, points: smooth, hint: hintMap.get(id) });
  }

  const updates = strokes.map(
    (s) => updatesById.get(s.id) ?? { id: s.id, points: [...s.points], hint: hintMap.get(s.id) },
  );
  return { updates, spawnedStrokes };
}
