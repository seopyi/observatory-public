import test from 'node:test';
import assert from 'node:assert/strict';
import {
  listUrl,
  monthWindows,
  parseListPage,
} from '../src/trading/dart-history.mjs';

void test('month windows cover the range exactly and clip both ends', () => {
  const windows = monthWindows('2024-01-15', '2024-03-10');
  assert.deepEqual(windows, [
    { month: '2024-01-01', begin: '2024-01-15', end: '2024-01-31' },
    { month: '2024-02-01', begin: '2024-02-01', end: '2024-02-29' },
    { month: '2024-03-01', begin: '2024-03-01', end: '2024-03-10' },
  ]);
  assert.equal(monthWindows('2022-01-01', '2026-09-18').length, 57);
  assert.deepEqual(
    monthWindows('2025-12-01', '2026-01-31').map((w) => w.month),
    ['2025-12-01', '2026-01-01'],
  );
});

void test('the list request names one month, one market and one page', () => {
  const url = new URL(
    listUrl('k'.repeat(40), {
      begin: '2024-02-01',
      end: '2024-02-29',
      corpCls: 'K',
      page: 3,
    }),
  );
  assert.equal(url.searchParams.get('bgn_de'), '20240201');
  assert.equal(url.searchParams.get('end_de'), '20240229');
  assert.equal(url.searchParams.get('corp_cls'), 'K');
  assert.equal(url.searchParams.get('page_no'), '3');
  assert.equal(url.searchParams.get('page_count'), '100');
});

void test('a page keeps well-formed filings and a failure is never an empty month', () => {
  const parsed = parseListPage({
    status: '000',
    total_count: 2,
    total_page: 1,
    list: [
      {
        rcept_no: '20240315000123',
        rcept_dt: '20240315',
        corp_code: '00126380',
        corp_name: '삼성전자',
        corp_cls: 'Y',
        stock_code: '005930',
        report_nm: '주요사항보고서(자기주식취득결정) ',
        flr_nm: '삼성전자',
        rm: '유',
      },
      {
        rcept_no: 'broken',
        rcept_dt: '20240315',
        corp_code: 'x',
        report_nm: 'x',
      },
    ],
  });
  assert.equal(parsed.totalCount, 2);
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].rceptDt, '2024-03-15');
  assert.equal(parsed.rows[0].stockCode, '005930');
  assert.equal(parsed.rows[0].reportNm, '주요사항보고서(자기주식취득결정)');
  assert.deepEqual(
    parseListPage({ status: '013', message: '조회된 데이타가 없습니다.' }),
    {
      rows: [],
      totalCount: 0,
      totalPages: 0,
    },
  );
  assert.throws(() => parseListPage({ status: '800', message: '점검' }), /800/);
});
