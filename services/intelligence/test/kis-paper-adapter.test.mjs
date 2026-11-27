import test from 'node:test';
import assert from 'node:assert/strict';
import {
  KIS_PAPER_API_CONTRACT,
  KIS_PAPER_BASE_URL,
  KIS_PAPER_REQUEST_SPACING_MS,
  KisPaperAmbiguousSubmissionError,
  createKisPaperAdapter,
  inspectKisPaperConfiguration,
  probeKisPaperConnection,
} from '../src/trading/kis-paper-adapter.mjs';

let testMonotonicClock = 0;
const credentials = {
  appKey: 'paper-app-key',
  appSecret: 'paper-app-secret',
  account: '12345678',
  accountProductCode: '01',
  requestSpacingMs: 0,
  // Time injection keeps transport/normalization tests independent of pacing.
  monotonicNow: () => (testMonotonicClock += 10_000),
};

const json = (body, options = {}) =>
  new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: { 'content-type': 'application/json', ...options.headers },
  });

const token = () =>
  json({
    access_token: 'access-token-that-must-not-leak',
    expires_in: 86_400,
  });

void test('KIS empty successful snapshots do not become zero domestic cash or empty US fill history', async () => {
  let summary = {},
    executions = [{}, {}];
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith('/tokenP')) return token();
      if (path.endsWith('/inquire-balance'))
        return json({
          rt_cd: '0',
          msg_cd: '20310000',
          output1: [],
          output2: [summary],
        });
      return json({ rt_cd: '0', msg_cd: '20310000', output: executions });
    },
  });
  const incomplete = { code: 'KIS_ACCOUNT_SNAPSHOT_INCOMPLETE' };
  await assert.rejects(adapter.getAccount({ market: 'KR' }), incomplete);
  await assert.rejects(adapter.listExecutions({ market: 'US' }), incomplete);
  executions = undefined;
  await assert.rejects(adapter.listExecutions({ market: 'US' }), incomplete);
  executions = [];
  assert.deepEqual(await adapter.listExecutions({ market: 'US' }), []);
  summary = { prvs_rcdl_excc_amt: '', dnca_tot_amt: '9981872' };
  assert.equal((await adapter.getAccount({ market: 'KR' })).cash, 9981872);
  summary.prvs_rcdl_excc_amt = '0';
  assert.equal((await adapter.getAccount({ market: 'KR' })).cash, 0);
});

void test('OAuth server errors retain upstream status and code without changing the existing stop classification or exposing the body', async () => {
  const secret = 'response-secret-do-not-log';
  const a = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async () =>
      json(
        { error_code: 'EGW00002', error_description: secret },
        { status: 403 },
      ),
  });
  await assert.rejects(a.health(), (e) => {
    assert.equal(e.code, 'KIS_HTTP_ERROR');
    assert.equal(e.status, 403);
    assert.equal(e.upstreamCode, 'EGW00002');
    assert.equal(e.requestPath, '/oauth2/tokenP');
    assert(!JSON.stringify(e).includes(secret));
    return true;
  });
});

void test('US inquiry finds a zero-padded submission and uses explicit Korean order time across midnight', async () => {
  const adapter = createKisPaperAdapter({
    ...credentials,
    now: () => Date.parse('2026-10-03T07:00:00Z'),
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (String(url).includes('inquire-nccs'))
        return json({ rt_cd: '0', output: [] });
      return json({
        rt_cd: '0',
        output: [
          {
            odno: '33123',
            ord_dt: '20261002',
            ord_tmd: '223206',
            dmst_ord_dt: '20261002',
            thco_ord_tmd: '223206',
            pdno: 'AAPL',
            sll_buy_dvsn_cd: '02',
            ft_ccld_qty: '1',
            ft_ccld_unpr3: '331.42',
          },
        ],
      });
    },
  });
  const result = await adapter.getOrderByClientId({
    market: 'US',
    exchange: 'NASD',
    brokerOrderId: '0000033123',
    from: Date.parse('2026-10-02T10:00:00Z'),
  });
  assert.equal(result.status, 'filled_or_closed');
  assert.equal(result.executions[0].brokerOrderId, '33123');
  assert.equal(result.executions[0].orderAt, '2026-10-02T13:32:06.000Z');
});

void test('an off-tick KIS mark becomes a valid broker limit while raw price and time stay bound', async () => {
  let sent;
  const adapter = createKisPaperAdapter({
    ...credentials,
    now: () => Date.parse('2026-10-02T05:00:00Z'),
    submissionEnabled: true,
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (init.method === 'GET')
        return json({
          rt_cd: '0',
          output: { stck_prpr: '275250', aspr_unit: '500' },
        });
      sent = JSON.parse(init.body);
      return json({ rt_cd: '0', output: { ODNO: 'valid-tick-order' } });
    },
  });
  const quote = await adapter.getQuote({ symbol: '005930.KS' });
  const order = {
    symbol: '005930.KS',
    clientOrderId: 'tick-normalization',
    side: 'sell',
    quantity: 1,
    orderType: 'limit',
    quoteAt: quote.at,
  };
  await assert.rejects(
    adapter.submitOrder({ ...order, limitPrice: 275250 }),
    /호가 단위/,
  );
  await adapter.submitOrder({ ...order, limitPrice: 275000 });
  assert.equal(sent.ORD_UNPR, '275000');
  assert.equal(quote.price, 275250);
});

void test('concurrent paper reads and token issuance share the one-per-second budget even with a faster override', async () => {
  for (const spacing of [undefined, 0, 550, 1_000, 2_500, NaN]) {
    let clock = 0;
    const starts = [];
    const adapter = createKisPaperAdapter({
      ...credentials,
      requestSpacingMs: spacing,
      monotonicNow: () => clock,
      sleepImpl: async (delay) => {
        clock += delay;
      },
      fetchImpl: async (url) => {
        starts.push(clock);
        return String(url).endsWith('/oauth2/tokenP')
          ? token()
          : json({ rt_cd: '0', output: { stck_prpr: '80000' } });
      },
    });
    await Promise.all(
      Array.from({ length: 3 }, () =>
        adapter.getQuote({ symbol: '005930.KS' }),
      ),
    );
    assert.equal(
      starts.length,
      4,
      'concurrent reads must reuse one token request',
    );
    const expected = Number.isFinite(spacing)
      ? Math.max(KIS_PAPER_REQUEST_SPACING_MS, spacing)
      : KIS_PAPER_REQUEST_SPACING_MS;
    assert.deepEqual(starts, [0, expected, expected * 2, expected * 3]);
  }
});

