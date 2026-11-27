import { parseCisaKev } from './adapters/cisa-kev.mjs';
import { parseCoexEvents } from './adapters/coex-events.mjs';
import { DART_LIST_URL, collectDart, parseDart } from './adapters/dart.mjs';
import { parseEcbFx } from './adapters/ecb-fx.mjs';
import {
  parseBeaSchedule,
  parseBlsSchedule,
  parseBojSchedule,
  parseBokSchedule,
  parseEcbSchedule,
  parseFedSchedule,
  parseKostatSchedule,
  parseNbsSchedule,
} from './adapters/economic-calendar.mjs';
import { parseFiscalDebt } from './adapters/fiscal-data.mjs';
import { parseFredSeries } from './adapters/fred-series.mjs';
import { parseKrxIndex } from './adapters/krx.mjs';
import { parseKcmiSeminars } from './adapters/kcmi-seminars.mjs';
import { parseRss } from './adapters/rss.mjs';
import { collectSecFilings } from './adapters/sec-filings.mjs';
import { collectEventEvidenceFeed } from './adapters/event-evidence-feed.mjs';
import {
  EARNINGS_PROVIDERS,
  collectPublicEarnings,
  collectDartEarningsCalendar,
  parseNasdaqEarningsDate,
  parseNasdaqEarningsForecast,
  parseNaverEarningsForecast,
} from './adapters/earnings-evidence.mjs';
import { parseSetecEvents } from './adapters/setec-events.mjs';
import { parseTreasuryYields } from './adapters/treasury-yields.mjs';
import {
  collectDartFinancials,
  FINANCIAL_SOURCE,
  FINANCIAL_PARSER,
} from './adapters/dart-financials.mjs';

const metadataFields = [
  'title',
  'summary',
  'canonical_url',
  'published_at',
  'source',
];

const rss = ({ id, name, owner, url, interval, kind, policy }) => ({
  id,
  name,
  owner,
  kind,
  adapter: 'rss',
  url,
  method: 'RSS',
  interval,
  parserVersion: 'rss-v1',
  allowedFields: metadataFields,
  policy,
  enabled: true,
  parse: (body, context) => parseRss(body, { ...context, kind }),
});

