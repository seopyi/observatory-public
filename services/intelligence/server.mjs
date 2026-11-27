import { createBrokerAccountRunner } from './src/trading/broker-account-runner.mjs';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { loadConfig, publicConfig } from './src/config.mjs';
import { createPool, initializeSchema, waitForDatabase } from './src/db.mjs';
import { registerSources } from './src/collector.mjs';
import { sourceRegistry } from './src/sources.mjs';
import { prioritizeMetricRows } from './src/metric-order.mjs';
import { initializeTrading, readTrading } from './src/trading/store.mjs';
import {
  initializeMarketTrading,
  readMarketTrading,
  commandMarketTrading,
  commandBrokerPaper,
  createMarketRunner,
  recordBrokerPaperRun,
} from './src/trading/market-store.mjs';
import {
  createUniverseRunner,
  searchUniverse,
} from './src/trading/universe-store.mjs';
import { sendConditionalJson } from './src/lib/conditional-json.mjs';
import { kisPaperFailureCode } from './src/trading/kis-paper-adapter.mjs';
import { createCoordinatedKisPaperAdapter } from './src/trading/kis-coordinated-adapter.mjs';
import { createKisMarketProvider } from './src/trading/kis-market-data.mjs';
import { createMarketProvider } from './src/trading/market-data.mjs';
import { createBrokerPaperOrderRunner } from './src/trading/broker-paper-orchestrator.mjs';
import { loadResearchMarket } from './src/trading/allocation-store.mjs';
import { allocationPaperView } from './src/trading/allocation-paper.mjs';
import { marketCollectionHealth } from './src/trading/market-health.mjs';
import { createPortfolioTradingReader } from './src/trading/portfolio-view.mjs';
import { saveEventEvidence } from './src/trading/event-intelligence-store.mjs';
import { readMultiHorizonReview } from './src/trading/multi-horizon-review.mjs';
import { createIntradayValidationReader } from './src/trading/intraday-validation.mjs';
import {
  createIntradayRunner,
  readIntradayEvidence,
  readIntradayReview,
  initializeIntradayExecutionEvidence,
} from './src/trading/intraday-store.mjs';

const config = loadConfig();
const pool = createPool(config.databaseUrl);
const readIntradayValidation = createIntradayValidationReader(pool);
const sources = sourceRegistry();
const startedAt = Date.now();
let runBrokerAccounts;
const readPortfolio = createPortfolioTradingReader(pool, () =>
  readMarketTrading(pool),
);
let tradingTimer;
let universeTimer;
let brokerPaperTimer;
let intradayTimer;
let runIntraday;
let tradingTickBusy = false;

let intradayTickBusy = false;
let stopping = false;
let kisTestingRuntime = null;
const allowedActions = new Set([
  'signal_marked',
  'signal_saved',
  'theme_tracking_changed',
  'event_stage_changed',
  'field_note_added',
  'thesis_revision_added',
  'morning_completed',
  'observation_captured',
  'economic_consensus_saved',
  'weekly_macro_review_saved',
]);

const marketDefinitions = [
  {
    key: 'market_sp500',
    label: 'S&P 500',
    shortLabel: 'S&P 500',
    changeMode: 'percent',
    caveat: '장 마감 후 갱신되는 일별 종가입니다.',
  },
  {
    key: 'market_nasdaq_composite',
    label: 'Nasdaq Composite',
    shortLabel: 'NASDAQ',
    changeMode: 'percent',
    caveat: 'Nasdaq-100이 아닌 Nasdaq Composite 일별 종가입니다.',
  },
  {
    key: 'market_us_10y_yield',
    label: '미국 10년물 국채금리',
    shortLabel: 'US 10Y',
    changeMode: 'basis-points',
    caveat: '미 재무부가 공표한 일별 par yield입니다.',
  },
  {
    key: 'market_usd_broad',
    label: 'Fed 광의 달러지수',
    shortLabel: 'USD BROAD',
    changeMode: 'percent',
    caveat: 'ICE DXY가 아니라 연준의 Broad Dollar Index 대체 지표입니다.',
  },
  {
    key: 'derived_usd_krw',
    label: '원/달러 참고환율',
    shortLabel: 'USD/KRW',
    changeMode: 'percent',
    caveat: 'ECB EUR/KRW ÷ EUR/USD로 계산한 일별 참고환율입니다.',
  },
  {
    key: 'market_wti_spot',
    label: 'WTI Cushing 현물',
    shortLabel: 'WTI',
    changeMode: 'percent',
    caveat: '선물이 아닌 Cushing 현물 일별 가격입니다.',
  },
];

const macroReadings = {
  macro_us_cpi_yoy: '소비자 물가 압력의 큰 방향을 확인합니다.',
  macro_us_core_pce_yoy: 'Fed가 중시하는 기조 물가의 방향을 확인합니다.',
  macro_us_unemployment: '노동시장의 여유와 경기 둔화를 함께 봅니다.',
  macro_us_payroll_change: '비농업 일자리 증가 속도를 확인합니다.',
  macro_us_real_gdp_qoq: '미국 실질 성장률의 분기 속도를 확인합니다.',
  macro_us_retail_sales_mom: '가계 소비의 단기 변화를 확인합니다.',
  macro_us_ppi_yoy: '생산 단계의 물가 압력을 확인합니다.',
  macro_us_fed_target_upper: '현재 통화정책 금리 상단입니다.',
};

