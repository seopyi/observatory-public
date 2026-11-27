import { createHash } from 'node:crypto';
import { createKisMarketReaders } from './kis-market-readers.mjs';
import { brokerPaperLimitPrice } from './price-limits.mjs';
import { sameBrokerOrderId } from './broker-order-identity.mjs';
import { usSession, usTradingMinuteIsValid } from './kis-us-session.mjs';
import {
  domesticSession,
  domesticTradingMinuteIsValid,
} from './kis-domestic-session.mjs';

export const KIS_PAPER_BASE_URL =
  'https://openapivts.koreainvestment.com:29443';
export const KIS_PAPER_ADAPTER_ID = 'kis-paper-v1';
// KIS notice updated 2026-04-20: paper REST is one request per second.
// Leave a small margin and never allow a caller to lower this account budget.
export const KIS_PAPER_REQUEST_SPACING_MS = 1_100;

const operation = (path, trId) => Object.freeze({ path, trId });

// Audited against the current KIS Open Trading API examples. Keep every paper
// endpoint and TR ID in one snapshot so a vendor contract change cannot be
// applied to only one side of submission and reconciliation by accident.
export const KIS_PAPER_API_CONTRACT = Object.freeze({
  verifiedAt: '2026-09-29',
  baseUrl: KIS_PAPER_BASE_URL,
  token: Object.freeze({ path: '/oauth2/tokenP' }),
  quote: Object.freeze({
    KR: operation(
      '/uapi/domestic-stock/v1/quotations/inquire-price',
      'FHKST01010100',
    ),
    US: operation('/uapi/overseas-price/v1/quotations/price', 'HHDFS00000300'),
  }),
  minuteBars: Object.freeze({
    KR: operation(
      '/uapi/domestic-stock/v1/quotations/inquire-time-itemchartprice',
      'FHKST03010200',
    ),
  }),
  marketSchedule: Object.freeze({
    KR: operation(
      '/uapi/domestic-stock/v1/quotations/chk-holiday',
      'CTCA0903R',
    ),
  }),
  order: Object.freeze({
    KR_BUY: operation(
      '/uapi/domestic-stock/v1/trading/order-cash',
      'VTTC0012U',
    ),
    KR_SELL: operation(
      '/uapi/domestic-stock/v1/trading/order-cash',
      'VTTC0011U',
    ),
    US_BUY: operation('/uapi/overseas-stock/v1/trading/order', 'VTTT1002U'),
    US_SELL: operation('/uapi/overseas-stock/v1/trading/order', 'VTTT1001U'),
  }),
  cancel: Object.freeze({
    KR: operation(
      '/uapi/domestic-stock/v1/trading/order-rvsecncl',
      'VTTC0013U',
    ),
    US: operation(
      '/uapi/overseas-stock/v1/trading/order-rvsecncl',
      'VTTT1004U',
    ),
  }),
  openOrders: Object.freeze({
    KR: operation(
      '/uapi/domestic-stock/v1/trading/inquire-daily-ccld',
      'VTTC0081R',
    ),
    US: operation('/uapi/overseas-stock/v1/trading/inquire-nccs', 'VTTS3018R'),
  }),
  executions: Object.freeze({
    KR: operation(
      '/uapi/domestic-stock/v1/trading/inquire-daily-ccld',
      'VTTC0081R',
    ),
    US: operation('/uapi/overseas-stock/v1/trading/inquire-ccnl', 'VTTS3035R'),
  }),
  balance: Object.freeze({
    KR: operation(
      '/uapi/domestic-stock/v1/trading/inquire-balance',
      'VTTC8434R',
    ),
    US: operation(
      '/uapi/overseas-stock/v1/trading/inquire-balance',
      'VTTS3012R',
    ),
  }),
  buyingPower: operation(
    '/uapi/overseas-stock/v1/trading/inquire-psamount',
    'VTTS3007R',
  ),
});

const USA_EXCHANGES = new Set(['NASD', 'NYSE', 'AMEX']);
const QUOTE_EXCHANGE = Object.freeze({ NASD: 'NAS', NYSE: 'NYS', AMEX: 'AMS' });

const number = (value) => {
  const parsed = Number(String(value ?? '').replaceAll(',', ''));
  return Number.isFinite(parsed) ? parsed : 0;
};
const optionalNumber = (value) => {
  if (value === null || value === undefined || String(value).trim() === '')
    return null;
  const parsed = Number(String(value).replaceAll(',', ''));
  return Number.isFinite(parsed) ? parsed : null;
};
const text = (value) => String(value ?? '').trim();
const rows = (value) =>
  Array.isArray(value)
    ? value
    : value && typeof value === 'object'
      ? [value]
      : [];
const dateStamp = (at, timeZone = 'Asia/Seoul') => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date(at))
      .map((item) => [item.type, item.value]),
  );
  return `${parts.year}${parts.month}${parts.day}`;
};
const iso = (at) => new Date(at).toISOString();
const timeStamp = (at, timeZone = 'Asia/Seoul') => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en', {
      timeZone,
      hourCycle: 'h23',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(new Date(at))
      .map((item) => [item.type, item.value]),
  );
  return `${parts.hour}${parts.minute}${parts.second}`;
};
const domesticRegularSession = (at) => {
  return domesticSession(at).orderAllowed;
};
const brokerDateTime = (day, time, timeZone = 'Asia/Seoul') => {
  if (!/^\d{8}$/.test(day) || !/^\d{6}$/.test(time)) return null;
  const intended = {
    year: Number(day.slice(0, 4)),
    month: Number(day.slice(4, 6)),
    day: Number(day.slice(6, 8)),
    hour: Number(time.slice(0, 2)),
    minute: Number(time.slice(2, 4)),
    second: Number(time.slice(4, 6)),
  };
  const desiredUtc = Date.UTC(
    intended.year,
    intended.month - 1,
    intended.day,
    intended.hour,
    intended.minute,
    intended.second,
  );
  let candidate = desiredUtc;
  const formatter = new Intl.DateTimeFormat('en', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const observed = Object.fromEntries(
      formatter
        .formatToParts(new Date(candidate))
        .map((item) => [item.type, item.value]),
    );
    const observedUtc = Date.UTC(
      Number(observed.year),
      Number(observed.month) - 1,
      Number(observed.day),
      Number(observed.hour),
      Number(observed.minute),
      Number(observed.second),
    );
    const correction = desiredUtc - observedUtc;
    candidate += correction;
    if (correction === 0) break;
  }
  return iso(candidate);
};

export class KisPaperApiError extends Error {
  constructor(
    message,
    {
      code = 'KIS_API_ERROR',
      status = null,
      upstreamCode = null,
      requestPath = null,
    } = {},
  ) {
    super(message);
    this.name = 'KisPaperApiError';
    this.code = code;
    this.status = status;
    // Diagnostics only: retain the existing failure/recovery classification.
    this.upstreamCode = /^EGW\d{5}$/.test(upstreamCode ?? '')
      ? upstreamCode
      : null;
    this.requestPath = /^\/(?:uapi|oauth2)\/[A-Za-z0-9/_-]+$/.test(
      requestPath ?? '',
    )
      ? requestPath
      : null;
  }
}

export class KisPaperAmbiguousSubmissionError extends Error {
  constructor(message = 'KIS 주문 응답을 확정할 수 없습니다.') {
    super(message);
    this.name = 'KisPaperAmbiguousSubmissionError';
    this.code = 'KIS_SUBMISSION_AMBIGUOUS';
    this.lookupRequired = true;
    this.retrySafe = false;
  }
}

