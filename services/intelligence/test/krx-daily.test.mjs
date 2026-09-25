import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseKrxDaily,
  kindOf,
  assertSession,
  createKrxFetcher,
  sessionDatesBetween,
} from '../src/trading/krx-daily.mjs';

const row = (changes = {}) => ({
  BAS_DD: '20220103',
  ISU_CD: '005930',
  ISU_NM: '삼성전자',
  MKT_NM: 'KOSPI',
  SECT_TP_NM: '',
  TDD_CLSPRC: '78,600',
  CMPPREVDD_PRC: '600',
  FLUC_RT: '0.77',
  TDD_OPNPRC: '78,800',
  TDD_HGPRC: '79,000',
  TDD_LWPRC: '78,200',
  ACC_TRDVOL: '13,502,112',
  ACC_TRDVAL: '1,060,864,459,900',
  MKTCAP: '469,204,632,000,000',
  LIST_SHRS: '5,969,782,550',
  ...changes,
});

test('comma-grouped numbers are read as numbers and the date becomes a calendar date', () => {
  const [bar] = parseKrxDaily({ OutBlock_1: [row()] }, 'KOSPI');
  assert.equal(bar.symbol, '005930.KS');
  assert.equal(bar.issueCode, '005930');
  assert.equal(bar.sessionDate, '2022-01-03');
  assert.equal(bar.close, 78600);
  assert.equal(bar.open, 78800);
  assert.equal(bar.volume, 13502112);
  assert.equal(bar.tradingValue, 1060864459900);
  assert.equal(bar.listedShares, 5969782550);
  assert.equal(bar.kind, 'common');
  assert.equal(bar.board, null);
});

test('KOSDAQ rows take the other suffix so the two boards never collide', () => {
  const [bar] = parseKrxDaily(
    {
      OutBlock_1: [
        row({
          ISU_CD: '060310',
          ISU_NM: '3S',
          MKT_NM: 'KOSDAQ',
          SECT_TP_NM: '벤처기업부',
        }),
      ],
    },
    'KOSDAQ',
  );
  assert.equal(bar.symbol, '060310.KQ');
  assert.equal(bar.market, 'KOSDAQ');
  assert.equal(bar.board, '벤처기업부');
});

test('a line that is not a common share is labelled rather than dropped', () => {
  assert.equal(kindOf('삼성전자'), 'common');
  assert.equal(kindOf('삼성전자우'), 'preferred');
  assert.equal(kindOf('CJ제일제당 우'), 'preferred');
  assert.equal(kindOf('현대차2우B'), 'preferred');
  assert.equal(kindOf('교보10호기업인수목적'), 'spac');
  assert.equal(kindOf('하나금융17호스팩'), 'spac');
  assert.equal(kindOf('신한알파리츠'), 'reit');
  // Names that merely end in the same syllable are not preferred lines.
  assert.equal(kindOf('우리금융지주'), 'common');
  assert.equal(kindOf('대우건설'), 'common');
});

test('rows without a usable code, date or price are skipped instead of stored as zero', () => {
  const bars = parseKrxDaily(
    {
      OutBlock_1: [
        row(),
        row({ ISU_CD: 'ABC' }),
        row({ TDD_CLSPRC: '' }),
        row({ TDD_CLSPRC: '0' }),
        row({ BAS_DD: '2022' }),
      ],
    },
    'KOSPI',
  );
  assert.equal(bars.length, 1);
});

test('an error payload is raised rather than read as an empty session', () => {
  assert.throws(
    () =>
      parseKrxDaily(
        { respCode: '401', respMsg: 'Unauthorized API Call' },
        'KOSPI',
      ),
    /401/,
  );
  assert.throws(() => parseKrxDaily({}, 'KOSPI'), /OutBlock_1/);
  assert.throws(
    () => parseKrxDaily({ OutBlock_1: [] }, 'NASDAQ'),
    /알 수 없는 시장/,
  );
});

test('a holiday is an empty list, which is an answer and not a failure', () => {
  assert.deepEqual(parseKrxDaily({ OutBlock_1: [] }, 'KOSPI'), []);
});

test('a response for a different session is refused before it can be stored', () => {
  const bars = parseKrxDaily({ OutBlock_1: [row()] }, 'KOSPI');
  assert.deepEqual(assertSession(bars, '2022-01-03'), bars);
  assert.throws(() => assertSession(bars, '2022-01-04'), /다른 날짜/);
});

test('the fetcher sends the key as a header and the session without dashes', async () => {
  const calls = [];
  const fetchDay = createKrxFetcher({
    authKey: 'test-key',
    baseUrl: 'https://example.test/apis',
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return {
        ok: true,
        status: 200,
        text: async () => JSON.stringify({ OutBlock_1: [row()] }),
      };
    },
  });
  const bars = await fetchDay('2022-01-03', 'KOSPI');
  assert.equal(bars.length, 1);
  assert.equal(
    calls[0].url,
    'https://example.test/apis/sto/stk_bydd_trd?basDd=20220103',
  );
  assert.equal(calls[0].init.headers.AUTH_KEY, 'test-key');
});

test('a rate limit is flagged so a run pauses instead of burning its attempts', async () => {
  const fetchDay = createKrxFetcher({
    authKey: 'k',
    fetchImpl: async () => ({ ok: false, status: 429, text: async () => '' }),
  });
  await assert.rejects(
    () => fetchDay('2022-01-03', 'KOSPI'),
    (error) => error.rateLimited === true,
  );
});

test('the fetcher refuses to run without a key', () => {
  assert.throws(() => createKrxFetcher({ authKey: '' }), /KRX_AUTH_KEY/);
});

test('weekends are never requested; weekdays including holidays are', () => {
  // 2022-01-01 is a Saturday; the 3rd is the first weekday.
  const dates = sessionDatesBetween('2022-01-01', '2022-01-10');
  assert.deepEqual(dates, [
    '2022-01-03',
    '2022-01-04',
    '2022-01-05',
    '2022-01-06',
    '2022-01-07',
    '2022-01-10',
  ]);
  assert.deepEqual(sessionDatesBetween('2022-01-08', '2022-01-09'), []);
});
