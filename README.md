# trade-flow-anomaly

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
npm run scenario:contamination   # pre-registered robust-vs-classic test (~4 min)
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

**Median/MAD z-scores for flow.** Broker net flow is heavy-tailed. One huge print inflates the std of a broker × symbol baseline, and the inflated std can hide that pair's next real anomaly. The robust z-score, `(x − median) / (MAD / 0.6745)`, resists this. The synthetic evidence for it, and its limits, are below. Mean/std remains available (`zMethod: 'classic'`) for comparison.

## What the synthetic evaluation shows, and what it does not

Both scenarios score the two z methods against injected ground truth, on the same trades and the same thresholds. Hypotheses and expected results for scenario 2 were written down and committed **before** it was run; [`examples/SCENARIOS.md`](examples/SCENARIOS.md) has the full design, every prediction, and which ones turned out wrong.

**Scenario 1, i.i.d. background** (`npm run demo`, 20 seeds, ~4.7M trades):

```
                 campaigns   median   flow events from   flow events from   spurious
                    caught    delay       large prints   campaign counter-     events
                                                                    parties
  median/MAD       74/80     0.9m               1826                 40          0
  mean/std         77/80     1.1m                675                 14          0
```

- Both methods catch more than 90% of campaigns, usually within about a minute. Median/MAD does **not** beat mean/std here.
- No event is unexplained. Besides campaigns, the engine reports stray large prints and brokers on the other side of a campaign; both are real net flows. (An earlier version of the evaluator counted the counterparties as spurious.)
- The 3 campaigns that median/MAD misses are all lost to the 2-hour cooldown: median/MAD had already reported a large print by the same broker in the same symbol shortly before.

**Scenario 2, baseline contamination** (`npm run scenario:contamination`, 50 seeds). A broker × symbol pair gets one large flow, and the same pair runs a real campaign 2.5–5 hours later, while that flow is still in its 6-hour baseline. Share of campaigns caught by the z-score rule:

| contamination | median/MAD | mean/std | mean/std, cooldown off |
|---|---|---|---|
| none | 78% | 90% | 100% |
| one 1M-lot print | 78% | 100% (4.7 min later) | 100% |
| one 2M-lot print | 78% | 18% | 18% |
| one 4M-lot print | 78% | 0% | 0% |
| 10-minute campaign | 78% | 74% | 74% |

(With the cooldown off, median/MAD catches 100% in every row.)

- A single very large print does blind mean/std to the pair's next campaign, as predicted. Median/MAD is unaffected by any contamination.
- Smaller contamination only delays mean/std, and the more realistic contamination (a short earlier campaign by the same broker) costs it little at default thresholds. That part of the prediction was wrong.
- In this engine the cooldown changes detection more than the choice of z-score does. A cooldown that does not let a one-window print block a later sustained flow is an open design question, and a good first contribution.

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
examples/demo.ts      Scenario 1: robust vs classic on i.i.d. background
examples/contamination.ts  Scenario 2: baseline contamination
examples/SCENARIOS.md Pre-registered hypotheses, results and diagnoses
test/                 node:test suite
```

## Licence

MIT, see [LICENSE](LICENSE).
