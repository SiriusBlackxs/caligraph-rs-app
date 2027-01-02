import { boundingBox } from './geometry';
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
  pre_context?: string;
  strokes: DigitalInkStrokePayload[];
}

export interface InkCandidateResult {
  text: string;
  isDiagram: boolean;
  isMath: boolean;
}

export interface RankedInkCandidateResult extends InkCandidateResult {
  alternatives: string[];
}

const MAX_POINTS_PER_STROKE = 180;
const MAX_STROKES = 64;

function perpendicularDistanceSq(p: StrokePoint, a: StrokePoint, b: StrokePoint): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 1e-6) {
    const px = p.x - a.x;
    const py = p.y - a.y;
    return px * px + py * py;
  }
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / lenSq));
  const projX = a.x + t * dx;
  const projY = a.y + t * dy;
  const ex = p.x - projX;
  const ey = p.y - projY;
  return ex * ex + ey * ey;
}

/**
 * Corner-preserving Ramer-Douglas-Peucker simplification so sharp corners,
 * crossbars, and tiny hooks remain intact on fast or messy handwriting.
 */
export function rdpSimplifyPoints(
  points: readonly StrokePoint[],
  epsilon: number,
  maxPoints: number,
): StrokePoint[] {
  if (points.length <= 2) return [...points];
  const keep = new Uint8Array(points.length);
  keep[0] = 1;
  keep[points.length - 1] = 1;
  const epsSq = Math.max(0.01, epsilon * epsilon);
  const stack: Array<[number, number]> = [[0, points.length - 1]];

  while (stack.length > 0) {
    const [start, end] = stack.pop()!;
    if (end - start <= 1) continue;
    let maxDistSq = -1;
    let maxIdx = -1;
    const a = points[start];
    const b = points[end];
    for (let i = start + 1; i < end; i++) {
      const dSq = perpendicularDistanceSq(points[i], a, b);
      if (dSq > maxDistSq) {
        maxDistSq = dSq;
        maxIdx = i;
      }
    }
    if (maxDistSq > epsSq && maxIdx >= 0) {
      keep[maxIdx] = 1;
      stack.push([start, maxIdx], [maxIdx, end]);
    }
  }

  const simplified: StrokePoint[] = [];
  for (let i = 0; i < points.length; i++) {
    if (keep[i]) simplified.push(points[i]);
  }
  if (simplified.length <= maxPoints) return simplified;
  // Fall back to uniform cap only when an extraordinarily long stroke exceeds maxPoints
  const out: StrokePoint[] = [simplified[0]];
  const step = (simplified.length - 1) / (maxPoints - 1);
  for (let i = 1; i < maxPoints - 1; i++) {
    out.push(simplified[Math.round(i * step)]);
  }
  out.push(simplified[simplified.length - 1]);
  return out;
}

function downsampleStrokePoints(points: readonly StrokePoint[], maxPoints: number): StrokePoint[] {
  if (points.length <= maxPoints) return [...points];
  return rdpSimplifyPoints(points, 1.35, maxPoints);
}

/**
 * Normalizes raw canvas strokes into compact, strictly non-decreasing (x, y, t)
 * arrays suitable for Google Input Tools online digital-ink recognition.
 */
export function buildGoogleInkPayload(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  language = 'it',
  preContext?: string,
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
  const pad = 20;
  const maxBoxW = 1000;
  const maxBoxH = 400;
  const scale = Math.min((maxBoxW - pad * 2) / spanX, (maxBoxH - pad * 2) / spanY, 2.8);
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
  const cleanPreContext =
    typeof preContext === 'string'
      ? trimContextToWords(sanitizePlainText(preContext), 140)
      : '';
  return {
    width,
    height,
    language,
    ...(cleanPreContext ? { pre_context: `${cleanPreContext} ` } : {}),
    strokes: outStrokes,
  };
}

interface ContextNote {
  clusterId: number;
  text: string;
  x: number;
  y: number;
  fontSize: number;
  isMath?: boolean;
}

function trimContextToWords(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  const sliced = clean.slice(-maxChars);
  const firstSpace = sliced.indexOf(' ');
  return firstSpace >= 0 && firstSpace < sliced.length - 1
    ? sliced.slice(firstSpace + 1).trim()
    : sliced.trim();
}

