import { boundingBox } from './calligraphy';
import type { StrokePoint } from './types';

export interface DigitalInkStrokePayload {
  xs: number[];
  ys: number[];
  ts: number[];
}

export interface GoogleInkRequestPayload {
  width: number;
  height: number;
  language: string;
  strokes: DigitalInkStrokePayload[];
}

const MAX_POINTS_PER_STROKE = 180;
const MAX_STROKES = 64;

function downsampleStrokePoints(points: readonly StrokePoint[], maxPoints: number): StrokePoint[] {
  if (points.length <= maxPoints) return [...points];
  const out: StrokePoint[] = [points[0]];
  const step = (points.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i++) {
    out.push(points[Math.round(i * step)]);
  }
  out.push(points[points.length - 1]);
  return out;
}

/**
 * Normalizes raw canvas strokes into compact, strictly non-decreasing (x, y, t)
 * arrays suitable for Google Input Tools online digital-ink recognition.
 */
export function buildGoogleInkPayload(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  language = 'it',
): GoogleInkRequestPayload | null {
  const usable = strokes
    .filter((s) => s.points.length >= 1)
    .slice(0, MAX_STROKES);
  if (usable.length === 0) return null;

  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of usable) {
    const [bx0, by0, bx1, by1] = boundingBox(s.points);
    if (!Number.isFinite(bx0) || !Number.isFinite(by0)) continue;
    minX = Math.min(minX, bx0);
    minY = Math.min(minY, by0);
    maxX = Math.max(maxX, bx1);
    maxY = Math.max(maxY, by1);
  }
  if (!Number.isFinite(minX)) return null;

  const spanX = Math.max(maxX - minX, 16);
  const spanY = Math.max(maxY - minY, 16);
  const pad = 16;
  const maxBoxW = 960;
  const maxBoxH = 240;
  const scale = Math.min((maxBoxW - pad * 2) / spanX, (maxBoxH - pad * 2) / spanY, 2.2);
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;

  const width = Math.max(64, Math.min(1200, Math.round(spanX * safeScale + pad * 2)));
  const height = Math.max(64, Math.min(480, Math.round(spanY * safeScale + pad * 2)));

  let baseTs: number | null = null;
  let prevMs = 0;
  const outStrokes: DigitalInkStrokePayload[] = [];

  for (const s of usable) {
    const sampled = downsampleStrokePoints(s.points, MAX_POINTS_PER_STROKE);
    const xs: number[] = [];
    const ys: number[] = [];
    const ts: number[] = [];

    for (let i = 0; i < sampled.length; i++) {
      const p = sampled[i];
      if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
      if (baseTs === null && Number.isFinite(p.t_s)) {
        baseTs = p.t_s;
      }
      const rawMs =
        baseTs !== null && Number.isFinite(p.t_s)
          ? Math.round((p.t_s - baseTs) * 1000)
          : prevMs + 20;
      const clampedMs = Math.max(prevMs, rawMs);
      prevMs = clampedMs;

      xs.push(Math.round((p.x - minX) * safeScale + pad));
      ys.push(Math.round((p.y - minY) * safeScale + pad));
      ts.push(clampedMs);
    }

    if (xs.length >= 1) {
      // Ensure a tiny gap between distinct strokes if caller timestamps overlapped
      prevMs += 15;
      outStrokes.push({ xs, ys, ts });
    }
  }

  if (outStrokes.length === 0) return null;
  return { width, height, language, strokes: outStrokes };
}

/**
 * Returns true if the cluster is clearly a single divider line, underline, or
 * punctuation mark rather than a handwritten word or formula.
 */
export function isLikelyNonTextStroke(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
): boolean {
  if (strokes.length !== 1 || strokes[0].points.length < 2) return false;
  const [x0, y0, x1, y1] = boundingBox(strokes[0].points);
  const w = Math.max(x1 - x0, 1);
  const h = Math.max(y1 - y0, 1);
  // Very wide flat horizontal divider line (e.g. underline / separator)
  if (w > 110 && w / h > 5.5) return true;
  return false;
}

/**
 * Detects simple algebraic expressions and equations so Smart Notes render
 * them in crisp italic serif math typography.
 */
export function detectMathExpression(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/[=∫∑√π≈≠≤≥±]/.test(t)) return true;
  if (/\d\s*[+\-*/^]\s*\d/.test(t)) return true;
  if (/[a-zA-Z]\([a-zA-Z0-9]+\)/.test(t)) return true;
  return false;
}

export function sanitizePlainText(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export function hasErraticMixedCase(token: string): boolean {
  const letters = token.replace(/[^A-Za-zÀ-Üà-ü]/g, '');
  if (letters.length < 3) return false;
  if (/[a-zà-ü][A-ZÀ-Ü]/.test(letters)) return true;
  if (/^[A-ZÀ-Ü].*[a-zà-ü].*[A-ZÀ-Ü]/.test(letters)) return true;
  if (/^[A-ZÀ-Ü]{2,}[a-zà-ü]/.test(letters)) return true;
  return false;
}

const LINE_ARTIFACT_RE = /^[_\-—–/\\|.·,]+$/;

/**
 * Selects the cleanest candidate returned by the online digital-ink engine,
 * skipping erratic mid-word mixed-case variants when a clean match exists and
 * rejecting pure line artifacts on wide divider strokes.
 */
export function pickBestInkCandidate(
  candidates: readonly string[],
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
): { text: string; isDiagram: boolean; isMath: boolean } | null {
  if (isLikelyNonTextStroke(strokes)) {
    return { text: '', isDiagram: true, isMath: false };
  }

  const cleaned = candidates
    .map((c) => sanitizePlainText(c))
    .filter((c) => c.length > 0);

  if (cleaned.length === 0) return null;

  // Reject pure horizontal/vertical line guesses
  const nonArtifact = cleaned.filter((c) => !LINE_ARTIFACT_RE.test(c));
  if (nonArtifact.length === 0) {
    return { text: '', isDiagram: true, isMath: false };
  }

  // Prefer the first candidate without erratic mid-word casing
  const best =
    nonArtifact.find((cand) => !cand.split(' ').some(hasErraticMixedCase)) ?? nonArtifact[0];

  return {
    text: best,
    isDiagram: false,
    isMath: detectMathExpression(best),
  };
}