void test('a quote that expires while an order waits for its request slot never reaches the broker', async () => {
  let clock = 0;
  let at = Date.parse('2026-09-28T01:00:00Z');
  let orderPosts = 0;
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    now: () => at,
    monotonicNow: () => clock,
    sleepImpl: async (delay) => {
      clock += delay;
      at += delay + 11_000;
    },
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (init.method === 'GET')
        return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
      orderPosts += 1;
      return json({ rt_cd: '0', output: { ODNO: 'unexpected-order' } });
    },
  });
  const quote = await adapter.getQuote({ symbol: '005930.KS' });
  const order = {
    clientOrderId: 'expired-in-queue',
    symbol: '005930.KS',
    side: 'buy',
    quantity: 1,
    orderType: 'limit',
    limitPrice: quote.price,
    quoteAt: quote.at,
  };
  await assert.rejects(
    adapter.submitOrder(order),
    (error) =>
      error.code === 'KIS_QUOTE_EXPIRED' && error.lookupRequired !== true,
  );
  assert.equal(orderPosts, 0);
  await assert.rejects(adapter.submitOrder(order), /현재가를 10초 이내/);
  assert.equal(orderPosts, 0, 'an expired authorization must not be reused');
});

void test('an order queued across the 15:30 close is rejected before its POST', async () => {
  let current = Date.parse('2026-10-02T06:29:59Z');
  let slots = 0;
  let posts = 0;
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    now: () => current,
    scheduleRequest: async (send) => {
      if (++slots === 3) current += 1000;
      return send();
    },
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (init.method === 'POST') posts += 1;
      return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
    },
  });
  const quote = await adapter.getQuote({ symbol: '005930.KS' });
  await assert.rejects(
    adapter.submitOrder({
      symbol: quote.symbol,
      side: 'buy',
      quantity: 1,
      orderType: 'limit',
      limitPrice: quote.price,
      quoteAt: quote.at,
    }),
    (error) => error.code === 'KIS_MARKET_CLOSED',
  );
  assert.equal(posts, 0);
});

void test('configuration is all-or-nothing and never accepts a malformed account', () => {
  assert.deepEqual(inspectKisPaperConfiguration({}), {
    adapterId: 'kis-paper-v1',
    environment: 'paper',
    credentialsConfigured: false,
    configurationValid: true,
    submissionEnabled: false,
  });
  assert.equal(
    inspectKisPaperConfiguration({ appKey: 'partial' }).configurationValid,
    false,
  );
  assert.equal(
    inspectKisPaperConfiguration({ accountProductCode: '01' })
      .configurationValid,
    true,
  );
  assert.equal(
    inspectKisPaperConfiguration({ ...credentials, account: '123' })
      .configurationValid,
    false,
  );
});

void test('probe performs no external request when credentials are absent', async () => {
  let calls = 0;
  const readiness = await probeKisPaperConnection({
    fetchImpl: async () => {
      calls += 1;
      throw new Error('must not fetch');
    },
  });
  assert.equal(calls, 0);
  assert.equal(readiness.adapterId, 'kis-paper-v1');
  assert.equal(readiness.brokerConnected, false);
  assert.equal(readiness.paperSubmissionEnabled, false);
});

void test('probe approves market data only after both KR and US KIS quotes', async () => {
  const calls = [];
  const readiness = await probeKisPaperConnection({
    ...credentials,
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (String(url).includes('/domestic-stock/'))
        return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
      return json({ rt_cd: '0', output: { last: '225.10' } });
    },
  });
  assert.equal(calls.length, 3);
  assert.equal(readiness.brokerConnected, true);
  assert.equal(readiness.approvedMarketData, true);
  assert.equal(readiness.paperSubmissionEnabled, false);
});

void test('readiness diagnostics identify configuration, connection and quote failures without secrets', async () => {
  const checkedAt = Date.parse('2026-09-28T01:00:00Z');
  const invalid = await probeKisPaperConnection({
    appKey: 'partial-secret',
    now: () => checkedAt,
  });
  assert.equal(invalid.configurationValid, false);
  assert.equal(invalid.connectionErrorCode, 'KIS_CONFIGURATION_INVALID');
  assert.equal(invalid.contractVerifiedAt, '2026-09-29');
  assert.equal(invalid.checkedAt, '2026-09-28T01:00:00.000Z');

  const disconnected = await probeKisPaperConnection({
    ...credentials,
    now: () => checkedAt,
    fetchImpl: async () => {
      throw new Error(credentials.appSecret);
    },
  });
  assert.equal(disconnected.brokerConnected, false);
  assert.equal(disconnected.connectionErrorCode, 'KIS_TOKEN_TRANSPORT');

  const missingQuote = await probeKisPaperConnection({
    ...credentials,
    now: () => checkedAt,
    fetchImpl: async (url) =>
      String(url).endsWith('/oauth2/tokenP')
        ? token()
        : json({ rt_cd: '0', output: {} }),
  });
  assert.equal(missingQuote.brokerConnected, true);
  assert.equal(missingQuote.approvedMarketData, false);
  assert.equal(missingQuote.marketDataErrorCode, 'KIS_QUOTE_MISSING');
  assert.doesNotMatch(
    JSON.stringify({ invalid, disconnected, missingQuote }),
    /partial-secret|paper-app-secret|12345678/,
  );
});