function isReliableContextNote(note: ContextNote, allowMath: boolean): boolean {
  const t = sanitizePlainText(note.text);
  if (!t || t.length > 64) return false;
  const isMath = Boolean(note.isMath || detectMathExpression(t));
  if (isMath && !allowMath) return false;
  if (isMath) return true;
  const tokens = t.split(' ').filter(Boolean);
  if (tokens.some(hasErraticMixedCase)) return false;
  if (SUB_SUP_GLITCH_RE.test(t)) return false;
  if (tokens.some(hasSuspiciousNonItalianDiacritic)) return false;
  if (tokens.some((tok) => OCR_NOISE_IN_WORD_RE.test(tok))) return false;
  return true;
}

/**
 * Collects nearby reliable context on the same horizontal baseline (up to 5
 * preceding notes) plus the nearest previous line just above when starting a
 * new line, skipping garbled words (and skipping stray math on prose lines).
 */
export function findPreviousLineContext(
  notes: ReadonlyArray<ContextNote>,
  clusterId: number,
  bounds: readonly [number, number, number, number],
): string {
  const [minX, minY, , maxY] = bounds;
  const clusterCenterY = (minY + maxY) * 0.5;
  const clusterHeight = Math.max(maxY - minY, 24);
  const sameLineTol = Math.max(clusterHeight * 0.85, 36);
  const prevLineMaxGap = Math.max(clusterHeight * 3.8, 160);
  const isMathNeighborhood = detectNearbyMathContext(notes, clusterId, bounds);

  const usable = notes.filter(
    (n) => n.clusterId !== clusterId && isReliableContextNote(n, isMathNeighborhood),
  );

  const sameLine = usable
    .filter((n) => {
      const noteCenterY = n.y;
      if (Math.abs(noteCenterY - clusterCenterY) > sameLineTol) return false;
      return n.x < minX && minX - n.x < 1100;
    })
    .sort((a, b) => a.x - b.x)
    .slice(-5);

  let prevLine: ContextNote[] = [];
  if (sameLine.length < 3) {
    const aboveCandidates = usable
      .filter((n) => {
        const noteCenterY = n.y;
        const dy = clusterCenterY - noteCenterY;
        if (dy <= sameLineTol || dy > prevLineMaxGap) return false;
        const dx = minX - n.x;
        return dx >= -600 && dx <= 900;
      })
      .sort((a, b) => b.y - a.y);

    if (aboveCandidates.length > 0) {
      const anchorY = aboveCandidates[0].y;
      prevLine = aboveCandidates
        .filter((n) => Math.abs(n.y - anchorY) <= sameLineTol)
        .sort((a, b) => a.x - b.x)
        .slice(-4);
    }
  }

  const combined = [...prevLine, ...sameLine].slice(-6);
  if (combined.length === 0) return '';
  return trimContextToWords(
    combined.map((n) => sanitizePlainText(n.text)).join(' '),
    140,
  );
}

/**
 * Returns true when neighboring notes on the same line (to the left) or the
 * immediately preceding line above are mathematical expressions, helping
 * disambiguate strokes like 8x vs Bx or = vs E.
 */
export function detectNearbyMathContext(
  notes: ReadonlyArray<ContextNote>,
  clusterId: number,
  bounds: readonly [number, number, number, number],
): boolean {
  const [minX, minY, maxX, maxY] = bounds;
  const clusterCenterY = (minY + maxY) * 0.5;
  const clusterHeight = Math.max(maxY - minY, 24);
  const sameLineTol = Math.max(clusterHeight * 0.85, 36);
  const prevLineMaxGap = Math.max(clusterHeight * 4.0, 165);

  let mathCount = 0;
  let proseCount = 0;

  for (const n of notes) {
    if (n.clusterId === clusterId) continue;
    const t = sanitizePlainText(n.text);
    if (!t || t.length > 64) continue;
    const noteCenterY = n.y;
    const dy = clusterCenterY - noteCenterY;
    const isSameLine = Math.abs(dy) <= sameLineTol && n.x < minX && minX - n.x < 1100;
    const isPrevLine =
      dy > sameLineTol && dy <= prevLineMaxGap && n.x >= minX - 900 && n.x <= maxX + 600;
    if (!isSameLine && !isPrevLine) continue;

    if (n.isMath || detectMathExpression(t)) {
      mathCount++;
    } else {
      proseCount++;
    }
  }

  return mathCount > 0 && mathCount >= proseCount;
}

