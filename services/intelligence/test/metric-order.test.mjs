import assert from 'node:assert/strict';
import test from 'node:test';
import { prioritizeMetricRows } from '../src/metric-order.mjs';

test('puts useful dashboard metrics ahead of the remaining ECB currencies', () => {
  const rows = [
    { metric_key: 'ecb_eur_aud', label: 'ECB EUR/AUD reference rate' },
    { metric_key: 'ecb_eur_cny', label: 'ECB EUR/CNY reference rate' },
    {
      metric_key: 'us_total_public_debt',
      label: 'U.S. total public debt outstanding',
    },
    { metric_key: 'ecb_eur_krw', label: 'ECB EUR/KRW reference rate' },
    { metric_key: 'krx_코스닥', label: '코스닥 closing index' },
    { metric_key: 'ecb_eur_jpy', label: 'ECB EUR/JPY reference rate' },
    { metric_key: 'krx_코스피', label: '코스피 closing index' },
    { metric_key: 'ecb_eur_usd', label: 'ECB EUR/USD reference rate' },
  ];

  assert.deepEqual(
    prioritizeMetricRows(rows).map((row) => row.metric_key),
    [
      'krx_코스피',
      'krx_코스닥',
      'ecb_eur_usd',
      'ecb_eur_krw',
      'us_total_public_debt',
      'ecb_eur_jpy',
      'ecb_eur_cny',
      'ecb_eur_aud',
    ],
  );
});

test('does not mutate rows and preserves input order for equal-priority metrics', () => {
  const rows = [
    { metric_key: 'ecb_eur_cad', label: 'CAD' },
    { metric_key: 'ecb_eur_chf', label: 'CHF' },
  ];

  const result = prioritizeMetricRows(rows);

  assert.notEqual(result, rows);
  assert.deepEqual(result, rows);
});