void test('health uses only the fixed paper host and caches the access token', async () => {
  const calls = [];
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      return token();
    },
    now: () => Date.parse('2026-09-26T01:00:00Z'),
  });
  await adapter.health();
  await adapter.health();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, `${KIS_PAPER_BASE_URL}/oauth2/tokenP`);
  assert.equal(adapter.environment, 'paper');
  assert.equal(adapter.liveExecution, false);
  assert.throws(
    () =>
      createKisPaperAdapter({
        ...credentials,
        baseUrl: 'https://openapi.koreainvestment.com:9443',
      }),
    /모의투자 주소만/,
  );
});

void test('token transport loss retries with bounded backoff', async () => {
  let tokenCalls = 0;
  const waits = [];
  const recovered = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async () => {
      tokenCalls += 1;
      if (tokenCalls < 3) throw new Error('temporary token socket loss');
      return token();
    },
    sleepImpl: async (delay) => waits.push(delay),
    now: () => Date.parse('2026-09-28T01:00:00Z'),
  });
  await recovered.health();
  assert.equal(tokenCalls, 3);
  assert.deepEqual(waits, [1_500, 3_000]);

  let failedCalls = 0;
  const failed = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async () => {
      failedCalls += 1;
      throw new Error('persistent token socket loss');
    },
    sleepImpl: async () => undefined,
  });
  await assert.rejects(
    failed.health(),
    (error) => error.code === 'KIS_TOKEN_TRANSPORT',
  );
  assert.equal(failedCalls, 3);
});

void test('read-only quota errors back off, while order POST is never retried', async () => {
  let quoteCalls = 0;
  const waits = [];
  const readAdapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      quoteCalls += 1;
      if (quoteCalls === 1)
        return json({
          rt_cd: '1',
          msg_cd: 'EGW00201',
          msg1: '초당 거래건수를 초과하였습니다.',
        });
      return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
    },
    sleepImpl: async (delay) => waits.push(delay),
    now: () => Date.parse('2026-09-28T01:00:00Z'),
  });
  assert.equal(
    (await readAdapter.getQuote({ symbol: '005930.KS' })).price,
    80000,
  );
  assert.equal(quoteCalls, 2);
  assert.deepEqual(waits, [1_500]);

  let orderCalls = 0;
  const writeAdapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (init.method === 'GET')
        return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
      orderCalls += 1;
      return json({
        rt_cd: '1',
        msg_cd: 'EGW00201',
        msg1: '초당 거래건수를 초과하였습니다.',
      });
    },
    sleepImpl: async () => undefined,
    now: () => Date.parse('2026-09-28T01:00:00Z'),
  });
  const quote = await writeAdapter.getQuote({ symbol: '005930.KS' });
  await assert.rejects(
    writeAdapter.submitOrder({
      clientOrderId: 'quota-order',
      symbol: '005930.KS',
      side: 'sell',
      quantity: 1,
      orderType: 'limit',
      limitPrice: quote.price,
      quoteAt: quote.at,
    }),
    (error) => error.code === 'EGW00201',
  );
  assert.equal(orderCalls, 1);
});

void test('the ledger per-second limit is retried for reads like the gateway one', async () => {
  let balanceCalls = 0;
  const waits = [];
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      balanceCalls += 1;
      // KIS answers this one with HTTP 500 and rt_cd 1.
      if (balanceCalls === 1)
        return new Response(
          JSON.stringify({
            rt_cd: '1',
            msg_cd: 'EGW00215',
            msg1: '원장에서 허용 가능한 초당 거래건수를 초과하였습니다.',
          }),
          { status: 500, headers: { 'content-type': 'application/json' } },
        );
      return json({ rt_cd: '0', output: { stck_prpr: '25825' } });
    },
    sleepImpl: async (delay) => waits.push(delay),
    now: () => Date.parse('2026-09-30T01:00:00Z'),
  });
  assert.equal((await adapter.getQuote({ symbol: '360750.KS' })).price, 25825);
  assert.equal(balanceCalls, 2);
  assert.deepEqual(waits, [1_500]);
});

void test('read-only transport loss retries with bounded backoff', async () => {
  let quoteCalls = 0;
  const waits = [];
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      quoteCalls += 1;
      if (quoteCalls === 1) throw new Error('temporary socket loss');
      return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
    },
    sleepImpl: async (delay) => waits.push(delay),
    now: () => Date.parse('2026-09-28T01:00:00Z'),
  });
  assert.equal((await adapter.getQuote({ symbol: '005930.KS' })).price, 80000);
  assert.equal(quoteCalls, 2);
  assert.deepEqual(waits, [1_500]);
});

void test('official domestic schedule is cached while continuous, closing auction and close clocks are rechecked', async () => {
  let current = Date.parse('2026-09-29T23:59:59Z');
  let scheduleCalls = 0;
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      scheduleCalls += 1;
      return json({
        rt_cd: '0',
        output: [
          {
            bass_dt: '20260930',
            bzdy_yn: 'Y',
            tr_day_yn: 'Y',
            opnd_yn: 'Y',
          },
        ],
      });
    },
    now: () => current,
  });
  const before = await adapter.getMarketStatus({ symbol: '005930.KS' });
  assert.equal(before.verified, true);
  assert.equal(before.officialOpenDay, true);
  assert.equal(before.open, false);
  assert.match(before.reason, /09:00~15:30/);
  current = Date.parse('2026-09-30T00:00:00Z');
  const open = await adapter.getMarketStatus({ symbol: '005930.KS' });
  assert.equal(open.open, true);
  assert.equal(open.reason, null);
  assert.equal(scheduleCalls, 1);
  current = Date.parse('2026-09-30T06:20:00Z');
  const auction = await adapter.getMarketStatus({ symbol: '005930.KS' });
  assert.equal(auction.open, true);
  assert.equal(auction.phase, 'closing-auction');
  current = Date.parse('2026-09-30T06:29:59Z');
  assert.equal(
    (await adapter.getMarketStatus({ symbol: '005930.KS' })).open,
    true,
  );
  current = Date.parse('2026-09-30T06:30:00Z');
  assert.equal(
    (await adapter.getMarketStatus({ symbol: '005930.KS' })).open,
    false,
  );
  assert.equal(scheduleCalls, 1);
  const us = await adapter.getMarketStatus({
    symbol: 'AAPL',
    exchange: 'NASD',
  });
  assert.equal(us.verified, true);
  assert.equal(us.open, false);
});