/**
 * Returns true if the cluster is clearly a single divider line, underline, or
 * punctuation mark rather than a handwritten word or formula.
 */
export function isLikelyNonTextStroke(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
): boolean {
  if (strokes.length !== 1 || strokes[0].points.length < 2) return false;
  const pts = strokes[0].points;
  const [x0, y0, x1, y1] = boundingBox(pts);
  const w = Math.max(x1 - x0, 1);
  const h = Math.max(y1 - y0, 1);
  // Very wide flat horizontal divider line (e.g. underline / separator) —
  // require near-straightness so single-stroke cursive words/equations are kept.
  if (w > 110 && w / h > 5.5) {
    const first = pts[0];
    const last = pts[pts.length - 1];
    const chord = Math.hypot(last.x - first.x, last.y - first.y);
    let pathLen = 0;
    let maxPerpSq = 0;
    for (let i = 1; i < pts.length; i++) {
      pathLen += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y);
      const dSq = perpendicularDistanceSq(pts[i], first, last);
      if (dSq > maxPerpSq) maxPerpSq = dSq;
    }
    const maxPerp = Math.sqrt(maxPerpSq);
    if (chord > 0 && pathLen / chord <= 1.18 && maxPerp <= Math.max(8, h * 0.45)) {
      return true;
    }
  }
  return false;
}

/**
 * Detects simple algebraic expressions and equations so Smart Notes render
 * them in crisp italic serif math typography.
 */
const DATE_SLASH_RE = /^\d{1,4}\/\d{1,2}(?:\/\d{1,4})?$/;
const UNIT_OR_ABBR_SLASH_RE =
  /^(?:(?:e|c|n|s|a|p|w)\/(?:o|a|n|r|c)|(?:k?m|cm|mm|kg|g|mg|l|ml|bit|b|kb|mb|gb|km)\/(?:s|h|min|d|l|dl|m2|m²)|(?:si|sì)\/no|no\/(?:si|sì)|on\/off|yes\/no|and\/or|ui\/ux|io\/tu|lui\/lei|uomo\/donna)$/i;
const COMMON_PROSE_UNIT_RE = /^[+-]?\d+(?:[msglhdkvwt]|[DGKVW]|Hz|cm|mm|km|kg|mg|ml|dB|px|pt|em|rem|ms|ns|GB|MB|KB|TB)$/;
const MATH_IDENT_SLASH_RE = /^(?:sin|cos|tan|cot|sec|csc|log|ln|exp|sqrt|abs|lim|max|min|dx|dy|dt|dz|df|du|dv)$/i;
const NUMERIC_RANGE_RE = /^\d{1,4}\s*-\s*\d{1,4}$/;
const MATH_FUNC_PAREN_RE =
  /^(?:(?:sin|cos|tan|cot|sec|csc|log|ln|exp|sqrt|abs|lim|max|min)\([^()]+\)|[a-zA-Z]\([a-zA-Z0-9,\s+-]+\))$/;

const COMMON_PROSE_CODE_RE = /^(?:[A-Z]{2,}-\d{1,4}|[A-Z]-\d{1,2}|a\(\d+\))$/i;

export function detectMathExpression(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (/[=∫∑√π≈≠≤≥±]/.test(t)) return true;
  if (
    DATE_SLASH_RE.test(t) ||
    UNIT_OR_ABBR_SLASH_RE.test(t) ||
    NUMERIC_RANGE_RE.test(t) ||
    COMMON_PROSE_UNIT_RE.test(t) ||
    COMMON_PROSE_CODE_RE.test(t)
  ) {
    return false;
  }
  if (/[a-zA-Z0-9]\s*[+*^×÷]\s*[a-zA-Z0-9]/.test(t)) return true;
  if (/(?:\d|[a-zA-Z])\s*\/\s*(?:\d|[a-zA-Z])/.test(t)) {
    const slashWordMatch = t.match(/^([\p{L}]{2,})\/([\p{L}]{2,})$/u);
    if (
      slashWordMatch &&
      !MATH_IDENT_SLASH_RE.test(slashWordMatch[1]) &&
      !MATH_IDENT_SLASH_RE.test(slashWordMatch[2])
    ) {
      return false;
    }
    if (
      !/\b(?:e\/o|c\/o|n\/a|s\/n|km\/h|m\/s|mg\/dl|gb\/s|mb\/s|si\/no|sì\/no|on\/off|yes\/no|and\/or|ui\/ux|uomo\/donna|io\/tu|lui\/lei)\b/i.test(t) &&
      !/\b\d{1,4}\/\d{1,2}(?:\/\d{1,4})?\b/.test(t)
    ) {
      return true;
    }
  }
  if (/(?:\d|\b[a-zA-Z]\b)\s+-\s+(?:\d|\b[a-zA-Z]\b)/.test(t)) return true;
  if (/(?:[a-zA-Z]-\d|\d-[a-zA-Z])/.test(t) && !/^[A-Z]{2,}-\d+$/i.test(t)) return true;
  if (/^[+-]?\d+[a-zA-Z](?:\^\d+)?$/.test(t)) return true;
  if (MATH_FUNC_PAREN_RE.test(t)) return true;
  return false;
}