export function kisPaperFailureCode(error) {
  const code = text(error?.code).toUpperCase();
  return /^[A-Z0-9_-]{1,64}$/.test(code) ? code : 'KIS_UNEXPECTED_ERROR';
}

export function inspectKisPaperConfiguration(config = {}) {
  const required = [
    text(config.appKey),
    text(config.appSecret),
    text(config.account),
  ];
  const accountProductCode = text(config.accountProductCode || '01');
  const present = required.filter(Boolean).length;
  const complete = present === required.length;
  const validAccount =
    /^\d{8}$/.test(required[2]) && /^\d{2}$/.test(accountProductCode);
  return {
    adapterId: KIS_PAPER_ADAPTER_ID,
    environment: 'paper',
    credentialsConfigured: complete && validAccount,
    configurationValid: present === 0 || (complete && validAccount),
    submissionEnabled:
      complete && validAccount && config.submissionEnabled === true,
  };
}

function instrument(input = {}) {
  const original = text(input.symbol).toUpperCase();
  const korean = original.match(/^(\d{6})(?:\.(KS|KQ))?$/);
  if (korean) {
    if (
      input.market &&
      !['KR', 'KRX'].includes(text(input.market).toUpperCase())
    )
      throw new Error('국내 종목 코드와 시장 구분이 일치하지 않습니다.');
    return {
      market: 'KR',
      symbol: korean[1],
      displaySymbol: original.includes('.') ? original : `${korean[1]}.KS`,
      exchange: 'KRX',
      quoteExchange: 'J',
      currency: 'KRW',
    };
  }
  if (!/^[A-Z][A-Z0-9.-]{0,9}$/.test(original))
    throw new Error('지원하는 국내 6자리 또는 미국 종목 코드가 아닙니다.');
  const exchange = text(input.exchange).toUpperCase();
  if (!USA_EXCHANGES.has(exchange))
    throw new Error('미국 주문에는 NASD, NYSE 또는 AMEX 거래소가 필요합니다.');
  return {
    market: 'US',
    symbol: original,
    displaySymbol: original,
    exchange,
    quoteExchange: QUOTE_EXCHANGE[exchange],
    currency: 'USD',
  };
}

function usAccountDescriptor(input = {}) {
  const exchange = text(input.exchange || 'NASD').toUpperCase();
  if (!USA_EXCHANGES.has(exchange))
    throw new Error('미국 조회에는 NASD, NYSE 또는 AMEX 거래소가 필요합니다.');
  return {
    market: 'US',
    symbol: '',
    displaySymbol: '',
    exchange,
    quoteExchange: QUOTE_EXCHANGE[exchange],
    currency: 'USD',
  };
}

const orderId = (row) => text(row.odno ?? row.ODNO);
const orgNo = (row) =>
  text(
    row.krx_fwdg_ord_orgno ??
      row.KRX_FWDG_ORD_ORGNO ??
      row.ord_gno_brno ??
      row.ORD_GNO_BRNO,
  );

function brokerOrder(row, descriptor, clientOrderId = null) {
  const quantity = number(row.ord_qty ?? row.ft_ord_qty);
  const filledQuantity = number(
    row.tot_ccld_qty ?? row.ft_ccld_qty ?? row.ccld_qty,
  );
  const remainingQuantity = number(
    row.psbl_qty ?? row.nccs_qty ?? row.ft_ccld_nccs_qty,
  );
  return {
    clientOrderId,
    brokerOrderId: orderId(row),
    brokerOrgNo: orgNo(row),
    symbol: text(row.pdno ?? row.ovrs_pdno) || descriptor?.symbol || null,
    market: descriptor?.market ?? null,
    exchange:
      text(row.ovrs_excg_cd ?? row.excg_id_dvsn_cd) ||
      descriptor?.exchange ||
      null,
    side:
      text(row.sll_buy_dvsn_cd ?? row.sll_buy_dvsn) === '01'
        ? 'sell'
        : text(row.sll_buy_dvsn_cd ?? row.sll_buy_dvsn) === '02'
          ? 'buy'
          : null,
    quantity,
    filledQuantity,
    remainingQuantity:
      remainingQuantity || Math.max(0, quantity - filledQuantity),
    limitPrice: number(row.ord_unpr ?? row.ovrs_ord_unpr ?? row.ft_ord_unpr3),
    rawStatus: text(row.ord_dvsn_name ?? row.ord_stat_name) || null,
  };
}

function execution(
  row,
  descriptor,
  clientOrderId = null,
  fallbackAt = Date.now(),
) {
  const brokerOrderId = orderId(row);
  const quantity = number(row.tot_ccld_qty ?? row.ft_ccld_qty ?? row.ccld_qty);
  const price = number(
    row.avg_prvs ?? row.avg_ccld_unpr ?? row.ft_ccld_unpr3 ?? row.ccld_unpr,
  );
  const day = text(row.ord_dt) || dateStamp(fallbackAt);
  const time = text(row.ord_tmd ?? row.ccld_tmd);
  const executionId = `${descriptor.market}-${day}-${brokerOrderId}`;
  const domesticDay = text(row.dmst_ord_dt);
  const domesticTime = text(row.thco_ord_tmd);
  const domesticAt =
    descriptor.market === 'US'
      ? brokerDateTime(domesticDay, domesticTime, 'Asia/Seoul')
      : null;
  const orderAt =
    domesticAt ??
    brokerDateTime(
      day,
      time,
      descriptor.market === 'US' ? 'America/New_York' : 'Asia/Seoul',
    );
  return {
    executionId,
    sourceExecutionId: executionId,
    clientOrderId,
    brokerOrderId,
    side:
      text(row.sll_buy_dvsn_cd ?? row.sll_buy_dvsn) === '01'
        ? 'sell'
        : text(row.sll_buy_dvsn_cd ?? row.sll_buy_dvsn) === '02'
          ? 'buy'
          : null,
    symbol: text(row.pdno ?? row.ovrs_pdno) || descriptor.symbol,
    market: descriptor.market,
    exchange: text(row.ovrs_excg_cd) || descriptor.exchange,
    quantity,
    price,
    fee: number(row.tot_fee ?? row.fee ?? row.tot_tax),
    // KIS inquire-ccnl exposes the order time, not a reliable fill time. Use
    // the completed inquiry receipt time for daily loss controls and retain
    // the reported order timestamp only as supporting metadata.
    at: iso(fallbackAt),
    observationTimePolicy: 'kis-execution-receipt-v2',
    orderAt,
    timeBasis: 'observed',
  };
}

