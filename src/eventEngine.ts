import { EventEmitter } from 'node:events';
import { FlowTracker, TradeSizeTracker, type ZMethod } from './flowTracker.js';

export interface Trade {
  /** Epoch milliseconds. */
  ts: number;
  symbol: string;
  price: number;
  /** Lots. */
  size: number;
  buyer: string;
  seller: string;
}

export type EventType = 'NET_FLOW_ANOMALY' | 'BLOCK_TRADE' | 'CONCENTRATION';

export interface FlowEvent {
  ts: number;
  type: EventType;
  symbol: string;
  broker: string;
  /** 2 = notable, 3 = strong. */
  severity: 2 | 3;
  title: string;
  /** Plain-language methodology: why this event fired. Every event carries one. */
  reason: string;
  detail: Record<string, number | string | null>;
}

/**
 * Event thresholds, kept in ONE place.
 *
 * The defaults were chosen by replaying a real Borsa Istanbul trade archive
 * (about 1.5 million trades per day) and comparing how many events each candidate
 * set produces, not by guessing. Alert volume is a product decision: a feed that
 * fires 59,000 times a day is noise, one that fires about 560 times can be read.
 * Volumes (lots, TL) are scaled to that market; recalibrate before using elsewhere.
 */
export interface EventThresholds {
  /** Robust z threshold for broker × symbol net flow in one window. */
  z: number;
  /** z treated as "strong" (severity 3). */
  zStrong: number;
  /** Closed windows required before scoring (baseline maturity). */
  minBaseline: number;
  /** Net flow must be at least this share of the symbol's volume in the window. */
  minShareOfSymbol: number;
  /** Absolute net-flow floor (lots): high z on tiny flow is not an event. */
  minNetLots: number;
  /** Trade size / symbol MEDIAN trade size. */
  blockRatio: number;
  /** Minimum notional for a block trade (TL). The ratio alone is not enough. */
  minBlockTl: number;
  /** One broker's share of the window's buy volume. */
  concShare: number;
  /** Minimum window buy volume for concentration (lots). */
  concMinLots: number;
  /** Cooldown for the same (type, broker, symbol). */
  cooldownMs: number;
}

export const DEFAULT_THRESHOLDS: EventThresholds = {
  z: 5,
  zStrong: 7,
  minBaseline: 24,
  minShareOfSymbol: 0.35,
  minNetLots: 150_000,
  blockRatio: 40,
  minBlockTl: 8_000_000,
  concShare: 0.7,
  concMinLots: 1_000_000,
  cooldownMs: 120 * 60_000,
};

const istanbulClock = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Istanbul', hour: '2-digit', minute: '2-digit', hour12: false,
});

/** 10:00–10:15 Istanbul: the opening auction aftermath, dominated by liquidity hunting. */
export function isOpeningNoise(ts: number): boolean {
  const [h, m] = istanbulClock.format(new Date(ts)).split(':').map(Number);
  return h === 10 && m < 15;
}

export interface EngineOptions {
  thresholds?: Partial<EventThresholds>;
  /** Display names for broker codes, used in titles only. */
  brokerNames?: Record<string, string>;
  windowMs?: number;
  /** 'robust' (median/MAD, default) or 'classic' (mean/std) — exposed for comparison. */
  zMethod?: ZMethod;
  /** Return true to drop events at this timestamp. Defaults to the Istanbul opening window. */
  suppress?: (ts: number) => boolean;
}

/**
 * Turns a trade stream into explainable flow events and emits them as 'event'.
 *
 * Three rules, all transparent:
 *  - NET_FLOW_ANOMALY: a broker's net flow in a symbol is extreme against its own history
 *    AND large in absolute terms AND a big share of the symbol's volume.
 *  - BLOCK_TRADE: a single trade is many times the symbol's median size AND large in TL.
 *  - CONCENTRATION: one broker accounts for most of a symbol's buy volume in the window.
 */
export class EventEngine extends EventEmitter {
  readonly thresholds: EventThresholds;
  private readonly flows: FlowTracker;
  private readonly sizes = new TradeSizeTracker();
  private readonly lastFired = new Map<string, number>();
  private readonly brokerNames: Record<string, string>;
  private readonly zMethod: ZMethod;
  private readonly suppress: (ts: number) => boolean;

  constructor(opts: EngineOptions = {}) {
    super();
    this.thresholds = { ...DEFAULT_THRESHOLDS, ...opts.thresholds };
    this.flows = new FlowTracker(opts.windowMs ?? 5 * 60_000);
    this.brokerNames = opts.brokerNames ?? {};
    this.zMethod = opts.zMethod ?? 'robust';
    this.suppress = opts.suppress ?? isOpeningNoise;
  }

