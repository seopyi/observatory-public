import { createHash } from 'node:crypto';
import { withTransaction } from '../db.mjs';

export const FINANCIAL_SOURCE = 'dart-financial-statements';
export const FINANCIAL_PARSER = 'dart-financials-v1';
const numeric = (v) => {
  const s = String(v ?? '')
    .replaceAll(',', '')
    .trim();
  return /^-?\d+(?:\.\d+)?$/.test(s) ? Number(s) : null;
};
const date = (s) => {
  const m = /^(20\d{2})[.-](\d{2})[.-](\d{2})$/.exec(s.trim());
  if (!m) return null;
  const d = `${m[1]}-${m[2]}-${m[3]}`;
  return new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d ? d : null;
};
function period(s) {
  const parts = String(s ?? '').split(/\s*[~～]\s*/);
  if (parts.length !== 2) return null;
  const start = date(parts[0]),
    end = date(parts[1]);
  return start && end && start < end ? { start, end } : null;
}
const numberAt = (rows, name, field, section) => {
  const values = rows.filter(
    (r) => r.account_nm === name && r.sj_div === section,
  );
  return values.length === 1 ? numeric(values[0][field]) : null;
};

// Major-account dates define the cumulative income period. The separate
// 3-month amount is deliberately unused. CF is accepted only from the SAME
// filing and reporting scope; absent/ambiguous accounts stay null.
export function parseDartFinancials(
  majorBody,
  fullBody,
  { symbol, companyCode, year, reportCode, filingId },
) {
  const major =
    typeof majorBody === 'string' ? JSON.parse(majorBody) : majorBody;
  const full = typeof fullBody === 'string' ? JSON.parse(fullBody) : fullBody;
  if (major.status === '013') return null;
  if (major.status !== '000' || !Array.isArray(major.list))
    throw new Error('invalid_financial_response');
  const rows = major.list;
  if (
    rows.some(
      (r) =>
        r.stock_code !== symbol.slice(0, 6) ||
        r.corp_code !== companyCode ||
        r.bsns_year !== year ||
        r.reprt_code !== reportCode ||
        r.rcept_no !== filingId ||
        r.currency !== 'KRW',
    )
  )
    throw new Error('financial_identity_mismatch');
  const scope = rows.some((r) => r.fs_div === 'CFS') ? 'CFS' : 'OFS';
  const selected = rows.filter((r) => r.fs_div === scope);
  const income = selected.filter(
    (r) => r.sj_div === 'IS' && ['매출액', '영업이익'].includes(r.account_nm),
  );
  const current = income.map((r) => period(r.thstrm_dt));
  const previous = income.map((r) => period(r.frmtrm_dt));
  if (
    income.length !== 2 ||
    current.some((p) => !p) ||
    previous.some((p) => !p) ||
    new Set(current.map(JSON.stringify)).size !== 1 ||
    new Set(previous.map(JSON.stringify)).size !== 1
  )
    throw new Error('financial_period_ambiguous');
  const p = current[0],
    prior = previous[0];
  const month = { 11013: '03', 11012: '06', 11014: '09', 11011: '12' }[
    reportCode
  ];
  if (
    p.start !== `${year}-01-01` ||
    p.end.slice(0, 7) !== `${year}-${month}` ||
    prior.start !== `${Number(year) - 1}-01-01` ||
    prior.end.slice(5) !== p.end.slice(5)
  )
    throw new Error('financial_fiscal_period_unsupported');
  const annual = reportCode === '11011';
  const curField = annual ? 'thstrm_amount' : 'thstrm_add_amount';
  const prevField = annual ? 'frmtrm_amount' : 'frmtrm_add_amount';
  const values = Object.fromEntries(
    [
      ['revenue', '매출액'],
      ['operatingIncome', '영업이익'],
    ].map(([key, name]) => [
      key,
      {
        current: numberAt(selected, name, curField, 'IS'),
        previous: numberAt(selected, name, prevField, 'IS'),
      },
    ]),
  );
  if (
    Object.values(values).some((v) => v.current === null || v.previous === null)
  )
    throw new Error('financial_cumulative_amount_missing');
  const balanceRows = selected.filter((r) => r.sj_div === 'BS');
  const balanceDateValid =
    balanceRows.length &&
    balanceRows.every(
      (r) => date(String(r.thstrm_dt).replace(/\s*현재$/, '')) === p.end,
    );
  let operatingCashFlow = null;
  if (full.status === '000' && Array.isArray(full.list)) {
    if (
      full.list.some(
        (r) =>
          r.corp_code !== companyCode ||
          r.rcept_no !== filingId ||
          r.bsns_year !== year ||
          r.reprt_code !== reportCode ||
          r.currency !== 'KRW',
      )
    )
      throw new Error('financial_cashflow_identity_mismatch');
    const cf = full.list.filter(
      (r) =>
        r.sj_div === 'CF' &&
        [
          'ifrs-full_CashFlowsFromUsedInOperatingActivities',
          'ifrs_CashFlowsFromUsedInOperatingActivities',
        ].includes(r.account_id),
    );
    if (cf.length === 1) operatingCashFlow = numeric(cf[0].thstrm_amount);
  } else if (full.status !== '013')
    throw new Error('invalid_financial_cashflow_response');
  return {
    parserVersion: FINANCIAL_PARSER,
    symbol,
    companyCode,
    filingId,
    sourceUrl: `https://dart.fss.or.kr/dsaf001/main.do?rcpNo=${filingId}`,
    publicationDate: `${filingId.slice(0, 4)}-${filingId.slice(4, 6)}-${filingId.slice(6, 8)}`,
    publicationTimeCertainty: 'date-only',
    year,
    reportCode,
    scope: scope === 'CFS' ? 'consolidated' : 'standalone',
    unit: 'KRW',
    basis: annual ? 'annual' : 'year-to-date',
    period: p,
    previousPeriod: prior,
    ...values,
    operatingCashFlow,
    assets: balanceDateValid
      ? numberAt(selected, '자산총계', 'thstrm_amount', 'BS')
      : null,
    liabilities: balanceDateValid
      ? numberAt(selected, '부채총계', 'thstrm_amount', 'BS')
      : null,
    equity: balanceDateValid
      ? numberAt(selected, '자본총계', 'thstrm_amount', 'BS')
      : null,
    consensusSurprise: null,
    valuation: null,
  };
}