void test('domestic schedule fails safe when KIS omits the requested date', async () => {
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) =>
      String(url).endsWith('/oauth2/tokenP')
        ? token()
        : json({ rt_cd: '0', output: [] }),
    now: () => Date.parse('2026-09-30T01:00:00Z'),
  });
  await assert.rejects(
    adapter.getMarketStatus({ symbol: '005930.KS' }),
    (error) => error.code === 'KIS_MARKET_SCHEDULE_MISSING',
  );
});

void test('all read-only calls match the audited KIS paper contract snapshot', async () => {
  assert.equal(KIS_PAPER_API_CONTRACT.verifiedAt, '2026-09-29');
  assert.equal(KIS_PAPER_API_CONTRACT.baseUrl, KIS_PAPER_BASE_URL);
  assert.ok(Object.isFrozen(KIS_PAPER_API_CONTRACT));

  const calls = [];
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === KIS_PAPER_API_CONTRACT.token.path) return token();
      calls.push({ path: parsed.pathname, trId: init.headers.tr_id });
      if (parsed.pathname.endsWith('/quotations/inquire-price'))
        return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
      if (parsed.pathname.endsWith('/inquire-time-itemchartprice')) {
        assert.equal(parsed.searchParams.get('FID_INPUT_ISCD'), '005930');
        assert.equal(parsed.searchParams.get('FID_INPUT_HOUR_1'), '100000');
        assert.equal(parsed.searchParams.get('FID_PW_DATA_INCU_YN'), 'N');
        return json({
          rt_cd: '0',
          output1: {},
          output2: [
            {
              stck_bsop_date: '20260928',
              stck_cntg_hour: '095900',
              stck_prpr: '79900',
              cntg_vol: '25',
            },
          ],
        });
      }
      if (parsed.pathname.endsWith('/quotations/chk-holiday')) {
        assert.equal(parsed.searchParams.get('BASS_DT'), '20260928');
        return json({
          rt_cd: '0',
          output: [
            {
              bass_dt: '20260928',
              bzdy_yn: 'Y',
              tr_day_yn: 'Y',
              opnd_yn: 'Y',
            },
          ],
        });
      }
      if (parsed.pathname.endsWith('/quotations/price'))
        return json({ rt_cd: '0', output: { last: '225.10' } });
      if (parsed.pathname.endsWith('/inquire-daily-ccld'))
        return json({ rt_cd: '0', output1: [] });
      if (parsed.pathname.endsWith('/inquire-balance'))
        return json({
          rt_cd: '0',
          output1: [],
          output2: [{ dnca_tot_amt: '1000000' }],
        });
      if (parsed.pathname.endsWith('/inquire-psamount'))
        return json({
          rt_cd: '0',
          output: { tr_crcy_cd: 'USD', ovrs_ord_psbl_amt: '100000' },
        });
      return json({ rt_cd: '0', output: [] });
    },
    now: () => Date.parse('2026-09-28T01:00:00Z'),
  });

  await adapter.getQuote({ symbol: '005930.KS' });
  const minute = await adapter.getRecentDomesticMinute({ symbol: '005930.KS' });
  assert.equal(minute.at, '2026-09-28T00:59:00.000Z');
  assert.equal(minute.price, 79900);
  assert.equal(minute.volume, 25);
  const marketStatus = await adapter.getMarketStatus({ symbol: '005930.KS' });
  assert.equal(marketStatus.open, true);
  await adapter.getQuote({ symbol: 'AAPL', exchange: 'NASD' });
  await adapter.listOpenOrders({ market: 'KR' });
  await adapter.listOpenOrders({ market: 'US', exchange: 'NASD' });
  await adapter.listExecutions({ market: 'KR' });
  await adapter.listExecutions({ market: 'US', exchange: 'NASD' });
  await adapter.getAccount({ market: 'KR' });
  await adapter.getAccount({ market: 'US' });

  assert.deepEqual(calls, [
    {
      path: '/uapi/domestic-stock/v1/quotations/inquire-price',
      trId: 'FHKST01010100',
    },
    {
      path: '/uapi/domestic-stock/v1/quotations/inquire-time-itemchartprice',
      trId: 'FHKST03010200',
    },
    {
      path: '/uapi/domestic-stock/v1/quotations/chk-holiday',
      trId: 'CTCA0903R',
    },
    {
      path: '/uapi/overseas-price/v1/quotations/price',
      trId: 'HHDFS00000300',
    },
    {
      path: '/uapi/domestic-stock/v1/trading/inquire-daily-ccld',
      trId: 'VTTC0081R',
    },
    {
      path: '/uapi/overseas-stock/v1/trading/inquire-nccs',
      trId: 'VTTS3018R',
    },
    {
      path: '/uapi/domestic-stock/v1/trading/inquire-daily-ccld',
      trId: 'VTTC0081R',
    },
    {
      path: '/uapi/overseas-stock/v1/trading/inquire-ccnl',
      trId: 'VTTS3035R',
    },
    {
      path: '/uapi/domestic-stock/v1/trading/inquire-balance',
      trId: 'VTTC8434R',
    },
    {
      path: '/uapi/overseas-stock/v1/trading/inquire-balance',
      trId: 'VTTS3012R',
    },
    {
      path: '/uapi/overseas-stock/v1/trading/inquire-balance',
      trId: 'VTTS3012R',
    },
    {
      path: '/uapi/overseas-stock/v1/trading/inquire-balance',
      trId: 'VTTS3012R',
    },
    {
      path: '/uapi/overseas-stock/v1/trading/inquire-psamount',
      trId: 'VTTS3007R',
    },
  ]);
});

