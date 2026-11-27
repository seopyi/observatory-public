// Official KIS examples, checked 2026-10-01. All calls use the paper adapter's
// token and request queue; none of these methods can place an order.
import { usLocalTime, usSessionDate } from './kis-us-session.mjs';
export const KIS_MARKET_API_CONTRACT = Object.freeze({
  verifiedAt: '2026-10-01',
  daily: {
    path: '/uapi/domestic-stock/v1/quotations/inquire-daily-itemchartprice',
    trId: 'FHKST03010100',
  },
  minute: {
    path: '/uapi/domestic-stock/v1/quotations/inquire-time-itemchartprice',
    trId: 'FHKST03010200',
  },
  indexDaily: {
    path: '/uapi/domestic-stock/v1/quotations/inquire-daily-indexchartprice',
    trId: 'FHKUP03500100',
  },
  indexQuote: {
    path: '/uapi/domestic-stock/v1/quotations/inquire-index-price',
    trId: 'FHPUP02100000',
  },
});

const rows = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const day = (at) =>
  new Date(at + 9 * 3_600_000).toISOString().slice(0, 10).replaceAll('-', '');
const priorDay = (value) =>
  day(
    Date.parse(
      `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T00:00:00+09:00`,
    ) - 86_400_000,
  );
const number = (value) => (value === '' || value == null ? NaN : Number(value));
const failure = (message) =>
  Object.assign(new Error(message), { code: 'KIS_MARKET_DATA_INVALID' });
const code = (input) => {
  const value = String(input.symbol ?? '').replace(/\.(KS|KQ)$/, '');
  if (!/^\d{6}$/.test(value))
    throw failure('KIS 국내 종목코드가 잘못됐습니다.');
  return value;
};
const indexCode = (input) => {
  const value = { '^KS11': '0001', '^KQ11': '1001' }[input.symbol];
  if (!value) throw failure('KIS 국내 지수코드가 잘못됐습니다.');
  return value;
};