/**
 * Keeps algebraic variables consistent in lowercase (e.g. "2x+5X" -> "2x+5x",
 * "5X" -> "5x") without altering uppercase physics/geometry constants like "A=B"
 * or distinct case variables across an equation like "cos(x) = X".
 */
export function normalizeMathExpression(raw: string): string {
  let s = raw.replace(/\s+/g, ' ').trim();
  if (!s) return s;
  const keepUpperVars = new Set<string>();
  if (s.includes('=')) {
    const sides = s.split('=');
    for (const lower of ['x', 'y', 'z']) {
      const upper = lower.toUpperCase();
      const lowerRe = new RegExp(`(?<![a-zA-Z])${lower}(?![a-zA-Z])`);
      const upperRe = new RegExp(`(?<![a-zA-Z])${upper}(?![a-zA-Z])`);
      const hasLowerSide = sides.some((part) => lowerRe.test(part));
      const hasUpperSide = sides.some((part) => upperRe.test(part));
      const sameSideBoth = sides.some((part) => lowerRe.test(part) && upperRe.test(part));
      if (hasLowerSide && hasUpperSide && !sameSideBoth) {
        keepUpperVars.add(upper);
      }
    }
  }
  s = s.replace(/(\d)([XYZ])(?![a-zA-Z])/g, (m, d: string, v: string) =>
    keepUpperVars.has(v) ? m : d + v.toLowerCase(),
  );
  if (/[xyz]/.test(s)) {
    s = s.replace(/(?<![a-zA-Z])[XYZ](?![a-zA-Z])/g, (v) =>
      keepUpperVars.has(v) ? v : v.toLowerCase(),
    );
  }
  return s;
}

