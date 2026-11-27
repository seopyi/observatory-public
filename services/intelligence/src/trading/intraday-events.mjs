import {
  marketNews,
  marketEventsForStocks,
  marketEventCoverage,
} from './market-events-store.mjs';
import { readEventInputs } from './event-intelligence-store.mjs';
import { marketItemMatchBasis } from './event-linking.mjs';
import { assessEventRisk } from './event-risk.mjs';
import {
  assessEventIntelligence,
  eventEntryAllowedNow,
} from './event-intelligence.mjs';

export async function readIntradayEventContext(pool, assets, now) {
  const symbols = assets.map((a) => a.symbol);
  const [news, events, coverage, inputs] = await Promise.all([
    marketNews(pool),
    marketEventsForStocks(
      pool,
      symbols.filter((s) => /^\d{6}\./.test(s)).map((s) => s.slice(0, 6)),
      symbols,
    ),
    marketEventCoverage(pool, now),
    readEventInputs(pool, symbols, now),
  ]);
  return { symbols, news, events, coverage, inputs, knownAt: now };
}

export function enrichIntradayEvents(asset, context, previous, now) {
  const instrument = {
    ...asset,
    stockCode: asset.currency === 'KRW' ? asset.symbol.slice(0, 6) : null,
  };
  const items = [
    ...new Map(
      [...context.events, ...context.news].flatMap((item) => {
        const matchBasis = marketItemMatchBasis(item, instrument);
        return matchBasis ? [[item.id, { ...item, matchBasis }]] : [];
      }),
    ).values(),
  ];
  const facts = context.inputs.facts.get(asset.symbol) ?? [];
  for (const item of items)
    item.facts = [
      ...(item.facts ?? []),
      ...facts.filter(
        (f) =>
          ['consensus', 'previous'].includes(f.role) ||
          f.eventId === item.id ||
          f.eventId === item.eventKey,
      ),
    ];
  const coverage =
    asset.currency === 'KRW'
      ? context.coverage
      : context.inputs.coverage.find(
          (s) => s.role === 'stock-disclosure' && s.symbol === asset.symbol,
        );
  instrument.eventRisk = assessEventRisk(items, coverage, now);
  instrument.eventIntelligence = assessEventIntelligence({
    instrument,
    items,
    previousEvents: previous?.eventIntelligence?.events ?? [],
    schedules: context.inputs.schedules,
    coverage: context.inputs.coverage,
    eventRisk: instrument.eventRisk,
    now,
  });
  instrument.eventContextRequired = true;
  instrument.eventContextKnownAt = new Date(context.knownAt).toISOString();
  return instrument;
}

export function intradayEventBlockers(asset, now, required = false) {
  const reasons = [];
  if (asset?.halted || asset?.eventRisk?.status === 'blocked')
    reasons.push('halt_or_confirmed_event');
  if (required || asset?.eventContextRequired) {
    const known = Date.parse(asset?.eventContextKnownAt ?? '');
    if (
      !asset?.eventIntelligence ||
      !(known <= now && now - known <= 60000) ||
      !eventEntryAllowedNow(asset, now)
    )
      reasons.push('event_context_unavailable_or_restricted');
    if (asset?.eventRisk?.status !== 'clear')
      reasons.push('event_coverage_not_clear');
  }
  return reasons;
}
