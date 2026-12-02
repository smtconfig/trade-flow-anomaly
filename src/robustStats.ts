/**
 * Fixed-capacity rolling sample with both classic (mean/std) and robust (median/MAD)
 * z-scores. Deliberately simple and transparent: every alert must be explainable
 * in one sentence ("z = 6.2 against 40 previous windows"), so no ML here.
 */
export class RollingStats {
  private values: number[] = [];
  /** Median/MAD are re-read on every trade but change only on push: cache them. */
  private cachedMedian: number | null = null;
  private cachedMad: number | null = null;

  constructor(private readonly capacity: number) {}

  push(v: number): void {
    this.values.push(v);
    if (this.values.length > this.capacity) this.values.shift();
    this.cachedMedian = null;
    this.cachedMad = null;
  }

  get count(): number {
    return this.values.length;
  }

  get mean(): number {
    if (!this.values.length) return 0;
    return this.values.reduce((a, b) => a + b, 0) / this.values.length;
  }

  get std(): number {
    const n = this.values.length;
    if (n < 2) return 0;
    const m = this.mean;
    return Math.sqrt(this.values.reduce((a, b) => a + (b - m) ** 2, 0) / (n - 1));
  }

  get median(): number {
    return (this.cachedMedian ??= median(this.values));
  }

  /** Median absolute deviation. Unaffected by a handful of extreme values. */
  get mad(): number {
    if (this.values.length < 2) return 0;
    const med = this.median;
    return (this.cachedMad ??= median(this.values.map((v) => Math.abs(v - med))));
  }

  /** Classic z-score: (v − mean) / std. Kept for comparison; see `robustZ`. */
  zscore(v: number): number {
    const s = this.std;
    return s === 0 ? 0 : (v - this.mean) / s;
  }

  /**
   * Robust z-score: (v − median) / (MAD / 0.6745).
   *
   * Why not mean/std: broker × symbol net flow is heavy-tailed. One large trade
   * inflates both the mean and the std. The inflated std then hides the NEXT real
   * anomaly, and the shifted mean makes ordinary flow look unusual. Median and MAD
   * resist both effects. The 0.6745 factor puts MAD on the same scale as std for
   * normally distributed data, so thresholds stay interpretable.
   *
   * MAD = 0 (more than half the windows share one value, typically 0) → no score.
   */
  robustZ(v: number): number {
    const mad = this.mad;
    return mad === 0 ? 0 : (v - this.median) / (mad / 0.6745);
  }
}

export function median(values: readonly number[]): number {
  if (!values.length) return 0;
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
