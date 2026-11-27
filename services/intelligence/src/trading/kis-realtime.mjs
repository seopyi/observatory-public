import { usLocalTime } from './kis-us-session.mjs';
import { intradaySession } from './intraday-engine.mjs';

// Contract: KIS official examples_user/*_stock/*_functions_ws.py,
// verified 2026-10-06. Paper socket only; no account execution notices needed.
export const KIS_PAPER_SOCKET = 'ws://ops.koreainvestment.com:31000';
const sizes = {
  H0STCNT0: 47,
  H0STASP0: 63,
  HDFSCNT0: 25,
  HDFSASP0: 16,
  H0UPCNT0: 30,
};
export const INTRADAY_REFERENCES = Object.freeze([
  { symbol: '^KS11', currency: 'KRW', brokerSymbol: '0001', reference: true },
  { symbol: '^KQ11', currency: 'KRW', brokerSymbol: '1001', reference: true },
  {
    symbol: 'SPY',
    currency: 'USD',
    brokerSymbol: 'SPY',
    exchange: 'AMEX',
    reference: true,
  },
]);
const num = (x) => (x === '' || x == null ? null : Number(x));
const formatDay = (d) =>
  /^\d{8}$/.test(d ?? '')
    ? `${d.slice(0, 4)}-${d.slice(4, 6)}-${d.slice(6, 8)}`
    : null;
function clockAt(day, clock, currency) {
  if (!day || !/^\d{6}$/.test(clock ?? '')) return NaN;
  const h = Number(clock.slice(0, 2)),
    m = Number(clock.slice(2, 4)),
    s = Number(clock.slice(4, 6));
  if (h > 23 || m > 59 || s > 59) return NaN;
  const c = `${clock.slice(0, 2)}:${clock.slice(2, 4)}:${clock.slice(4, 6)}`;
  return currency === 'KRW'
    ? Date.parse(`${day}T${c}+09:00`)
    : usLocalTime(day, c);
}
export function realtimeKey(asset) {
  return asset.currency === 'KRW'
    ? asset.brokerSymbol
    : `D${{ NASD: 'NAS', NYSE: 'NYS', AMEX: 'AMS' }[asset.exchange]}${asset.brokerSymbol}`;
}

export function parseKisRealtime(message, watch, now = Date.now()) {
  const [kind, trId, count, body] = String(message).split('|');
  if (kind !== '0' || !sizes[trId] || !/^\d{1,4}$/.test(count ?? '')) return [];
  const fields = body?.split('^') ?? [],
    n = Number(count),
    size = sizes[trId];
  if (n < 1 || n > 100 || fields.length !== n * size) return [];
  const result = [];
  for (let i = 0; i < n; i++) {
    const f = fields.slice(i * size, (i + 1) * size);
    const currency = trId.startsWith('H0') ? 'KRW' : 'USD';
    const asset = watch.find(
      (a) =>
        a.currency === currency &&
        (a.brokerSymbol === f[0] || realtimeKey(a) === f[0]),
    );
    if (!asset) continue;
    const book = trId.endsWith('ASP0');
    const day =
      currency === 'KRW'
        ? book || trId === 'H0UPCNT0'
          ? intradaySession(currency, now).day
          : formatDay(f[33])
        : formatDay(f[book ? 2 : 3]);
    const at = clockAt(day, f[currency === 'KRW' ? 1 : book ? 3 : 4], currency);
    const session = intradaySession(currency, now);
    if (
      !Number.isFinite(at) ||
      at > now + 1000 ||
      now - at > 10_000 ||
      at < session.start ||
      at >= session.end
    )
      continue;
    const value = {
      symbol: asset.symbol,
      currency,
      market: asset.market ?? (currency === 'KRW' ? 'KR' : 'US'),
      exchange: asset.exchange,
      at: new Date(Math.min(at, now)).toISOString(),
      observedAt: new Date(now).toISOString(),
      provider: 'KIS paper WebSocket',
    };
    if (trId === 'H0UPCNT0') {
      Object.assign(value, {
        kind: 'reference',
        price: num(f[2]),
        dayChangePct: num(f[9]),
        reference: true,
      });
      if (
        value.price > 0 &&
        Number.isFinite(value.price) &&
        Number.isFinite(value.dayChangePct)
      )
        result.push(value);
      continue;
    }
    if (book) {
      Object.assign(value, {
        kind: 'book',
        bid: num(f[currency === 'KRW' ? 13 : 10]),
        ask: num(f[currency === 'KRW' ? 3 : 11]),
        bidSize: num(f[currency === 'KRW' ? 33 : 12]),
        askSize: num(f[currency === 'KRW' ? 23 : 13]),
      });
      if (
        ![value.bid, value.ask, value.askSize, value.bidSize].every(
          Number.isFinite,
        )
      )
        continue;
      if (
        !(
          value.bid > 0 &&
          value.ask >= value.bid &&
          value.askSize >= 0 &&
          value.bidSize >= 0
        )
      )
        continue;
    } else {
      Object.assign(value, {
        kind: 'trade',
        price: num(f[currency === 'KRW' ? 2 : 10]),
        cumulativeVolume: num(f[currency === 'KRW' ? 13 : 19]),
        cumulativeAmount: num(f[currency === 'KRW' ? 14 : 20]),
        reportedVwap: currency === 'KRW' ? num(f[6]) : null,
        halted: currency === 'KRW' && f[35] === 'Y',
      });
      if (
        ![value.price, value.cumulativeVolume, value.cumulativeAmount].every(
          Number.isFinite,
        )
      )
        continue;
      if (
        !(
          value.price > 0 &&
          value.cumulativeVolume > 0 &&
          value.cumulativeAmount > 0
        )
      )
        continue;
      const ratio = value.cumulativeAmount / value.cumulativeVolume;
      // Domestic monetary units are cross-checked against the supplied weighted
      // price. US TAMT/session units stay unverified: observe approximate VWAP.
      value.exactVwap =
        currency === 'KRW' &&
        value.reportedVwap > 0 &&
        Math.abs(ratio / value.reportedVwap - 1) <= 0.02
          ? ratio
          : null;
      value.vwapBasis = value.exactVwap
        ? 'KRW-cumulative-amount/shares-verified'
        : 'units-or-session-unverified';
      if (asset.reference)
        Object.assign(value, {
          kind: 'reference',
          reference: true,
          dayChangePct: num(f[13]),
        });
    }
    result.push(value);
  }
  return result;
}

