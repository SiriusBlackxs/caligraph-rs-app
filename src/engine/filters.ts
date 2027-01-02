class LowPassFilter {
  private y: number | null = null;
  private s: number | null = null;

  reset(): void {
    this.y = null;
    this.s = null;
  }

  filter(value: number, alpha: number): number {
    const result = this.s === null ? value : alpha * value + (1 - alpha) * this.s;
    this.y = value;
    this.s = result;
    return result;
  }

  lastRaw(): number | null {
    return this.y;
  }
}

export class OneEuroFilter {
  private xFilter = new LowPassFilter();
  private dxFilter = new LowPassFilter();
  private lastTimeS: number | null = null;

  constructor(
    public minCutoff = 1.3,
    public beta = 0.035,
    public dCutoff = 1.0,
  ) {}

  reset(): void {
    this.xFilter.reset();
    this.dxFilter.reset();
    this.lastTimeS = null;
  }

  private static alpha(cutoff: number, dt: number): number {
    const tau = 1 / (2 * Math.PI * Math.max(cutoff, 1e-4));
    return 1 / (1 + tau / Math.max(dt, 1e-6));
  }

  filter(value: number, timestampS: number): number {
    if (!Number.isFinite(value)) {
      const prev = this.xFilter.lastRaw();
      return prev !== null && Number.isFinite(prev) ? prev : 0;
    }
    const validTime = Number.isFinite(timestampS);
    const dt =
      validTime && this.lastTimeS !== null && timestampS > this.lastTimeS
        ? Math.min(Math.max(timestampS - this.lastTimeS, 1e-4), 0.2)
        : 1 / 144;
    if (validTime) {
      this.lastTimeS = timestampS;
    }

    const prevRaw = this.xFilter.lastRaw();
    const dValue = prevRaw !== null ? (value - prevRaw) / dt : 0;
    const edValue = this.dxFilter.filter(dValue, OneEuroFilter.alpha(this.dCutoff, dt));
    const cutoff = this.minCutoff + this.beta * Math.abs(edValue);
    return this.xFilter.filter(value, OneEuroFilter.alpha(cutoff, dt));
  }
}

export class StylusOneEuroFilter {
  readonly x: OneEuroFilter;
  readonly y: OneEuroFilter;
  readonly pressure: OneEuroFilter;

  constructor(minCutoff = 1.3, beta = 0.035) {
    this.x = new OneEuroFilter(minCutoff, beta, 1.0);
    this.y = new OneEuroFilter(minCutoff, beta, 1.0);
    this.pressure = new OneEuroFilter(1.5, 0.02, 1.0);
  }

  configure(minCutoff: number, beta: number, dCutoff = 1.0): void {
    this.x.minCutoff = minCutoff;
    this.x.beta = beta;
    this.x.dCutoff = dCutoff;
    this.y.minCutoff = minCutoff;
    this.y.beta = beta;
    this.y.dCutoff = dCutoff;
  }

  reset(): void {
    this.x.reset();
    this.y.reset();
    this.pressure.reset();
  }

  filterSample(
    x: number,
    y: number,
    pressure: number,
    tS: number,
  ): { x: number; y: number; pressure: number } {
    return {
      x: this.x.filter(x, tS),
      y: this.y.filter(y, tS),
      pressure: Math.min(Math.max(this.pressure.filter(pressure, tS), 0.08), 1.0),
    };
  }
}
