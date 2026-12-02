/**
 * Replays seeded synthetic trading sessions through the engine twice — once with
 * robust (median/MAD) z-scores, once with classic (mean/std) — and scores both
 * against the injected ground truth.
 *
 *   npm run demo            # seeds 1..20, summary only
 *   npm run demo -- 7       # one seed, with the full event log
 */
import { median } from '../src/robustStats.js';
import { evaluate, type Evaluation } from '../src/evaluate.js';
import { generateSession } from '../src/syntheticFeed.js';

const arg = process.argv[2];
const seeds = arg ? [Number(arg)] : Array.from({ length: 20 }, (_, i) => i + 1);
const verbose = seeds.length === 1;

type Totals = {
  campaigns: number; detected: number; delays: number[];
  fromLargePrints: number; fromCounterparty: number; spurious: number; largePrints: number;
};
const empty = (): Totals => ({
  campaigns: 0, detected: 0, delays: [], fromLargePrints: 0, fromCounterparty: 0, spurious: 0, largePrints: 0,
});
const totals = { robust: empty(), classic: empty() };

const add = (t: Totals, r: Evaluation, largePrints: number) => {
  t.campaigns += r.campaigns;
  t.detected += r.detected;
  t.delays.push(...r.delaysMin);
  t.fromLargePrints += r.fromLargePrints;
  t.fromCounterparty += r.fromCounterparty;
  t.spurious += r.spurious;
  t.largePrints += largePrints;
};

const hhmm = (ms: number) => new Date(ms).toISOString().slice(11, 16);
const started = Date.now();
let tradeCount = 0;

for (const seed of seeds) {
  const session = generateSession({ seed });
  tradeCount += session.trades.length;
  const robust = evaluate(session, { zMethod: 'robust' });
  const classic = evaluate(session, { zMethod: 'classic' });
  add(totals.robust, robust, session.largePrints.length);
  add(totals.classic, classic, session.largePrints.length);

  if (verbose) {
    console.log(`Seed ${seed}: ${session.trades.length.toLocaleString('en-US')} trades, ` +
      `${session.campaigns.length} campaigns, ${session.largePrints.length} stray large prints\n`);
    for (const c of session.campaigns) {
      console.log(`  campaign  ${c.broker} ${c.side.padEnd(4)} ${c.symbol}  ${hhmm(c.start)}–${hhmm(c.end)} UTC`);
    }
    console.log('\nEvents (median/MAD):');
    for (const e of robust.events) {
      console.log(`  ${new Date(e.ts).toISOString().slice(11, 19)}  [${e.type}] ${e.title}\n      why: ${e.reason}`);
    }
    console.log();
  }
}

const secs = ((Date.now() - started) / 1000).toFixed(1);
console.log(`Replayed ${seeds.length} session(s), ${tradeCount.toLocaleString('en-US')} trades, in ${secs}s ` +
  `(both methods).\n`);
console.log('                 campaigns   median   flow events from   flow events from   spurious');
console.log('                    caught    delay       large prints   campaign counter-     events');
console.log('                                                                    parties');
for (const key of ['robust', 'classic'] as const) {
  const t = totals[key];
  const label = key === 'robust' ? 'median/MAD' : 'mean/std';
  const delay = t.delays.length ? `${median(t.delays).toFixed(1)}m` : '—';
  console.log(`  ${label.padEnd(12)} ${`${t.detected}/${t.campaigns}`.padStart(9)} ${delay.padStart(8)} ` +
    `${String(t.fromLargePrints).padStart(18)} ${String(t.fromCounterparty).padStart(18)} ${String(t.spurious).padStart(10)}`);
}
console.log(`\n(${totals.robust.largePrints} stray large prints were injected in total. Each is a real one-window` +
  `\n net flow for its buyer and seller, so reporting it is correct behaviour, not noise. The same holds` +
  `\n for a broker on the other side of a campaign. See examples/SCENARIOS.md.)`);
