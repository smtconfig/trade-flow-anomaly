/**
 * Scenario 2 (baseline contamination), pre-registered in examples/SCENARIOS.md.
 *
 * One broker × symbol pair gets a large contaminating flow early in the session, then
 * the same pair runs a real campaign 2.5–5 hours later, while the contamination is still
 * in its 72-window baseline. Does the contamination hide the campaign from each z method?
 *
 *   npm run scenario:contamination
 */
import { median } from '../src/robustStats.js';
import { evaluate } from '../src/evaluate.js';
import type { Trade } from '../src/eventEngine.js';
import {
  DEFAULT_BROKERS, DEFAULT_SYMBOLS, generateSession, mulberry32, type Campaign, type Session,
} from '../src/syntheticFeed.js';

const HOUR = 3_600_000;
const MIN = 60_000;
const GRACE = 5 * MIN;
const START = Date.UTC(2026, 2, 2, 7, 30); // 10:30 Istanbul
const DURATION = 7.5 * HOUR;
const CONTAMINATION_AT = START + 1.5 * HOUR;
const SEEDS = Array.from({ length: 50 }, (_, i) => i + 1);
const PRINT_SIZES = [0, 250_000, 500_000, 1_000_000, 2_000_000, 4_000_000];

interface Plan { broker: string; symbol: string; target: Campaign; counterparty: string }

/** Scenario choices come from their own RNG, so the trade stream is the generator's own. */
function plan(seed: number): Plan {
  const rand = mulberry32(seed + 1_000_003);
  const pick = <T>(arr: readonly T[]): T => arr[Math.floor(rand() * arr.length)];
  const broker = pick(DEFAULT_BROKERS);
  const symbol = pick(Object.keys(DEFAULT_SYMBOLS));
  const start = Math.floor(START + 4 * HOUR + rand() * 2.5 * HOUR);
  const end = start + Math.floor((20 + rand() * 20) * MIN);
  const side = rand() < 0.6 ? 'buy' : 'sell';
  const counterparty = pick(DEFAULT_BROKERS.filter((b) => b !== broker));
  return { broker, symbol, target: { broker, symbol, side, start, end }, counterparty };
}

function withPrint(base: Session, p: Plan, lots: number): Session {
  if (lots === 0) return base;
  const at = base.trades.findIndex((t) => t.ts >= CONTAMINATION_AT);
  const lastPrice = base.trades.slice(0, at).reverse().find((t) => t.symbol === p.symbol)!.price;
  const print: Trade = {
    ts: CONTAMINATION_AT, symbol: p.symbol, price: lastPrice, size: lots, buyer: p.broker, seller: p.counterparty,
  };
  const trades = [...base.trades.slice(0, at), print, ...base.trades.slice(at)];
  return { trades, campaigns: base.campaigns, largePrints: [...base.largePrints, print] };
}

function burstSession(seed: number, p: Plan): Session {
  const burst: Campaign = {
    broker: p.broker, symbol: p.symbol, side: 'buy', start: CONTAMINATION_AT, end: CONTAMINATION_AT + 10 * MIN,
  };
  return generateSession({ seed, startTs: START, durationMs: DURATION, campaigns: [burst, p.target] });
}

type Score = { primary: number; secondary: number; delays: number[]; contaminationFired: number };
const arms: Array<{ name: string; session: (seed: number, p: Plan) => Session }> = [
  ...PRINT_SIZES.map((lots) => ({
    name: lots === 0 ? 'control' : `print ${lots / 1e6}M`,
    session: (seed: number, p: Plan) =>
      withPrint(generateSession({ seed, startTs: START, durationMs: DURATION, campaigns: [p.target] }), p, lots),
  })),
  { name: 'burst 10m', session: burstSession },
];

const started = Date.now();
const results = new Map<string, Record<'robust' | 'classic', Score>>();
for (const arm of arms) {
  const scores = {
    robust: { primary: 0, secondary: 0, delays: [], contaminationFired: 0 } as Score,
    classic: { primary: 0, secondary: 0, delays: [], contaminationFired: 0 } as Score,
  };
  for (const seed of SEEDS) {
    const p = plan(seed);
    const session = arm.session(seed, p);
    for (const method of ['robust', 'classic'] as const) {
      const { events } = evaluate(session, { zMethod: method });
      const pair = events.filter((e) => e.broker === p.broker && e.symbol === p.symbol && e.type !== 'BLOCK_TRADE');
      const inTarget = pair.filter((e) => e.ts >= p.target.start && e.ts <= p.target.end + GRACE);
      const s = scores[method];
      if (pair.some((e) => e.type === 'NET_FLOW_ANOMALY' && e.ts >= CONTAMINATION_AT && e.ts <= CONTAMINATION_AT + 15 * MIN)) {
        s.contaminationFired++;
      }
      if (inTarget.some((e) => e.type === 'NET_FLOW_ANOMALY')) s.primary++;
      if (inTarget.length) {
        s.secondary++;
        s.delays.push((inTarget[0].ts - p.target.start) / MIN);
      }
    }
  }
  results.set(arm.name, scores);
}

const n = SEEDS.length;
const pct = (k: number) => `${k}/${n}`.padStart(6) + ` (${Math.round((100 * k) / n)}%)`.padEnd(7);
console.log(`Scenario 2, baseline contamination: ${n} seeds × ${arms.length} arms × 2 methods ` +
  `in ${((Date.now() - started) / 1000).toFixed(0)}s.\n`);
console.log('              target caught by NET_FLOW_ANOMALY    target caught by any flow rule     median delay');
console.log('arm              median/MAD        mean/std        median/MAD        mean/std     median/MAD  mean/std');
for (const [name, s] of results) {
  const d = (x: Score) => (x.delays.length ? `${median(x.delays).toFixed(1)}m` : '—').padStart(9);
  console.log(`${name.padEnd(12)} ${pct(s.robust.primary)}  ${pct(s.classic.primary)}   ` +
    `${pct(s.robust.secondary)}  ${pct(s.classic.secondary)}  ${d(s.robust)} ${d(s.classic)}`);
}
console.log('\nSanity: contamination itself reported as NET_FLOW_ANOMALY (median/MAD, mean/std):');
for (const [name, s] of results) {
  if (name !== 'control') console.log(`  ${name.padEnd(12)} ${s.robust.contaminationFired}/${n}, ${s.classic.contaminationFired}/${n}`);
}
