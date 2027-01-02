import type { PressureCurveMode, StrokePoint } from './types';

/**
 * Remaps normalized stylus pressure [0..1] according to the user's tactile curve:
 * - soft: fuller lines with light touch (gamma < 1)
 * - normal: linear response
 * - firm: fine lines until pressing harder (gamma > 1)
 */
export function applyPressureCurve(pressure: number, curve: PressureCurveMode): number {
  const clamped = Math.min(Math.max(pressure, 0.08), 1.0);
  if (curve === 'soft') {
    return Math.min(Math.max(Math.pow(clamped, 0.62), 0.14), 1.0);
  }
  if (curve === 'firm') {
    return Math.min(Math.max(Math.pow(clamped, 1.58), 0.08), 1.0);
  }
  return clamped;
}

const FLAT_PRESSURE_FALLBACK_SAMPLES = 6;

export class VelocityPressureEstimator {
  private smoothedPressure = 0.65;
  private lastNativePressure: number | null = null;
  private flatNativeCount = 0;
  private sawPressureVariation = false;

  constructor(
    public vRef = 680,
    public minPressure = 0.24,
    public maxPressure = 0.92,
  ) {}

  reset(): void {
    this.smoothedPressure = 0.65;
    this.lastNativePressure = null;
    this.flatNativeCount = 0;
    this.sawPressureVariation = false;
  }

  /**
   * Resolves native stylus pressure when available (non-flat), otherwise
   * synthesizes pressure from pen speed: slower strokes thicker, faster thinner.
   */
  resolvePressure(
    nativePressure: number | null | undefined,
    pointerType: string,
    prev: StrokePoint | undefined,
    x: number,
    y: number,
    tS: number,
  ): { pressure: number; synthetic: boolean } {
    if (
      pointerType === 'pen' &&
      typeof nativePressure === 'number' &&
      Number.isFinite(nativePressure) &&
      nativePressure > 0.001 &&
      nativePressure <= 1.0
    ) {
      const clamped = Math.min(Math.max(nativePressure, 0.08), 1.0);
      if (this.lastNativePressure === null) {
        this.lastNativePressure = clamped;
        this.flatNativeCount = 1;
      } else if (Math.abs(clamped - this.lastNativePressure) > 1e-3) {
        this.sawPressureVariation = true;
        this.lastNativePressure = clamped;
        this.flatNativeCount = 0;
      } else {
        this.flatNativeCount++;
      }

      if (this.sawPressureVariation || this.flatNativeCount < FLAT_PRESSURE_FALLBACK_SAMPLES) {
        this.smoothedPressure = clamped;
        return { pressure: clamped, synthetic: false };
      }
    }

    let speed = 0;
    if (prev) {
      const dt = Math.max(tS - prev.t_s, 1 / 480);
      const dist = Math.hypot(x - prev.x, y - prev.y);
      speed = dist / dt;
    }

    const ratio = Math.min(Math.max(speed / this.vRef, 0), 2.5);
    const raw = this.minPressure + (this.maxPressure - this.minPressure) * Math.exp(-1.35 * ratio);
    this.smoothedPressure = this.smoothedPressure * 0.68 + raw * 0.32;
    return {
      pressure: Math.min(Math.max(this.smoothedPressure, this.minPressure), this.maxPressure),
      synthetic: true,
    };
  }
}

export function predictNextFrame(
  points: readonly StrokePoint[],
  frameDtS = 1 / 144,
): StrokePoint | null {
  const n = points.length;
  if (n < 2) return null;

  const p2 = points[n - 1];
  const p1 = points[n - 2];
  const dt12 = p2.t_s - p1.t_s;
  if (dt12 < 0.001 || dt12 > 0.06) return null;

  const segDx = p2.x - p1.x;
  const segDy = p2.y - p1.y;
  const segLen = Math.hypot(segDx, segDy);
  if (segLen < 1.2) return null;

  const vx2 = segDx / dt12;
  const vy2 = segDy / dt12;

  if (n >= 3) {
    const p0 = points[n - 3];
    const prevDx = p1.x - p0.x;
    const prevDy = p1.y - p0.y;
    const prevLen = Math.hypot(prevDx, prevDy);
    if (prevLen > 0.4) {
      const cosTurn = (prevDx * segDx + prevDy * segDy) / (prevLen * segLen);
      // Do not project a straight tangent spike when turning tightly
      if (cosTurn < 0.45) return null;
    }
  }

  const horizon = Math.min(Math.max(frameDtS, 0.002), 0.009);
  const rawDx = vx2 * horizon;
  const rawDy = vy2 * horizon;
  const predLen = Math.hypot(rawDx, rawDy);
  const maxStep = 6.5;
  const scale = predLen > maxStep ? maxStep / predLen : 1;

  return {
    x: p2.x + rawDx * scale,
    y: p2.y + rawDy * scale,
    pressure: Math.max(p2.pressure * 0.92, 0.14),
    t_s: p2.t_s + horizon,
  };
}
