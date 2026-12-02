import { test } from 'node:test';
import assert from 'node:assert/strict';
import { RollingStats } from '../src/robustStats.js';
import { FlowTracker } from '../src/flowTracker.js';
import { EventEngine, type FlowEvent, type Trade } from '../src/eventEngine.js';
import { evaluate } from '../src/evaluate.js';
import { generateSession } from '../src/syntheticFeed.js';

const never = () => false;

test('robust z ignores a single outlier that inflates the classic z baseline', () => {
  const s = new RollingStats(100);
  for (let i = 0; i < 50; i++) s.push(i % 2 ? 10 : -10);
  s.push(10_000); // one huge print in the history
  // A new value of 200 is unusual relative to typical ±10 flow.
  assert.ok(s.robustZ(200) > 5, `robust z ${s.robustZ(200)}`);
  assert.ok(s.zscore(200) < 1, `classic z ${s.zscore(200)}`);
});

test('robust z is 0 when MAD is 0 (no spread to score against)', () => {
  const s = new RollingStats(10);
  for (let i = 0; i < 10; i++) s.push(0);
  assert.equal(s.robustZ(1_000_000), 0);
});

test('median and MAD caches are invalidated on push', () => {
  const s = new RollingStats(5);
  [1, 2, 3].forEach((v) => s.push(v));
  assert.equal(s.median, 2);
  s.push(100);
  s.push(101);
  assert.equal(s.median, 3);
});

test('windows roll on trade timestamps, so historical replays build a baseline', () => {
  const f = new FlowTracker(60_000);
  const t0 = Date.UTC(2020, 0, 1); // far in the past: wall-clock windows would never close
  for (let w = 0; w < 10; w++) f.addTrade(t0 + w * 60_000, 'AAA', 100, 'B1', 'B2');
  f.addTrade(t0 + 10 * 60_000, 'AAA', 100, 'B1', 'B2');
  assert.notEqual(f.liveZscore('B1', 'AAA', 6), null);
});

function engineWith(events: FlowEvent[], thresholds = {}) {
  const e = new EventEngine({ suppress: never, thresholds });
  e.on('event', (ev: FlowEvent) => events.push(ev));
  return e;
}

function warmSizes(e: EventEngine, ts: number) {
  for (let i = 0; i < 60; i++) e.onTrade({ ts: ts + i, symbol: 'AAA', price: 100, size: 100, buyer: 'B1', seller: 'B2' });
}

test('block trade needs both the size ratio AND the TL notional', () => {
  const events: FlowEvent[] = [];
  const e = engineWith(events);
  warmSizes(e, 0);
  // 100× median but only 1M TL → not a block.
  e.onTrade({ ts: 100, symbol: 'AAA', price: 100, size: 10_000, buyer: 'B3', seller: 'B4' });
  assert.equal(events.filter((x) => x.type === 'BLOCK_TRADE').length, 0);
  // 1000× median and 10M TL → block.
  e.onTrade({ ts: 200, symbol: 'AAA', price: 100, size: 100_000, buyer: 'B3', seller: 'B4' });
  const blocks = events.filter((x) => x.type === 'BLOCK_TRADE');
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].reason, /median size/);
});

test('cooldown suppresses repeats of the same (type, broker, symbol)', () => {
  const events: FlowEvent[] = [];
  const e = engineWith(events);
  warmSizes(e, 0);
  const big: Trade = { ts: 1_000, symbol: 'AAA', price: 100, size: 100_000, buyer: 'B3', seller: 'B4' };
  e.onTrade(big);
  e.onTrade({ ...big, ts: 2_000 });
  e.onTrade({ ...big, ts: 2_000, buyer: 'B5' }); // different broker → not a repeat
  assert.equal(events.filter((x) => x.type === 'BLOCK_TRADE').length, 2);
});

test('malformed and self-crossing trades are ignored', () => {
  const events: FlowEvent[] = [];
  const e = engineWith(events, { blockRatio: 0, minBlockTl: 0 });
  warmSizes(e, 0);
  const before = events.length;
  e.onTrade({ ts: 1, symbol: 'AAA', price: NaN, size: 100, buyer: 'B1', seller: 'B2' });
  e.onTrade({ ts: 2, symbol: 'AAA', price: 100, size: -5, buyer: 'B1', seller: 'B2' });
  e.onTrade({ ts: 3, symbol: 'AAA', price: 100, size: 100, buyer: 'B1', seller: 'B1' });
  assert.equal(events.length, before);
});

test('every event explains itself', () => {
  const r = evaluate(generateSession({ seed: 1, durationMs: 4 * 3_600_000 }));
  assert.ok(r.events.length > 0);
  for (const ev of r.events) assert.ok(ev.reason.length > 20, ev.title);
});

test('same seed → identical session and results (reproducible)', () => {
  const a = evaluate(generateSession({ seed: 9, durationMs: 4 * 3_600_000 }));
  const b = evaluate(generateSession({ seed: 9, durationMs: 4 * 3_600_000 }));
  assert.deepEqual(a.byType, b.byType);
  assert.equal(a.detected, b.detected);
});

test('end to end: injected campaigns are detected on a seeded session', () => {
  const session = generateSession({ seed: 3 });
  const r = evaluate(session);
  assert.equal(r.campaigns, 4);
  assert.ok(r.detected >= 3, `detected ${r.detected}/4`);
});
