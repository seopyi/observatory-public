import test from 'node:test';
import assert from 'node:assert/strict';
import {
  intradayFeatures,
  additionalIntradayHypotheses,
  INTRADAY_STRATEGIES,
} from '../src/trading/intraday-strategies.mjs';
import { intradaySetups } from '../src/trading/intraday-engine.mjs';
import {
  summarizeIntradayExecution,
  intradayExecutionEvidence,
} from '../src/trading/intraday-review.mjs';

const start = Date.parse('2026-10-06T00:00:00Z'),
  at = start + 21 * 60000 + 5000;
export function trendBars() {
  const bars = Array.from({ length: 21 }, (_, i) => ({
    at: new Date(start + i * 60000).toISOString(),
    open: 999 + i,
    high: 1001 + i,
    low: 998 + i,
    close: 1000 + i,
    volume: 100000,
    exactVwap: 990,
  }));
  Object.assign(bars[19], { open: 1018, low: 1014, high: 1020, close: 1018 });
  Object.assign(bars[20], {
    open: 1018,
    low: 1018,
    high: 1021,
    close: 1020,
    volume: 200000,
  });
  return bars;
}
void test('completed-bar math admits a trend pullback with recorded EMA, ATR, relative volume and support', () => {
  const bars = trendBars(),
    f = intradayFeatures(bars);
  assert.ok(f.fast > f.slow);
  assert.ok(f.slow > f.previousSlow);
  assert.equal(f.rvol, 2);
  assert.ok(f.atr14 > 0);
  const hypothesis = additionalIntradayHypotheses(bars).find(
    (r) => r.strategyId === 'intraday-ema-pullback',
  );
  assert.ok(hypothesis);
  assert.ok(hypothesis.stopPrice < 1020);
  const a = {
    symbol: '123456.KQ',
    currency: 'KRW',
    market: 'KR',
    exchange: 'KRX',
    price: 1020,
    at: new Date(at).toISOString(),
    bid: 1019,
    ask: 1021,
    bars,
  };
  const setups = intradaySetups(a, at);
  assert.deepEqual(
    setups.map((s) => s.strategyId),
    ['intraday-ema-pullback'],
  );
  assert.deepEqual(
    intradaySetups(
      {
        ...a,
        bars: [
          ...bars,
          {
            ...bars.at(-1),
            at: new Date(at + 60000).toISOString(),
            close: 2000,
            high: 2001,
          },
        ],
      },
      at,
    ),
    setups,
    'an unfinished future candle cannot change a signal',
  );
  assert.equal(
    additionalIntradayHypotheses(bars.filter((_, i) => i !== 10)).length,
    0,
  );
  assert.equal(
    intradayFeatures(bars.map((b, i) => (i === 20 ? { ...b, high: 1000 } : b))),
    null,
  );
});
void test('range recovery and panic recovery are separate research hypotheses and never enabled paper strategies', () => {
  const range = trendBars().map((b) => ({
    ...b,
    open: 1000,
    high: 1002,
    low: 998,
    close: 1000,
  }));
  Object.assign(range[19], { open: 994, high: 1000, low: 987, close: 990 });
  Object.assign(range[20], { open: 991, high: 994, low: 988, close: 992 });
  assert.ok(
    additionalIntradayHypotheses(range).some(
      (r) => r.strategyId === 'intraday-range-reversion',
    ),
  );
  const panic = trendBars().map((b, i) => ({
    ...b,
    open: 1031 - i * 1.5,
    high: 1033 - i * 1.5,
    low: 1028 - i * 1.5,
    close: 1030 - i * 1.5,
  }));
  Object.assign(panic[19], { open: 1002, high: 1004, low: 997, close: 1000 });
  Object.assign(panic[20], { open: 1003, high: 1007, low: 997, close: 1005 });
  assert.ok(
    additionalIntradayHypotheses(panic).some(
      (r) => r.strategyId === 'intraday-panic-rebound',
    ),
  );
  assert.equal(INTRADAY_STRATEGIES.filter((s) => s.mode === 'paper').length, 3);
  assert.equal(
    INTRADAY_STRATEGIES.find((s) => s.id === 'intraday-news-reaction').mode,
    'awaiting-feed',
  );
});
void test('broker review separates accepted orders, actual fills and closed gross results from shadow results and policy versions', () => {
  const meta = {
    strategyId: 'intraday-orb',
    policyVersion: 'multi-v2',
    configurationKey: 'A',
    currency: 'KRW',
    sessionDate: '2026-10-06',
  };
  const entry = {
    clientOrderId: 'buy',
    leg: 'entry',
    state: 'filled',
    brokerOrderId: 'kis-1',
    submitAttempts: 1,
    limitPrice: 100,
    history: [
      { to: 'submitting', at: new Date(start).toISOString() },
      { to: 'accepted', at: new Date(start + 1000).toISOString() },
    ],
  };
  const t = {
    ...meta,
    id: 'trade',
    status: 'closed',
    orders: [entry, { clientOrderId: 'sell', leg: 'exit', state: 'filled' }],
    executions: [
      {
        clientOrderId: 'buy',
        quantity: 1,
        price: 100,
        fee: 0,
        at: new Date(start + 2000).toISOString(),
        observationTimePolicy: 'kis-execution-receipt-v2',
      },
      {
        clientOrderId: 'sell',
        quantity: 1,
        price: 103,
        fee: 0,
        at: new Date(at).toISOString(),
      },
    ],
  };
  const fakeShadow = {
    ...meta,
    id: 'shadow',
    status: 'closed',
    orders: [],
    executions: [],
    filledAt: new Date(at).toISOString(),
    outcome: { actualBrokerFill: false, netR: 100 },
  };
  const review = summarizeIntradayExecution(
    {
      trades: [t, fakeShadow],
      observations: [
        { ...meta, accepted: true },
        {
          ...meta,
          policyVersion: 'v1',
          configurationKey: 'old',
          accepted: true,
        },
      ],
      decisions: [{ ...meta, reasons: ['market_selloff'] }],
    },
    at,
  );
  const g = review.groups.find((g) => g.configurationKey === 'A');
  assert.equal(g.signals, 1);
  assert.equal(g.submitted, 1);
  assert.equal(g.acknowledged, 1);
  assert.equal(g.filled, 1);
  assert.equal(g.closed, 1);
  assert.equal(g.grossRealizedPnl, 3);
  assert.equal(g.averageAckLatencyMs, 1000);
  assert.equal(g.averageFillObservationLatencyMs, 2000);
  assert.equal(g.netExpectedReturn, null);
  assert.equal(g.profitabilityVerified, false);
  assert.equal(review.groups.length, 2);
  assert.equal(review.automaticPromotion, false);
});