export function createRealtimeBuffer() {
  const rows = new Map();
  return {
    ingest(tick) {
      let r = rows.get(tick.symbol);
      const day = intradaySession(tick.currency, Date.parse(tick.at)).day;
      if (!r || r.day !== day) {
        r = { day, bars: [], quote: null, book: null };
        rows.set(tick.symbol, r);
      }
      if (tick.kind === 'reference') {
        if (r.quote && tick.at <= r.quote.at) return;
        r.points ??= [];
        r.points.push({ at: tick.at, price: tick.price });
        r.points = r.points.filter(
          (p) => Date.parse(tick.at) - Date.parse(p.at) <= 360_000,
        );
        r.quote = tick;
        return;
      }
      if (tick.kind === 'book') {
        if (!r.book || tick.at >= r.book.at) r.book = tick;
        return;
      }
      if (
        r.quote &&
        (tick.at < r.quote.at ||
          tick.cumulativeVolume <= r.quote.cumulativeVolume)
      )
        return;
      const stamp = Math.floor(Date.parse(tick.at) / 60_000) * 60_000;
      let bar = r.bars.at(-1);
      const gap = r.quote
        ? Date.parse(tick.at) - Date.parse(r.quote.at)
        : Infinity;
      const delta = r.quote
        ? tick.cumulativeVolume - r.quote.cumulativeVolume
        : 0;
      if (!bar || Date.parse(bar.at) !== stamp) {
        bar = {
          at: new Date(stamp).toISOString(),
          open: tick.price,
          high: tick.price,
          low: tick.price,
          close: tick.price,
          volume: 0,
          complete: gap <= 10_000 && Date.parse(tick.at) - stamp <= 10_000,
          source: 'KIS paper WebSocket',
        };
        r.bars.push(bar);
      }
      bar.high = Math.max(bar.high, tick.price);
      bar.low = Math.min(bar.low, tick.price);
      bar.close = tick.price;
      if (gap > 10_000) bar.complete = false;
      bar.volume += delta;
      bar.exactVwap = tick.exactVwap;
      bar.lastTickAt = tick.at;
      r.bars = r.bars.slice(-420);
      r.quote = tick;
    },
    mergeBars(symbol, bars, now) {
      const session = intradaySession(
        symbol.includes('.') ? 'KRW' : 'USD',
        now,
      );
      let r = rows.get(symbol);
      if (!r || r.day !== session.day) {
        r = {
          day: session.day,
          bars: [],
          quote: null,
          book: null,
        };
        rows.set(symbol, r);
      }
      const map = new Map(r.bars.map((b) => [b.at, b]));
      for (const b of bars)
        if (
          Date.parse(b.at) >= session.start &&
          Date.parse(b.at) + 60_000 <= now &&
          session.day === r.day
        )
          map.set(b.at, {
            ...map.get(b.at),
            ...b,
            complete: true,
            source: 'KIS paper REST',
          });
      r.bars = [...map.values()]
        .sort((a, b) => a.at.localeCompare(b.at))
        .slice(-420);
    },
    fallbackQuote(quote) {
      const r = rows.get(quote.symbol);
      if (r) r.fallback = quote;
    },
    snapshot(watch, now = Date.now()) {
      return watch.map((a) => {
        const r = rows.get(a.symbol),
          q =
            r?.quote && now - Date.parse(r.quote.at) <= 10_000
              ? r.quote
              : (r?.fallback ?? r?.quote),
          book = r?.book;
        const bookFresh = book && now - Date.parse(book.at) <= 10_000;
        return {
          ...a,
          price: q?.price ?? null,
          at: q?.at ?? null,
          provider: q?.provider ?? 'unavailable',
          halted: q?.halted ?? false,
          bid: bookFresh ? book.bid : null,
          ask: bookFresh ? book.ask : null,
          bidSize: bookFresh ? book.bidSize : null,
          askSize: bookFresh ? book.askSize : null,
          bookAt: bookFresh ? book.at : null,
          bars: (r?.bars ?? []).filter(
            (b) =>
              b.complete &&
              Date.parse(b.at) + 60_000 <= now &&
              (b.source === 'KIS paper REST' ||
                Date.parse(b.lastTickAt ?? b.at) >= Date.parse(b.at) + 50_000),
          ),
        };
      });
    },
    references(now = Date.now()) {
      return Object.fromEntries(
        INTRADAY_REFERENCES.map((a) => {
          const r = rows.get(a.symbol),
            q = r?.quote,
            points = r?.points ?? [];
          const anchor = points.findLast(
            (p) => Date.parse(p.at) <= now - 300_000,
          );
          const complete =
            q &&
            Date.parse(q.at) <= now &&
            now - Date.parse(q.at) <= 10_000 &&
            anchor &&
            now - Date.parse(anchor.at) <= 310_000 &&
            points.every(
              (p, i) =>
                !i || Date.parse(p.at) - Date.parse(points[i - 1].at) <= 10_000,
            );
          return [
            a.symbol,
            {
              symbol: a.symbol,
              at: q?.at ?? null,
              dayChangePct: q?.dayChangePct ?? null,
              return5Pct: complete ? (q.price / anchor.price - 1) * 100 : null,
              provider: q?.provider ?? 'unavailable',
            },
          ];
        }),
      );
    },
    prune(watch) {
      const symbols = new Set(
        [...watch, ...INTRADAY_REFERENCES].map((a) => a.symbol),
      );
      for (const s of rows.keys()) if (!symbols.has(s)) rows.delete(s);
    },
  };
}