export function createKisMarketReaders(request, now = Date.now) {
  // Keep only completed, validated pages while a later page is waiting. An
  // expired collection can resume within the same session instead of spending
  // its entire request budget rereading page one. No partial history is returned.
  const pendingDaily = new Map();
  const dailyProgress = (key, today) => {
    const value = pendingDaily.get(key);
    if (value?.today === today) return value;
    pendingDaily.delete(key);
    return null;
  };
  const rememberDaily = (key, value) => {
    pendingDaily.set(key, value);
    if (pendingDaily.size > 32)
      pendingDaily.delete(pendingDaily.keys().next().value);
  };
  const usDescriptor = (input) => {
    const exchange = {
      NASD: 'NAS',
      NMS: 'NAS',
      NAS: 'NAS',
      NYSE: 'NYS',
      NYS: 'NYS',
      AMEX: 'AMS',
      AMS: 'AMS',
    }[input.exchange];
    if (!exchange || !/^[A-Z][A-Z0-9.-]{0,9}$/.test(input.symbol ?? ''))
      throw failure('미국 종목·거래소를 확인할 수 없습니다.');
    return { EXCD: exchange, SYMB: input.symbol };
  };
  async function getUsDailyBars(input) {
    input.signal?.throwIfAborted();
    const today = usSessionDate(now());
    const key = JSON.stringify(['US', input.exchange, input.symbol]);
    const progress = dailyProgress(key, today);
    let cursor =
      progress?.cursor ??
      new Date(Date.parse(`${today}T12:00:00Z`) - 86_400_000)
        .toISOString()
        .slice(0, 10)
        .replaceAll('-', '');
    const result = new Map(progress?.bars);
    for (
      let page = progress?.pages ?? 0;
      page < 4 && result.size < 252;
      page++
    ) {
      input.signal?.throwIfAborted();
      const response = await request(
        '/uapi/overseas-price/v1/quotations/dailyprice',
        {
          trId: 'HHDFS76240000',
          signal: input.signal,
          priority: input.priority ?? 0,
          params: {
            AUTH: '',
            ...usDescriptor(input),
            GUBN: '0',
            BYMD: cursor,
            MODP: '1',
          },
        },
      );
      input.signal?.throwIfAborted();
      const received = rows(response.body.output2);
      const dates = [];
      for (const row of received) {
        const date = String(row.xymd ?? '');
        if (!/^\d{8}$/.test(date) || date > cursor) continue;
        dates.push(date);
        const formatted = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
        const values = {
          open: number(row.open),
          high: number(row.high),
          low: number(row.low),
          close: number(row.clos),
          volume: number(row.tvol),
        };
        if (
          formatted >= today ||
          !Object.values(values).every((v) => Number.isFinite(v) && v > 0) ||
          values.high < Math.max(values.open, values.close) ||
          values.low > Math.min(values.open, values.close)
        )
          continue;
        result.set(date, {
          ...values,
          date: formatted,
          at: new Date(usLocalTime(formatted, '16:00')).toISOString(),
          adjustedClose: values.close,
        });
      }
      if (!dates.length) break;
      const earliest = dates.sort()[0];
      const next = new Date(
        Date.parse(
          `${earliest.slice(0, 4)}-${earliest.slice(4, 6)}-${earliest.slice(6, 8)}T12:00:00Z`,
        ) - 86_400_000,
      )
        .toISOString()
        .slice(0, 10)
        .replaceAll('-', '');
      if (next >= cursor) break;
      cursor = next;
      rememberDaily(key, {
        today,
        cursor,
        pages: page + 1,
        bars: new Map(result),
      });
    }
    pendingDaily.delete(key);
    if (result.size < 65)
      throw failure('KIS 미국 확정 일봉 65개 이상이 필요합니다.');
    return [...result.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-252);
  }
  async function getUsMinuteBars(input) {
    const response = await request(
      '/uapi/overseas-price/v1/quotations/inquire-time-itemchartprice',
      {
        trId: 'HHDFS76950200',
        signal: input.signal,
        priority: input.priority ?? 0,
        params: {
          AUTH: '',
          ...usDescriptor(input),
          NMIN: '1',
          PINC: '1',
          NEXT: '',
          NREC: '120',
          FILL: '',
          KEYB: '',
        },
      },
    );
    const result = new Map();
    for (const row of rows(response.body.output2)) {
      const date = String(row.xymd ?? ''),
        clock = String(row.xhms ?? '');
      if (!/^\d{8}$/.test(date) || !/^\d{6}$/.test(clock)) continue;
      const at = usLocalTime(
        `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`,
        `${clock.slice(0, 2)}:${clock.slice(2, 4)}:${clock.slice(4, 6)}`,
      );
      const values = {
        open: number(row.open),
        high: number(row.high),
        low: number(row.low),
        close: number(row.last),
        volume: number(row.evol),
      };
      if (
        !Object.values(values).every(Number.isFinite) ||
        ![values.open, values.high, values.low, values.close].every(
          (v) => v > 0,
        ) ||
        values.volume < 0 ||
        values.high < Math.max(values.open, values.close) ||
        values.low > Math.min(values.open, values.close)
      )
        continue;
      result.set(at, { ...values, at: new Date(at).toISOString() });
    }
    return [...result.values()].sort((a, b) => a.at.localeCompare(b.at));
  }
  async function daily(input, isIndex) {
    input.signal?.throwIfAborted();
    const contract = isIndex
      ? KIS_MARKET_API_CONTRACT.indexDaily
      : KIS_MARKET_API_CONTRACT.daily;
    const today = day(now());
    const key = JSON.stringify(['KR', isIndex, input.symbol]);
    const progress = dailyProgress(key, today);
    let end = progress?.cursor ?? priorDay(today);
    const start = day(now() - 800 * 86_400_000);
    const bars = new Map(progress?.bars);
    // Date cursors are needed: KIS returns at most 100 daily rows per call.
    for (
      let page = progress?.pages ?? 0;
      page < 4 && bars.size < 252;
      page += 1
    ) {
      input.signal?.throwIfAborted();
      const response = await request(contract.path, {
        trId: contract.trId,
        signal: input.signal,
        priority: input.priority ?? 0,
        params: {
          FID_COND_MRKT_DIV_CODE: isIndex ? 'U' : 'J',
          FID_INPUT_ISCD: isIndex ? indexCode(input) : code(input),
          FID_INPUT_DATE_1: start,
          FID_INPUT_DATE_2: end,
          FID_PERIOD_DIV_CODE: 'D',
          ...(!isIndex ? { FID_ORG_ADJ_PRC: '0' } : {}),
        },
      });
      input.signal?.throwIfAborted();
      const received = rows(response.body.output2);
      const dates = received
        .map((row) => String(row.stck_bsop_date ?? ''))
        .filter((value) => /^\d{8}$/.test(value) && value <= end);
      for (const row of received) {
        const date = String(row.stck_bsop_date ?? '');
        const prefix = isIndex ? 'bstp_nmix_' : 'stck_';
        const close = number(row[`${prefix}${isIndex ? 'prpr' : 'clpr'}`]);
        const open = number(row[`${prefix}oprc`]);
        const high = number(row[`${prefix}hgpr`]);
        const low = number(row[`${prefix}lwpr`]);
        const volume = number(row.acml_vol);
        if (
          !/^\d{8}$/.test(date) ||
          date >= today ||
          date > end ||
          date < start ||
          ![close, open, high, low].every(
            (value) => Number.isFinite(value) && value > 0,
          ) ||
          high < Math.max(open, close, low) ||
          low > Math.min(open, close, high) ||
          (!isIndex && !(volume > 0))
        )
          continue;
        const formatted = `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}`;
        bars.set(date, {
          date: formatted,
          at: `${formatted}T00:00:00+09:00`,
          open,
          high,
          low,
          close,
          adjustedClose: close,
          volume: Number.isFinite(volume) ? volume : 0,
        });
      }
      if (!dates.length) break;
      const earliest = dates.sort()[0];
      const next = priorDay(earliest);
      if (next >= end || next < start) break;
      end = next;
      rememberDaily(key, {
        today,
        cursor: end,
        pages: page + 1,
        bars: new Map(bars),
      });
    }
    pendingDaily.delete(key);
    if (bars.size < 65)
      throw failure('KIS 확정 일봉 65개 이상을 확인하지 못했습니다.');
    return [...bars.values()]
      .sort((a, b) => a.date.localeCompare(b.date))
      .slice(-252);
  }

  async function getDomesticMinuteBars(input) {
    input.signal?.throwIfAborted();
    const contract = KIS_MARKET_API_CONTRACT.minute;
    // Asking KIS for a future hour can repeat the current price into future
    // rows. After the close, query the close itself instead of 23:xx.
    const clock = new Date(now() + 9 * 3_600_000)
      .toISOString()
      .slice(11, 19)
      .replaceAll(':', '');
    const response = await request(contract.path, {
      trId: contract.trId,
      signal: input.signal,
      priority: input.priority ?? 0,
      params: {
        FID_COND_MRKT_DIV_CODE: 'J',
        FID_INPUT_ISCD: code(input),
        FID_INPUT_HOUR_1: clock > '153000' ? '153000' : clock,
        FID_PW_DATA_INCU_YN: 'N',
        FID_ETC_CLS_CODE: '',
      },
    });
    input.signal?.throwIfAborted();
    const bars = new Map();
    for (const row of rows(response.body.output2)) {
      const date = String(row.stck_bsop_date ?? '');
      const time = String(row.stck_cntg_hour ?? '');
      if (!/^\d{8}$/.test(date) || !/^\d{6}$/.test(time)) continue;
      const at = Date.parse(
        `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6, 8)}T${time.slice(0, 2)}:${time.slice(2, 4)}:${time.slice(4, 6)}+09:00`,
      );
      const values = {
        open: number(row.stck_oprc),
        high: number(row.stck_hgpr),
        low: number(row.stck_lwpr),
        close: number(row.stck_prpr),
        volume: number(row.cntg_vol),
      };
      if (
        !Number.isFinite(at) ||
        !Object.values(values).every(Number.isFinite) ||
        ![values.open, values.high, values.low, values.close].every(
          (value) => value > 0,
        ) ||
        values.volume < 0 ||
        values.high < Math.max(values.open, values.close, values.low) ||
        values.low > Math.min(values.open, values.close, values.high)
      )
        continue;
      bars.set(at, { ...values, at: new Date(at).toISOString() });
    }
    return [...bars.values()].sort((a, b) => a.at.localeCompare(b.at));
  }

  async function getDomesticIndexQuote(input) {
    input.signal?.throwIfAborted();
    const contract = KIS_MARKET_API_CONTRACT.indexQuote;
    const response = await request(contract.path, {
      trId: contract.trId,
      signal: input.signal,
      priority: input.priority ?? 0,
      params: { FID_COND_MRKT_DIV_CODE: 'U', FID_INPUT_ISCD: indexCode(input) },
    });
    input.signal?.throwIfAborted();
    const price = number(rows(response.body.output)[0]?.bstp_nmix_prpr);
    if (!(price > 0)) throw failure('KIS 국내 지수 현재값이 비어 있습니다.');
    return {
      symbol: input.symbol,
      price,
      at: new Date(now()).toISOString(),
      timeBasis: 'observed',
    };
  }

  return {
    getUsDailyBars,
    getUsMinuteBars,
    getDomesticDailyBars: (input) => daily(input, false),
    getDomesticIndexDailyBars: (input) => daily(input, true),
    getDomesticMinuteBars,
    getDomesticIndexQuote,
  };
}
