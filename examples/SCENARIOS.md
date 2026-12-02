# Evaluation scenarios

Each scenario states its hypothesis, design and expected result **before** it is run.
The result is added afterwards, whatever it is, in a separate commit. Thresholds and the
background generator are not changed to make one method win: both methods always see the
same trades and the same `DEFAULT_THRESHOLDS`.

## Scenario 1: i.i.d. background (`npm run demo`)

Not pre-registered: this was the first demo, run before this file existed.

20 seeds, about 4.7M trades. Background trades are independent and identically
distributed; four campaigns per session; about 0.2% of trades are stray large prints.

### Result (original evaluator, commit a75d8c4)

|            | campaigns caught | median delay | from large prints | "spurious" |
|------------|------------------|--------------|-------------------|------------|
| median/MAD | 74/80            | 0.9 min      | 1826              | 40         |
| mean/std   | 77/80            | 1.1 min      | 675               | 14         |

### Diagnosis (post hoc)

- **All 54 "spurious" events are campaign counterparties.** Every one of them is another
  broker, in the campaign's symbol, while the campaign is running, on the opposite side.
  At least 89% (median 100%) of that broker's window net flow comes from trades against
  the campaign broker. These are real net flows, just as the large prints are. The
  evaluator now reports them in their own column ("campaign counterparty"), so the
  spurious count becomes 0 for both methods. This change is in the evaluator only and is
  applied identically to both methods.
- **All 3 campaigns that median/MAD misses and mean/std catches are lost to the
  2-hour cooldown.** In each case median/MAD had already reported a large print by the
  same broker in the same symbol (6, 7 and 84 minutes before the campaign started); mean/std
  had not. The cooldown is keyed on (type, broker, symbol), so the campaign is not reported.
  With the cooldown disabled, median/MAD catches all three. This is a real trade-off of the
  current design, not a statistical effect: the more sensitive score spends the cooldown on
  the print.
- In this scenario the z-score is rarely the binding filter. Campaigns are caught when
  their live window passes the 150k-lot and 35% share floors.

## Scenario 2: baseline contamination (`npm run scenario:contamination`)

Pre-registered. Written and committed before the scenario code existed.

### Claim being tested

From `src/robustStats.ts`: one large trade inflates the std of a broker × symbol baseline,
and the inflated std hides the **next** real anomaly of the same pair; median/MAD does not
have this problem. Scenario 1 cannot test this, because its stray prints land on random
pairs and rarely precede a campaign of the same pair inside the 72-window (6-hour) baseline.

### Design

- Seeds 1–50. Session: 7.5 hours from 10:30 Istanbul, default symbols, brokers, trade rate,
  trade sizes and stray-print probability (unchanged generator).
- Per seed, a scenario RNG (separate from the trade RNG) picks one broker B and one symbol S.
- **Target campaign:** exactly one random campaign, B on S, starting uniformly between
  4.0 and 6.5 hours after session start (that is, 2.5–5.0 hours after the contamination),
  lasting 20–40 minutes, buy with probability 0.6. These follow the generator's own campaign
  rules. No other campaigns.
- **Contamination**, at 1.5 hours after session start, B on S, B buying from a random
  counterparty. Arms:
  - `print-X`: one extra trade of X lots, X ∈ {0 (control), 250k, 500k, 1M, 2M, 4M}.
    The base session is identical across these arms; only the one trade differs.
  - `burst`: instead of a print, a 10-minute campaign by B on S (buy), generated with the
    generator's normal campaign mechanics. A broker that runs a short campaign and comes
    back later is the most realistic form of contamination here.
- Why the gap is 2.5–5.0 hours: the contamination itself fires a NET_FLOW_ANOMALY for B × S
  under both methods, and the 2-hour cooldown would then hide the target from both. Above
  5 hours plus the campaign, the contaminated window would start leaving the 72-window history.
- Thresholds: `DEFAULT_THRESHOLDS`, unchanged. Same trades for both methods.

### Metrics

- **Primary:** share of the 50 target campaigns caught by `NET_FLOW_ANOMALY` (the only
  rule that uses the z-score) between campaign start and 5 minutes after its end.
- Secondary: caught by any flow rule (`NET_FLOW_ANOMALY` or `CONCENTRATION`); median delay
  to the first event.

### Expected result

A rough model: background net flow of one broker × symbol pair in a 5-minute window has a
std of a few tens of thousands of lots. One contaminating window of X lots raises the
baseline std to about sqrt(σ² + X²/72), so mean/std needs a live net flow of about
5 × that before z ≥ 5. A campaign's full window is of the order of 1M lots net.

1. **Control (X = 0):** both methods catch the same share of targets to within 3 campaigns.
2. **median/MAD:** its primary catch rate does not depend on X: every arm is within 3
   campaigns of its own control.