void test('all mutating calls match the audited KIS paper contract snapshot', async () => {
  const calls = [];
  let current = Date.parse('2026-09-28T01:00:00Z');
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    fetchImpl: async (url, init) => {
      const parsed = new URL(String(url));
      if (parsed.pathname === KIS_PAPER_API_CONTRACT.token.path) return token();
      calls.push({
        method: init.method,
        path: parsed.pathname,
        trId: init.headers.tr_id,
      });
      if (parsed.pathname.endsWith('/quotations/inquire-price'))
        return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
      if (parsed.pathname.endsWith('/quotations/price'))
        return json({ rt_cd: '0', output: { last: '225.10' } });
      return json({
        rt_cd: '0',
        output: {
          ODNO: `broker-${calls.length}`,
          KRX_FWDG_ORD_ORGNO: '91234',
        },
      });
    },
    now: () => current,
  });

  for (const side of ['buy', 'sell']) {
    const quote = await adapter.getQuote({ symbol: '005930.KS' });
    await adapter.submitOrder({
      clientOrderId: `kr-${side}`,
      symbol: '005930.KS',
      side,
      quantity: 1,
      orderType: 'limit',
      limitPrice: quote.price,
      quoteAt: quote.at,
    });
  }
  for (const side of ['buy', 'sell']) {
    current = Date.parse('2026-09-28T14:00:00Z');
    const quote = await adapter.getQuote({ symbol: 'AAPL', exchange: 'NASD' });
    await adapter.submitOrder({
      clientOrderId: `us-${side}`,
      symbol: 'AAPL',
      exchange: 'NASD',
      side,
      quantity: 1,
      orderType: 'limit',
      limitPrice: quote.price,
      quoteAt: quote.at,
    });
  }
  await adapter.cancelOrder({
    symbol: '005930.KS',
    brokerOrderId: 'kr-order',
    brokerOrgNo: '91234',
    remainingQuantity: 1,
  });
  await adapter.cancelOrder({
    symbol: 'AAPL',
    exchange: 'NASD',
    brokerOrderId: 'us-order',
    remainingQuantity: 1,
  });

  assert.deepEqual(
    calls
      .filter((call) => call.method === 'POST')
      .map(({ path, trId }) => ({ path, trId })),
    [
      {
        path: '/uapi/domestic-stock/v1/trading/order-cash',
        trId: 'VTTC0012U',
      },
      {
        path: '/uapi/domestic-stock/v1/trading/order-cash',
        trId: 'VTTC0011U',
      },
      {
        path: '/uapi/overseas-stock/v1/trading/order',
        trId: 'VTTT1002U',
      },
      {
        path: '/uapi/overseas-stock/v1/trading/order',
        trId: 'VTTT1001U',
      },
      {
        path: '/uapi/domestic-stock/v1/trading/order-rvsecncl',
        trId: 'VTTC0013U',
      },
      {
        path: '/uapi/overseas-stock/v1/trading/order-rvsecncl',
        trId: 'VTTT1004U',
      },
    ],
  );
});

void test('domestic limit order requires a fresh KIS quote and uses paper TR IDs', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/oauth2/tokenP')) return token();
    if (String(url).includes('/quotations/inquire-price'))
      return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
    return json({
      rt_cd: '0',
      output: { ODNO: '0000123456', KRX_FWDG_ORD_ORGNO: '91234' },
    });
  };
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    fetchImpl,
    now: () => Date.parse('2026-09-28T01:00:00Z'),
  });
  await assert.rejects(
    adapter.submitOrder({
      clientOrderId: 'local-1',
      symbol: '005930.KS',
      side: 'buy',
      quantity: 2,
      orderType: 'limit',
      limitPrice: 80_000,
      quoteAt: '2026-09-26T01:00:00.000Z',
    }),
    /현재가를 10초 이내/,
  );
  const quote = await adapter.getQuote({ symbol: '005930.KS' });
  assert.equal(quote.approvedForPaper, true);
  const accepted = await adapter.submitOrder({
    clientOrderId: 'local-1',
    symbol: '005930.KS',
    side: 'buy',
    quantity: 2,
    orderType: 'limit',
    limitPrice: 80_000,
    quoteAt: quote.at,
  });
  assert.equal(accepted.brokerOrderId, '0000123456');
  const orderCall = calls.at(-1);
  assert.ok(orderCall.url.startsWith(KIS_PAPER_BASE_URL));
  assert.equal(orderCall.init.headers.tr_id, 'VTTC0012U');
  assert.equal(
    orderCall.init.headers.authorization,
    'Bearer access-token-that-must-not-leak',
  );
  assert.deepEqual(JSON.parse(orderCall.init.body), {
    CANO: '12345678',
    ACNT_PRDT_CD: '01',
    PDNO: '005930',
    ORD_DVSN: '00',
    ORD_QTY: '2',
    ORD_UNPR: '80000',
    EXCG_ID_DVSN_CD: 'KRX',
    SLL_TYPE: '',
    CNDT_PRIC: '',
  });
  await assert.rejects(
    adapter.submitOrder({
      clientOrderId: 'local-2',
      symbol: '005930.KS',
      side: 'buy',
      quantity: 1,
      orderType: 'limit',
      limitPrice: quote.price,
      quoteAt: quote.at,
    }),
    /현재가를 10초 이내/,
  );
});

void test('US orders require an explicit exchange and use the KIS paper order code', async () => {
  const calls = [];
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (String(url).includes('/quotations/price'))
        return json({ rt_cd: '0', output: { last: '225.10' } });
      return json({ rt_cd: '0', output: { ODNO: 'US-ORDER-1' } });
    },
    now: () => Date.parse('2026-09-28T14:00:00Z'),
  });
  await assert.rejects(adapter.getQuote({ symbol: 'AAPL' }), /거래소가 필요/);
  const quote = await adapter.getQuote({ symbol: 'AAPL', exchange: 'NASD' });
  await adapter.submitOrder({
    clientOrderId: 'local-us-1',
    symbol: 'AAPL',
    exchange: 'NASD',
    side: 'sell',
    quantity: 1,
    orderType: 'limit',
    limitPrice: 225.1,
    quoteAt: quote.at,
  });
  const orderCall = calls.at(-1);
  assert.equal(orderCall.init.headers.tr_id, 'VTTT1001U');
  assert.equal(JSON.parse(orderCall.init.body).OVRS_EXCG_CD, 'NASD');
});

