import { fingerprint } from '../lib/identity.mjs';
import { readCollectionUniverse } from './collection-universe.mjs';

const FORMS = new Set([
  '8-K',
  '8-K/A',
  '10-Q',
  '10-Q/A',
  '10-K',
  '10-K/A',
  '6-K',
  '20-F',
]);
export function parseSecFilings(
  body,
  { sourceId = 'sec-filings', symbol, now = Date.now() } = {},
) {
  const payload = typeof body === 'string' ? JSON.parse(body) : body;
  const recent = payload?.filings?.recent;
  if (
    !Array.isArray(recent?.accessionNumber) ||
    !symbol ||
    (recent.accessionNumber.length > 0 &&
      ![recent.form, recent.acceptanceDateTime, recent.primaryDocument].every(
        (field) =>
          Array.isArray(field) &&
          field.length === recent.accessionNumber.length,
      ))
  )
    throw new Error('SEC filings response is incomplete');
  const cik = String(payload.cik).replace(/^0+/, '');
  const items = [];
  for (let index = 0; index < recent.accessionNumber.length; index++) {
    const form = recent.form[index];
    if (!FORMS.has(form)) continue;
    const publishedAt = recent.acceptanceDateTime[index];
    const published = Date.parse(publishedAt);
    if (
      !Number.isFinite(published) ||
      published > now ||
      now - published > 7 * 86_400_000
    )
      continue;
    const accession = recent.accessionNumber[index];
    const sections = String(recent.items?.[index] ?? '')
      .split(',')
      .map((value) => value.trim());
    const category = sections.includes('1.02')
      ? 'contractCancel'
      : sections.some((value) => ['1.03', '3.01', '4.02'].includes(value))
        ? 'distress'
        : sections.includes('3.02')
          ? 'dilution'
          : sections.includes('2.02') || /10-[QK]|20-F/.test(form)
            ? 'earnings'
            : 'governance';
    const url = `https://www.sec.gov/Archives/edgar/data/${cik}/${accession.replaceAll('-', '')}/${encodeURIComponent(recent.primaryDocument[index])}`;
    items.push({
      fingerprint: fingerprint(sourceId, accession),
      externalId: accession,
      kind: 'disclosure',
      title: `${payload.name} (${symbol}) · ${form}`,
      summary: null,
      url,
      publishedAt: new Date(published).toISOString(),
      metadata: {
        symbol,
        category,
        accession,
        reportName: form,
        cik,
        period: recent.reportDate?.[index] ?? null,
        publishedTimeKnown: true,
      },
    });
  }
  return { items, events: [], metrics: [] };
}

export function secActualFacts(payload, filing, knownAt) {
  const taxonomy = payload?.facts?.['us-gaap'] ?? {};
  const keys = {
    revenue: [
      'RevenueFromContractWithCustomerExcludingAssessedTax',
      'Revenues',
      'SalesRevenueNet',
    ],
    operating_income: ['OperatingIncomeLoss'],
    eps: ['EarningsPerShareDiluted'],
  };
  const facts = [];
  for (const [metric, tags] of Object.entries(keys)) {
    for (const tag of tags) {
      const unit = metric === 'eps' ? 'USD/shares' : 'USD';
      const rows = (taxonomy[tag]?.units?.[unit] ?? []).filter(
        (row) =>
          row.accn === filing.metadata.accession &&
          row.end === filing.metadata.period &&
          row.start &&
          Number.isFinite(row.val),
      );
      // Quarterly and YTD EPS are different observations; preserve their full
      // start/end period instead of inferring a quarter from a fiscal label.
      for (const row of rows) {
        const period = `${row.start}/${row.end}`;
        if (
          facts.some((fact) => fact.metric === metric && fact.period === period)
        )
          continue;
        facts.push({
          metric,
          value: row.val,
          unit: metric === 'eps' ? 'USD/share' : 'USD',
          period,
          scope: 'consolidated',
          role: 'actual',
          publishedAt: filing.publishedAt,
          asOf: filing.publishedAt,
          knownAt,
          sourceUrl: filing.url,
          evidence: `${tag}; ${period}; ${row.val} ${unit}; accession ${row.accn}`,
          provider: 'SEC EDGAR XBRL',
          method: 'official-api',
        });
      }
      if (rows.length) break;
    }
  }
  return facts;
}