export function createKisPaperAdapter(options = {}) {
  const config = inspectKisPaperConfiguration(options);
  if (!config.configurationValid)
    throw new Error(
      'KIS 모의투자 설정이 일부만 있거나 계좌 형식이 잘못됐습니다.',
    );
  if (!config.credentialsConfigured)
    throw new Error('KIS 모의투자 자격증명과 계좌 정보가 필요합니다.');
  if (options.baseUrl && options.baseUrl !== KIS_PAPER_BASE_URL)
    throw new Error('KIS 어댑터는 공식 모의투자 주소만 사용할 수 있습니다.');

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== 'function')
    throw new Error('fetch 구현이 필요합니다.');
  const now = options.now ?? Date.now;
  const timeoutMs = Math.max(
    1_000,
    Math.min(30_000, options.timeoutMs ?? 12_000),
  );
  const configuredSpacing = Number(options.requestSpacingMs);
  const requestSpacingMs = Number.isFinite(configuredSpacing)
    ? Math.max(KIS_PAPER_REQUEST_SPACING_MS, Math.min(5_000, configuredSpacing))
    : KIS_PAPER_REQUEST_SPACING_MS;
  const monotonicNow = options.monotonicNow ?? (() => performance.now());
  const sleepImpl =
    options.sleepImpl ??
    ((delay) => new Promise((resolve) => setTimeout(resolve, delay)));
  const maxQuoteAgeMs = Math.max(
    1_000,
    Math.min(60_000, options.maxQuoteAgeMs ?? 10_000),
  );
  const appKey = text(options.appKey);
  const appSecret = text(options.appSecret);
  const account = text(options.account);
  const accountProductCode = text(options.accountProductCode || '01');
  const submissionEnabled = config.submissionEnabled;
  const recentQuotes = new Map();
  const realtimeBooks = new Map();
  const domesticMarketDays = new Map();
  const domesticSessionEvidence = new Map();
  let domesticScheduleSupported = true;
  let token = null;
  let tokenExpiresAt = 0;
  let tokenRequest = null;
  let requestQueue = Promise.resolve();
  let nextRequestAt = 0;

  const endpoint = (path) => `${KIS_PAPER_BASE_URL}${path}`;
  const marketReaders = createKisMarketReaders(request, now);

  const scheduleRequest = options.scheduleRequest ?? localScheduleRequest;
  async function localScheduleRequest(send, { signal } = {}) {
    let pendingResponse;
    const scheduled = requestQueue.then(async () => {
      signal?.throwIfAborted();
      let delay = nextRequestAt - monotonicNow();
      while (delay > 0) {
        await sleepImpl(delay);
        delay = nextRequestAt - monotonicNow();
      }
      nextRequestAt = monotonicNow() + requestSpacingMs;
      signal?.throwIfAborted();
      // Start the actual fetch inside its slot. Reserving a slot and resuming
      // the caller later can bunch concurrent fetches together after a stall.
      pendingResponse = send();
    });
    requestQueue = scheduled.catch(() => undefined);
    await scheduled;
    return pendingResponse;
  }

  async function responseJson(response, path) {
    let body;
    try {
      body = await response.json();
    } catch {
      throw new KisPaperApiError(`KIS ${path} 응답을 해석할 수 없습니다.`, {
        code: 'KIS_INVALID_RESPONSE',
        status: response.status,
        requestPath: path,
      });
    }
    if (!response.ok)
      throw new KisPaperApiError(`KIS ${path} 요청이 실패했습니다.`, {
        code: text(body?.msg_cd) || 'KIS_HTTP_ERROR',
        status: response.status,
        upstreamCode: body?.error_code ?? body?.msg_cd,
        requestPath: path,
      });
    if ('rt_cd' in body && text(body.rt_cd) !== '0')
      throw new KisPaperApiError(
        `KIS 요청 거부: ${text(body.msg1) || '사유 미제공'}`,
        { code: text(body.msg_cd) || 'KIS_REJECTED', status: response.status },
      );
    return body;
  }

  async function accessToken() {
    if (token && now() < tokenExpiresAt) return token;
    if (tokenRequest) return tokenRequest;
    tokenRequest = (async () => {
      let response = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        try {
          response = await scheduleRequest(
            () =>
              fetchImpl(endpoint(KIS_PAPER_API_CONTRACT.token.path), {
                method: 'POST',
                headers: {
                  'content-type': 'application/json',
                  accept: 'text/plain',
                },
                body: JSON.stringify({
                  grant_type: 'client_credentials',
                  appkey: appKey,
                  appsecret: appSecret,
                }),
                signal: AbortSignal.timeout(timeoutMs),
              }),
            { path: KIS_PAPER_API_CONTRACT.token.path, method: 'POST' },
          );
          break;
        } catch {
          if (attempt < 2) {
            await sleepImpl(1_500 * (attempt + 1));
            continue;
          }
          throw new KisPaperApiError(
            'KIS 모의투자 인증 서버에 연결할 수 없습니다.',
            {
              code: 'KIS_TOKEN_TRANSPORT',
            },
          );
        }
      }
      const body = await responseJson(
        response,
        KIS_PAPER_API_CONTRACT.token.path,
      );
      const nextToken = text(body.access_token);
      if (!nextToken)
        throw new KisPaperApiError('KIS 접근 토큰이 응답에 없습니다.', {
          code: 'KIS_TOKEN_MISSING',
        });
      const explicitExpiry = Date.parse(body.access_token_token_expired ?? '');
      const lifetimeMs = Math.max(60_000, number(body.expires_in) * 1_000);
      token = nextToken;
      tokenExpiresAt = Number.isFinite(explicitExpiry)
        ? explicitExpiry - 60_000
        : now() + (lifetimeMs || 23 * 60 * 60_000) - 60_000;
      return token;
    })().finally(() => {
      tokenRequest = null;
    });
    return tokenRequest;
  }

  async function request(
    path,
    {
      method = 'GET',
      trId,
      params,
      body,
      trCont = '',
      beforeSend,
      signal,
      priority = 0,
    },
  ) {
    const readOnly = method === 'GET';
    for (let attempt = 0; ; attempt += 1) {
      signal?.throwIfAborted();
      const authorization = await accessToken();
      const url = new URL(endpoint(path));
      if (params)
        for (const [key, value] of Object.entries(params))
          url.searchParams.set(key, String(value ?? ''));
      let response;
      try {
        response = await scheduleRequest(
          () => {
            beforeSend?.();
            return fetchImpl(url, {
              method,
              headers: {
                'content-type': 'application/json',
                accept: 'text/plain',
                authorization: `Bearer ${authorization}`,
                appkey: appKey,
                appsecret: appSecret,
                tr_id: trId,
                custtype: 'P',
                tr_cont: trCont,
              },
              body: body ? JSON.stringify(body) : undefined,
              signal: signal
                ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
                : AbortSignal.timeout(timeoutMs),
            });
          },
          { signal, priority: readOnly ? priority : 20, path, method },
        );
      } catch (caught) {
        signal?.throwIfAborted();
        if (caught instanceof KisPaperApiError) throw caught;
        const error = new KisPaperApiError(`KIS ${path} 연결이 끊겼습니다.`, {
          code: 'KIS_TRANSPORT',
        });
        error.requestPath = path;
        if (!(readOnly && attempt < 3)) throw error;
        await sleepImpl(1_500 * (attempt + 1));
        continue;
      }
      try {
        return {
          body: await responseJson(response, path),
          headers: response.headers,
        };
      } catch (error) {
        // KIS can enforce a stricter per-second quota than the documented
        // client pacing at busy moments: EGW00201 at the gateway, EGW00215
        // ("원장에서 허용 가능한 초당 거래건수를 초과") at the ledger, which a
        // second process on the same app key triggers. Only idempotent reads
        // may retry; order/cancel POST requests must remain exactly-once.
        if (
          !(
            readOnly &&
            ['EGW00201', 'EGW00215'].includes(error?.code) &&
            attempt < 3
          )
        ) {
          error.requestPath = path;
          throw error;
        }
        if (!options.quotaWaitApplied?.(response))
          await sleepImpl(1_500 * (attempt + 1));
      }
    }
  }

  async function paged(
    path,
    trId,
    params,
    outputKey,
    contextSize,
    context = {},
  ) {
    const result = [];
    let outputPresent = true;
    const next = { ...params };
    let trCont = '';
    for (let page = 0; page < 10; page += 1) {
      const response = await request(path, {
        trId,
        params: next,
        trCont,
        signal: context.signal,
        priority: context.priority ?? 5,
      });
      outputPresent &&=
        response.body[outputKey] !== null &&
        typeof response.body[outputKey] === 'object';
      result.push(...rows(response.body[outputKey]));
      const continuation = text(
        response.headers?.get?.('tr_cont'),
      ).toUpperCase();
      if (!['M', 'F'].includes(continuation))
        return {
          rows: result,
          outputPresent,
          summary: rows(response.body.output2),
          body: response.body,
        };
      const suffix = String(contextSize);
      next[`CTX_AREA_FK${suffix}`] = text(
        response.body[`ctx_area_fk${suffix}`],
      );
      next[`CTX_AREA_NK${suffix}`] = text(
        response.body[`ctx_area_nk${suffix}`],
      );
      trCont = 'N';
    }
    throw new KisPaperApiError(
      'KIS 연속조회가 안전 페이지 한도를 넘었습니다.',
      {
        code: 'KIS_PAGINATION_LIMIT',
      },
    );
  }

  async function getQuote(input) {
    const descriptor = instrument(input);
    const response =
      descriptor.market === 'KR'
        ? await request(KIS_PAPER_API_CONTRACT.quote.KR.path, {
            trId: KIS_PAPER_API_CONTRACT.quote.KR.trId,
            signal: input?.signal,
            priority: input?.priority ?? (input?.kind === 'quote' ? 10 : 0),
            params: {
              FID_COND_MRKT_DIV_CODE: descriptor.quoteExchange,
              FID_INPUT_ISCD: descriptor.symbol,
            },
          })
        : await request(KIS_PAPER_API_CONTRACT.quote.US.path, {
            trId: KIS_PAPER_API_CONTRACT.quote.US.trId,
            signal: input?.signal,
            priority: input?.priority ?? (input?.kind === 'quote' ? 10 : 0),
            params: {
              AUTH: '',
              EXCD: descriptor.quoteExchange,
              SYMB: descriptor.symbol,
            },
          });
    const output = rows(response.body.output)[0] ?? {};
    const price = number(
      descriptor.market === 'KR' ? output.stck_prpr : output.last,
    );
    if (!(price > 0))
      throw new KisPaperApiError('KIS 거래용 현재가가 비어 있습니다.', {
        code: 'KIS_QUOTE_MISSING',
      });
    const quote = {
      symbol: descriptor.displaySymbol,
      brokerSymbol: descriptor.symbol,
      market: descriptor.market,
      exchange: descriptor.exchange,
      currency: descriptor.currency,
      price,
      at: iso(now()),
      provider: 'KIS Open API paper REST',
      ...(descriptor.market === 'KR'
        ? {
            referencePrice: number(output.stck_sdpr),
            tickSize: optionalNumber(output.aspr_unit),
          }
        : {}),
      approvedForPaper: true,
    };
    if (input?.tradeId?.startsWith('kis-intraday:')) {
      const book = realtimeBooks.get(descriptor.displaySymbol);
      const valid =
        book &&
        book.exchange === descriptor.exchange &&
        book.market === descriptor.market &&
        now() - Date.parse(book.at) <= maxQuoteAgeMs &&
        Date.parse(book.at) <= now();
      if (!valid && input.leg !== 'exit')
        throw new KisPaperApiError('장중 주문용 실시간 호가가 없습니다.', {
          code: 'KIS_BOOK_EXPIRED',
        });
      if (valid)
        Object.assign(quote, {
          executionPolicy: 'intraday-book',
          bid: book.bid,
          ask: book.ask,
          bidSize: book.bidSize,
          askSize: book.askSize,
          bookAt: book.at,
        });
      else quote.executionPolicy = 'intraday-rest-exit';
    }
    recentQuotes.set(
      `${descriptor.market}:${descriptor.exchange}:${descriptor.symbol}`,
      {
        ...quote,
        observedAt: now(),
      },
    );
    return quote;
  }

  // Paper credentials only. The approval key stays in memory and never enters
  // account JSON, request logs, API responses or the observation archive.
  async function getRealtimeApproval() {
    const response = await scheduleRequest(
      () =>
        fetchImpl(endpoint('/oauth2/Approval'), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            grant_type: 'client_credentials',
            appkey: appKey,
            secretkey: appSecret,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        }),
      { path: '/oauth2/Approval', method: 'POST' },
    );
    const body = await responseJson(response, '/oauth2/Approval');
    if (!text(body.approval_key))
      throw new KisPaperApiError('KIS 모의 실시간 인증 실패', {
        code: 'KIS_WS_AUTH',
      });
    return text(body.approval_key);
  }

  async function getMarketStatus(input = {}) {
    const descriptor = instrument(input);
    const observedAt = now();
    if (descriptor.market !== 'KR') {
      const session = usSession(observedAt);
      const minutes = session.orderAllowed
        ? await marketReaders.getUsMinuteBars({
            ...input,
            exchange: descriptor.exchange,
          })
        : [];
      const recent = minutes
        .filter(
          (bar) => bar.volume > 0 && usTradingMinuteIsValid(bar.at, now()),
        )
        .at(-1);
      return {
        market: descriptor.market,
        exchange: descriptor.exchange,
        sessionDate: dateStamp(observedAt, 'America/New_York'),
        verified:
          session.verified && (!session.orderAllowed || Boolean(recent)),
        open: session.orderAllowed && Boolean(recent),
        officialOpenDay: session.openDay,
        regularSession: session.orderAllowed,
        ...(input.includeMinuteBars === true ? { minuteBars: minutes } : {}),
        sessionStart: iso(session.start),
        sessionEnd: iso(session.end),
        calendarSource:
          'NYSE/Nasdaq published 2026–2028 calendar + current KIS minute',
        checkedAt: iso(observedAt),
        reason: !session.verified
          ? '미국 공식 거래일 달력을 갱신해야 합니다.'
          : !session.orderAllowed
            ? '미국 정규장 대기 · 개장 시 자동 재평가'
            : recent
              ? '미국 정규장·오늘 KIS 체결 확인'
              : '미국 오늘 체결·시세 확인 중 · 주문 보류',
      };
    }

    const sessionDate = dateStamp(observedAt, 'Asia/Seoul');
    if (!domesticScheduleSupported)
      return domesticTradingEvidence(
        descriptor,
        input.signal,
        input.priority ?? (input.kind === 'quote' ? 10 : 0),
      );
    let calendar = domesticMarketDays.get(sessionDate);
    if (!calendar) {
      let response;
      try {
        response = await request(
          KIS_PAPER_API_CONTRACT.marketSchedule.KR.path,
          {
            trId: KIS_PAPER_API_CONTRACT.marketSchedule.KR.trId,
            signal: input.signal,
            priority: input.priority ?? (input.kind === 'quote' ? 10 : 0),
            params: {
              BASS_DT: sessionDate,
              CTX_AREA_FK: '',
              CTX_AREA_NK: '',
            },
          },
        );
      } catch (error) {
        // Some KIS paper accounts reject the real-only holiday TR. A weekday
        // guess is never evidence: authorize the paper session only from a
        // recent completed, positive-volume KIS bar stamped with today's date.
        if (!['EGW02006', 'EGW00213'].includes(error?.code)) throw error;
        domesticScheduleSupported = false;
        return domesticTradingEvidence(
          descriptor,
          input.signal,
          input.priority ?? (input.kind === 'quote' ? 10 : 0),
        );
      }
      const row = rows(response.body.output).find(
        (item) => text(item.bass_dt) === sessionDate,
      );
      const openDay = text(row?.opnd_yn);
      const tradingDay = text(row?.tr_day_yn);
      if (!['Y', 'N'].includes(openDay) || !['Y', 'N'].includes(tradingDay))
        throw new KisPaperApiError(
          'KIS 국내 개장일 상태를 확인할 수 없습니다.',
          { code: 'KIS_MARKET_SCHEDULE_MISSING' },
        );
      calendar = {
        officialOpenDay: openDay === 'Y' && tradingDay === 'Y',
        businessDay: text(row?.bzdy_yn) === 'Y',
      };
      domesticMarketDays.clear();
      domesticMarketDays.set(sessionDate, calendar);
    }
    const regularSession = domesticRegularSession(observedAt);
    const open = calendar.officialOpenDay && regularSession;
    return {
      market: descriptor.market,
      exchange: descriptor.exchange,
      sessionDate,
      verified: true,
      open,
      officialOpenDay: calendar.officialOpenDay,
      businessDay: calendar.businessDay,
      regularSession,
      phase: domesticSession(observedAt).phase,
      checkedAt: iso(observedAt),
      reason: !calendar.officialOpenDay
        ? 'KIS 공식 국내 개장일이 아닙니다.'
        : !regularSession
          ? '국내 정규장 주문 시간 09:00~15:30 밖입니다.'
          : null,
    };
  }

  async function domesticTradingEvidence(descriptor, signal, priority = 0) {
    const observedAt = now();
    const sessionDate = dateStamp(observedAt, 'Asia/Seoul');
    const regularSession = domesticRegularSession(observedAt);
    const base = {
      market: 'KR',
      exchange: descriptor.exchange,
      sessionDate,
      officialOpenDay: null,
      regularSession,
      phase: domesticSession(observedAt).phase,
      checkedAt: iso(observedAt),
      verificationMethod: 'completed-kis-minute',
    };
    if (!regularSession)
      return {
        ...base,
        verified: false,
        open: false,
        reason:
          '국내 정규장 주문 시간 09:00~15:30 밖입니다. 모의 서버 휴장일 API는 지원되지 않습니다.',
      };
    let evidence = domesticSessionEvidence.get(descriptor.symbol);
    if (!evidence || observedAt - evidence.checkedAt > 30_000) {
      const bars = await marketReaders.getDomesticMinuteBars({
        symbol: descriptor.displaySymbol,
        signal,
        priority,
      });
      const completed = bars
        .filter((bar) => {
          const at = Date.parse(bar.at);
          return (
            dateStamp(at, 'Asia/Seoul') === sessionDate &&
            domesticTradingMinuteIsValid(at, now()) &&
            bar.volume > 0
          );
        })
        .at(-1);
      evidence = { checkedAt: now(), at: completed?.at ?? null };
      domesticSessionEvidence.set(descriptor.symbol, evidence);
    }
    const verified = domesticTradingMinuteIsValid(evidence.at, now());
    return {
      ...base,
      verified,
      open: verified,
      evidenceAt: evidence.at,
      reason: verified
        ? null
        : '당일 최근 KIS 확정 분봉의 거래를 확인하지 못했습니다.',
    };
  }

  async function getRecentDomesticMinute(input = {}) {
    const descriptor = instrument(input);
    if (descriptor.market !== 'KR')
      throw new Error('국내 장중 확인은 국내 종목만 지원합니다.');
    const observedAt = now();
    const response = await request(KIS_PAPER_API_CONTRACT.minuteBars.KR.path, {
      trId: KIS_PAPER_API_CONTRACT.minuteBars.KR.trId,
      params: {
        FID_COND_MRKT_DIV_CODE: descriptor.quoteExchange,
        FID_INPUT_ISCD: descriptor.symbol,
        FID_INPUT_HOUR_1: timeStamp(observedAt, 'Asia/Seoul'),
        FID_PW_DATA_INCU_YN: 'N',
        FID_ETC_CLS_CODE: '',
      },
    });
    const candidates = rows(response.body.output2)
      .map((row) => ({
        symbol: descriptor.displaySymbol,
        brokerSymbol: descriptor.symbol,
        market: descriptor.market,
        exchange: descriptor.exchange,
        currency: descriptor.currency,
        price: number(row.stck_prpr),
        volume: number(row.cntg_vol),
        at: brokerDateTime(
          text(row.stck_bsop_date),
          text(row.stck_cntg_hour),
          'Asia/Seoul',
        ),
        provider: 'KIS Open API paper REST',
      }))
      .filter((item) => item.at && item.price > 0)
      .sort((left, right) => Date.parse(right.at) - Date.parse(left.at));
    if (!candidates.length)
      throw new KisPaperApiError(
        'KIS에서 오늘의 유효한 국내 분봉을 확인할 수 없습니다.',
        { code: 'KIS_CURRENT_SESSION_MISSING' },
      );
    return candidates[0];
  }

  function requireRecentQuote(descriptor) {
    const quote = recentQuotes.get(
      `${descriptor.market}:${descriptor.exchange}:${descriptor.symbol}`,
    );
    if (!quote || now() - quote.observedAt > maxQuoteAgeMs)
      throw new Error('KIS 거래용 현재가를 10초 이내에 다시 확인해야 합니다.');
    return quote;
  }

  async function submitOrder(input) {
    if (!submissionEnabled)
      throw new Error('KIS paper 주문 제출 스위치가 꺼져 있습니다.');
    if (input?.orderType !== 'limit')
      throw new Error('KIS paper 경계는 지정가 주문만 허용합니다.');
    if (!['buy', 'sell'].includes(input?.side))
      throw new Error('주문 방향은 buy 또는 sell이어야 합니다.');
    if (!Number.isInteger(input?.quantity) || input.quantity <= 0)
      throw new Error('주문 수량은 1주 이상의 정수여야 합니다.');
    if (!(Number.isFinite(input?.limitPrice) && input.limitPrice > 0))
      throw new Error('유효한 지정가가 필요합니다.');
    const descriptor = instrument(input);
    const quote = requireRecentQuote(descriptor);
    if (input?.quoteAt !== quote.at)
      throw new Error(
        '주문은 방금 조회한 동일한 KIS 현재가 시각과 연결되어야 합니다.',
      );
    if (
      Math.abs(input.limitPrice - brokerPaperLimitPrice(quote, input.side)) >
      1e-9
    )
      throw new Error(
        '주문 지정가는 동일한 KIS 현재가와 일치하거나 확인한 호가 단위로 내린 가격이어야 합니다.',
      );
    // One quote authorizes one submission attempt. Consume it before any order
    // request so a timeout or ambiguous response can never reuse the same quote.
    recentQuotes.delete(
      `${descriptor.market}:${descriptor.exchange}:${descriptor.symbol}`,
    );
    const domestic = descriptor.market === 'KR';
    const contract =
      KIS_PAPER_API_CONTRACT.order[
        `${descriptor.market}_${input.side.toUpperCase()}`
      ];
    const body = domestic
      ? {
          CANO: account,
          ACNT_PRDT_CD: accountProductCode,
          PDNO: descriptor.symbol,
          ORD_DVSN: '00',
          ORD_QTY: String(input.quantity),
          ORD_UNPR: String(input.limitPrice),
          EXCG_ID_DVSN_CD: 'KRX',
          SLL_TYPE: '',
          CNDT_PRIC: '',
        }
      : {
          CANO: account,
          ACNT_PRDT_CD: accountProductCode,
          OVRS_EXCG_CD: descriptor.exchange,
          PDNO: descriptor.symbol,
          ORD_QTY: String(input.quantity),
          OVRS_ORD_UNPR: String(input.limitPrice),
          CTAC_TLNO: '',
          MGCO_APTM_ODNO: '',
          SLL_TYPE: input.side === 'sell' ? '00' : '',
          ORD_SVR_DVSN_CD: '0',
          ORD_DVSN: '00',
        };
    try {
      const response = await request(contract.path, {
        method: 'POST',
        trId: contract.trId,
        body,
        beforeSend: () => {
          const signalExpiresAt = input.riskSnapshot?.signalExpiresAt;
          if (signalExpiresAt && !(Date.parse(signalExpiresAt) > now()))
            throw new KisPaperApiError(
              '호출 대기 중 장중 진입 신호가 만료됐습니다.',
              { code: 'KIS_SIGNAL_EXPIRED' },
            );
          if (domestic && !domesticRegularSession(now()))
            throw new KisPaperApiError(
              '국내 정규장 주문 시간이 종료됐습니다.',
              {
                code: 'KIS_MARKET_CLOSED',
              },
            );
          if (!domestic && !usSession(now()).orderAllowed)
            throw new KisPaperApiError('미국 정규장 주문 시간 밖입니다.', {
              code: 'KIS_MARKET_CLOSED',
            });
          if (now() - quote.observedAt > maxQuoteAgeMs)
            throw new KisPaperApiError(
              '호출 대기 중 KIS 현재가가 만료됐습니다. 새 시세로 다시 판단해야 합니다.',
              { code: 'KIS_QUOTE_EXPIRED' },
            );
          if (
            quote.executionPolicy === 'intraday-book' &&
            now() - Date.parse(quote.bookAt) > maxQuoteAgeMs
          )
            throw new KisPaperApiError(
              '호출 대기 중 장중 호가가 만료됐습니다.',
              { code: 'KIS_BOOK_EXPIRED' },
            );
        },
      });
      const output = rows(response.body.output)[0] ?? {};
      const brokerOrderId = orderId(output);
      if (!brokerOrderId) throw new Error('KIS 주문번호가 응답에 없습니다.');
      return {
        accepted: true,
        environment: 'paper',
        clientOrderId: input.clientOrderId,
        brokerOrderId,
        brokerOrgNo: orgNo(output),
        acceptedAt: iso(now()),
        market: descriptor.market,
        exchange: descriptor.exchange,
      };
    } catch (error) {
      if (
        error instanceof KisPaperApiError &&
        !['KIS_INVALID_RESPONSE', 'KIS_HTTP_ERROR', 'KIS_TRANSPORT'].includes(
          error.code,
        )
      )
        throw error;
      throw new KisPaperAmbiguousSubmissionError();
    }
  }

  async function cancelOrder(input) {
    if (!submissionEnabled)
      throw new Error('KIS paper 주문 제출 스위치가 꺼져 있습니다.');
    if (!text(input?.brokerOrderId))
      throw new Error('취소할 KIS 주문번호가 필요합니다.');
    const descriptor = instrument(input);
    const quantity = input.remainingQuantity ?? input.quantity;
    if (!Number.isInteger(quantity) || quantity <= 0)
      throw new Error('취소 가능 수량이 필요합니다.');
    const domestic = descriptor.market === 'KR';
    const contract = KIS_PAPER_API_CONTRACT.cancel[domestic ? 'KR' : 'US'];
    const body = domestic
      ? {
          CANO: account,
          ACNT_PRDT_CD: accountProductCode,
          KRX_FWDG_ORD_ORGNO: text(input.brokerOrgNo),
          ORGN_ODNO: text(input.brokerOrderId),
          ORD_DVSN: '00',
          RVSE_CNCL_DVSN_CD: '02',
          ORD_QTY: String(quantity),
          ORD_UNPR: '0',
          QTY_ALL_ORD_YN: 'Y',
          EXCG_ID_DVSN_CD: 'KRX',
        }
      : {
          CANO: account,
          ACNT_PRDT_CD: accountProductCode,
          OVRS_EXCG_CD: descriptor.exchange,
          PDNO: descriptor.symbol,
          ORGN_ODNO: text(input.brokerOrderId),
          RVSE_CNCL_DVSN_CD: '02',
          ORD_QTY: String(quantity),
          OVRS_ORD_UNPR: '0',
          MGCO_APTM_ODNO: '',
          ORD_SVR_DVSN_CD: '0',
        };
    try {
      const response = await request(contract.path, {
        method: 'POST',
        trId: contract.trId,
        body,
      });
      return {
        cancelled: true,
        brokerOrderId: text(input.brokerOrderId),
        responseOrderId: orderId(rows(response.body.output)[0] ?? {}) || null,
        requestedAt: iso(now()),
      };
    } catch (error) {
      if (
        error instanceof KisPaperApiError &&
        !['KIS_INVALID_RESPONSE', 'KIS_HTTP_ERROR', 'KIS_TRANSPORT'].includes(
          error.code,
        )
      )
        throw error;
      throw new KisPaperAmbiguousSubmissionError(
        'KIS 취소 응답을 확정할 수 없습니다.',
      );
    }
  }

  async function listOpenOrders(input = {}) {
    const market = text(input.market || 'KR').toUpperCase();
    if (market === 'KR') {
      const day = dateStamp(input.at ?? now(), 'Asia/Seoul');
      const page = await paged(
        KIS_PAPER_API_CONTRACT.openOrders.KR.path,
        KIS_PAPER_API_CONTRACT.openOrders.KR.trId,
        {
          CANO: account,
          ACNT_PRDT_CD: accountProductCode,
          INQR_STRT_DT: day,
          INQR_END_DT: day,
          SLL_BUY_DVSN_CD: '00',
          PDNO: '',
          CCLD_DVSN: '02',
          INQR_DVSN: '00',
          INQR_DVSN_3: '00',
          ORD_GNO_BRNO: '',
          ODNO: '',
          INQR_DVSN_1: '',
          CTX_AREA_FK100: '',
          CTX_AREA_NK100: '',
          EXCG_ID_DVSN_CD: 'KRX',
        },
        'output1',
        100,
        input,
      );
      return page.rows.map((row) =>
        brokerOrder(row, { market: 'KR', exchange: 'KRX' }),
      );
    }
    const descriptor = usAccountDescriptor(input);
    const page = await paged(
      KIS_PAPER_API_CONTRACT.openOrders.US.path,
      KIS_PAPER_API_CONTRACT.openOrders.US.trId,
      {
        CANO: account,
        ACNT_PRDT_CD: accountProductCode,
        OVRS_EXCG_CD: descriptor.exchange,
        SORT_SQN: 'DS',
        CTX_AREA_FK200: '',
        CTX_AREA_NK200: '',
      },
      'output',
      200,
      input,
    );
    return page.rows.map((row) => brokerOrder(row, descriptor));
  }

  async function listExecutions(input = {}) {
    const market = text(input.market || 'KR').toUpperCase();
    const timeZone = market === 'US' ? 'America/New_York' : 'Asia/Seoul';
    const startDay = dateStamp(input.from ?? input.at ?? now(), timeZone);
    const endDay = dateStamp(input.at ?? now(), timeZone);
    if (market === 'KR') {
      const page = await paged(
        KIS_PAPER_API_CONTRACT.executions.KR.path,
        KIS_PAPER_API_CONTRACT.executions.KR.trId,
        {
          CANO: account,
          ACNT_PRDT_CD: accountProductCode,
          INQR_STRT_DT: startDay,
          INQR_END_DT: endDay,
          SLL_BUY_DVSN_CD: '00',
          PDNO: '',
          CCLD_DVSN: '01',
          INQR_DVSN: '00',
          INQR_DVSN_3: '00',
          ORD_GNO_BRNO: '',
          ODNO: '',
          INQR_DVSN_1: '',
          CTX_AREA_FK100: '',
          CTX_AREA_NK100: '',
          EXCG_ID_DVSN_CD: 'KRX',
        },
        'output1',
        100,
        input,
      );
      const receivedAt = now();
      return page.rows
        .map((row) =>
          execution(
            row,
            { market: 'KR', exchange: 'KRX', symbol: '' },
            null,
            receivedAt,
          ),
        )
        .filter((item) => item.brokerOrderId && item.quantity > 0);
    }
    const descriptor = usAccountDescriptor(input);
    const page = await paged(
      KIS_PAPER_API_CONTRACT.executions.US.path,
      KIS_PAPER_API_CONTRACT.executions.US.trId,
      {
        CANO: account,
        ACNT_PRDT_CD: accountProductCode,
        PDNO: '',
        ORD_STRT_DT: startDay,
        ORD_END_DT: endDay,
        SLL_BUY_DVSN: '00',
        CCLD_NCCS_DVSN: '00',
        OVRS_EXCG_CD: '',
        SORT_SQN: 'DS',
        ORD_DT: '',
        ORD_GNO_BRNO: '',
        ODNO: '',
        CTX_AREA_NK200: '',
        CTX_AREA_FK200: '',
      },
      'output',
      200,
      input,
    );
    const receivedAt = now();
    // Paper KIS has returned HTTP 200 with output: [{}, {}]. That is
    // different from a valid empty result and cannot prove fills vanished.
    if (
      !page.outputPresent ||
      page.rows.some(
        (row) =>
          !orderId(row) ||
          !/^\d{8}$/.test(text(row.ord_dt)) ||
          !text(row.pdno ?? row.ovrs_pdno) ||
          optionalNumber(
            row.ft_ccld_qty ?? row.tot_ccld_qty ?? row.ccld_qty,
          ) === null ||
          number(row.ft_ccld_qty ?? row.tot_ccld_qty ?? row.ccld_qty) < 0 ||
          (number(row.ft_ccld_qty ?? row.tot_ccld_qty ?? row.ccld_qty) > 0 &&
            !(
              number(
                row.avg_prvs ??
                  row.avg_ccld_unpr ??
                  row.ft_ccld_unpr3 ??
                  row.ccld_unpr,
              ) > 0
            )),
      )
    )
      throw new KisPaperApiError(
        '미국 모의 체결 조회에 불완전한 행이 있습니다.',
        {
          code: 'KIS_ACCOUNT_SNAPSHOT_INCOMPLETE',
          requestPath: KIS_PAPER_API_CONTRACT.executions.US.path,
        },
      );
    return page.rows
      .map((row) => execution(row, descriptor, null, receivedAt))
      .filter((item) => item.brokerOrderId && item.quantity > 0);
  }

  async function getAccount(input = {}) {
    const market = text(input.market || 'KR').toUpperCase();
    if (market === 'KR') {
      const page = await paged(
        KIS_PAPER_API_CONTRACT.balance.KR.path,
        KIS_PAPER_API_CONTRACT.balance.KR.trId,
        {
          CANO: account,
          ACNT_PRDT_CD: accountProductCode,
          AFHR_FLPR_YN: 'N',
          OFL_YN: '',
          INQR_DVSN: '02',
          UNPR_DVSN: '01',
          FUND_STTL_ICLD_YN: 'N',
          FNCG_AMT_AUTO_RDPT_YN: 'N',
          PRCS_DVSN: '00',
          CTX_AREA_FK100: '',
          CTX_AREA_NK100: '',
        },
        'output1',
        100,
        input,
      );
      const summary = page.summary[0] ?? {};
      const cash =
        optionalNumber(summary.prvs_rcdl_excc_amt) ??
        optionalNumber(summary.dnca_tot_amt);
      if (cash === null)
        throw new KisPaperApiError(
          '국내 모의 잔고 응답에 현금 필드가 없습니다.',
          {
            code: 'KIS_ACCOUNT_SNAPSHOT_INCOMPLETE',
            requestPath: KIS_PAPER_API_CONTRACT.balance.KR.path,
          },
        );
      return {
        accountId: 'paper-krw',
        market: 'KR',
        currency: 'KRW',
        // The deposit total stays unchanged until settlement after a same-day
        // fill. The provisional settlement amount reflects today's buys and
        // sells, which is the cash basis required for immediate reconciliation.
        cash,
        settlementCostsToday: number(summary.thdt_tlex_amt),
        positions: page.rows
          .map((row) => ({
            symbol: text(row.pdno),
            quantity: number(row.hldg_qty),
            averagePrice: number(row.pchs_avg_pric),
            currentPrice: optionalNumber(row.prpr),
            marketValue: optionalNumber(row.evlu_amt),
          }))
          .filter((item) => item.symbol && item.quantity !== 0),
        checkedAt: iso(now()),
      };
    }
    const pages = [];
    for (const exchange of ['NASD', 'NYSE', 'AMEX']) {
      input.onStep?.(`balance_${exchange}`);
      pages.push({
        exchange,
        page: await paged(
          KIS_PAPER_API_CONTRACT.balance.US.path,
          KIS_PAPER_API_CONTRACT.balance.US.trId,
          {
            CANO: account,
            ACNT_PRDT_CD: accountProductCode,
            OVRS_EXCG_CD: exchange,
            TR_CRCY_CD: 'USD',
            CTX_AREA_FK200: '',
            CTX_AREA_NK200: '',
          },
          'output1',
          200,
          input,
        ),
      });
    }
    const positions = new Map();
    for (const { exchange, page } of pages)
      for (const row of page.rows) {
        const position = {
          symbol: text(row.ovrs_pdno),
          exchange: text(row.ovrs_excg_cd) || exchange,
          quantity: number(row.ovrs_cblc_qty),
          averagePrice: number(row.pchs_avg_pric),
          currentPrice: optionalNumber(row.now_pric2),
          marketValue: optionalNumber(row.ovrs_stck_evlu_amt),
        };
        if (!position.symbol || position.quantity === 0) continue;
        const previous = positions.get(position.symbol);
        if (
          previous &&
          (previous.quantity !== position.quantity ||
            previous.averagePrice !== position.averagePrice)
        )
          throw new KisPaperApiError(
            `KIS 미국 잔고가 거래소별 조회에서 중복되어 대사할 수 없습니다: ${position.symbol}`,
            { code: 'KIS_DUPLICATE_POSITION' },
          );
        positions.set(position.symbol, previous ?? position);
      }
    input.onStep?.('buying_power');
    const buyingPower = await getBuyingPower({
      symbol: 'AAPL',
      exchange: 'NASD',
      price: 1,
      signal: input.signal,
      priority: input.priority,
    });
    // The paper position endpoint has no cash field. KIS reports the simulated
    // cash budget through buying power; include reserved unfilled buys once.
    const reserved = (input.openOrders ?? [])
      .filter((o) => o.side === 'buy')
      .reduce((sum, o) => sum + o.remainingQuantity * o.limitPrice, 0);
    if (!Number.isFinite(reserved))
      throw new KisPaperApiError(
        '미국 미체결 주문의 예약금액을 확인할 수 없습니다.',
        { code: 'KIS_CASH_UNKNOWN' },
      );
    return {
      accountId: 'paper-usd',
      market: 'US',
      currency: 'USD',
      cash: buyingPower.available + reserved,
      cashBasis: 'paper-buying-power',
      buyingPower: buyingPower.available,
      exchangeRate: buyingPower.exchangeRate,
      positions: [...positions.values()],
      checkedAt: iso(now()),
    };
  }

  async function getBuyingPower(input) {
    const descriptor = instrument({ ...input, market: 'US' });
    const response = await request(KIS_PAPER_API_CONTRACT.buyingPower.path, {
      trId: KIS_PAPER_API_CONTRACT.buyingPower.trId,
      signal: input.signal,
      priority: input.priority ?? 5,
      params: {
        CANO: account,
        ACNT_PRDT_CD: accountProductCode,
        OVRS_EXCG_CD: descriptor.exchange,
        OVRS_ORD_UNPR: String(input.price ?? 1),
        ITEM_CD: descriptor.symbol,
      },
    });
    const output = rows(response.body.output)[0] ?? {};
    const available = optionalNumber(output.ovrs_ord_psbl_amt);
    if (
      text(output.tr_crcy_cd) !== 'USD' ||
      available === null ||
      available < 0
    )
      throw new KisPaperApiError(
        '미국 모의 주문가능금액을 확인하지 못했습니다.',
        { code: 'KIS_CASH_UNKNOWN' },
      );
    return {
      available,
      currency: 'USD',
      exchangeRate: optionalNumber(output.exrt),
      checkedAt: iso(now()),
    };
  }

  async function getOrderByClientId(input = {}) {
    if (!text(input.brokerOrderId))
      return {
        status: 'ambiguous',
        clientOrderId: text(input.clientOrderId) || null,
        retrySafe: false,
        reason:
          'KIS는 사용자 clientOrderId 조회를 지원하지 않습니다. 재주문하지 말고 계좌를 잠근 뒤 주문번호와 당일 내역을 확인해야 합니다.',
      };
    const [openOrders, executions] = await Promise.all([
      listOpenOrders(input),
      listExecutions(input),
    ]);
    const open = openOrders.find((item) =>
      sameBrokerOrderId(item.brokerOrderId, input.brokerOrderId),
    );
    const fills = executions.filter((item) =>
      sameBrokerOrderId(item.brokerOrderId, input.brokerOrderId),
    );
    if (open) return { status: 'open', order: open, executions: fills };
    if (fills.length) return { status: 'filled_or_closed', executions: fills };
    return {
      status: 'not_found',
      retrySafe: false,
      reason: '당일 조회에서 주문을 찾지 못했습니다. 자동 재주문은 금지됩니다.',
    };
  }

  async function health() {
    await accessToken();
    return {
      ok: true,
      adapterId: KIS_PAPER_ADAPTER_ID,
      environment: 'paper',
      baseUrl: KIS_PAPER_BASE_URL,
      contractVerifiedAt: KIS_PAPER_API_CONTRACT.verifiedAt,
      submissionEnabled,
      checkedAt: iso(now()),
    };
  }

  return Object.freeze({
    id: KIS_PAPER_ADAPTER_ID,
    ...marketReaders,
    environment: 'paper',
    liveExecution: false,
    baseUrl: KIS_PAPER_BASE_URL,
    contractVerifiedAt: KIS_PAPER_API_CONTRACT.verifiedAt,
    health,
    getQuote,
    getRealtimeApproval,
    setRealtimeBook(tick) {
      if (
        tick.kind !== 'book' ||
        tick.provider !== 'KIS paper WebSocket' ||
        !(tick.bid > 0 && tick.ask >= tick.bid) ||
        !Number.isFinite(Date.parse(tick.at)) ||
        Date.parse(tick.at) > now() ||
        now() - Date.parse(tick.at) > maxQuoteAgeMs
      )
        return;
      realtimeBooks.set(tick.symbol, { ...tick });
      if (realtimeBooks.size > 40)
        realtimeBooks.delete(realtimeBooks.keys().next().value);
    },
    getMarketStatus,
    getRecentDomesticMinute,
    getAccount,
    getBuyingPower,
    submitOrder,
    cancelOrder,
    getOrderByClientId,
    listOpenOrders,
    listExecutions,
    configurationFingerprint: createHash('sha256')
      .update(
        `${KIS_PAPER_ADAPTER_ID}|${accountProductCode}|${submissionEnabled}`,
      )
      .digest('hex')
      .slice(0, 16),
  });
}