void test('a fresh quote cannot authorize a different price or timestamp', async () => {
  let orderPosts = 0;
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (String(url).includes('/quotations/inquire-price'))
        return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
      orderPosts += 1;
      return json({ rt_cd: '0', output: { ODNO: 'must-not-submit' } });
    },
    now: () => Date.parse('2026-09-26T01:00:00Z'),
  });
  const quote = await adapter.getQuote({ symbol: '005930.KS' });
  const base = {
    clientOrderId: 'bound-quote-1',
    symbol: '005930.KS',
    side: 'buy',
    quantity: 1,
    orderType: 'limit',
    limitPrice: quote.price,
    quoteAt: quote.at,
  };
  await assert.rejects(
    adapter.submitOrder({ ...base, limitPrice: quote.price + 1 }),
    /동일한 KIS 현재가와 일치/,
  );
  await assert.rejects(
    adapter.submitOrder({
      ...base,
      quoteAt: new Date(Date.parse(quote.at) - 1).toISOString(),
    }),
    /동일한 KIS 현재가 시각/,
  );
  assert.equal(orderPosts, 0);
});

void test('a lost POST response is ambiguous, never retry-safe, and secrets stay hidden', async () => {
  let orderAttempts = 0;
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (String(url).includes('/quotations/inquire-price'))
        return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
      orderAttempts += 1;
      throw new Error(`network ${credentials.appSecret}`);
    },
    now: () => Date.parse('2026-09-28T01:00:00Z'),
  });
  const quote = await adapter.getQuote({ symbol: '005930.KS' });
  const error = await adapter
    .submitOrder({
      clientOrderId: 'lost-1',
      symbol: '005930.KS',
      side: 'buy',
      quantity: 1,
      orderType: 'limit',
      limitPrice: 80_000,
      quoteAt: quote.at,
    })
    .catch((caught) => caught);
  assert.ok(error instanceof KisPaperAmbiguousSubmissionError);
  assert.equal(error.retrySafe, false);
  assert.equal(orderAttempts, 1);
  assert.doesNotMatch(error.message, /paper-app-secret/);
  await assert.rejects(
    adapter.submitOrder({
      clientOrderId: 'lost-1',
      symbol: '005930.KS',
      side: 'buy',
      quantity: 1,
      orderType: 'limit',
      limitPrice: 80_000,
      quoteAt: quote.at,
    }),
    /현재가를 10초 이내/,
  );
  assert.equal(orderAttempts, 1);
});

void test('a fresh domestic quote cannot authorize an order on Saturday or Sunday', async () => {
  for (const day of ['2026-11-07', '2026-11-08']) {
    let posts = 0;
    const adapter = createKisPaperAdapter({
      ...credentials,
      submissionEnabled: true,
      now: () => Date.parse(`${day}T01:00:00Z`),
      fetchImpl: async (url, init) => {
        if (String(url).endsWith('/oauth2/tokenP')) return token();
        if (init.method === 'POST') posts++;
        return json({ rt_cd: '0', output: { stck_prpr: '80000' } });
      },
    });
    const q = await adapter.getQuote({ symbol: '005930.KS' });
    await assert.rejects(
      adapter.submitOrder({
        clientOrderId: `weekend-${day}`,
        symbol: '005930.KS',
        side: 'buy',
        quantity: 1,
        orderType: 'limit',
        limitPrice: 80000,
        quoteAt: q.at,
      }),
    );
    assert.equal(posts, 0);
  }
});

void test('client order ID alone is explicitly unresolved because KIS cannot search it', async () => {
  let calls = 0;
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async () => {
      calls += 1;
      return token();
    },
  });
  const result = await adapter.getOrderByClientId({
    clientOrderId: 'local-only',
  });
  assert.equal(result.status, 'ambiguous');
  assert.equal(result.retrySafe, false);
  assert.equal(calls, 0);
});

void test('domestic paper open orders use the supported daily unfilled filter', async () => {
  let observed;
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      observed = { url: new URL(String(url)), trId: init.headers.tr_id };
      return json({
        rt_cd: '0',
        output1: [
          {
            odno: '12345',
            ord_gno_brno: '67890',
            pdno: '005930',
            sll_buy_dvsn_cd: '02',
            ord_qty: '3',
            tot_ccld_qty: '1',
            nccs_qty: '2',
            ord_unpr: '80000',
          },
        ],
      });
    },
    now: () => Date.parse('2026-09-28T01:00:00Z'),
  });

  const orders = await adapter.listOpenOrders({ market: 'KR' });

  assert.equal(
    observed.url.pathname,
    '/uapi/domestic-stock/v1/trading/inquire-daily-ccld',
  );
  assert.equal(observed.trId, 'VTTC0081R');
  assert.equal(observed.url.searchParams.get('INQR_STRT_DT'), '20260928');
  assert.equal(observed.url.searchParams.get('INQR_END_DT'), '20260928');
  assert.equal(observed.url.searchParams.get('CCLD_DVSN'), '02');
  assert.equal(observed.url.searchParams.get('EXCG_ID_DVSN_CD'), 'KRX');
  assert.deepEqual(
    orders.map((item) => [
      item.brokerOrderId,
      item.brokerOrgNo,
      item.quantity,
      item.filledQuantity,
      item.remainingQuantity,
    ]),
    [['12345', '67890', 3, 1, 2]],
  );
});

