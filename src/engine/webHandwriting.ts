import { hasErraticMixedCase, sanitizePlainText } from './digitalInk';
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

let cachedRecognizerPromise: Promise<NativeHandwritingRecognizer | null> | null = null;

async function getNativeRecognizer(): Promise<NativeHandwritingRecognizer | null> {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  const nav = navigator as Navigator & NativeNavigatorHandwriting;
  if (
    typeof nav.createHandwritingRecognizer !== 'function' ||
    typeof window.HandwritingStroke !== 'function'
  ) {
    return null;
  }
  if (!cachedRecognizerPromise) {
    cachedRecognizerPromise = (async () => {
      try {
        const candidates = [['it', 'en'], ['it'], ['en']];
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
  }
  return cachedRecognizerPromise;
}

/**
 * Filters out obviously corrupted or erratic mixed-case browser handwriting
 * hints (e.g. "TizoTA", "tRotA", "POMee").
 */
export function sanitizeWebHint(raw: string | null | undefined): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = sanitizePlainText(raw).slice(0, 120);
  if (!cleaned) return null;
  // Reject stray subscript/superscript digits often emitted on noisy strokes
  if (/[₀-₉⁰-⁹]/.test(cleaned)) return null;
  if (cleaned.split(' ').some(hasErraticMixedCase)) return null;
  return cleaned;
}

/**
 * Runs the browser's built-in temporal online handwriting recognizer (Chromium
 * `navigator.createHandwritingRecognizer`) when available on the user's device.
 * Gracefully returns null on unsupported browsers with zero errors.
 */
export async function recognizeWithWebHandwriting(
  strokes: ReadonlyArray<{ points: readonly StrokePoint[] }>,
  inputType: 'mouse' | 'stylus' | 'touch' = 'stylus',
  timeoutMs = 400,
): Promise<string | null> {
  if (strokes.length === 0) return null;
  let initTimer: ReturnType<typeof setTimeout> | undefined;
  const recognizer = await Promise.race([
    getNativeRecognizer(),
    new Promise<null>((resolve) => {
      initTimer = setTimeout(() => resolve(null), timeoutMs);
    }),
  ]);
  if (initTimer !== undefined) clearTimeout(initTimer);
  const StrokeCtor = typeof window !== 'undefined' ? window.HandwritingStroke : undefined;
  if (!recognizer || !StrokeCtor) return null;

  let drawing: NativeHandwritingDrawing | null = null;
  try {
    drawing = recognizer.startDrawing({
      recognitionType: 'text',
      inputType,
      alternatives: 3,
    });
    const baseTs = strokes[0].points[0]?.t_s ?? 0;
    for (const s of strokes) {
      if (s.points.length < 1) continue;
      const hwStroke = new StrokeCtor();
      for (const p of s.points) {
        if (!Number.isFinite(p.x) || !Number.isFinite(p.y)) continue;
        hwStroke.addPoint({
          x: p.x,
          y: p.y,
          t: Math.max(0, Math.round((p.t_s - baseTs) * 1000)),
        });
      }
      drawing.addStroke(hwStroke);
    }
    let predTimer: ReturnType<typeof setTimeout> | undefined;
    const preds = await Promise.race([
      drawing.getPrediction(),
      new Promise<null>((resolve) => {
        predTimer = setTimeout(() => resolve(null), timeoutMs);
      }),
    ]);
    if (predTimer !== undefined) clearTimeout(predTimer);
    const top = preds?.[0]?.text?.trim();
    return sanitizeWebHint(top);
  } catch {
    return null;
  } finally {
    try {
      drawing?.clear();
    } catch {
      // Ignore cleanup errors from experimental browser API
    }
  }
}