export function sanitizePlainText(raw: string): string {
  return raw
    .normalize('NFC')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const KNOWN_MIXED_CASE_RE = /^(?:LaTeX|TeX|iOS|macOS|iPadOS|tvOS|watchOS|eBPF|YouTube|LinkedIn|GitHub|WordPress|OpenAI|PostgreSQL|MySQL|GraphQL|JavaScript|TypeScript|FastAPI|PyTorch|TensorFlow|WiFi|HTML5|WebGPU|OAuth|SQLite|PhD|kHz|MHz|GHz|THz|dBm|dBA|dBV|mAh|kWh|MWh|mWs|NaCl|pH|mRNA|tRNA|cDNA|eV|keV|MeV|GeV|kPa|hPa|MPa|GPa|mL|dL|cL|kB|MB|GB|TB|KiB|MiB|GiB|mHz|mbar|mmHg|kOhm|MOhm)$/;
const LEADING_SINGLE_PREFIX_CAMEL_RE = /^(?:i|e)[A-Z][a-zA-Z]{2,}$/;
const MC_MAC_NAME_RE = /^(?:Mc|Mac)[A-Z][a-z]{2,}$/;
const CLEAN_CAMEL_CASE_RE = /^\p{Lu}\p{Ll}+\p{Lu}\p{Ll}+$/u;

export function hasErraticMixedCase(token: string): boolean {
  const letters = token.replace(/[^\p{L}]/gu, '');
  if (letters.length < 3) return false;
  if (KNOWN_MIXED_CASE_RE.test(letters)) return false;
  if (LEADING_SINGLE_PREFIX_CAMEL_RE.test(letters)) return false;
  if (MC_MAC_NAME_RE.test(letters)) return false;
  if (CLEAN_CAMEL_CASE_RE.test(letters)) return false;
  if (/\p{Ll}\p{Lu}/u.test(letters)) return true;
  if (/^\p{Lu}.*\p{Ll}.*\p{Lu}/u.test(letters)) return true;
  if (/^\p{Lu}{2,}\p{Ll}/u.test(letters)) return true;
  return false;
}

const LINE_ARTIFACT_RE = /^[_\-—–/\\|.·,]+$/;
const NON_ITALIAN_DIACRITIC_RE = /[âêîôûãõÿčšžřěůłňťď]/i;
const SUB_SUP_GLITCH_RE = /[₀-₉⁰-⁹]/;
const OCR_NOISE_IN_WORD_RE = /\p{L}[|01]\p{L}/u;

export function hasSuspiciousNonItalianDiacritic(token: string): boolean {
  return NON_ITALIAN_DIACRITIC_RE.test(token);
}

/**
 * Ranks all candidates returned by the free online digital-ink engine using
 * case consistency, stray non-Italian diacritic checks, OCR-noise penalties,
 * and an optional local IT/EN lexicon boost — returning the winner plus up to
 * 4 clean 1-click alternatives.
 */
export function rankInkCandidates(
  candidates: readonly string[],
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  isKnownWord?: (word: string) => boolean,
  preferMathContext = false,
): RankedInkCandidateResult | null {
  if (isLikelyNonTextStroke(strokes)) {
    return { text: '', isDiagram: true, isMath: false, alternatives: [] };
  }

  const seen = new Set<string>();
  const cleaned: string[] = [];
  for (const c of candidates) {
    const t = sanitizePlainText(c);
    if (!t || seen.has(t)) continue;
    seen.add(t);
    cleaned.push(t);
  }

  if (cleaned.length === 0) return null;

  const nonArtifact = cleaned.filter((c) => !LINE_ARTIFACT_RE.test(c));
  if (nonArtifact.length === 0) {
    return { text: '', isDiagram: true, isMath: false, alternatives: [] };
  }

  const scored = nonArtifact.map((cand, idx) => {
    const isMath = detectMathExpression(cand);
    const normalizedCand = isMath ? normalizeMathExpression(cand) : cand;
    const tokens = normalizedCand.split(' ').filter(Boolean);
    let score = idx * 1.15;

    if (!isMath && tokens.some(hasErraticMixedCase)) score += 12;
    if (!isMath && SUB_SUP_GLITCH_RE.test(normalizedCand)) score += 9;
    if (!isMath && tokens.some(hasSuspiciousNonItalianDiacritic)) score += 3.5;
    if (!isMath && tokens.some((tok) => OCR_NOISE_IN_WORD_RE.test(tok))) score += 4.5;
    if (preferMathContext && isMath) score -= 2.0;

    if (isKnownWord && !isMath && tokens.length > 0) {
      const alphaTokens = tokens
        .map((t) => t.replace(/^[^\p{L}'’]+|[^\p{L}'’]+$/gu, ''))
        .filter((t) => /^[\p{L}'’]+$/u.test(t));
      if (alphaTokens.length > 0) {
        const knownCount = alphaTokens.filter((t) => isKnownWord(t)).length;
        if (knownCount === alphaTokens.length) {
          score -= 2.6;
        } else if (knownCount > 0) {
          score -= 1.0 * (knownCount / alphaTokens.length);
        }
      }
    }

    return { cand: normalizedCand, isMath, score };
  });

  scored.sort((a, b) => a.score - b.score);
  const winner = scored[0];
  const alternatives = scored
    .slice(1)
    .filter((s) => s.score < 10)
    .map((s) => s.cand)
    .slice(0, 4);

  return {
    text: winner.cand,
    isDiagram: false,
    isMath: winner.isMath,
    alternatives,
  };
}

/**
 * Selects the cleanest candidate returned by the online digital-ink engine,
 * skipping erratic mid-word mixed-case variants when a clean match exists and
 * rejecting pure line artifacts on wide divider strokes.
 */
export function pickBestInkCandidate(
  candidates: readonly string[],
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  isKnownWord?: (word: string) => boolean,
): InkCandidateResult | null {
  const ranked = rankInkCandidates(candidates, strokes, isKnownWord);
  if (!ranked) return null;
  return {
    text: ranked.text,
    isDiagram: ranked.isDiagram,
    isMath: ranked.isMath,
  };
}