void test('domestic balance pagination normalizes cash and positions', async () => {
  let page = 0;
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      page += 1;
      if (page === 1)
        return json(
          {
            rt_cd: '0',
            output1: [
              {
                pdno: '005930',
                hldg_qty: '2',
                pchs_avg_pric: '79000',
                prpr: '81000',
                evlu_amt: '162000',
              },
            ],
            output2: [
              { dnca_tot_amt: '1000000', prvs_rcdl_excc_amt: '727000' },
            ],
            ctx_area_fk100: 'next-fk',
            ctx_area_nk100: 'next-nk',
          },
          { headers: { tr_cont: 'F' } },
        );
      assert.match(String(url), /CTX_AREA_FK100=next-fk/);
      return json({
        rt_cd: '0',
        output1: [
          {
            pdno: '000660',
            hldg_qty: '1',
            pchs_avg_pric: '200000',
            prpr: '205000',
            evlu_amt: '205000',
          },
        ],
        output2: [{ dnca_tot_amt: '1000000', prvs_rcdl_excc_amt: '727000' }],
      });
    },
    now: () => Date.parse('2026-09-26T01:00:00Z'),
  });
  const account = await adapter.getAccount({ market: 'KR' });
  assert.equal(page, 2);
  assert.equal(account.cash, 727_000);
  assert.deepEqual(
    account.positions.map((item) => [
      item.symbol,
      item.quantity,
      item.currentPrice,
      item.marketValue,
    ]),
    [
      ['005930', 2, 81_000, 162_000],
      ['000660', 1, 205_000, 205_000],
    ],
  );
});

void test('paper US balance covers Nasdaq, NYSE and AMEX before reconciliation', async () => {
  const exchanges = [];
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (new URL(String(url)).pathname.endsWith('/inquire-psamount'))
        return json({
          rt_cd: '0',
          output: {
            tr_crcy_cd: 'USD',
            ovrs_ord_psbl_amt: '10000.50',
            exrt: '1359.6',
          },
        });
      const exchange = new URL(String(url)).searchParams.get('OVRS_EXCG_CD');
      exchanges.push(exchange);
      const row =
        exchange === 'NASD'
          ? {
              ovrs_pdno: 'AAPL',
              ovrs_cblc_qty: '2',
              pchs_avg_pric: '220',
              now_pric2: '225.5',
              ovrs_stck_evlu_amt: '451',
            }
          : exchange === 'NYSE'
            ? {
                ovrs_pdno: 'KO',
                ovrs_cblc_qty: '3',
                pchs_avg_pric: '70',
                now_pric2: '72',
                ovrs_stck_evlu_amt: '216',
              }
            : {
                ovrs_pdno: 'XYZ',
                ovrs_cblc_qty: '4',
                pchs_avg_pric: '5',
                now_pric2: '5.5',
                ovrs_stck_evlu_amt: '22',
              };
      return json({
        rt_cd: '0',
        output1: [row],
        output2: [{ frcr_pchs_amt1: '600' }],
      });
    },
    now: () => Date.parse('2026-09-26T01:00:00Z'),
  });
  const account = await adapter.getAccount({ market: 'US' });
  assert.deepEqual(exchanges, ['NASD', 'NYSE', 'AMEX']);
  assert.equal(account.cash, 10_000.5);
  assert.deepEqual(
    account.positions.map((item) => [
      item.symbol,
      item.exchange,
      item.quantity,
      item.currentPrice,
      item.marketValue,
    ]),
    [
      ['AAPL', 'NASD', 2, 225.5, 451],
      ['KO', 'NYSE', 3, 72, 216],
      ['XYZ', 'AMEX', 4, 5.5, 22],
    ],
  );
});

void test('execution query dates follow the KIS Korea calendar across UTC midnight', async () => {
  const calls = [];
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      return json({ rt_cd: '0', output1: [] });
    },
    now: () => Date.parse('2026-09-25T16:30:00Z'),
  });
  await adapter.listExecutions({
    market: 'KR',
    from: Date.parse('2026-09-24T16:00:00Z'),
    at: Date.parse('2026-09-25T16:30:00Z'),
  });
  const query = new URL(calls.at(-1)).searchParams;
  assert.equal(query.get('INQR_STRT_DT'), '20260925');
  assert.equal(query.get('INQR_END_DT'), '20260926');
});

void test('US execution query dates follow the New York market calendar', async () => {
  const calls = [];
  const observedAt = Date.parse('2026-09-26T01:30:00Z');
  const adapter = createKisPaperAdapter({
    ...credentials,
    fetchImpl: async (url) => {
      calls.push(String(url));
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      return json({
        rt_cd: '0',
        output: [
          {
            ord_dt: '20260925',
            ord_tmd: '093001',
            odno: 'us-order-1',
            ovrs_pdno: 'AAPL',
            ovrs_excg_cd: 'NASD',
            ft_ccld_qty: '1',
            ft_ccld_unpr3: '220.50',
          },
        ],
      });
    },
    now: () => observedAt,
  });
  const executions = await adapter.listExecutions({
    market: 'US',
    exchange: 'NASD',
    from: Date.parse('2026-09-24T23:30:00Z'),
    at: observedAt,
  });
  const query = new URL(calls.at(-1)).searchParams;
  assert.equal(query.get('ORD_STRT_DT'), '20260924');
  assert.equal(query.get('ORD_END_DT'), '20260925');
  assert.equal(executions[0].at, '2026-09-26T01:30:00.000Z');
  assert.equal(executions[0].orderAt, '2026-09-25T13:30:01.000Z');
  assert.equal(executions[0].timeBasis, 'observed');
});

for (const market of ['KR', 'US']) {
  void test(`${market} execution observation uses response receipt while query dates stay bound to input.at`, async () => {
    const queryAt = Date.parse('2026-10-06T14:11:05Z');
    let receiptAt = queryAt;
    let query;
    const adapter = createKisPaperAdapter({
      ...credentials,
      now: () => receiptAt,
      fetchImpl: async (url) => {
        if (String(url).endsWith('/oauth2/tokenP')) return token();
        query = new URL(url).searchParams;
        receiptAt += 5000;
        const row = {
          odno: 'execution-receipt',
          ord_dt: '20261006',
          ord_tmd: '101000',
          pdno: market === 'KR' ? '123456' : 'AAPL',
          sll_buy_dvsn_cd: '02',
          tot_ccld_qty: '1',
          avg_prvs: '100',
        };
        return json({
          rt_cd: '0',
          [market === 'KR' ? 'output1' : 'output']: [row],
        });
      },
    });
    const result = await adapter.listExecutions({
      market,
      exchange: market === 'KR' ? 'KRX' : 'NASD',
      at: queryAt,
    });
    assert.equal(
      query.get(market === 'KR' ? 'INQR_END_DT' : 'ORD_END_DT'),
      '20261006',
    );
    assert.equal(result[0].at, new Date(receiptAt).toISOString());
    assert.equal(result[0].observationTimePolicy, 'kis-execution-receipt-v2');
  });
}