function limit(value, fallback) {
  const parsed = Number.parseInt(value ?? '', 10);
  return Number.isFinite(parsed)
    ? Math.max(1, Math.min(500, parsed))
    : fallback;
}

// The allocation account replays the study's simulation over stored daily
// prices. Those change a few times a day, so one load serves ten minutes.
let allocationCache = null;
async function allocationMarket() {
  if (!allocationCache || Date.now() - allocationCache.at > 10 * 60_000)
    allocationCache = {
      at: Date.now(),
      market: await loadResearchMarket(pool),
    };
  return allocationCache.market;
}

// What the pre-registered study measured, shown beside the forward record so
// the two are read together. Missing files leave the forward record alone.
let allocationStudy;
async function allocationStudySummary() {
  if (allocationStudy !== undefined) return allocationStudy;
  const read = async (name) => {
    try {
      return JSON.parse(
        await readFile(new URL(`./data/${name}`, import.meta.url), 'utf8'),
      );
    } catch {
      return null;
    }
  };
  const evaluation = await read('allocation-evaluation-2026-09-29.json');
  const holdout = await read('allocation-holdout-2026-09-29.json');
  const pick = (result) =>
    result && {
      cagr: result.cagr,
      vol: result.vol,
      maxDrawdown: result.maxDrawdown,
      worstYear: result.worstYear,
      longestRecoveryDays: result.longestRecoveryDays,
    };
  allocationStudy = evaluation && {
    document: 'docs/allocation-study-2026-09-29.md',
    from: evaluation.from,
    to: evaluation.to,
    chosen: evaluation.verdict?.chosen,
    results: Object.fromEntries(
      ['A4', 'B3', 'B1'].map((id) => [id, pick(evaluation.results?.[id])]),
    ),
    holdout: holdout && {
      from: holdout.from,
      to: holdout.to,
      A4: pick(holdout.results?.A4),
    },
  };
  return allocationStudy;
}

const seoulToday = () =>
  new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

function sendJson(response, status, payload, origin) {
  const body = JSON.stringify(payload);
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    'access-control-allow-origin': origin,
    vary: 'Origin',
  });
  response.end(body);
}

function allowedOrigin(request) {
  const origin = request.headers.origin;
  if (!origin || origin === config.allowedOrigin)
    return origin ?? config.allowedOrigin;
  return config.allowedOrigin;
}

function itemImportance(row) {
  if (row.kind === 'security-advisory') return 92;
  if (row.kind === 'disclosure') return 90;
  if (row.kind === 'technology-release') return 82;
  if (row.kind === 'business-news') return 77;
  return 72;
}

function sourceReading(row) {
  if (row.metric_key === 'us_total_public_debt')
    return '미국의 재정·금리 환경을 볼 때 함께 확인할 누적 부채 규모';
  if (row.metric_key.startsWith('krx_'))
    return '한국거래소가 확정한 장 마감 기준값';
  if (row.metric_key.startsWith('ecb_eur_'))
    return 'ECB가 공표한 유로 기준 환율';
  return '공식 출처에서 갱신된 관측값';
}

function metricValue(row) {
  const numeric = Number(row.numeric_value);
  if (!Number.isFinite(numeric)) return row.text_value ?? '—';
  if (row.metric_key === 'us_total_public_debt')
    return `$${(numeric / 1_000_000_000_000).toFixed(2)}조`;
  if (row.unit === 'index points')
    return numeric.toLocaleString('ko-KR', { maximumFractionDigits: 2 });
  if (row.unit?.includes('per EUR'))
    return numeric.toLocaleString('ko-KR', { maximumFractionDigits: 2 });
  return numeric.toLocaleString('ko-KR', { maximumFractionDigits: 2 });
}

function dayChange(row) {
  const rate = row.metadata?.changeRate;
  if (rate == null || rate === '') return '—';
  const number = Number(String(rate).replace('%', ''));
  if (!Number.isFinite(number)) return String(rate);
  return `${number > 0 ? '+' : ''}${number}%`;
}

function tone(row) {
  const rate = Number(String(row.metadata?.changeRate ?? '').replace('%', ''));
  if (!Number.isFinite(rate) || rate === 0) return 'neutral';
  return rate > 0 ? 'up' : 'down';
}

function numericRow(row) {
  const value = Number(row?.numeric_value);
  const at = row?.observed_at ? new Date(row.observed_at) : null;
  if (!Number.isFinite(value) || !at || Number.isNaN(at.valueOf())) return null;
  return { at, value, row };
}

function byMetric(rows) {
  const grouped = new Map();
  for (const row of rows) {
    const point = numericRow(row);
    if (!point) continue;
    const group = grouped.get(row.metric_key) ?? [];
    group.push(point);
    grouped.set(row.metric_key, group);
  }
  for (const group of grouped.values()) {
    group.sort((left, right) => left.at - right.at);
  }
  return grouped;
}

