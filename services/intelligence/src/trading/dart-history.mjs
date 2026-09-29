import { withTransaction } from '../db.mjs';

/**
 * The complete OpenDART list for listed companies, month by month.
 *
 * The live collector asks for the newest hundred filings every five minutes and
 * keeps whatever that returns, so a busy afternoon or a stopped stack loses
 * most of the day (on 2026-09-22 it kept 44 of 361). Research needs every
 * filing, so this walks each month to its last page instead.
 *
 * OpenDART allows at most three months per request without a company code;
 * one month keeps each window small enough to redo cheaply when interrupted.
 */

export const DART_LIST_URL = 'https://opendart.fss.or.kr/api/list.json';
export const LISTED_CLASSES = Object.freeze(['Y', 'K']);
const PAGE_SIZE = 100;

const compact = (date) => date.replaceAll('-', '');

export function monthWindows(from, to) {
  const windows = [];
  let [year, month] = from.slice(0, 7).split('-').map(Number);
  const [lastYear, lastMonth] = to.slice(0, 7).split('-').map(Number);
  while (year < lastYear || (year === lastYear && month <= lastMonth)) {
    const start = `${year}-${String(month).padStart(2, '0')}-01`;
    const end = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
    windows.push({
      month: start,
      begin: start < from ? from : start,
      end: end > to ? to : end,
    });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return windows;
}

export function listUrl(key, { begin, end, corpCls, page }) {
  const query = new URLSearchParams({
    crtfc_key: key,
    bgn_de: compact(begin),
    end_de: compact(end),
    corp_cls: corpCls,
    page_no: String(page),
    page_count: String(PAGE_SIZE),
  });
  return `${DART_LIST_URL}?${query}`;
}

const isoDate = (value) =>
  /^\d{8}$/.test(value ?? '')
    ? `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}`
    : null;

/**
 * One page of the list. `013` is OpenDART's "no data" and is a real, empty
 * answer; any other non-`000` status is an error the caller must not store as
 * an empty month.
 */
export function parseListPage(payload) {
  if (payload?.status === '013')
    return { rows: [], totalCount: 0, totalPages: 0 };
  if (payload?.status !== '000')
    throw new Error(
      `OpenDART ${payload?.status ?? '응답 없음'}: ${payload?.message ?? ''}`.trim(),
    );
  const rows = (payload.list ?? [])
    .map((item) => ({
      rceptNo: item.rcept_no,
      rceptDt: isoDate(item.rcept_dt),
      corpCode: item.corp_code,
      corpName: item.corp_name,
      corpCls: item.corp_cls,
      stockCode: /^\d{6}$/.test(item.stock_code ?? '') ? item.stock_code : null,
      reportNm: String(item.report_nm ?? '').trim(),
      flrNm: item.flr_nm ?? null,
      rm: item.rm ?? null,
    }))
    .filter(
      (row) =>
        /^\d{14}$/.test(row.rceptNo ?? '') &&
        row.rceptDt &&
        row.corpCode &&
        row.reportNm,
    );
  return {
    rows,
    totalCount: Number(payload.total_count) || 0,
    totalPages: Number(payload.total_page) || 0,
  };
}

async function saveRows(pool, rows) {
  if (!rows.length) return;
  await withTransaction(pool, async (client) => {
    await client.query(
      `INSERT INTO dart_disclosures
         (rcept_no, rcept_dt, corp_code, corp_name, corp_cls, stock_code, report_nm, flr_nm, rm)
       SELECT * FROM UNNEST($1::text[], $2::date[], $3::text[], $4::text[], $5::text[],
                            $6::text[], $7::text[], $8::text[], $9::text[])
       ON CONFLICT (rcept_no) DO NOTHING`,
      [
        rows.map((row) => row.rceptNo),
        rows.map((row) => row.rceptDt),
        rows.map((row) => row.corpCode),
        rows.map((row) => row.corpName),
        rows.map((row) => row.corpCls),
        rows.map((row) => row.stockCode),
        rows.map((row) => row.reportNm),
        rows.map((row) => row.flrNm),
        rows.map((row) => row.rm),
      ],
    );
  });
}

async function markWindow(pool, window, corpCls, state, extra = {}) {
  await pool.query(
    `INSERT INTO dart_backfill_progress (month, corp_cls, state, total_count, pages, detail, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (month, corp_cls) DO UPDATE SET
       state = EXCLUDED.state, total_count = EXCLUDED.total_count,
       pages = EXCLUDED.pages, detail = EXCLUDED.detail, updated_at = NOW()`,
    [
      window.month,
      corpCls,
      state,
      extra.totalCount ?? null,
      extra.pages ?? null,
      extra.detail ?? null,
    ],
  );
}

export async function pendingWindows(pool, { from, to }) {
  const done = new Set(
    (
      await pool.query(
        `SELECT month::text AS month, corp_cls FROM dart_backfill_progress WHERE state = 'done'`,
      )
    ).rows.map((row) => `${row.month}:${row.corp_cls}`),
  );
  return monthWindows(from, to).flatMap((window) =>
    LISTED_CLASSES.filter((cls) => !done.has(`${window.month}:${cls}`)).map(
      (corpCls) => ({ ...window, corpCls }),
    ),
  );
}

const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Walk every pending month to its last page. A month is marked done only after
 * its announced page count was fetched; a failure leaves it pending for the next
 * run, and the rows already stored are harmless because the key is rcept_no.
 * A request-limit answer (`020`) stops the whole run rather than burning retries.
 */
export async function runDartBackfill(
  pool,
  {
    key,
    from,
    to,
    fetchImpl = fetch,
    spacingMs = 350,
    shouldStop = () => false,
    log = () => {},
  },
) {
  let requests = 0;
  for (const window of await pendingWindows(pool, { from, to })) {
    if (shouldStop()) break;
    let page = 1;
    let totalPages = 1;
    let totalCount = 0;
    try {
      while (page <= totalPages) {
        if (shouldStop()) return { requests, stopped: true };
        let parsed;
        for (let attempt = 1; ; attempt += 1) {
          try {
            const response = await fetchImpl(listUrl(key, { ...window, page }));
            requests += 1;
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const payload = await response.json();
            if (payload?.status === '020')
              throw Object.assign(new Error('OpenDART 요청 한도 초과'), {
                fatal: true,
              });
            parsed = parseListPage(payload);
            break;
          } catch (error) {
            if (error.fatal || attempt >= 3) throw error;
            await pause(spacingMs * 4 * attempt);
          }
        }
        if (page === 1) {
          totalPages = parsed.totalPages;
          totalCount = parsed.totalCount;
        }
        await saveRows(pool, parsed.rows);
        page += 1;
        await pause(spacingMs);
      }
      await markWindow(pool, window, window.corpCls, 'done', {
        totalCount,
        pages: totalPages,
      });
      log(
        `${window.month.slice(0, 7)} ${window.corpCls} ${totalCount}건 ${totalPages}쪽`,
      );
    } catch (error) {
      await markWindow(pool, window, window.corpCls, 'failed', {
        detail: String(error.message).slice(0, 300),
      });
      log(
        `${window.month.slice(0, 7)} ${window.corpCls} 실패: ${error.message}`,
      );
      if (error.fatal) return { requests, stopped: true, fatal: error.message };
    }
  }
  return { requests, stopped: false };
}
