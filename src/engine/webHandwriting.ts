import { hasErraticMixedCase, rankInkCandidates, sanitizePlainText } from './digitalInk';
import type { StrokePoint } from './types';

interface NativeHandwritingPoint {
  x: number;
  y: number;
  t?: number;
}

interface NativeHandwritingStroke {
  addPoint(point: NativeHandwritingPoint): void;
}

interface NativeHandwritingDrawing {
  addStroke(stroke: NativeHandwritingStroke): void;
  getPrediction(): Promise<Array<{ text: string }>>;
  clear(): void;
}

interface NativeHandwritingRecognizer {
  startDrawing(hints?: {
    recognitionType?: 'text' | 'email' | 'number' | 'per-character';
    inputType?: 'mouse' | 'stylus' | 'touch';
    alternatives?: number;
  }): NativeHandwritingDrawing;
  finish(): void;
}

interface NativeNavigatorHandwriting {
  queryHandwritingRecognizerSupport?(constraint: {
    languages?: string[];
  }): Promise<{ textAlternatives?: boolean } | null>;
  createHandwritingRecognizer?(constraint: {
    languages?: string[];
  }): Promise<NativeHandwritingRecognizer>;
}

declare global {
  interface Window {
    HandwritingStroke?: new () => NativeHandwritingStroke;
  }
}

const cachedRecognizerPromises = new Map<'it' | 'en', Promise<NativeHandwritingRecognizer | null>>();

async function getNativeRecognizer(
  language: 'it' | 'en' = 'it',
): Promise<NativeHandwritingRecognizer | null> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & NativeNavigatorHandwriting;
  if (
    typeof nav.createHandwritingRecognizer !== 'function' ||
    typeof window.HandwritingStroke !== 'function'
  ) {
    return null;
  }
  let cached = cachedRecognizerPromises.get(language);
  if (!cached) {
    const attempt = (async () => {
      try {
        const candidates =
          language === 'en'
            ? [['en', 'it'], ['en'], ['it']]
            : [['it', 'en'], ['it'], ['en']];
        for (const languages of candidates) {
          if (typeof nav.queryHandwritingRecognizerSupport === 'function') {
            const support = await nav.queryHandwritingRecognizerSupport({ languages });
            if (!support) continue;
          }
          const rec = await nav.createHandwritingRecognizer!({ languages });
          if (rec) return rec;
        }
        return null;
      } catch {
        return null;
      }
    })();
    cached = attempt.then((rec) => {
      if (!rec && cachedRecognizerPromises.get(language) === cached) {
        cachedRecognizerPromises.delete(language);
      }
      return rec;
    });
    cachedRecognizerPromises.set(language, cached);
  }
  return cached;
}

/**
 * Filters out obviously corrupted or erratic mixed-case browser handwriting
 * hints (e.g. "TizoTA", "tRotA", "POMee").
 */