let tickerCache;
export async function collectSecFilings({
  pool,
  fetchPage,
  now = Date.now(),
  knownIds = new Set(),
}) {
  const state = await readCollectionUniverse(pool);
  // The quote screener and WebSocket rotation have different universes. Read
  // the watch and its bounded candidate set so a new rotation doesn't wait a
  // full SEC polling cycle for disclosure coverage.
  const intraday = await pool.query(
    `SELECT asset->>'symbol' AS symbol
      FROM intraday_runtime r
      CROSS JOIN LATERAL jsonb_array_elements(
        COALESCE(r.payload->'watch','[]'::jsonb) ||
        CASE WHEN (r.payload->>'universeCheckedAt')::timestamptz
          BETWEEN $1::timestamptz-INTERVAL '30 minutes' AND $1::timestamptz
          THEN COALESCE(r.payload->'candidates','[]'::jsonb) ELSE '[]'::jsonb END
      ) WITH ORDINALITY AS assets(asset, ordinal)
      WHERE r.id='global' AND asset->>'currency'='USD'
        AND asset->>'symbol' ~ '^[A-Z][A-Z0-9]{0,9}$'
      GROUP BY 1 ORDER BY MIN(ordinal) LIMIT 72`,
    [new Date(now)],
  );
  const held = [state, ...Object.values(state?.comparisons ?? {})]
    .filter(Boolean)
    .flatMap((account) => [
      ...(account.positions ?? []),
      ...(account.pending ?? []),
    ])
    .filter((item) => item.currency === 'USD');
  const symbols = [
    ...new Set(
      [
        ...held,
        ...(state?.instruments ?? []).filter((item) => item.currency === 'USD'),
        ...intraday.rows,
      ].map((item) => item.symbol),
    ),
  ];
  if (!symbols.length)
    return {
      parsed: { items: [], events: [], metrics: [] },
      response: { status: 200, bytes: 0 },
    };
  // Keep within SEC's published request budget, even if a fixture resolves instantly.
  const fetchSec = async (url) => {
    await new Promise((resolve) => setTimeout(resolve, 150));
    return fetchPage(url);
  };
  if (!tickerCache || now - tickerCache.at > 86_400_000) {
    const response = await fetchSec(
      'https://www.sec.gov/files/company_tickers.json',
    );
    const mapping = JSON.parse(response.body);
    tickerCache = {
      at: now,
      data: new Map(
        Object.values(mapping).map((row) => [
          row.ticker,
          String(row.cik_str).padStart(10, '0'),
        ]),
      ),
    };
  }
  const items = [];
  const stockCoverage = [];
  let checked = 0;
  let bytes = 0;
  // Coverage is stamped only for each confirmed individual response.
  for (const symbol of symbols) {
    const cik = tickerCache.data.get(symbol);
    if (!cik) {
      stockCoverage.push({
        symbol,
        status: 'unavailable',
        checkedAt: new Date().toISOString(),
      });
      continue;
    }
    let response, parsed;
    try {
      response = await fetchSec(
        `https://data.sec.gov/submissions/CIK${cik}.json`,
      );
      const report = JSON.parse(response.body);
      if (Number(report.cik) !== Number(cik))
        throw new Error('SEC issuer mismatch');
      parsed = parseSecFilings(report, { symbol, now });
    } catch {
      stockCoverage.push({
        symbol,
        status: 'unavailable',
        checkedAt: new Date().toISOString(),
      });
      continue;
    }
    bytes += response.bytes ?? 0;
    const relevant = parsed.items.filter(
      (item) => !knownIds.has(item.externalId),
    );
    if (relevant.some((item) => /10-[QK]/.test(item.metadata.reportName))) {
      try {
        const financials = await fetchSec(
          `https://data.sec.gov/api/xbrl/companyfacts/CIK${cik}.json`,
        );
        bytes += financials.bytes ?? 0;
        const facts = JSON.parse(financials.body);
        for (const item of relevant)
          item.metadata.facts = secActualFacts(
            facts,
            item,
            new Date().toISOString(),
          );
      } catch {
        // The disclosure was read successfully. Leave the optional XBRL
        // facts absent without losing the underlying filing.
      }
    }
    items.push(...relevant);
    checked++;
    stockCoverage.push({
      symbol,
      status: 'connected',
      checkedAt: new Date().toISOString(),
    });
  }
  if (!checked && stockCoverage.length)
    throw new Error('SEC 공시 확인에 성공한 감시 종목이 없습니다.');
  return {
    parsed: { items, events: [], metrics: [], stockCoverage },
    response: { status: 200, bytes },
  };
}