void test('review excludes successful acknowledgements from blockers, preserves prior blocking history and marks old observation latency unverified', () => {
  const meta = {
    strategyId: 'intraday-ema-pullback',
    policyVersion: 'multi-v2',
    configurationKey: 'A',
    currency: 'KRW',
    sessionDate: '2026-10-06',
  };
  const review = summarizeIntradayExecution(
    {
      decisions: [
        {
          ...meta,
          stage: 'submitted',
          reasons: ['broker_order_accepted'],
          history: [
            {
              stage: 'blocked',
              reasons: ['ask_above_entry_ceiling', 'ask_above_entry_ceiling'],
            },
            { stage: 'submitted', reasons: ['broker_order_accepted'] },
          ],
        },
        {
          ...meta,
          stage: 'expired',
          reasons: ['one_share_risk_budget'],
          history: [
            {
              stage: 'blocked',
              reasons: ['one_share_risk_budget', 'quantity_below_one'],
            },
            { stage: 'blocked', reasons: ['market_reference_missing'] },
          ],
        },
      ],
      trades: [
        {
          ...meta,
          status: 'open',
          orders: [
            {
              clientOrderId: 'buy',
              leg: 'entry',
              history: [
                { to: 'submitting', at: new Date(start).toISOString() },
              ],
            },
          ],
          executions: [
            {
              clientOrderId: 'buy',
              quantity: 1,
              price: 100,
              at: new Date(start + 2000).toISOString(),
            },
          ],
        },
      ],
    },
    at,
  );
  const g = review.groups[0];
  assert.deepEqual(g.blocks, {
    ask_above_entry_ceiling: 1,
    one_share_risk_budget: 1,
    quantity_below_one: 1,
    market_reference_missing: 1,
  });
  assert.equal(g.decisions, 2);
  assert.equal(g.filled, 1);
  assert.equal(g.averageFillObservationLatencyMs, null);
  assert.equal(g.unverifiedFillObservationTimes, 1);
});

void test('legacy evidence with missing dates is preserved as partial metadata instead of inventing a current-session signal', () => {
  const evidence = intradayExecutionEvidence({
    brokerPaper: {
      orders: [],
      executions: [],
      intraday: {
        trades: [
          {
            id: 'legacy',
            symbol: '123456.KQ',
            currency: 'KRW',
            status: 'expired',
          },
        ],
        executionDecisions: [
          { id: 'legacy-decision', symbol: 'AAPL', reasons: [] },
        ],
      },
    },
  });
  assert.equal(evidence.trades[0].sessionDate, null);
  assert.equal(evidence.decisions[0].sessionDate, null);
  assert.equal(evidence.trades[0].metadataCoverage, 'legacy-partial');
});

void test('US observations of domestic paper strategies remain research and cannot be mistaken for an enabled US paper trial', () => {
  const review = summarizeIntradayExecution(
    {
      observations: [
        {
          sessionDate: '2026-10-06',
          strategyId: 'intraday-orb',
          policyVersion: 'v2',
          configurationKey: 'test',
          currency: 'USD',
          accepted: true,
        },
      ],
    },
    at,
  );
  assert.equal(review.groups[0].mode, 'research');
  assert.ok(review.groups[0].proposals.some((p) => p.kind === 'research_only'));
});