export async function saveFinancialReport(pool, payload, now = Date.now()) {
  const id = createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  return withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO market_financial_reports(id,symbol,filing_id,period_end,payload,known_at)
      VALUES($1,$2,$3,$4,$5::jsonb,$6) ON CONFLICT(id) DO NOTHING`,
      [
        id,
        payload.symbol,
        payload.filingId,
        payload.period.end,
        JSON.stringify(payload),
        new Date(now),
      ],
    );
    return (
      await client.query(
        'SELECT id,known_at FROM market_financial_reports WHERE id=$1',
        [id],
      )
    ).rows[0];
  });
}

export async function readFinancialReports(pool, symbols, now = Date.now()) {
  const rows = (
    await pool.query(
      `SELECT DISTINCT ON(symbol) r.id,r.symbol,r.payload,r.known_at,c.status,c.checked_at
    FROM market_financial_reports r LEFT JOIN market_financial_coverage c USING(symbol)
    WHERE r.symbol=ANY($1::text[]) AND r.known_at<=$2 AND r.period_end<=$2::date
    ORDER BY symbol,period_end DESC,known_at DESC,id`,
      [symbols, new Date(now)],
    )
  ).rows;
  return new Map(
    rows.map((r) => [
      r.symbol,
      {
        ...r.payload,
        id: r.id,
        knownAt: new Date(r.known_at).toISOString(),
        coverageStatus: r.status,
        checkedAt: r.checked_at ? new Date(r.checked_at).toISOString() : null,
      },
    ]),
  );
}

export async function collectDartFinancials(
  { pool, fetchPage },
  { apiKey, now = Date.now },
) {
  // Operational watch + rotating position candidates + held symbols, rather
  // than issuing hundreds of requests to every research-universe member.
  const targets = (
    await pool.query(
      `WITH assets AS (
    SELECT i.value->>'symbol' symbol FROM paper_trading_sessions s,
      LATERAL jsonb_array_elements(COALESCE(NULLIF(s.broker_context->'instruments','null'::jsonb),'[]'::jsonb)) i(value)
      WHERE s.id='market-v1' AND (i.value->>'brokerPositionCandidate'='true' OR i.value->>'brokerPaperEligible'='true')
    UNION SELECT q.value->>'symbol' FROM intraday_runtime r,
      LATERAL jsonb_array_elements(COALESCE(NULLIF(r.payload->'watch','null'::jsonb),'[]'::jsonb)) q(value) WHERE r.id='global'
    UNION SELECT t.value->>'symbol' FROM paper_trading_sessions s,
      LATERAL jsonb_each(COALESCE(NULLIF(s.broker_payload#>'{positionStrategies,sleeves}','null'::jsonb),'{}'::jsonb)) h,
      LATERAL jsonb_array_elements(COALESCE(NULLIF(h.value->'trades','null'::jsonb),'[]'::jsonb)) t(value)
      WHERE s.id='market-v1' AND t.value->>'status' IN ('open','exiting','awaiting_entry')
    ), code_candidates AS (
      SELECT metadata->>'stockCode' code,metadata->>'companyCode' company,first_seen_at seen
      FROM intelligence_items WHERE source_id='opendart-disclosures' AND metadata->>'companyCode' ~ '^[0-9]{8}$'
      UNION ALL SELECT stock_code,corp_code,rcept_dt::timestamptz FROM dart_disclosures
      WHERE stock_code IN (SELECT split_part(symbol,'.',1) FROM assets) AND corp_code ~ '^[0-9]{8}$'
    ), companies AS (SELECT DISTINCT ON(code) code,company FROM code_candidates ORDER BY code,seen DESC)
    SELECT a.symbol,c.company FROM assets a LEFT JOIN companies c ON c.code=split_part(a.symbol,'.',1)
      LEFT JOIN market_financial_coverage f USING(symbol)
      WHERE a.symbol ~ '^\\d{6}\\.(KS|KQ)$' AND (f.checked_at IS NULL OR f.checked_at<$1::timestamptz-INTERVAL '1 hour' OR (f.reason='financial_company_code_missing' AND c.company IS NOT NULL) OR EXISTS (SELECT 1 FROM intelligence_items recent WHERE recent.source_id='opendart-disclosures' AND recent.metadata->>'stockCode'=split_part(a.symbol,'.',1) AND recent.metadata->>'reportName' ~ '(사업|반기|분기)보고서' AND recent.first_seen_at>f.checked_at))
      ORDER BY f.checked_at NULLS FIRST,a.symbol LIMIT 12`,
      [new Date(now())],
    )
  ).rows;
  let bytes = 0,
    failures = 0;
  for (const target of targets) {
    let status = 'unavailable',
      reason = null;
    try {
      if (!target.company) throw new Error('financial_company_code_missing');
      const get = async (endpoint, params) => {
        const u = new URL(`https://opendart.fss.or.kr/api/${endpoint}.json`);
        for (const [k, v] of Object.entries({ crtfc_key: apiKey, ...params }))
          u.searchParams.set(k, v);
        const response = await fetchPage(u.toString());
        bytes += response.bytes ?? 0;
        return typeof response.body === 'string'
          ? JSON.parse(response.body)
          : response.body;
      };
      const today = new Date(now() + 9 * 3600000)
        .toISOString()
        .slice(0, 10)
        .replaceAll('-', '');
      const begin = new Date(now() - 450 * 86400000)
        .toISOString()
        .slice(0, 10)
        .replaceAll('-', '');
      const filings = await get('list', {
        corp_code: target.company,
        bgn_de: begin,
        end_de: today,
        pblntf_ty: 'A',
        last_reprt_at: 'Y',
        page_count: '100',
        sort: 'date',
        sort_mth: 'desc',
      });
      if (!['000', '013'].includes(filings.status))
        throw new Error('financial_filing_lookup_failed');
      const filing = (filings.list ?? []).find((r) =>
        /(?:사업|반기|분기)보고서\s*\(20\d{2}\.\d{2}\)/.test(r.report_nm),
      );
      if (!filing) {
        status = 'no-data';
        reason = '최근 정기 재무보고서 없음';
      } else {
        const m = /(사업|반기|분기)보고서\s*\((20\d{2})\.(\d{2})\)/.exec(
          filing.report_nm,
        );
        const reportCode =
          m[1] === '사업'
            ? '11011'
            : m[1] === '반기'
              ? '11012'
              : m[3] === '03'
                ? '11013'
                : m[3] === '09'
                  ? '11014'
                  : null;
        if (
          !reportCode ||
          (m[1] === '사업' && m[3] !== '12') ||
          (m[1] === '반기' && m[3] !== '06')
        )
          throw new Error('financial_fiscal_period_unsupported');
        const params = {
          corp_code: target.company,
          bsns_year: m[2],
          reprt_code: reportCode,
        };
        const major = await get('fnlttSinglAcnt', params);
        const fs = major.list?.some((r) => r.fs_div === 'CFS') ? 'CFS' : 'OFS';
        const full =
          major.status === '013'
            ? { status: '013' }
            : await get('fnlttSinglAcntAll', { ...params, fs_div: fs });
        const report = parseDartFinancials(major, full, {
          symbol: target.symbol,
          companyCode: target.company,
          year: m[2],
          reportCode,
          filingId: filing.rcept_no,
        });
        if (report) {
          await saveFinancialReport(pool, report, now());
          status = 'connected';
        } else {
          status = 'no-data';
          reason = '정기보고서 구조화 재무자료 없음';
        }
      }
    } catch (e) {
      failures++;
      reason = /^financial_|^invalid_financial_/.test(e.message)
        ? e.message
        : 'financial_provider_unavailable';
    }
    await pool.query(
      `INSERT INTO market_financial_coverage(symbol,status,reason,checked_at) VALUES($1,$2,$3,$4)
      ON CONFLICT(symbol) DO UPDATE SET status=EXCLUDED.status,reason=EXCLUDED.reason,checked_at=EXCLUDED.checked_at`,
      [target.symbol, status, reason, new Date(now())],
    );
  }
  if (failures)
    throw new Error(`financial_partial_failure:${failures}/${targets.length}`);
  return {
    response: { status: 200, bytes },
    parsed: { items: [], events: [], metrics: [] },
  };
}
