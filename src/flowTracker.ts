import { RollingStats } from './robustStats.js';

export interface WindowFlow {
  netLots: number;
  buyLots: number;
  sellLots: number;
  tradeCount: number;
}

export type ZMethod = 'robust' | 'classic';

/**
 * Net flow per broker × symbol over a tumbling time window (default 5 minutes).
 * When a window closes, each pair's net flow joins that pair's history; the live
 * window is scored against this history.
 */
export class FlowTracker {
  /** symbol → broker → live window. Grouping by symbol keeps per-trade checks O(brokers in symbol). */
  private live = new Map<string, Map<string, WindowFlow>>();
  /** symbol → total volume in the live window (denominator of the size filter). */
  private symbolLots = new Map<string, number>();
  private history = new Map<string, RollingStats>();
  /**
   * The window starts at the FIRST TRADE's timestamp, not at Date.now(). When an
   * archive is replayed (calibration), historical timestamps sit behind the wall
   * clock, so a wall-clock window would never close, no baseline would ever build,
   * and the net-flow rule would silently never fire.
   */
  private windowStart: number | null = null;

  constructor(
    private readonly windowMs = 5 * 60_000,
    private readonly historyWindows = 72,
  ) {}

  addTrade(ts: number, symbol: string, size: number, buyer: string, seller: string): void {
    this.rollIfNeeded(ts);
    this.bump(buyer, symbol, size, 0);
    this.bump(seller, symbol, 0, size);
    this.symbolLots.set(symbol, (this.symbolLots.get(symbol) ?? 0) + size);
  }

  private bump(broker: string, symbol: string, buy: number, sell: number): void {
    let bySymbol = this.live.get(symbol);
    if (!bySymbol) {
      bySymbol = new Map();
      this.live.set(symbol, bySymbol);
    }
    const w = bySymbol.get(broker) ?? { netLots: 0, buyLots: 0, sellLots: 0, tradeCount: 0 };
    w.buyLots += buy;
    w.sellLots += sell;
    w.netLots = w.buyLots - w.sellLots;
    w.tradeCount += 1;
    bySymbol.set(broker, w);
  }

  private rollIfNeeded(ts: number): void {
    if (this.windowStart === null) {
      this.windowStart = ts;
      return;
    }
    if (ts - this.windowStart < this.windowMs) return;
    for (const [symbol, bySymbol] of this.live) {
      for (const [broker, w] of bySymbol) {
        const k = `${broker} ${symbol}`;
        let h = this.history.get(k);
        if (!h) {
          h = new RollingStats(this.historyWindows);
          this.history.set(k, h);
        }
        h.push(w.netLots);
      }
    }
    this.live.clear();
    this.symbolLots.clear();
    this.windowStart = ts;
  }

  symbolLiveLots(symbol: string): number {
    return this.symbolLots.get(symbol) ?? 0;
  }

  brokersOf(symbol: string): Array<{ broker: string; flow: WindowFlow }> {
    const bySymbol = this.live.get(symbol);
    if (!bySymbol) return [];
    return [...bySymbol.entries()].map(([broker, flow]) => ({ broker, flow }));
  }

  /** z-score of the live window against the pair's closed-window history; null until the baseline matures. */
  liveZscore(broker: string, symbol: string, minBaseline = 6, method: ZMethod = 'robust'):
    { z: number; flow: WindowFlow; baselineCount: number } | null {
    const w = this.live.get(symbol)?.get(broker);
    if (!w) return null;
    const h = this.history.get(`${broker} ${symbol}`);
    if (!h || h.count < minBaseline) return null;
    const z = method === 'robust' ? h.robustZ(w.netLots) : h.zscore(w.netLots);
    return { z, flow: w, baselineCount: h.count };
  }
}

/** Per-symbol trade size distribution: the median baseline for block-trade detection. */
export class TradeSizeTracker {
  private stats = new Map<string, RollingStats>();

  push(symbol: string, size: number): void {
    let s = this.stats.get(symbol);
    if (!s) {
      s = new RollingStats(500);
      this.stats.set(symbol, s);
    }
    s.push(size);
  }

  /**
   * How many times the symbol's TYPICAL (median) trade size is `size`?
   *
   * Median, not mean: large trades inflate the mean themselves, so every block
   * that passes raises the bar for the next one and the rule blunts itself.
   * The median has no such feedback loop.
   */
  ratio(symbol: string, size: number): number | null {
    const s = this.stats.get(symbol);
    if (!s || s.count < 50) return null;
    const med = s.median;
    return med > 0 ? size / med : null;
  }
}