export function createKisPaperReadinessProbe(options = {}) {
  const configuration = inspectKisPaperConfiguration(options);
  const now = options.now ?? Date.now;
  const adapter = configuration.credentialsConfigured
    ? (options.adapter ?? createKisPaperAdapter(options))
    : null;
  const validationInstruments = options.validationInstruments ?? [
    { symbol: '005930.KS' },
    { symbol: 'AAPL', exchange: 'NASD' },
  ];
  return async function probe() {
    const readiness = {
      adapterId: KIS_PAPER_ADAPTER_ID,
      contractVerifiedAt: KIS_PAPER_API_CONTRACT.verifiedAt,
      checkedAt: iso(now()),
      configurationValid: configuration.configurationValid,
      credentialsConfigured: configuration.credentialsConfigured,
      approvedMarketData: false,
      paperSubmissionEnabled: configuration.submissionEnabled,
      brokerConnected: false,
      connectionErrorCode: configuration.configurationValid
        ? null
        : 'KIS_CONFIGURATION_INVALID',
      marketDataErrorCode: null,
    };
    if (!adapter) return readiness;
    try {
      await adapter.health();
      readiness.brokerConnected = true;
      readiness.connectionErrorCode = null;
    } catch (error) {
      readiness.connectionErrorCode = kisPaperFailureCode(error);
      return readiness;
    }
    try {
      for (const item of validationInstruments)
        await adapter.getQuote({ ...item, priority: 5 });
      readiness.approvedMarketData = validationInstruments.length > 0;
      readiness.marketDataErrorCode = null;
    } catch (error) {
      readiness.approvedMarketData = false;
      readiness.marketDataErrorCode = kisPaperFailureCode(error);
    }
    readiness.checkedAt = iso(now());
    return readiness;
  };
}

export async function probeKisPaperConnection(options = {}) {
  return createKisPaperReadinessProbe(options)();
}
