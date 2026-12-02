import { EventEngine, type EngineOptions, type FlowEvent } from './eventEngine.js';
import type { Session } from './syntheticFeed.js';

export interface Evaluation {
  events: FlowEvent[];
  byType: Record<string, number>;
  campaigns: number;
  /** Campaigns with at least one matching NET_FLOW_ANOMALY or CONCENTRATION event. */
  detected: number;
  /** Minutes from campaign start to its first matching event (detected campaigns only). */
  delaysMin: number[];
  /** Flow events explained by a stray large print (a real, if brief, net flow). */
  fromLargePrints: number;
  /**
   * Flow events by another broker in a campaign's symbol, while it runs, on the opposite side.
   * The campaign has to trade with someone; a counterparty that absorbs much of it has a real net flow.
   */
  fromCounterparty: number;
  /** Flow events explained by none of the above. */
  spurious: number;
}

/** A window's flow is reported up to one window after the trades that caused it. */
const WINDOW_GRACE_MS = 5 * 60_000;

/** Replays a session through the engine and scores its events against the injected ground truth. */
export function evaluate(session: Session, opts: EngineOptions = {}): Evaluation {
  const engine = new EventEngine(opts);
  const events: FlowEvent[] = [];
  engine.on('event', (e: FlowEvent) => events.push(e));
  for (const t of session.trades) engine.onTrade(t);

  const byType: Record<string, number> = {};
  for (const e of events) byType[e.type] = (byType[e.type] ?? 0) + 1;

  const flowEvents = events.filter((e) => e.type !== 'BLOCK_TRADE');
  const campaignOf = (e: FlowEvent) => session.campaigns.find((c) =>
    c.broker === e.broker && c.symbol === e.symbol && e.ts >= c.start && e.ts <= c.end + WINDOW_GRACE_MS);
  const fromPrint = (e: FlowEvent) => session.largePrints.some((p) =>
    p.symbol === e.symbol && (p.buyer === e.broker || p.seller === e.broker) &&
    e.ts >= p.ts && e.ts <= p.ts + WINDOW_GRACE_MS);

  const delaysMin: number[] = [];
  let detected = 0;
  for (const c of session.campaigns) {
    const first = flowEvents.find((e) => campaignOf(e) === c);
    if (first) {
      detected++;
      delaysMin.push((first.ts - c.start) / 60_000);
    }
  }
  // CONCENTRATION is buy-side only; NET_FLOW_ANOMALY carries its sign in detail.netLots.
  const isBuying = (e: FlowEvent) => e.type === 'CONCENTRATION' || Number(e.detail.netLots) > 0;
  const counterpartyOf = (e: FlowEvent) => session.campaigns.some((c) =>
    c.symbol === e.symbol && c.broker !== e.broker && e.ts >= c.start && e.ts <= c.end + WINDOW_GRACE_MS &&
    (c.side === 'buy') !== isBuying(e));

  let fromLargePrints = 0;
  let fromCounterparty = 0;
  let spurious = 0;
  for (const e of flowEvents) {
    if (campaignOf(e)) continue;
    if (fromPrint(e)) fromLargePrints++;
    else if (counterpartyOf(e)) fromCounterparty++;
    else spurious++;
  }
  return {
    events, byType, campaigns: session.campaigns.length, detected, delaysMin, fromLargePrints, fromCounterparty, spurious,
  };
}