export function sourceRegistry(env = process.env) {
  const evidenceFeedUrl = String(env.EVENT_EVIDENCE_FEED_URL ?? '').trim();
  const evidenceFeedToken = String(env.EVENT_EVIDENCE_FEED_TOKEN ?? '').trim();
  const dartKey = String(env.DART_API_KEY ?? '').trim();
  const krxKey = String(env.KRX_AUTH_KEY ?? '').trim();
  const krxEndpoint = String(env.KRX_ENDPOINT ?? '').trim();
  const nbsCalendarUrl = String(
    env.NBS_CALENDAR_URL ??
      'https://www.stats.gov.cn/english/PressRelease/ReleaseCalendar/202512/t20251226_1962154.html',
  ).trim();
  const today = new Date();
  const currentKostatMonth = () =>
    String(new Date().getMonth() + 1).padStart(2, '0');
  const fredBegin = new Date(today.valueOf() - 850 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const treasuryFeedYear = () => {
    const parts = Object.fromEntries(
      new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
      })
        .formatToParts(new Date())
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, Number(part.value)]),
    );
    return parts.month === 1 && parts.day < 4 ? parts.year - 1 : parts.year;
  };
  const fred = ({
    id,
    name,
    seriesId,
    metricKey,
    label,
    unit,
    group,
    calculation = 'level',
    interval = 21_600,
  }) => ({
    id,
    name,
    owner: 'Federal Reserve Bank of St. Louis',
    kind: 'macro-market',
    adapter: 'fred-series',
    url: `https://fred.stlouisfed.org/graph/fredgraph.csv?id=${encodeURIComponent(seriesId)}&cosd=${fredBegin}`,
    publicUrl: `https://fred.stlouisfed.org/series/${encodeURIComponent(seriesId)}`,
    method: '공개 CSV',
    interval,
    parserVersion: 'fred-csv-v2',
    allowedFields: ['observation_date', seriesId],
    policy:
      'FRED public graph export for private local use; source attribution retained. This product is not endorsed or certified by the Federal Reserve Bank of St. Louis.',
    enabled: true,
    parse: (body) =>
      parseFredSeries(body, {
        seriesId,
        metricKey,
        label,
        unit,
        group,
        calculation,
      }),
  });

  return [
    {
      id: FINANCIAL_SOURCE,
      name: '국내 정기 실적·재무제표',
      owner: 'OpenDART',
      kind: 'financial-data',
      adapter: 'dart-financials',
      url: 'https://opendart.fss.or.kr/api/fnlttSinglAcnt.json',
      method: '공식 재무 JSON · 원본 접수번호 대조',
      interval: 900,
      parserVersion: FINANCIAL_PARSER,
      allowedFields: [
        'rcept_no',
        'bsns_year',
        'reprt_code',
        'fs_div',
        'currency',
        'thstrm_dt',
        'frmtrm_dt',
        'thstrm_add_amount',
        'frmtrm_add_amount',
        'account_id',
        'thstrm_amount',
      ],
      enabled: Boolean(dartKey),
      missingReason: 'DART_API_KEY required',
      policy:
        'Immutable first receipt. Explicit cumulative dates, currency and scope; same-filing cash flow. No synthesized consensus or valuation.',
      fetchPolicy: { retries: 0, timeoutMs: 10000 },
      collect: (context) => collectDartFinancials(context, { apiKey: dartKey }),
    },
    ...[
      {
        id: EARNINGS_PROVIDERS.calendar,
        name: '미국 실적 발표 예상 일정',
        owner: 'Nasdaq / Zacks',
        currency: 'USD',
        kind: 'schedule',
        interval: 3600,
        parser: parseNasdaqEarningsDate,
        path: (symbol) =>
          `https://api.nasdaq.com/api/analyst/${encodeURIComponent(symbol)}/earnings-date`,
      },
      {
        id: EARNINGS_PROVIDERS.usForecast,
        name: '미국 분기 EPS 시장 예상치',
        owner: 'Nasdaq / Zacks',
        currency: 'USD',
        kind: 'forecast',
        interval: 21600,
        parser: parseNasdaqEarningsForecast,
        path: (symbol) =>
          `https://api.nasdaq.com/api/analyst/${encodeURIComponent(symbol)}/earnings-forecast`,
      },
      {
        id: EARNINGS_PROVIDERS.krForecast,
        name: '국내 분기 시장 예상치',
        owner: 'Npay 증권',
        currency: 'KRW',
        kind: 'forecast',
        interval: 21600,
        parser: parseNaverEarningsForecast,
        path: (symbol) =>
          `https://m.stock.naver.com/api/stock/${symbol.slice(0, 6)}/finance/quarter`,
      },
    ].map((feed) => ({
      id: feed.id,
      name: feed.name,
      owner: feed.owner,
      kind: 'earnings-data',
      adapter: 'public-earnings',
      url:
        feed.currency === 'USD'
          ? 'https://www.nasdaq.com/market-activity/earnings'
          : 'https://stock.naver.com/',
      method: '공개 JSON · 최초 수신 기록',
      interval: feed.interval,
      parserVersion:
        feed.kind === 'schedule'
          ? 'public-earnings-date-v2'
          : 'public-earnings-v1',
      allowedFields: [
        'symbol',
        'startsAt',
        'fiscalEnd',
        'consensusEPSForecast',
        'noOfEstimates',
        'financeInfo',
      ],
      enabled: env.PUBLIC_EARNINGS_ENABLED !== 'false',
      policy:
        'Public observations for private local research; estimates remain provider estimates. Missing basis/units prevent actual-result comparison. No paid account or API token.',
      fetchPolicy: { retries: 0, timeoutMs: 10000 },
      collect: (context) =>
        collectPublicEarnings(context, { sourceId: feed.id, ...feed }),
    })),
    {
      id: EARNINGS_PROVIDERS.krCalendar,
      name: '국내 실적 발표 기업설명회 일정',
      owner: 'OpenDART',
      kind: 'earnings-data',
      adapter: 'dart-earnings-calendar',
      url: 'https://opendart.fss.or.kr/api/document.xml',
      method: '공식 공시 ZIP/XML',
      interval: 900,
      parserVersion: 'dart-earnings-calendar-v2',
      allowedFields: ['stockCode', 'reportName', '일자', '시간', '목적'],
      enabled: Boolean(dartKey) && env.PUBLIC_EARNINGS_ENABLED !== 'false',
      missingReason: 'DART_API_KEY required',
      policy:
        'Only explicit financial-results IR dates and times from the original DART document; other IR meetings are excluded.',
      fetchPolicy: { retries: 0, timeoutMs: 10000 },
      collect: (context) =>
        collectDartEarningsCalendar(context, { apiKey: dartKey }),
    },
    ...(evidenceFeedUrl
      ? [
          {
            id: 'event-evidence-feed',
            name: '연결한 실적 예상치·발표 일정 자료',
            owner: 'Configured evidence provider',
            kind: 'event-evidence',
            adapter: 'event-evidence-feed',
            url: evidenceFeedUrl,
            method: 'JSON API',
            interval: 300,
            parserVersion: 'event-evidence-feed-v1',
            allowedFields: [
              'symbol',
              'eventId',
              'facts',
              'sourceUrl',
              'publishedAt',
              'startsAt',
            ],
            policy:
              'User-configured/licensed data snapshots; immutable first receipt and cited evidence only.',
            enabled: true,
            headers: evidenceFeedToken
              ? { authorization: `Bearer ${evidenceFeedToken}` }
              : {},
            collect: (context) =>
              collectEventEvidenceFeed(context, evidenceFeedUrl),
          },
        ]
      : []),
    {
      id: 'sec-filings',
      name: 'SEC EDGAR 감시 종목 공시',
      owner: 'U.S. Securities and Exchange Commission',
      kind: 'disclosure',
      adapter: 'sec-filings',
      url: 'https://www.sec.gov/search-filings',
      method: '공식 JSON API',
      interval: 900,
      parserVersion: 'sec-filings-v2',
      allowedFields: [
        ...metadataFields,
        'accession',
        'symbol',
        'reportDate',
        'XBRL facts',
      ],
      policy:
        'SEC public API; monitored companies only, sequential requests below 10/sec; source links retained.',
      enabled: true,
      collect: collectSecFilings,
      userAgent:
        env.SEC_USER_AGENT ||
        env.INTELLIGENCE_USER_AGENT ||
        'PersonalWorldObservatory/0.1 (+private-local-use)',
    },
    rss({
      id: 'aws-whats-new',
      name: 'AWS What’s New',
      owner: 'Amazon Web Services',
      url: 'https://aws.amazon.com/about-aws/whats-new/recent/feed/',
      interval: 900,
      kind: 'technology-release',
      policy: 'Official subscription feed; metadata and original links only.',
    }),
    rss({
      id: 'github-changelog',
      name: 'GitHub Changelog',
      owner: 'GitHub',
      url: 'https://github.blog/changelog/feed/',
      interval: 900,
      kind: 'technology-release',
      policy: 'Official RSS; metadata and original links only.',
    }),
    rss({
      id: 'openai-news',
      name: 'OpenAI News',
      owner: 'OpenAI',
      url: 'https://openai.com/news/rss.xml',
      interval: 1800,
      kind: 'technology-news',
      policy: 'Official RSS; metadata and original links only.',
    }),
    rss({
      id: 'bbc-world',
      name: 'BBC World',
      owner: 'BBC',
      url: 'https://feeds.bbci.co.uk/news/world/rss.xml',
      interval: 600,
      kind: 'world-news',
      policy:
        'Official RSS under BBC feed terms; metadata and original links only.',
    }),
    rss({
      id: 'bbc-business',
      name: 'BBC Business',
      owner: 'BBC',
      url: 'https://feeds.bbci.co.uk/news/business/rss.xml',
      interval: 600,
      kind: 'business-news',
      policy:
        'Official RSS under BBC feed terms; metadata and original links only.',
    }),
    rss({
      id: 'kisa-security',
      name: 'KISA 보호나라 보안공지',
      owner: 'KISA',
      url: 'https://www.boho.or.kr/kr/rss.do?bbsId=B0000133',
      interval: 900,
      kind: 'security-advisory',
      policy: 'Official RSS; metadata and original links only.',
    }),
    rss({
      id: 'kisa-vulnerability',
      name: 'KISA 보호나라 취약점',
      owner: 'KISA',
      url: 'https://www.boho.or.kr/kr/rss.do?bbsId=B0000302',
      interval: 900,
      kind: 'security-advisory',
      policy: 'Official RSS; metadata and original links only.',
    }),
    {
      id: 'cisa-kev',
      name: 'CISA Known Exploited Vulnerabilities',
      owner: 'CISA',
      kind: 'security-advisory',
      adapter: 'cisa-kev',
      url: 'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
      method: 'API',
      interval: 3600,
      parserVersion: 'cisa-kev-v1',
      allowedFields: metadataFields,
      policy: 'Official U.S. government catalog; metadata only.',
      enabled: true,
      parse: parseCisaKev,
    },
    {
      id: 'kcmi-seminars',
      name: '자본시장연구원 세미나',
      owner: '자본시장연구원',
      kind: 'event',
      adapter: 'kcmi-seminars',
      url: `https://www.kcmi.re.kr/seminar/json_seminar_list?syear=${today.getFullYear()}`,
      method: '공식 JSON',
      interval: 21_600,
      parserVersion: 'kcmi-seminars-v1',
      allowedFields: [
        'title',
        'type',
        'venue',
        'date',
        'host',
        'canonical_url',
      ],
      policy: 'Official seminar schedule metadata and original links only.',
      enabled: true,
      parse: parseKcmiSeminars,
    },
    {
      id: 'coex-events',
      name: 'COEX 전시 일정',
      owner: 'COEX',
      kind: 'event',
      adapter: 'coex-events',
      url: 'https://www.coex.co.kr/event/full-schedules/?list_type=LIST&var_page=1',
      method: '공식 HTML',
      interval: 21_600,
      parserVersion: 'coex-v1',
      allowedFields: ['title', 'category', 'venue', 'date', 'canonical_url'],
      policy: 'Official schedule metadata and original links only.',
      enabled: true,
      parse: parseCoexEvents,
    },
    {
      id: 'setec-events',
      name: 'SETEC 전시 일정',
      owner: 'SETEC',
      kind: 'event',
      adapter: 'setec-events',
      url: 'https://www.setec.or.kr/front/schedule/list.do',
      method: '공식 HTML',
      interval: 21_600,
      parserVersion: 'setec-v1',
      allowedFields: ['title', 'venue', 'date', 'canonical_url'],
      policy: 'Official schedule metadata and original links only.',
      enabled: true,
      parse: parseSetecEvents,
    },
    {
      id: 'us-fiscal-debt',
      name: 'U.S. Treasury Fiscal Data',
      owner: 'U.S. Treasury',
      kind: 'macro-market',
      adapter: 'fiscal-data',
      url: 'https://api.fiscaldata.treasury.gov/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page%5Bsize%5D=1',
      method: 'API',
      interval: 21_600,
      parserVersion: 'fiscal-debt-v1',
      allowedFields: ['record_date', 'tot_pub_debt_out_amt'],
      policy: 'Official open government API.',
      enabled: true,
      parse: parseFiscalDebt,
    },
    fred({
      id: 'fred-sp500',
      name: 'S&P 500 일별 종가',
      seriesId: 'SP500',
      metricKey: 'market_sp500',
      label: 'S&P 500',
      unit: 'index points',
      group: 'market',
    }),
    fred({
      id: 'fred-nasdaq-composite',
      name: 'Nasdaq Composite 일별 종가',
      seriesId: 'NASDAQCOM',
      metricKey: 'market_nasdaq_composite',
      label: 'Nasdaq Composite',
      unit: 'index points',
      group: 'market',
    }),
    fred({
      id: 'fred-broad-dollar',
      name: 'Fed 광의 달러지수',
      seriesId: 'DTWEXBGS',
      metricKey: 'market_usd_broad',
      label: 'Fed Broad Dollar Index',
      unit: 'index points',
      group: 'market',
    }),
    fred({
      id: 'fred-wti-spot',
      name: 'WTI Cushing 현물가격',
      seriesId: 'DCOILWTICO',
      metricKey: 'market_wti_spot',
      label: 'WTI 현물',
      unit: 'USD/barrel',
      group: 'market',
    }),
    fred({
      id: 'fred-us-headline-cpi',
      name: '미국 소비자물가지수',
      seriesId: 'CPIAUCNS',
      metricKey: 'macro_us_cpi_yoy',
      label: '미국 CPI 전년비',
      unit: '%',
      group: 'macro',
      calculation: 'yoy',
    }),
    fred({
      id: 'fred-us-core-pce',
      name: '미국 근원 PCE 물가지수',
      seriesId: 'PCEPILFE',
      metricKey: 'macro_us_core_pce_yoy',
      label: '미국 근원 PCE 전년비',
      unit: '%',
      group: 'macro',
      calculation: 'yoy',
    }),
    fred({
      id: 'fred-us-unemployment',
      name: '미국 실업률',
      seriesId: 'UNRATE',
      metricKey: 'macro_us_unemployment',
      label: '미국 실업률',
      unit: '%',
      group: 'macro',
    }),
    fred({
      id: 'fred-us-payrolls',
      name: '미국 비농업 고용',
      seriesId: 'PAYEMS',
      metricKey: 'macro_us_payroll_change',
      label: '미국 비농업 고용 증감',
      unit: '천 명',
      group: 'macro',
      calculation: 'difference',
    }),
    fred({
      id: 'fred-us-real-gdp',
      name: '미국 실질 GDP 성장률',
      seriesId: 'A191RL1Q225SBEA',
      metricKey: 'macro_us_real_gdp_qoq',
      label: '미국 실질 GDP 전기비 연율',
      unit: '%',
      group: 'macro',
    }),
    fred({
      id: 'fred-us-retail-sales',
      name: '미국 소매판매',
      seriesId: 'RSAFS',
      metricKey: 'macro_us_retail_sales_mom',
      label: '미국 소매판매 전월비',
      unit: '%',
      group: 'macro',
      calculation: 'period_change',
    }),
    fred({
      id: 'fred-us-final-demand-ppi',
      name: '미국 최종수요 생산자물가지수',
      seriesId: 'PPIFIS',
      metricKey: 'macro_us_ppi_yoy',
      label: '미국 최종수요 PPI 전년비',
      unit: '%',
      group: 'macro',
      calculation: 'yoy',
    }),
    fred({
      id: 'fred-fed-target-upper',
      name: '미국 연방기금 목표금리 상단',
      seriesId: 'DFEDTARU',
      metricKey: 'macro_us_fed_target_upper',
      label: 'Fed 목표금리 상단',
      unit: '%',
      group: 'macro',
    }),
    {
      id: 'us-treasury-10y',
      name: '미국 재무부 10년물 금리',
      owner: 'U.S. Department of the Treasury',
      kind: 'macro-market',
      adapter: 'treasury-yields',
      url: `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=${treasuryFeedYear()}`,
      publicUrl:
        'https://home.treasury.gov/resource-center/data-chart-center/interest-rates/TextView?type=daily_treasury_yield_curve',
      resolveUrl: () =>
        `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/pages/xml?data=daily_treasury_yield_curve&field_tdr_date_value=${treasuryFeedYear()}`,
      method: '공식 XML',
      interval: 21_600,
      parserVersion: 'treasury-yields-v1',
      allowedFields: ['NEW_DATE', 'BC_10YEAR'],
      policy: 'Official U.S. Treasury daily interest-rate feed.',
      enabled: true,
      parse: parseTreasuryYields,
    },
    {
      id: 'ecb-reference-rates',
      name: 'ECB 기준 환율',
      owner: 'European Central Bank',
      kind: 'macro-market',
      adapter: 'ecb-fx',
      url: 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-hist-90d.xml',
      method: 'API',
      interval: 21_600,
      parserVersion: 'ecb-fx-v2',
      allowedFields: ['currency', 'rate', 'date'],
      policy: 'Official reference-rate feed; attribution required.',
      enabled: true,
      parse: parseEcbFx,
    },
    {
      id: 'bea-economic-calendar',
      name: '미국 BEA 경제지표 일정',
      owner: 'U.S. Bureau of Economic Analysis',
      kind: 'economic-calendar',
      adapter: 'bea-calendar',
      url: 'https://www.bea.gov/news/schedule',
      method: '공식 HTML',
      interval: 21_600,
      parserVersion: 'bea-calendar-v2',
      allowedFields: ['release_date', 'release_time', 'release_title'],
      policy:
        'Official release schedule; titles, times, and original link only.',
      enabled: true,
      parse: parseBeaSchedule,
    },
    {
      id: 'bls-release-calendar',
      name: '미국 BLS 물가·고용 발표 일정',
      owner: 'U.S. Bureau of Labor Statistics',
      kind: 'economic-calendar',
      adapter: 'bls-calendar',
      url: 'https://www.bls.gov/schedule/news_release/bls.ics',
      method: '공식 iCalendar',
      interval: 21_600,
      parserVersion: 'bls-calendar-v2',
      allowedFields: ['SUMMARY', 'DTSTART', 'UID'],
      policy:
        'Official release calendar; dates, release names and source links only.',
      enabled: true,
      parse: parseBlsSchedule,
    },
    {
      id: 'fed-fomc-calendar',
      name: '미국 FOMC 회의 일정',
      owner: 'Board of Governors of the Federal Reserve System',
      kind: 'economic-calendar',
      adapter: 'fed-calendar',
      url: 'https://www.federalreserve.gov/monetarypolicy/fomccalendars.htm',
      method: '공식 HTML',
      interval: 21_600,
      parserVersion: 'fed-calendar-v2',
      allowedFields: ['meeting_month', 'meeting_date'],
      policy:
        'Official FOMC calendar; schedule metadata and original link only.',
      enabled: true,
      parse: parseFedSchedule,
    },
    {
      id: 'bok-mpb-calendar',
      name: '한국은행 금통위 일정',
      owner: '한국은행',
      kind: 'economic-calendar',
      adapter: 'bok-calendar',
      url: 'https://www.bok.or.kr/eng/main/contents.do?menuNo=400020',
      method: '공식 HTML',
      interval: 21_600,
      parserVersion: 'bok-calendar-v2',
      allowedFields: ['meeting_date'],
      policy:
        'Official monetary-policy meeting schedule; date and original link only.',
      enabled: true,
      parse: parseBokSchedule,
    },
    {
      id: 'ecb-policy-calendar',
      name: 'ECB 통화정책회의 일정',
      owner: 'European Central Bank',
      kind: 'economic-calendar',
      adapter: 'ecb-calendar',
      url: 'https://www.ecb.europa.eu/press/calendars/mgcgc/html/index.en.html',
      method: '공식 HTML',
      interval: 21_600,
      parserVersion: 'ecb-calendar-v2',
      allowedFields: ['meeting_date', 'meeting_title'],
      policy:
        'Official Governing Council calendar; schedule metadata and original link only.',
      enabled: true,
      parse: parseEcbSchedule,
    },
    {
      id: 'kostat-release-calendar',
      name: '국가데이터처 주요 경제통계 일정',
      owner: '국가데이터처',
      kind: 'economic-calendar',
      adapter: 'kostat-calendar',
      url: `https://www.kostat.go.kr/newsPln.es?mid=a10305000000&oa_mm=${currentKostatMonth()}`,
      publicUrl: 'https://www.kostat.go.kr/newsPln.es?mid=a10305000000',
      resolveUrl: () =>
        `https://www.kostat.go.kr/newsPln.es?mid=a10305000000&oa_mm=${currentKostatMonth()}`,
      method: '공식 HTML',
      interval: 21_600,
      parserVersion: 'kostat-calendar-v1',
      allowedFields: ['release_date', 'release_time', 'release_title'],
      policy:
        'Official press-release schedule; tracked macro titles and times only.',
      enabled: true,
      parse: parseKostatSchedule,
    },
    {
      id: 'nbs-release-calendar',
      name: '중국 국가통계국 주요 발표 일정',
      owner: 'National Bureau of Statistics of China',
      kind: 'economic-calendar',
      adapter: 'nbs-calendar',
      url: nbsCalendarUrl,
      publicUrl:
        'https://www.stats.gov.cn/english/PressRelease/ReleaseCalendar/',
      method: '공식 HTML',
      interval: 21_600,
      parserVersion: 'nbs-calendar-v1',
      allowedFields: ['release_date', 'release_time', 'release_title'],
      policy: 'Official annual release calendar; dates may be revised by NBS.',
      enabled: true,
      parse: (body, context) =>
        parseNbsSchedule(body, { ...context, year: today.getFullYear() }),
    },
    {
      id: 'boj-mpm-calendar',
      name: '일본은행 금융정책회의 일정',
      owner: 'Bank of Japan',
      kind: 'economic-calendar',
      adapter: 'boj-calendar',
      url: 'https://www.boj.or.jp/en/mopo/mpmsche_minu/',
      method: '공식 HTML',
      interval: 21_600,
      parserVersion: 'boj-calendar-v1',
      allowedFields: ['meeting_date', 'release_schedule'],
      policy:
        'Official Monetary Policy Meeting schedule; dates and original link only.',
      enabled: true,
      parse: parseBojSchedule,
    },
    {
      id: 'opendart-disclosures',
      name: 'OpenDART 최근 공시',
      owner: '금융감독원',
      kind: 'disclosure',
      adapter: 'dart',
      // Display only. Polls go through collect, which pages the listed-company
      // list and computes its date window in Seoul time at every call.
      url: DART_LIST_URL,
      publicUrl: 'https://opendart.fss.or.kr/',
      method: 'API',
      interval: 300,
      parserVersion: 'dart-v2',
      allowedFields: metadataFields,
      policy: 'Official disclosure API; server-side key required.',
      enabled: Boolean(dartKey),
      missingReason: dartKey ? null : 'DART_API_KEY 필요',
      parse: parseDart,
      collect: dartKey
        ? ({ fetchPage, knownIds }) =>
            collectDart({
              key: dartKey,
              fetchPage,
              knownIds,
              sourceId: 'opendart-disclosures',
            })
        : undefined,
    },
    {
      id: 'krx-index',
      name: 'KRX 지수 확정값',
      owner: '한국거래소',
      kind: 'macro-market',
      adapter: 'krx',
      url: krxEndpoint || 'https://openapi.krx.co.kr/',
      publicUrl: 'https://openapi.krx.co.kr/',
      method: 'API',
      interval: 21_600,
      parserVersion: 'krx-index-v1',
      allowedFields: ['date', 'index_name', 'close', 'change', 'market_cap'],
      policy: 'Official KRX API; approved endpoint and key required.',
      enabled: Boolean(krxKey && krxEndpoint),
      missingReason:
        krxKey && krxEndpoint ? null : 'KRX_AUTH_KEY와 KRX_ENDPOINT 필요',
      headers: krxKey ? { AUTH_KEY: krxKey } : {},
      parse: parseKrxIndex,
    },
  ];
}

export function safeSourceUrl(source) {
  return (
    source.publicUrl ??
    source.url.replace(/([?&]crtfc_key=)[^&]+/i, '$1[redacted]')
  );
}