  onTrade(t: Trade): void {
    // Live feeds deliver malformed rows now and then; keep them out of the statistics.
    if (!t.symbol || !t.buyer || !t.seller || t.buyer === t.seller ||
        !Number.isFinite(t.price) || !Number.isFinite(t.size) || t.size <= 0) return;
    this.sizes.push(t.symbol, t.size);
    this.flows.addTrade(t.ts, t.symbol, t.size, t.buyer, t.seller);

    this.checkBlockTrade(t);
    this.checkNetFlow(t.ts, t.symbol, t.buyer);
    this.checkNetFlow(t.ts, t.symbol, t.seller);
    this.checkConcentration(t.ts, t.symbol);
  }

  private name(code: string): string {
    return this.brokerNames[code] ?? code;
  }

  private fire(e: FlowEvent): void {
    if (this.suppress(e.ts)) return;
    const key = `${e.type}:${e.broker}:${e.symbol}`;
    const last = this.lastFired.get(key);
    if (last !== undefined && e.ts - last < this.thresholds.cooldownMs) return;
    this.lastFired.set(key, e.ts);
    this.emit('event', e);
  }

  private checkBlockTrade(t: Trade): void {
    const { blockRatio, minBlockTl } = this.thresholds;
    // The ratio alone misleads: the median trade is a few lots, so an ordinary retail
    // order can be 25× the median. "Block" is an economic idea; the notional must count too.
    // Checked first because it is cheap and rejects almost every trade before the median.
    const tl = t.price * t.size;
    if (tl < minBlockTl) return;
    const ratio = this.sizes.ratio(t.symbol, t.size);
    if (ratio === null || ratio < blockRatio) return;
    this.fire({
      ts: t.ts,
      type: 'BLOCK_TRADE',
      symbol: t.symbol,
      broker: t.buyer,
      severity: ratio >= blockRatio * 2 ? 3 : 2,
      title: `Block trade: ${t.symbol} ${t.size.toLocaleString('en-US')} lots, ${this.name(t.buyer)} ← ${this.name(t.seller)}`,
      reason: `Trade is ${ratio.toFixed(1)}× the symbol's median size (threshold ${blockRatio}×) and ` +
        `${(tl / 1e6).toFixed(1)}M TL (threshold ${(minBlockTl / 1e6).toFixed(0)}M)`,
      detail: { price: t.price, lots: t.size, buyer: t.buyer, seller: t.seller, ratio, tl },
    });
  }

  private checkNetFlow(ts: number, symbol: string, broker: string): void {
    const { z: zMin, zStrong, minBaseline, minShareOfSymbol, minNetLots } = this.thresholds;
    const r = this.flows.liveZscore(broker, symbol, minBaseline, this.zMethod);
    if (!r || Math.abs(r.z) < zMin) return;

    // SIZE FILTER: high z alone is not enough. A rarely active broker × symbol pair has a
    // narrow baseline, so an ordinary order produces a huge z. The flow must also matter
    // in absolute terms and relative to the symbol's volume in the window.
    const net = Math.abs(r.flow.netLots);
    const symbolLots = this.flows.symbolLiveLots(symbol);
    if (net < minNetLots) return;
    const share = symbolLots > 0 ? net / symbolLots : null;
    if (share !== null && share < minShareOfSymbol) return;

    const side = r.flow.netLots > 0 ? 'buying' : 'selling';
    this.fire({
      ts,
      type: 'NET_FLOW_ANOMALY',
      symbol,
      broker,
      severity: Math.abs(r.z) >= zStrong ? 3 : 2,
      title: `Unusual net ${side}: ${this.name(broker)} → ${symbol} (${r.flow.netLots.toLocaleString('en-US')} lots)`,
      reason: `Window net flow ${this.zMethod} z = ${r.z.toFixed(1)} (threshold ±${zMin}, baseline ${r.baselineCount} windows); ` +
        `${share === null ? '—' : `${(share * 100).toFixed(0)}%`} of the symbol's window volume`,
      detail: { z: r.z, netLots: r.flow.netLots, buyLots: r.flow.buyLots, sellLots: r.flow.sellLots, symbolLots, share },
    });
  }

  private checkConcentration(ts: number, symbol: string): void {
    const { concShare, concMinLots } = this.thresholds;
    const entries = this.flows.brokersOf(symbol);
    const total = entries.reduce((a, e) => a + e.flow.buyLots, 0);
    if (total < concMinLots) return;
    for (const e of entries) {
      const share = e.flow.buyLots / total;
      if (share < concShare) continue;
      this.fire({
        ts,
        type: 'CONCENTRATION',
        symbol,
        broker: e.broker,
        severity: 2,
        title: `Buy-side concentration: ${(share * 100).toFixed(0)}% of ${symbol} buying is ${this.name(e.broker)}`,
        reason: `One broker holds ${(share * 100).toFixed(1)}% of window buy volume ` +
          `(threshold ${concShare * 100}%, window ${total.toLocaleString('en-US')} lots)`,
        detail: { share, windowBuyLots: total },
      });
    }
  }
}