void test('paper cancellation uses the official cancel endpoint without needing a quote', async () => {
  const calls = [];
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    fetchImpl: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      return json({ rt_cd: '0', output: { ODNO: 'cancel-ack' } });
    },
    now: () => Date.parse('2026-09-26T01:00:00Z'),
  });
  const result = await adapter.cancelOrder({
    symbol: '005930.KS',
    brokerOrderId: '0000123456',
    brokerOrgNo: '91234',
    remainingQuantity: 2,
  });
  assert.equal(result.cancelled, true);
  const cancelCall = calls.at(-1);
  assert.match(cancelCall.url, /order-rvsecncl$/);
  assert.equal(cancelCall.init.headers.tr_id, 'VTTC0013U');
  assert.equal(JSON.parse(cancelCall.init.body).RVSE_CNCL_DVSN_CD, '02');
});
void test('intraday quotes bind fresh socket books to one order; stale books block entry but allow REST exit recovery', async () => {
  let at = Date.parse('2026-10-06T01:00:00Z'),
    posts = 0;
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    now: () => at,
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (String(url).includes('order-cash')) {
        posts++;
        assert.equal(JSON.parse(init.body).ORD_UNPR, '1001');
        return json({
          rt_cd: '0',
          output: { ODNO: '1', KRX_FWDG_ORD_ORGNO: '91234' },
        });
      }
      return json({
        rt_cd: '0',
        output: { stck_prpr: '1000', stck_sdpr: '1000', aspr_unit: '1' },
      });
    },
  });
  adapter.setRealtimeBook({
    kind: 'book',
    provider: 'KIS paper WebSocket',
    symbol: '123456.KQ',
    market: 'KR',
    exchange: 'KRX',
    bid: 999,
    ask: 1001,
    bidSize: 10,
    askSize: 10,
    at: new Date(at).toISOString(),
  });
  const q = await adapter.getQuote({
    symbol: '123456.KQ',
    tradeId: 'kis-intraday:fixture',
    leg: 'entry',
  });
  assert.equal(q.executionPolicy, 'intraday-book');
  assert.equal(q.ask, 1001);
  await adapter.submitOrder({
    symbol: '123456.KQ',
    side: 'buy',
    quantity: 1,
    orderType: 'limit',
    limitPrice: 1001,
    quoteAt: q.at,
    clientOrderId: 'paper-test',
  });
  await assert.rejects(
    adapter.submitOrder({
      symbol: '123456.KQ',
      side: 'buy',
      quantity: 1,
      orderType: 'limit',
      limitPrice: 1001,
      quoteAt: q.at,
      clientOrderId: 'paper-test',
    }),
  );
  assert.equal(posts, 1);
  at += 11_000;
  await assert.rejects(
    adapter.getQuote({
      symbol: '123456.KQ',
      tradeId: 'kis-intraday:fixture',
      leg: 'entry',
    }),
    { code: 'KIS_BOOK_EXPIRED' },
  );
  const exit = await adapter.getQuote({
    symbol: '123456.KQ',
    tradeId: 'kis-intraday:fixture',
    leg: 'exit',
  });
  assert.equal(exit.executionPolicy, 'intraday-rest-exit');
  assert.equal(exit.price, 1000);
});

void test('order preflight keeps priority through the domestic holiday fallback and minute inquiry', async () => {
  let activePriority;
  const requests = [];
  const adapter = createKisPaperAdapter({
    ...credentials,
    now: () => Date.parse('2026-10-06T00:11:05Z'),
    scheduleRequest: async (send, context) => {
      activePriority = context?.priority;
      return send();
    },
    fetchImpl: async (url) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      requests.push({ path: new URL(url).pathname, priority: activePriority });
      if (String(url).includes('chk-holiday'))
        return json({
          rt_cd: '1',
          msg_cd: 'EGW02006',
          msg1: 'paper calendar unavailable',
        });
      return json({ rt_cd: '0', output2: [] });
    },
  });
  await adapter.getMarketStatus({
    symbol: '123456.KQ',
    kind: 'quote',
    priority: 10,
  });
  assert.equal(requests.length, 2);
  assert.ok(requests[0].path.endsWith('chk-holiday'));
  assert.ok(requests[1].path.endsWith('inquire-time-itemchartprice'));
  assert.deepEqual(
    requests.map((r) => r.priority),
    [10, 10],
  );
});

void test('a candidate expiring in the submission queue never reaches KIS even when its quote remains fresh', async () => {
  let at = Date.parse('2026-10-06T00:11:05Z'),
    slots = 0,
    posts = 0;
  const adapter = createKisPaperAdapter({
    ...credentials,
    submissionEnabled: true,
    now: () => at,
    scheduleRequest: async (send) => {
      if (++slots === 3) at += 1000;
      return send();
    },
    fetchImpl: async (url, init) => {
      if (String(url).endsWith('/oauth2/tokenP')) return token();
      if (init.method === 'POST') posts++;
      return json({
        rt_cd: '0',
        output: { stck_prpr: '1000', aspr_unit: '1' },
      });
    },
  });
  const quote = await adapter.getQuote({ symbol: '123456.KQ' });
  await assert.rejects(
    adapter.submitOrder({
      symbol: quote.symbol,
      side: 'buy',
      quantity: 1,
      orderType: 'limit',
      limitPrice: 1000,
      quoteAt: quote.at,
      riskSnapshot: { signalExpiresAt: new Date(at + 500).toISOString() },
    }),
    (error) => error.code === 'KIS_SIGNAL_EXPIRED' && !error.lookupRequired,
  );
  assert.equal(posts, 0);
});