3. **mean/std:** its primary catch rate falls as X grows. It still catches most targets at
   250k and 500k (later than control); at 2M it catches at least 20 percentage points fewer
   than median/MAD; at 4M it catches almost none.
4. `burst` behaves like a print between 1M and 2M (two windows of about 1M lots each).
5. On the secondary metric the gap is smaller, because `CONCENTRATION` does not use a z-score
   and can still catch buy-side targets under either method.

### What would refute the claim

If at X = 2M and in `burst` the mean/std primary catch rate is within 10 percentage points
of median/MAD, the claim "the inflated std hides the next anomaly" is not supported at
these thresholds, and the README will say so.

### Result (added after the run; nothing above was changed)

`npm run scenario:contamination`, 50 seeds × 7 arms × 2 methods, default thresholds:

```
              target caught by NET_FLOW_ANOMALY    target caught by any flow rule     median delay
arm              median/MAD        mean/std        median/MAD        mean/std     median/MAD  mean/std
control       39/50 (78%)    45/50 (90%)     47/50 (94%)    48/50 (96%)        1.1m      1.2m
print 0.25M   39/50 (78%)    48/50 (96%)     47/50 (94%)    48/50 (96%)        1.1m      1.5m
print 0.5M    39/50 (78%)    50/50 (100%)    47/50 (94%)    50/50 (100%)       1.1m      2.3m
print 1M      39/50 (78%)    50/50 (100%)    47/50 (94%)    50/50 (100%)       1.1m      4.7m
print 2M      39/50 (78%)     9/50 (18%)     47/50 (94%)    37/50 (74%)        1.1m      7.1m
print 4M      39/50 (78%)     0/50 (0%)      47/50 (94%)    33/50 (66%)        1.1m      6.8m
burst 10m     39/50 (78%)    37/50 (74%)     47/50 (94%)    45/50 (90%)        1.1m      6.5m
```

Prediction by prediction:

1. Control within 3 campaigns: **wrong.** median/MAD 39, mean/std 45.
2. median/MAD independent of the contamination: **held.** 39/50 in every arm.
3. mean/std falls as the contamination grows: **partly held.** It collapses at 2M (18% against
   78%, a 60-point gap) and 4M (0%), and is later at 250k–1M (1.5 → 4.7 min). But it does not
   fall monotonically: at 250k–1M it catches *more* than its own control.
4. `burst` behaves like a print of 1–2M: **wrong.** mean/std 74% against median/MAD 78%.
5. Smaller gap on the secondary metric: **held.**

Refutation criterion: at X = 2M the gap is 60 points, so the claim is supported for a single
large print; in `burst` the gap is 4 points, so it is **not** supported for the more realistic
short-campaign contamination at default thresholds.

Design note that turned out wrong: the contamination never fired an event (0/50 in every arm),
because 1.5 hours into the session the pair has about 18 closed windows and `minBaseline` is 24.

### Exploratory follow-up (not pre-registered)

Why does median/MAD miss 11 targets in every arm, and why does mean/std improve with a
small contamination? Every one of those misses (11 for median/MAD, 5 for mean/std in control)
has a NET_FLOW_ANOMALY for the same pair in the two hours before the target: a stray large
print, reported correctly, that starts the 2-hour cooldown. A moderately inflated std stops
mean/std from reporting those prints, so fewer cooldowns collide with the target.

Rerunning with the cooldown disabled (`cooldownMs: 0`) for both methods isolates the z-score:

```
              target caught by NET_FLOW_ANOMALY    target caught by any flow rule     median delay
arm              median/MAD        mean/std        median/MAD        mean/std     median/MAD  mean/std
control       50/50 (100%)   50/50 (100%)    50/50 (100%)   50/50 (100%)       0.8m      1.1m
print 0.5M    50/50 (100%)   50/50 (100%)    50/50 (100%)   50/50 (100%)       0.8m      2.3m
print 1M      50/50 (100%)   50/50 (100%)    50/50 (100%)   50/50 (100%)       0.8m      4.7m
print 2M      50/50 (100%)    9/50 (18%)     50/50 (100%)   37/50 (74%)        0.8m      7.1m
print 4M      50/50 (100%)    0/50 (0%)      50/50 (100%)   33/50 (66%)        0.8m      6.8m
burst 10m     50/50 (100%)   37/50 (74%)     50/50 (100%)   45/50 (90%)        0.9m      6.5m
```

With the cooldown out of the way, the mechanism in `robustStats.ts` shows up clearly:
median/MAD is unaffected, mean/std gets slower as the contamination grows and then stops
seeing the campaign. In this engine, however, the cooldown changes detection more than the
choice of z-score does, in both scenarios. A cooldown that does not let a one-window print
block a later sustained flow is an open design question.