const WEB_HINT_PUNCT_ONLY_RE = /^[_\-—–/\\|.·,;:'"`~^*#<>()[\]{}]+$/;

export function sanitizeWebHint(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = sanitizePlainText(raw).slice(0, 120);
  if (!cleaned) return null;
  // Reject pure divider lines / punctuation noise
  if (WEB_HINT_PUNCT_ONLY_RE.test(cleaned)) return null;
  // Reject isolated/stray subscript/superscript digits while keeping valid ones like x², m³, H₂O
  if (/(?<![\p{L}\d₀-₉⁰-⁹])[₀-₉⁰-⁹]+(?![\p{L}\d₀-₉⁰-⁹])/u.test(cleaned)) return null;
  if (cleaned.split(' ').some(hasErraticMixedCase)) return null;
  return cleaned;
}

export interface WebHandwritingResult {
  text: string;
  alternatives: string[];
  isMath: boolean;
}

/**
 * Runs the browser's built-in temporal online handwriting recognizer (Chromium
 * `navigator.createHandwritingRecognizer`) when available, ranking all returned
 * alternatives against an optional lexicon matcher.
 */
export async function recognizeWithWebHandwritingCandidates(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  inputType: 'mouse' | 'stylus' | 'touch' = 'stylus',
  timeoutMs = 1200,
  isKnownWord?: (word: string) => boolean,
  language: 'it' | 'en' = 'it',
): Promise<WebHandwritingResult | null> {
  if (strokes.length === 0) return null;
  const initTimeoutMs = Math.max(timeoutMs, 1500);
  let initTimer: ReturnType<typeof setTimeout> | undefined;
  const recognizer = await Promise.race([
    getNativeRecognizer(language),
    new Promise<null>((resolve) => {
      initTimer = setTimeout(() => resolve(null), initTimeoutMs);
    }),
  ]);
  if (initTimer !== undefined) clearTimeout(initTimer);
  const StrokeCtor = typeof window !== 'undefined' ? window.HandwritingStroke : undefined;
  if (!recognizer || !StrokeCtor) return null;

  let drawing: NativeHandwritingDrawing | null = null;
  let predictionSettled = false;
  try {
    drawing = recognizer.startDrawing({
      recognitionType: 'text',
      inputType,
      alternatives: 3,
    });
    let baseTs = Infinity;
    for (const s of strokes) {
      for (const p of s.points) {
        if (Number.isFinite(p.t_s) && p.t_s < baseTs) {
          baseTs = p.t_s;
        }
      }
    }
    if (!Number.isFinite(baseTs)) baseTs = 0;

    let addedStrokes = 0;
    for (const s of strokes) {
      if (s.points.length < 1) continue;
      const hwStroke = new StrokeCtor();
      let addedPoints = 0;
      for (const p of s.points) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        hwStroke.addPoint({
          x: p.x,
          y: p.y,
          t: Number.isFinite(p.t_s) ? Math.max(0, Math.round((p.t_s - baseTs) * 1000)) : 0,
        });
        addedPoints++;
      }
      if (addedPoints > 0) {
        drawing.addStroke(hwStroke);
        addedStrokes++;
      }
    }
    if (addedStrokes === 0) {
      predictionSettled = true;
      return null;
    }

    let predTimer: ReturnType<typeof setTimeout> | undefined;
    const predPromise = drawing.getPrediction().finally(() => {
      predictionSettled = true;
    });
    const preds = await Promise.race([
      predPromise,
      new Promise<null>((resolve) => {
        predTimer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    if (predTimer !== undefined) clearTimeout(predTimer);
    if (preds === null) {
      // Timed out while prediction is still pending: clear only once it settles
      predPromise
        .catch(() => undefined)
        .finally(() => {
          try {
            drawing?.clear();
          } catch {
            // Ignore cleanup errors from experimental browser API
          }
        });
      return null;
    }
    const rawCandidates = preds
      .map((p) => sanitizeWebHint(p?.text))
      .filter((c): c is string => Boolean(c));
    if (rawCandidates.length === 0) return null;
    const ranked = rankInkCandidates(rawCandidates, strokes, isKnownWord);
    if (!ranked || ranked.isDiagram || !ranked.text) return null;
    return {
      text: ranked.text,
      alternatives: ranked.alternatives,
      isMath: ranked.isMath,
    };
  } catch {
    predictionSettled = true;
    return null;
  } finally {
    if (predictionSettled) {
      try {
        drawing?.clear();
      } catch {
        // Ignore cleanup errors from experimental browser API
      }
    }
  }
}

/**
 * Runs the browser's built-in temporal online handwriting recognizer (Chromium
 * `navigator.createHandwritingRecognizer`) when available on the user's device.
 * Gracefully returns null on unsupported browsers with zero errors.
 */
export async function recognizeWithWebHandwriting(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  inputType: 'mouse' | 'stylus' | 'touch' = 'stylus',
  timeoutMs = 1200,
  language: 'it' | 'en' = 'it',
): Promise<string | null> {
  const res = await recognizeWithWebHandwritingCandidates(
    strokes,
    inputType,
    timeoutMs,
    undefined,
    language,
  );
  return res?.text ?? null;
}
