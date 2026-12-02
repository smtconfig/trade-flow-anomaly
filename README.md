# bist-flow-anomaly

Explainable broker-flow anomaly detection for order-flow data, written in TypeScript with zero runtime dependencies.

It turns a stream of trades (`symbol, price, size, buyer broker, seller broker`) into a small number of events that a person can read. Every event says, in plain language, why it fired:

```
13:55:34  [NET_FLOW_ANOMALY] Unusual net selling: BRK12 → ALFA (-174,195 lots)
    why: Window net flow robust z = -7.7 (threshold ±5, baseline 72 windows); 74% of the symbol's window volume
14:13:22  [BLOCK_TRADE] Block trade: DELT 166,322 lots, BRK04 ← BRK10
    why: Trade is 1116.3× the symbol's median size (threshold 40×) and 51.2M TL (threshold 8M)
```

This is the event engine from **FinEcho**, a Borsa Istanbul (BIST) flow-intelligence project, extracted as a standalone library. Borsa Istanbul publishes trades with the buyer and seller broker attached, so you can see *who* is moving a stock, not only *that* it moved. Making sense of that data usually means closed tools with opaque "signals". This engine takes the opposite approach: a few simple rules you can audit.

> Not investment advice. The engine reports observations about order flow. It makes no predictions and gives no buy or sell signals.

## Quick start

```bash
npm install
npm run demo        # replay 20 seeded synthetic sessions (~4.7M trades) and score the engine
npm run demo -- 7   # one session with the full event log
npm test
```

No API key and no market data licence are needed. The demo uses a seeded synthetic generator with fictional symbols and brokers.

## The rules

| Event | Fires when |
|---|---|
| `NET_FLOW_ANOMALY` | A broker's 5-minute net flow in a symbol is extreme against that pair's own history (z ≥ 5) **and** at least 150k lots **and** at least 35% of the symbol's volume in the window |
| `BLOCK_TRADE` | A single trade is ≥ 40× the symbol's median trade size **and** worth ≥ 8M TL |
| `CONCENTRATION` | One broker accounts for ≥ 70% of a symbol's buy volume in a window of ≥ 1M lots |

The same (type, broker, symbol) is not reported again for 2 hours, and events in the noisy 10:00–10:15 Istanbul opening window are suppressed. All thresholds live in one object, [`DEFAULT_THRESHOLDS`](src/eventEngine.ts), and every one can be overridden.

## Design notes

**Thresholds were measured, not guessed.** The defaults were chosen by replaying a real Borsa Istanbul trade archive (about 1.5 million trades per day) and counting the events each candidate set produced. On one sample day, the first naive version (mean/std z ≥ 2.5, no size filters) produced about 59,000 events; the current set produces about 560. How many alerts a day the engine produces is a product decision: a person can read 560 events, but not 59,000. The real archive is not included here, so treat the volume thresholds as tuned for BIST and recalibrate them for any other market.

**High z alone is not an event.** A broker that rarely trades a symbol has a narrow baseline, so even an ordinary order produces a huge z-score. Net flow must also be large in absolute terms and as a share of the symbol's volume.

**A block is an economic idea.** The median trade is a few lots, so a routine retail order can be 25× the median. The trade must also be large in currency.

**Median, not mean, for trade size.** Large trades inflate the mean themselves, so every block that passes raises the bar for the next one and the rule gradually blinds itself. The median has no such feedback loop.

**Windows follow trade time, not the wall clock.** When an archive is replayed, its timestamps are behind the wall clock. A wall-clock window would never close, no baseline would build, and the net-flow rule would silently never fire. This bug was found during calibration.

**Median/MAD z-scores for flow.** Broker net flow is heavy-tailed. One huge print inflates both the mean and the std. The inflated std hides the next real anomaly, and the shifted mean makes ordinary flow look unusual. The robust z-score, `(x − median) / (MAD / 0.6745)`, resists both. The test suite includes this case. Mean/std remains available (`zMethod: 'classic'`) for comparison.

## What the synthetic demo shows, and what it does not

Running `npm run demo` (20 seeds, both methods scored against the injected ground truth) gives:

```
                 campaigns   median   flow events from   spurious
                    caught    delay       large prints     events
  median/MAD       74/80     0.9m               1826         40
  mean/std         77/80     1.1m                675         14
```

- Both methods catch more than 90% of the injected campaigns (one broker persistently buying or selling one symbol for 20–40 minutes), usually within about a minute.
- Median/MAD reports more of the stray large prints. Each is a real, if brief, net flow, so this is the intended behaviour.
- **On this synthetic data, median/MAD does not beat mean/std.** It catches slightly fewer campaigns and produces more spurious events. The case for median/MAD comes from the real archive. A synthetic generator with independent, identically distributed noise does not reproduce the conditions behind it. A better generator, for example one with volatility regimes or brokers that repeat campaigns, is an open question and a good first contribution.

The numbers are reproducible: the same seed always gives the same session.

## Using it

```ts
import { EventEngine, type FlowEvent } from './src/eventEngine.js';

const engine = new EventEngine({
  thresholds: { minNetLots: 50_000 },        // override any default
  brokerNames: { BRK01: 'Example Securities' },
  suppress: () => false,                      // disable the Istanbul opening filter
});
engine.on('event', (e: FlowEvent) => console.log(e.title, '—', e.reason));

for (const trade of trades) engine.onTrade(trade);
```

## Layout

```
src/robustStats.ts    RollingStats: mean/std and median/MAD z-scores (cached)
src/flowTracker.ts    FlowTracker (broker × symbol windows), TradeSizeTracker
src/eventEngine.ts    EventEngine, the three rules and DEFAULT_THRESHOLDS
src/syntheticFeed.ts  Seeded session generator with ground truth (campaigns, large prints)
src/evaluate.ts       Replays a session and scores events against the ground truth
examples/demo.ts      Robust vs classic comparison
test/                 node:test suite
```

## Licence

MIT, see [LICENSE](LICENSE).