export function createKisRealtimeClient({
  adapter,
  WebSocketImpl = globalThis.WebSocket,
  now = Date.now,
  onTick,
}) {
  let socket = null,
    opening = null,
    stopped = false,
    watch = [],
    approval = null,
    nextConnectAt = 0,
    failures = 0,
    connectingSince = 0,
    chain = Promise.resolve();
  const subscriptions = new Map(),
    rejected = new Map();
  const status = {
    state: 'waiting',
    connectedAt: null,
    lastMessageAt: null,
    lastTickAt: null,
    reconnects: 0,
    errorCode: null,
  };
  const retireConnection = (connection, close = false) => {
    if (connection !== socket) return;
    // Node's WebSocket.close() can synchronously emit another error. Detach
    // first so that nested and late events cannot close this or a new socket.
    socket = null;
    status.state = stopped ? 'stopped' : 'disconnected';
    subscriptions.clear();
    rejected.clear();
    if (!stopped) {
      failures++;
      status.reconnects++;
      nextConnectAt =
        now() + Math.min(60_000, 3000 * 2 ** Math.min(failures, 4));
    }
    if (close)
      try {
        connection.close();
      } catch {
        // The connection is already retired; retry only after the backoff.
      }
  };
  const send = (trId, key, type = '1') => {
    if (socket?.readyState !== 1) return;
    socket.send(
      JSON.stringify({
        header: {
          approval_key: approval,
          custtype: 'P',
          tr_type: type,
          'content-type': 'utf-8',
        },
        body: { input: { tr_id: trId, tr_key: key } },
      }),
    );
  };
  async function synchronize() {
    const connection = socket;
    if (stopped || connection?.readyState !== 1) return;
    const wanted = new Map();
    for (const a of watch)
      for (const tr of a.reference
        ? a.currency === 'KRW'
          ? ['H0UPCNT0']
          : ['HDFSCNT0']
        : a.currency === 'KRW'
          ? ['H0STCNT0', 'H0STASP0']
          : ['HDFSCNT0', 'HDFSASP0']) {
        const key = realtimeKey(a);
        wanted.set(`${tr}:${key}`, { tr, key });
      }
    for (const [id, v] of subscriptions)
      if (!wanted.has(id)) {
        if (connection !== socket || stopped || connection.readyState !== 1)
          return;
        send(v.tr, v.key, '2');
        subscriptions.delete(id);
        rejected.delete(id);
        await new Promise((r) => setTimeout(r, 250));
      }
    for (const [id, v] of wanted)
      if (!subscriptions.has(id)) {
        if (connection !== socket || stopped || connection.readyState !== 1)
          return;
        send(v.tr, v.key);
        subscriptions.set(id, v);
        await new Promise((r) => setTimeout(r, 250));
      }
  }
  return {
    async update(next) {
      watch = [...next.slice(0, 12), ...INTRADAY_REFERENCES];
      if (stopped) return;
      if (socket?.readyState === 0) {
        if (now() - connectingSince > 15_000) {
          status.errorCode = 'KIS_WS_CONNECT_TIMEOUT';
          retireConnection(socket, true);
        }
        return;
      }
      if (socket?.readyState === 1) {
        chain = chain.then(synchronize).catch(() => undefined);
        await chain;
        return;
      }
      if (opening || now() < nextConnectAt || !watch.length) return;
      opening = (async () => {
        try {
          status.state = 'connecting';
          approval = await adapter.getRealtimeApproval();
          if (stopped) return;
          socket = new WebSocketImpl(KIS_PAPER_SOCKET);
          connectingSince = now();
          const connection = socket;
          connection.addEventListener('open', () => {
            if (connection !== socket || stopped) {
              connection.close();
              return;
            }
            status.state = 'connected';
            status.errorCode = null;
            status.connectedAt = new Date(now()).toISOString();
            failures = 0;
            subscriptions.clear();
            rejected.clear();
            chain = chain.then(synchronize).catch(() => undefined);
          });
          connection.addEventListener('message', (event) => {
            if (connection !== socket || stopped) return;
            status.lastMessageAt = new Date(now()).toISOString();
            const message = String(event.data);
            if (message.startsWith('{')) {
              try {
                const data = JSON.parse(message);
                if (data.header?.tr_id === 'PINGPONG') {
                  socket?.send(message);
                  return;
                }
                if (
                  data.body?.rt_cd === '1' &&
                  data.body?.msg1 !== 'ALREADY IN SUBSCRIBE'
                ) {
                  rejected.set(
                    `${data.header?.tr_id}:${data.header?.tr_key}`,
                    data.body?.msg_cd ?? 'KIS_WS_SUBSCRIPTION',
                  );
                  status.errorCode = data.body?.msg_cd ?? 'KIS_WS_SUBSCRIPTION';
                }
              } catch {
                status.errorCode = 'KIS_WS_MESSAGE';
              }
              return;
            }
            for (const tick of parseKisRealtime(message, watch, now())) {
              onTick(tick);
              status.lastTickAt = new Date(now()).toISOString();
            }
          });
          connection.addEventListener('error', () => {
            if (connection !== socket) return;
            status.errorCode = 'KIS_WS_TRANSPORT';
            retireConnection(connection, true);
          });
          connection.addEventListener('close', () => {
            retireConnection(connection);
          });
        } catch {
          status.state = 'unavailable';
          status.errorCode = 'KIS_WS_AUTH';
          failures++;
          nextConnectAt =
            now() + Math.min(60_000, 3000 * 2 ** Math.min(failures, 4));
        }
      })().finally(() => {
        opening = null;
      });
      await opening;
    },
    status: () => ({
      ...status,
      subscriptions: subscriptions.size,
      rejectedSubscriptions: rejected.size,
      subscriptionCap: 27,
      endpoint: 'paper',
      usVwap: 'approximate-units-unverified',
    }),
    stop() {
      stopped = true;
      if (socket) retireConnection(socket, true);
      approval = null;
    },
  };
}