function percentChange(current, previous) {
  if (!Number.isFinite(current) || !Number.isFinite(previous) || previous === 0)
    return null;
  return (current / previous - 1) * 100;
}

function priorNear(points, targetDate) {
  for (let index = points.length - 1; index >= 0; index -= 1) {
    if (points[index].at <= targetDate) return points[index];
  }
  return null;
}

function formatSigned(value, suffix = '%', digits = 2) {
  if (!Number.isFinite(value)) return '—';
  return `${value > 0 ? '+' : ''}${value.toFixed(digits)}${suffix}`;
}

function assetValue(value, unit) {
  if (!Number.isFinite(value)) return '—';
  if (unit === '%') return `${value.toFixed(2)}%`;
  if (unit === 'USD/barrel') return `$${value.toFixed(2)}`;
  return value.toLocaleString('ko-KR', {
    minimumFractionDigits: value >= 1_000 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

function assetFromPoints(definition, points) {
  if (!points?.length) return null;
  const latest = points.at(-1);
  const prior = points.at(-2) ?? null;
  const monthPrior = priorNear(
    points,
    new Date(latest.at.valueOf() - 30 * 86_400_000),
  );
  const dayChange =
    definition.changeMode === 'basis-points'
      ? prior
        ? (latest.value - prior.value) * 100
        : null
      : prior
        ? percentChange(latest.value, prior.value)
        : null;
  const monthChange =
    definition.changeMode === 'basis-points'
      ? monthPrior
        ? (latest.value - monthPrior.value) * 100
        : null
      : monthPrior
        ? percentChange(latest.value, monthPrior.value)
        : null;
  const suffix = definition.changeMode === 'basis-points' ? 'bp' : '%';
  return {
    id: definition.key,
    key: definition.key,
    label: definition.label,
    shortLabel: definition.shortLabel,
    value: assetValue(latest.value, latest.row.unit),
    numericValue: latest.value,
    unit: latest.row.unit ?? '',
    dayChange,
    monthChange,
    dayLabel: formatSigned(dayChange, suffix),
    monthLabel: formatSigned(monthChange, suffix),
    tone:
      !Number.isFinite(dayChange) || dayChange === 0
        ? 'neutral'
        : dayChange > 0
          ? 'up'
          : 'down',
    asOf: latest.at.toISOString(),
    source: latest.row.source_name,
    url: latest.row.canonical_url,
    caveat: definition.caveat,
    series: points.slice(-65).map((point) => ({
      at: point.at.toISOString(),
      value: point.value,
    })),
  };
}

function derivedUsdKrw(grouped) {
  const usd = grouped.get('ecb_eur_usd') ?? [];
  const krw = grouped.get('ecb_eur_krw') ?? [];
  const usdByDay = new Map(
    usd.map((point) => [point.at.toISOString().slice(0, 10), point]),
  );
  return krw
    .map((point) => {
      const usdPoint = usdByDay.get(point.at.toISOString().slice(0, 10));
      if (!usdPoint || usdPoint.value === 0) return null;
      return {
        at: point.at,
        value: point.value / usdPoint.value,
        row: {
          ...point.row,
          metric_key: 'derived_usd_krw',
          label: 'USD/KRW reference rate',
          unit: 'KRW per USD',
          source_name: 'European Central Bank',
        },
      };
    })
    .filter(Boolean);
}

function calculatedPoints(points, calculation) {
  if (!points?.length) return [];
  if (calculation === 'level') return points;
  if (calculation === 'difference') {
    return points.slice(1).map((point, index) => ({
      ...point,
      value: point.value - points[index].value,
    }));
  }
  if (calculation === 'period_change') {
    return points
      .slice(1)
      .map((point, index) => ({
        ...point,
        value: percentChange(point.value, points[index].value),
      }))
      .filter((point) => Number.isFinite(point.value));
  }
  if (calculation === 'yoy') {
    return points
      .map((point, index) => {
        const yearAgo = points
          .slice(0, index)
          .reverse()
          .find((candidate) => {
            const months =
              (point.at.getUTCFullYear() - candidate.at.getUTCFullYear()) * 12 +
              point.at.getUTCMonth() -
              candidate.at.getUTCMonth();
            return months >= 12;
          });
        return yearAgo
          ? { ...point, value: percentChange(point.value, yearAgo.value) }
          : null;
      })
      .filter((point) => point && Number.isFinite(point.value));
  }
  return points;
}

function macroValue(value, unit) {
  if (!Number.isFinite(value)) return '—';
  if (unit === '%') return `${value.toFixed(1)}%`;
  if (unit === '천 명')
    return `${value > 0 ? '+' : ''}${Math.round(value).toLocaleString('ko-KR')}천 명`;
  return value.toLocaleString('ko-KR', { maximumFractionDigits: 2 });
}

function macroIndicatorsFromRows(grouped) {
  const result = [];
  for (const [key, reading] of Object.entries(macroReadings)) {
    const raw = grouped.get(key) ?? [];
    if (!raw.length) continue;
    const calculation = raw.at(-1).row.metadata?.calculation ?? 'level';
    const points = calculatedPoints(raw, calculation);
    if (!points.length) continue;
    const latest = points.at(-1);
    const previous = points.at(-2);
    const delta = previous ? latest.value - previous.value : null;
    result.push({
      id: key,
      key,
      label: latest.row.label,
      value: macroValue(latest.value, latest.row.unit),
      previous: previous ? macroValue(previous.value, latest.row.unit) : '—',
      numericValue: latest.value,
      previousNumericValue: previous?.value ?? null,
      unit: latest.row.unit ?? '',
      direction: !Number.isFinite(delta)
        ? 'unknown'
        : Math.abs(delta) < 0.0001
          ? 'flat'
          : delta > 0
            ? 'up'
            : 'down',
      asOf: latest.at.toISOString(),
      source: latest.row.source_name,
      url: latest.row.canonical_url,
      reading,
    });
  }
  return result;
}

const referenceMonths = new Map(
  [
    'january',
    'february',
    'march',
    'april',
    'may',
    'june',
    'july',
    'august',
    'september',
    'october',
    'november',
    'december',
  ].map((name, index) => [name, index + 1]),
);

function referenceMatchesObservation(referencePeriod, observedAt) {
  if (!referencePeriod || !observedAt) return false;
  const observed = new Date(observedAt);
  if (Number.isNaN(observed.valueOf())) return false;
  const value = String(referencePeriod).trim();
  const month = value.match(/^([A-Za-z]+)\s+(20\d{2})$/);
  if (month) {
    return (
      observed.getUTCFullYear() === Number(month[2]) &&
      observed.getUTCMonth() + 1 === referenceMonths.get(month[1].toLowerCase())
    );
  }
  const quarter = value.match(/^(\d)(?:st|nd|rd|th) Quarter\s+(20\d{2})$/i);
  if (quarter) {
    return (
      observed.getUTCFullYear() === Number(quarter[2]) &&
      observed.getUTCMonth() === (Number(quarter[1]) - 1) * 3
    );
  }
  return false;
}

function indicatorAvailableForEvent(indicator, metadata) {
  if (!indicator) return false;
  if (referenceMatchesObservation(metadata.referencePeriod, indicator.asOf)) {
    return true;
  }
  return false;
}

async function snapshot(url) {
  const itemLimit = limit(url.searchParams.get('items'), 160);
  const eventLimit = limit(url.searchParams.get('events'), 100);
  const metricLimit = limit(url.searchParams.get('metrics'), 100);
  const [
    itemsResult,
    eventsResult,
    economicEventsResult,
    metricsResult,
    metricHistoryResult,
    sourcesResult,
    countsResult,
  ] = await Promise.all([
    pool.query(
      `SELECT i.fingerprint, i.source_id, s.name AS source_name, s.fetch_method,
                i.kind, i.title, i.summary, i.canonical_url, i.published_at,
                i.last_seen_at, i.metadata
           FROM intelligence_items i
           JOIN intelligence_sources s USING (source_id)
          ORDER BY COALESCE(i.published_at, i.observed_at) DESC, i.fingerprint
          LIMIT $1`,
      [itemLimit],
    ),
    pool.query(
      `SELECT e.fingerprint, e.source_id, s.name AS source_name, e.title,
                e.category, e.venue, e.starts_at, e.ends_at, e.canonical_url,
                e.last_seen_at, e.metadata
           FROM intelligence_events e
           JOIN intelligence_sources s USING (source_id)
          WHERE COALESCE(e.metadata->>'eventType', 'field') <> 'economic'
            AND (e.ends_at IS NULL OR e.ends_at >= NOW() - INTERVAL '2 days')
          ORDER BY e.starts_at ASC NULLS LAST, e.last_seen_at DESC
          LIMIT $1`,
      [eventLimit],
    ),
    pool.query(
      `SELECT e.fingerprint, e.source_id, s.name AS source_name, e.title,
              e.category, e.starts_at, e.canonical_url, e.last_seen_at,
              e.metadata
         FROM intelligence_events e
         JOIN intelligence_sources s USING (source_id)
        WHERE e.metadata->>'eventType' = 'economic'
          AND e.starts_at >= NOW() - INTERVAL '7 days'
          AND e.starts_at <= NOW() + INTERVAL '150 days'
        ORDER BY e.starts_at ASC, e.title
        LIMIT $1`,
      [eventLimit],
    ),
    pool.query(
      `SELECT DISTINCT ON (m.source_id, m.metric_key)
                m.source_id, s.name AS source_name, s.canonical_url,
                m.metric_key, m.observed_at, m.label, m.numeric_value,
                m.text_value, m.unit, m.metadata
           FROM intelligence_metrics m
           JOIN intelligence_sources s USING (source_id)
          WHERE s.kind = 'macro-market' AND s.enabled = TRUE
          ORDER BY m.source_id, m.metric_key, m.observed_at DESC`,
    ),
    pool.query(
      `SELECT m.source_id, s.name AS source_name, s.canonical_url,
              m.metric_key, m.observed_at, m.label, m.numeric_value,
              m.text_value, m.unit, m.metadata, m.fetched_at
         FROM intelligence_metrics m
         JOIN intelligence_sources s USING (source_id)
        WHERE s.kind = 'macro-market' AND s.enabled = TRUE
          AND m.observed_at >= NOW() - INTERVAL '900 days'
        ORDER BY m.metric_key, m.observed_at ASC`,
    ),
    pool.query(
      `SELECT source_id, name, fetch_method, enabled, status, status_reason,
                last_success_at, last_polled_at, last_error_message,
                last_item_count, interval_seconds, canonical_url
           FROM intelligence_sources
          WHERE status <> 'retired'
          ORDER BY enabled DESC, name`,
    ),
    pool.query(
      `SELECT
          (SELECT COUNT(*)::int FROM intelligence_items) AS items,
          (SELECT COUNT(*)::int FROM intelligence_events) AS events,
          (SELECT COUNT(*)::int FROM intelligence_metrics) AS metrics,
          (SELECT COUNT(*)::int FROM intelligence_actions) AS actions`,
    ),
  ]);

  const rawMetrics = prioritizeMetricRows(metricsResult.rows);
  const metrics = rawMetrics.map((row) => ({
    id: `${row.source_id}:${row.metric_key}`,
    label:
      row.metric_key === 'ecb_eur_krw'
        ? '유로/원 ECB 기준환율'
        : row.metric_key === 'ecb_eur_usd'
          ? '유로/달러 ECB 기준환율'
          : row.metric_key === 'us_total_public_debt'
            ? '미국 총 공공부채'
            : row.label,
    value: metricValue(row),
    day: dayChange(row),
    month: '—',
    reading: sourceReading(row),
    asOf: new Date(row.observed_at).toISOString(),
    tone: tone(row),
    url: row.canonical_url,
  }));

  const krw = rawMetrics.find((row) => row.metric_key === 'ecb_eur_krw');
  const usd = rawMetrics.find((row) => row.metric_key === 'ecb_eur_usd');
  if (krw && usd && Number(usd.numeric_value) !== 0) {
    metrics.unshift({
      id: 'derived:usd-krw',
      label: '원/달러 참고환율',
      value: (
        Number(krw.numeric_value) / Number(usd.numeric_value)
      ).toLocaleString('ko-KR', { maximumFractionDigits: 2 }),
      day: '—',
      month: '—',
      reading: 'ECB의 EUR/KRW와 EUR/USD 기준환율로 계산한 참고값',
      asOf: new Date(krw.observed_at).toISOString(),
      tone: 'neutral',
      url: krw.canonical_url,
    });
  }

  const groupedMetrics = byMetric(metricHistoryResult.rows);
  groupedMetrics.set('derived_usd_krw', derivedUsdKrw(groupedMetrics));
  const marketAssets = marketDefinitions
    .map((definition) =>
      assetFromPoints(definition, groupedMetrics.get(definition.key)),
    )
    .filter(Boolean);
  marketAssets.push({
    id: 'market_gold_unavailable',
    key: 'market_gold',
    label: '금 현물',
    shortLabel: 'GOLD',
    value: '연결 필요',
    unit: 'USD/oz',
    dayChange: null,
    monthChange: null,
    dayLabel: '—',
    monthLabel: '—',
    tone: 'unavailable',
    asOf: new Date().toISOString(),
    source: '무료 공식 소스 미연결',
    url: 'https://www.alphavantage.co/support/#api-key',
    caveat:
      '정확한 금 현물은 무료 공식 무키 피드가 없어 비워뒀습니다. Alpha Vantage 무료 키를 연결할 수 있습니다.',
    series: [],
  });

  const macroIndicators = macroIndicatorsFromRows(groupedMetrics);
  const macroByKey = new Map(
    macroIndicators.map((indicator) => [indicator.key, indicator]),
  );
  const now = Date.now();
  const economicEvents = economicEventsResult.rows.map((row) => {
    const metadata = row.metadata ?? {};
    const indicator = metadata.indicatorKey
      ? macroByKey.get(metadata.indicatorKey)
      : null;
    const releaseAt =
      row.starts_at?.toISOString() ?? row.last_seen_at.toISOString();
    const upcoming = new Date(releaseAt).valueOf() > now;
    const linkedActualAvailable =
      !upcoming && indicatorAvailableForEvent(indicator, metadata);
    const actual =
      metadata.actual ?? (linkedActualAvailable ? indicator?.value : null);
    const previous =
      metadata.previous ??
      (upcoming
        ? indicator?.value
        : linkedActualAvailable
          ? indicator?.previous
          : null);
    const consensus = metadata.consensus ?? null;
    const actualNumber = Number.parseFloat(
      String(actual ?? '').replace(/[^\d.-]/g, ''),
    );
    const consensusNumber = Number.parseFloat(
      String(consensus ?? '').replace(/[^\d.-]/g, ''),
    );
    const difference = actualNumber - consensusNumber;
    return {
      id: row.fingerprint.trim(),
      countryCode: metadata.countryCode ?? 'OTHER',
      countryLabel: metadata.countryLabel ?? '기타',
      category: row.category ?? '경제지표',
      title: row.title,
      releaseAt,
      timeLabel: metadata.timeLabel ?? '공식 페이지에서 시각 확인',
      timeCertainty: metadata.timeCertainty ?? 'date-only',
      importance: Math.max(1, Math.min(3, Number(metadata.importance) || 2)),
      referencePeriod: metadata.referencePeriod ?? null,
      previous: previous ?? null,
      consensus,
      actual,
      unit: metadata.unit ?? indicator?.unit ?? null,
      status: upcoming
        ? 'upcoming'
        : actual != null
          ? 'released'
          : 'awaiting-data',
      surprise:
        Number.isFinite(actualNumber) && Number.isFinite(consensusNumber)
          ? Math.abs(difference) < 0.0001
            ? 'inline'
            : difference > 0
              ? 'above'
              : 'below'
          : 'unknown',
      source: row.source_name,
      sourceUrl: row.canonical_url,
      sourceNote: metadata.sourceNote ?? null,
      indicatorKey: metadata.indicatorKey ?? null,
      valueSource: linkedActualAvailable ? indicator?.source : null,
      valueUrl: linkedActualAvailable ? indicator?.url : null,
      valueAsOf: linkedActualAvailable ? indicator?.asOf : null,
      verifiedAt: row.last_seen_at.toISOString(),
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    items: itemsResult.rows.map((row) => ({
      id: row.fingerprint.trim(),
      sourceId: row.source_id,
      sourceName: row.source_name,
      sourceType: row.fetch_method,
      title: row.title,
      url: row.canonical_url,
      summary: row.summary,
      category: row.kind,
      publishedAt: row.published_at?.toISOString() ?? null,
      fetchedAt: row.last_seen_at.toISOString(),
      importance: itemImportance(row),
      metadata: row.metadata,
    })),
    events: eventsResult.rows.map((row) => ({
      id: row.fingerprint.trim(),
      sourceId: row.source_id,
      sourceName: row.source_name,
      name: row.title,
      url: row.canonical_url,
      officialUrl: row.canonical_url,
      category: row.category,
      startDate: row.starts_at?.toISOString() ?? null,
      endDate: row.ends_at?.toISOString() ?? null,
      dateLabel: row.metadata?.dateLabel ?? null,
      place: row.venue,
      region: row.metadata?.region ?? null,
      attendance: row.metadata?.attendance ?? null,
      price: row.metadata?.price ?? null,
      registration: row.metadata?.registration ?? null,
      registrationUrl: row.metadata?.registrationUrl ?? null,
      verifiedAt: row.last_seen_at.toISOString(),
      fetchedAt: row.last_seen_at.toISOString(),
      metadata: row.metadata,
    })),
    metrics: metrics.slice(0, metricLimit),
    marketAssets,
    macroIndicators,
    economicEvents,
    sources: sourcesResult.rows.map((row) => ({
      id: row.source_id,
      name: row.name,
      method: row.fetch_method,
      status: row.status,
      enabled: row.enabled,
      lastSuccessAt: row.last_success_at?.toISOString() ?? null,
      lastAttemptAt: row.last_polled_at?.toISOString() ?? null,
      lastError: row.last_error_message ?? row.status_reason,
      itemCount: row.last_item_count,
      intervalSeconds: row.interval_seconds,
      url: row.canonical_url,
    })),
    stats: countsResult.rows[0],
  };
}

async function readJson(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 64 * 1024) throw new Error('request_too_large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

async function handleAction(request) {
  const body = await readJson(request);
  if (
    !body ||
    typeof body.action !== 'string' ||
    !allowedActions.has(body.action) ||
    (body.entityId != null && typeof body.entityId !== 'string')
  ) {
    return {
      status: 400,
      payload: { accepted: false, error: 'invalid_action' },
    };
  }
  const receiptId = randomUUID();
  const acceptedAt = new Date();
  await pool.query(
    `INSERT INTO intelligence_actions
      (receipt_id, action, entity_id, payload, accepted_at)
     VALUES ($1,$2,$3,$4::jsonb,$5)`,
    [
      receiptId,
      body.action,
      body.entityId ?? null,
      body.payload === undefined ? null : JSON.stringify(body.payload),
      acceptedAt,
    ],
  );
  return {
    status: 200,
    payload: {
      accepted: true,
      receiptId,
      action: body.action,
      entityId: body.entityId ?? null,
      acceptedAt: acceptedAt.toISOString(),
      persistence: 'postgresql',
    },
  };
}

const server = createServer(async (request, response) => {
  const origin = allowedOrigin(request);
  if (request.method === 'OPTIONS') {
    response.writeHead(204, {
      'access-control-allow-origin': origin,
      'access-control-allow-methods': 'GET,POST,OPTIONS',
      'access-control-allow-headers': 'content-type, if-none-match',
      vary: 'Origin',
    });
    response.end();
    return;
  }

  const url = new URL(
    request.url ?? '/',
    `http://${request.headers.host ?? 'localhost'}`,
  );
  try {
    if (
      url.pathname === '/v1/trading/event-evidence' &&
      request.method === 'POST'
    ) {
      if (
        request.headers.origin &&
        request.headers.origin !== config.allowedOrigin
      ) {
        sendJson(response, 403, { error: '허용되지 않은 요청입니다.' }, origin);
        return;
      }
      if (!request.headers['content-type']?.includes('application/json')) {
        sendJson(response, 415, { error: 'JSON 요청이 필요합니다.' }, origin);
        return;
      }
      try {
        const result = await saveEventEvidence(pool, await readJson(request));
        sendJson(response, 200, result, origin);
      } catch (error) {
        sendJson(
          response,
          error.message === 'request_too_large' ? 413 : 400,
          { error: String(error.message).slice(0, 200) },
          origin,
        );
      }
      return;
    }
    if (url.pathname === '/v1/allocation' && request.method === 'GET') {
      sendJson(
        response,
        200,
        allocationPaperView(await allocationMarket(), {
          amount: Number(url.searchParams.get('amount') ?? 1_000_000),
          today: seoulToday(),
          study: await allocationStudySummary(),
        }),
        origin,
      );
      return;
    }
    if (url.pathname === '/v1/trading/kis/status' && request.method === 'GET') {
      sendJson(
        response,
        200,
        {
          environment: 'paper',
          liveExecution: false,
          paperSubmissionConfigured: config.kisPaper.submissionEnabled,
          configured: Boolean(kisTestingRuntime),
          requestBudget: kisTestingRuntime?.adapter.requestBudget() ?? null,
          marketData: kisTestingRuntime?.marketData.status() ?? null,
          intradayFeed: runIntraday?.status() ?? null,
        },
        origin,
      );
      return;
    }
    if (url.pathname === '/v1/trading/portfolio' && request.method === 'GET') {
      sendConditionalJson(request, response, await readPortfolio(), origin);
      return;
    }
    if (
      url.pathname === '/v1/trading/strategies/review' &&
      request.method === 'GET'
    ) {
      const [review, validation] = await Promise.all([
        readMultiHorizonReview(pool),
        readIntradayValidation(),
      ]);
      sendJson(
        response,
        200,
        { ...review, intradayValidation: validation },
        origin,
      );
      return;
    }
    if (url.pathname === '/v1/trading/validation' && request.method === 'GET') {
      sendJson(response, 200, await readIntradayValidation(), origin);
      return;
    }
    if (
      url.pathname === '/v1/trading/intraday/review' &&
      request.method === 'GET'
    ) {
      sendJson(response, 200, await readIntradayReview(pool), origin);
      return;
    }
    if (
      url.pathname === '/v1/trading/intraday/evidence' &&
      request.method === 'GET'
    ) {
      sendJson(response, 200, await readIntradayEvidence(pool), origin);
      return;
    }
    if (url.pathname === '/v1/trading/universe' && request.method === 'GET') {
      sendJson(
        response,
        200,
        await searchUniverse(pool, url.searchParams),
        origin,
      );
      return;
    }
    if (url.pathname === '/v1/trading') {
      if (request.method === 'POST') {
        if (
          request.headers.origin &&
          request.headers.origin !== config.allowedOrigin
        ) {
          sendJson(
            response,
            403,
            { error: '허용되지 않은 요청 출처입니다.' },
            origin,
          );
          return;
        }
        if (!request.headers['content-type']?.includes('application/json')) {
          sendJson(response, 415, { error: 'JSON 요청이 필요합니다.' }, origin);
          return;
        }
        try {
          if (url.searchParams.get('mode') === 'simulation')
            throw new Error('이전 가상 시나리오는 읽기 전용으로 보관됩니다.');
          const command = await readJson(request);
          if (
            [
              'broker_baseline',
              'broker_release_kill_switch',
              'broker_resolve_unknown_cancel',
              'broker_start_experiment',
              'broker_start_intraday',
              'broker_start_positions',
            ].includes(command?.action)
          )
            await commandBrokerPaper(pool, command);
          else await commandMarketTrading(pool, command);
        } catch (error) {
          sendJson(
            response,
            String(error?.message) === 'request_too_large' ? 413 : 400,
            {
              error: String(
                error?.message ?? '모의매매 요청을 처리하지 못했습니다.',
              ).slice(0, 200),
            },
            origin,
          );
          return;
        }
      } else if (request.method !== 'GET') {
        sendJson(
          response,
          405,
          { error: '지원하지 않는 요청 방식입니다.' },
          origin,
        );
        return;
      }
      const trading =
        url.searchParams.get('mode') === 'simulation'
          ? await readTrading(pool)
          : await readMarketTrading(pool);
      sendConditionalJson(request, response, trading, origin);
      return;
    }
    if (request.method === 'GET' && url.pathname === '/health') {
      const result = await pool.query(
        "SELECT payload#>>'{marketData,checkedAt}' AS checked_at, payload#>>'{marketData,status}' AS data_status, payload#>'{marketData,collectionCoverage}' AS providers FROM paper_trading_sessions WHERE id='market-v1'",
      );
      const marketCollection = marketCollectionHealth(
        result.rows[0]?.checked_at,
        { startedAt },
      );
      const ok = marketCollection.status !== 'stale';
      sendJson(
        response,
        ok ? 200 : 503,
        {
          ok,
          service: 'observatory-intelligence',
          database: 'connected',
          marketCollection: {
            ...marketCollection,
            dataStatus: result.rows[0]?.data_status ?? null,
            providers: result.rows[0]?.providers ?? null,
          },
          config: publicConfig(config),
          checkedAt: new Date().toISOString(),
        },
        origin,
      );
      return;
    }
    if (request.method === 'GET' && url.pathname === '/v1/snapshot') {
      sendJson(response, 200, await snapshot(url), origin);
      return;
    }
    if (request.method === 'POST' && url.pathname === '/v1/actions') {
      const result = await handleAction(request);
      sendJson(response, result.status, result.payload, origin);
      return;
    }
    sendJson(response, 404, { error: 'not_found' }, origin);
  } catch (error) {
    sendJson(
      response,
      String(error?.message) === 'request_too_large' ? 413 : 500,
      {
        error: 'request_failed',
        message: String(error?.message ?? error).slice(0, 300),
      },
      origin,
    );
  }
});

async function start() {
  await waitForDatabase(pool);
  await initializeSchema(pool);
  await registerSources(pool, sources);
  await initializeTrading(pool);
  // Restore the durable market ledger and serve it before any external broker
  // probe. KIS can legitimately be slow or unavailable; that must close the
  // broker submission gate, not make the whole dashboard unreachable.
  await initializeMarketTrading(pool);
  await initializeIntradayExecutionEvidence(pool);
  const kisPaperAdapter = config.kisPaper.credentialsConfigured
    ? createCoordinatedKisPaperAdapter({
        ...config.kisPaper,
        pool,
        timeoutMs: config.fetchTimeoutMs,
      })
    : null;
  const kisMarketData = kisPaperAdapter
    ? createKisMarketProvider({ adapter: kisPaperAdapter })
    : null;
  if (kisMarketData)
    kisTestingRuntime = { adapter: kisPaperAdapter, marketData: kisMarketData };
  const runBrokerPaperOrder = kisPaperAdapter
    ? createBrokerPaperOrderRunner(pool, kisPaperAdapter)
    : null;
  const executeBrokerPaperOrder = async () => {
    if (stopping || !runBrokerPaperOrder) return;
    const execution = await runBrokerPaperOrder().catch((error) => ({
      kind: 'error',
      code: kisPaperFailureCode(error),
      reason: '모의주문 처리를 완료하지 못했습니다. 오류 코드를 확인하세요.',
    }));
    if (execution) await recordBrokerPaperRun(pool, execution);
  };
  const runMarket = createMarketRunner(pool, {
    collect: createMarketProvider({ kisProvider: kisMarketData }),
  });
  const runUniverse = createUniverseRunner(pool, { refreshMs: 5 * 60_000 });
  runIntraday = createIntradayRunner(pool, {
    adapter: kisPaperAdapter,
    onBrokerWork: executeBrokerPaperOrder,
  });
  intradayTimer = setInterval(async () => {
    if (stopping || intradayTickBusy) return;
    intradayTickBusy = true;
    try {
      await runIntraday();
    } catch {
      process.stderr.write(
        '[intraday] Cycle failed; observations were not partially committed.\n',
      );
    } finally {
      intradayTickBusy = false;
    }
  }, 1000);
  universeTimer = setInterval(() => {
    void runUniverse();
  }, 5000);
  void runUniverse();
  tradingTimer = setInterval(async () => {
    if (stopping || tradingTickBusy) return;
    tradingTickBusy = true;
    try {
      const committed = await runMarket();
      if (committed) await executeBrokerPaperOrder();
    } catch {
      process.stderr.write(
        '[paper] Cycle failed; no partial changes committed.\n',
      );
    } finally {
      tradingTickBusy = false;
    }
  }, 1000);
  server.listen(config.port, config.host, () => {
    process.stdout.write(`[api] listening on ${config.host}:${config.port}\n`);
  });
  if (kisPaperAdapter) {
    runBrokerAccounts = createBrokerAccountRunner(pool, kisPaperAdapter, {
      ...config.kisPaper,
      onBrokerWork: executeBrokerPaperOrder,
    });
    brokerPaperTimer = setInterval(() => {
      if (!stopping) runBrokerAccounts();
    }, 1000);
    runBrokerAccounts();
  }
}

async function stop() {
  if (stopping) return;
  stopping = true;
  clearInterval(tradingTimer);
  clearInterval(universeTimer);
  clearInterval(brokerPaperTimer);
  clearInterval(intradayTimer);
  runIntraday?.stop();
  runBrokerAccounts?.stop();
  server.close();
  // Finish durable broker response recording before Docker stops the process.
  // New broker mutations are blocked as soon as shutdown begins.
  const deadline = Date.now() + 150_000;
  while (
    (tradingTickBusy ||
      intradayTickBusy ||
      runIntraday?.busy() ||
      runBrokerAccounts?.busy()) &&
    Date.now() < deadline
  )
    await new Promise((resolve) => setTimeout(resolve, 100));
  await pool.end();
}

for (const signal of ['SIGINT', 'SIGTERM'])
  process.on(signal, () => void stop());

start().catch((error) => {
  process.stderr.write(`[api] fatal: ${String(error?.message ?? error)}\n`);
  process.exit(1);
});
