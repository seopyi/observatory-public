import test from 'node:test';
import assert from 'node:assert/strict';
import { marketItemMatchBasis } from '../src/trading/event-linking.mjs';

test('an exact disclosure stock code links without reading the title', () => {
  assert.equal(
    marketItemMatchBasis(
      { stockCode: '005930', title: '정정 공시' },
      { stockCode: '005930', name: '삼성전자', symbol: '005930.KS' },
    ),
    'stock-code',
  );
});

test('a whole Korean company name and a stripped US listing name can link news', () => {
  assert.equal(
    marketItemMatchBasis(
      { title: '삼성전자 공급망 점검' },
      { name: '삼성전자', symbol: '005930.KS' },
    ),
    'company-name',
  );
  assert.equal(
    marketItemMatchBasis(
      { title: 'Nvidia launches its next chip' },
      { name: 'NVIDIA Corporation - Common Stock', symbol: 'NVDA' },
    ),
    'company-name',
  );
});

test('company names use word boundaries instead of matching inside another word', () => {
  assert.equal(
    marketItemMatchBasis(
      { title: 'Pineapple harvest reaches a record' },
      { name: 'Apple Inc. - Common Stock', symbol: 'AAPL' },
    ),
    null,
  );
});

test('only explicit ticker notation links a title by symbol', () => {
  const instrument = {
    name: 'Advanced Micro Devices, Inc. - Common Stock',
    symbol: 'AMD',
  };
  assert.equal(
    marketItemMatchBasis(
      { title: 'Analysts revisit $AMD outlook' },
      instrument,
    ),
    'ticker-tag',
  );
  assert.equal(
    marketItemMatchBasis({ title: 'Analysts revisit AMD outlook' }, instrument),
    null,
  );
});

test('short symbols never become ambiguous ticker matches', () => {
  assert.equal(
    marketItemMatchBasis(
      { title: 'Why (BE) is written in this sentence' },
      { name: 'Unrelated issuer', symbol: 'BE' },
    ),
    null,
  );
});
