import type { Trade } from './eventEngine.js';

/**
 * Seeded synthetic trade session with known ground truth. Fictional symbols and
 * broker codes; nothing here is real market data.
 *
 * On top of background noise it injects:
 *  - campaigns: one broker persistently buys or sells one symbol for a while
 *    (what the net-flow and concentration rules should catch), and
 *  - stray large orders: random big prints by random brokers (heavy tails that
 *    inflate a mean/std baseline).
 */

/** mulberry32: tiny, fast, good enough for simulation. Same seed → same session. */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Campaign {
  broker: string;
  symbol: string;
  side: 'buy' | 'sell';
  start: number;
  end: number;
}

export interface SessionOptions {
  seed?: number;
  /** Session start (epoch ms). Default: 10:30 Istanbul on a fixed date, after the opening window. */
  startTs?: number;
  durationMs?: number;
  tradesPerSecond?: number;
  symbols?: Record<string, number>;
  brokers?: string[];
  campaignCount?: number;
  /** Campaigns start after this offset so the baseline can mature first. */
  campaignWarmupMs?: number;
  /** Probability that a trade is a stray large order. */
  strayLargeProb?: number;
  /**
   * Explicit campaigns instead of random ones (used by scenarios). When omitted, campaigns
   * are drawn at random and the session is identical to earlier versions for the same seed.
   */
  campaigns?: Campaign[];
}

export interface Session {
  trades: Trade[];
  campaigns: Campaign[];
  /** Stray large prints. Not campaigns, but each one IS a real one-window net flow for its buyer and seller. */
  largePrints: Trade[];
}

export const DEFAULT_SYMBOLS: Record<string, number> = {
  ALFA: 64, BETA: 128, GAMA: 22, DELT: 310, EPSL: 47, ZETA: 95, ETAA: 180, THET: 14,
};

export const DEFAULT_BROKERS = [
  'BRK01', 'BRK02', 'BRK03', 'BRK04', 'BRK05', 'BRK06', 'BRK07', 'BRK08',
  'BRK09', 'BRK10', 'BRK11', 'BRK12', 'BRK13', 'BRK14', 'BRK15',
];

export function generateSession(opts: SessionOptions = {}): Session {
  const rand = mulberry32(opts.seed ?? 42);
  const startTs = opts.startTs ?? Date.UTC(2026, 2, 2, 7, 30); // 10:30 Istanbul (UTC+3)
  const durationMs = opts.durationMs ?? 7 * 3_600_000;
  const tps = opts.tradesPerSecond ?? 10;
  const prices = { ...(opts.symbols ?? DEFAULT_SYMBOLS) };
  const symbols = Object.keys(prices);
  const brokers = opts.brokers ?? DEFAULT_BROKERS;
  const warmup = opts.campaignWarmupMs ?? 2.5 * 3_600_000;
  const strayProb = opts.strayLargeProb ?? 0.002;

  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];

  // Heavy-tailed size: mostly small, occasionally large.
  const tradeSize = (): number => {
    const r = rand();
    if (r < 0.7) return 10 + Math.floor(rand() * 200);
    if (r < 0.95) return 200 + Math.floor(rand() * 2_000);
    return 2_000 + Math.floor(rand() * 20_000);
  };

  // Campaigns on distinct symbols, each 20–40 minutes, spread over the session after warmup.
  const campaigns: Campaign[] = opts.campaigns ? [...opts.campaigns] : [];
  const count = opts.campaigns ? 0 : Math.min(opts.campaignCount ?? 4, symbols.length);
  const pool = [...symbols];
  const span = durationMs - warmup;
  for (let i = 0; i < count; i++) {
    const symbol = pool.splice(Math.floor(rand() * pool.length), 1)[0];
    const start = startTs + warmup + Math.floor((span * i) / count + rand() * (span / count) * 0.3);
    const len = (20 + rand() * 20) * 60_000;
    campaigns.push({ broker: pick(brokers), symbol, side: rand() < 0.6 ? 'buy' : 'sell', start, end: start + len });
  }

  const trades: Trade[] = [];
  const largePrints: Trade[] = [];
  const n = Math.floor((durationMs / 1000) * tps);
  const step = 1000 / tps;
  for (let i = 0; i < n; i++) {
    const ts = Math.floor(startTs + i * step);
    const symbol = pick(symbols);
    prices[symbol] *= 1 + (rand() - 0.5) * 0.001;
    let buyer = pick(brokers);
    let seller = pick(brokers);
    let size = tradeSize();
    let stray = false;

    const camp = campaigns.find((c) => c.symbol === symbol && ts >= c.start && ts < c.end);
    if (camp && rand() < 0.75) {
      if (camp.side === 'buy') buyer = camp.broker; else seller = camp.broker;
      size = Math.floor(size * (2 + rand() * 4));
    } else if (rand() < strayProb) {
      size = 30_000 + Math.floor(rand() * 150_000); // stray large print, not a campaign
      stray = true;
    }
    if (buyer === seller) continue;
    const trade = { ts, symbol, price: Math.round(prices[symbol] * 100) / 100, size, buyer, seller };
    trades.push(trade);
    if (stray) largePrints.push(trade);
  }
  return { trades, campaigns, largePrints };
}
