'use client';
import { useEffect, useState } from 'react';
import type { TradingSnapshot } from '@/lib/trading';
type Row = {
  symbol: string;
  name: string;
  currency: 'KRW' | 'USD';
  exchangeLabel: string;
  price: number | null;
  changePct: number | null;
  tradingValue: number | null;
  marketAt: string | null;
  receivedAt: string;
  excludedReason: string | null;
  selected: boolean;
  selectionReason: string | null;
  sourceUrl: string;
};
type Page = {
  rows: Row[];
  page: number;
  pages: number;
  total: number;
  error?: string;
};
export function UniversePanel({ data }: { data: TradingSnapshot | null }) {
  const [query, setQuery] = useState(''),
    [market, setMarket] = useState('all'),
    [page, setPage] = useState(1),
    [result, setResult] = useState<Page | null>(null),
    [error, setError] = useState(''),
    [expanded, setExpanded] = useState(false),
    [loading, setLoading] = useState(false);
  const universe = data?.universe;
  useEffect(() => {
    if (!expanded) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      setError('');
      void fetch(
        `/api/trading/universe?${new URLSearchParams({ q: query, market, page: String(page) })}`,
        { signal: controller.signal, cache: 'no-store' },
      )
        .then(async (r) => {
          const p = (await r.json()) as Page;
          if (!r.ok) throw new Error(p.error ?? '목록 조회 실패');
          if (!controller.signal.aborted) setResult(p);
        })
        .catch((e) => {
          if (!controller.signal.aborted) setError(e.message);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, market, page, expanded, universe?.checkedAt]);
  return (
    <section className="trading-panel trading-market-panel trading-universe">
      <div className="trading-panel-heading">
        <div>
          <h2>전체 시장에서 후보 찾기</h2>
          <p>
            전체 목록은 15분마다 확인하고, 선별 후보와 보유 종목은 약 60초마다
            상세 분석합니다.
          </p>
        </div>
        <span>
          {universe?.status === 'complete'
            ? '전체 목록 수신'
            : universe?.status === 'partial'
              ? '일부 출처 확인 필요'
              : '목록 수집 중'}
        </span>
      </div>
      <div className="trading-universe-counts">
        <div>
          <strong>{universe?.totalCount.toLocaleString() ?? '—'}</strong>
          <span>수신한 상장 증권</span>
        </div>
        <div>
          <strong>{universe?.eligibleCount.toLocaleString() ?? '—'}</strong>
          <span>기본 제외 후 시세 보유</span>
        </div>
        <div>
          <strong>{universe?.candidateCount ?? '—'}</strong>
          <span>거래대금·상승률 후보</span>
        </div>
        <div>
          <strong>{data?.instruments?.length ?? 0}</strong>
          <span>후보 + 보유·대기 추적</span>
        </div>
      </div>
      <div className="trading-market-coverage">
        {universe?.markets.map((m) => (
          <span key={m.name} title={m.note}>
            {m.name} 목록 {m.listed.toLocaleString()}개 · 시세{' '}
            {m.withPrice.toLocaleString()}개
            {m.status === 'error' ? ' · 연결 오류' : ''}
          </span>
        ))}
      </div>
      <p className="trading-research-note">
        {universe?.scope ?? '한국·미국 상장 목록을 확인하고 있습니다.'} 후보는
        한국·미국 각각 최대 20개입니다. 동시에 보유하는 종목 수 한도와는
        별개입니다.
      </p>
      <button
        className="trading-text-button"
        aria-expanded={expanded}
        onClick={() => setExpanded((v) => !v)}
      >
        {expanded ? '전체 목록 닫기' : '전체 종목 검색·제외 사유 보기'}
      </button>
      {expanded && (
        <div className="trading-universe-browser">
          <div className="trading-chart-controls">
            <input
              aria-label="전체 종목 검색"
              placeholder="종목명 또는 코드 검색"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(1);
              }}
            />
            <select
              aria-label="검색 시장"
              value={market}
              onChange={(e) => {
                setMarket(e.target.value);
                setPage(1);
              }}
            >
              <option value="all">한국 + 미국</option>
              <option value="KR">한국</option>
              <option value="US">미국</option>
            </select>
          </div>
          {error ? (
            <p role="alert">{error}</p>
          ) : loading ? (
            <p className="trading-muted">목록 확인 중…</p>
          ) : (
            <>
              <p className="trading-muted">
                검색 결과 {result?.total.toLocaleString() ?? 0}개 · 거래대금
                내림차순 · 일괄 가격은 체결에 사용하지 않습니다.
              </p>
              <div className="trading-table-scroll">
                <table>
                  <thead>
                    <tr>
                      <th>종목</th>
                      <th>시장</th>
                      <th>참고 가격</th>
                      <th>등락률</th>
                      <th>선별 상태</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result?.rows.map((r) => (
                      <tr key={r.symbol}>
                        <td>
                          <a
                            href={r.sourceUrl}
                            target="_blank"
                            rel="noreferrer"
                          >
                            {r.name}
                          </a>
                          <small>{r.symbol}</small>
                        </td>
                        <td>{r.exchangeLabel}</td>
                        <td>
                          {r.price == null
                            ? '미수신'
                            : new Intl.NumberFormat('ko-KR', {
                                style: 'currency',
                                currency: r.currency,
                              }).format(r.price)}
                          <small>
                            {r.marketAt
                              ? new Date(r.marketAt).toLocaleString('ko-KR')
                              : '가격 기준 시각 미제공'}
                          </small>
                        </td>
                        <td
                          className={
                            (r.changePct ?? 0) < 0
                              ? 'trading-negative'
                              : 'trading-positive'
                          }
                        >
                          {r.changePct?.toFixed(2) ?? '—'}%
                        </td>
                        <td>
                          {r.excludedReason ??
                            (r.selected
                              ? r.selectionReason
                              : '현재 상세 분석 후보 밖')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="trading-chart-controls">
                <button
                  disabled={page <= 1}
                  onClick={() => setPage((p) => p - 1)}
                >
                  이전
                </button>
                <span>
                  {result?.page ?? 1} / {result?.pages ?? 1}
                </span>
                <button
                  disabled={!result || page >= result.pages}
                  onClick={() => setPage((p) => p + 1)}
                >
                  다음
                </button>
              </div>
            </>
          )}
        </div>
      )}
      <p className="trading-research-note">
        목록 확인{' '}
        {universe?.checkedAt
          ? new Date(universe.checkedAt).toLocaleString('ko-KR')
          : '대기'}{' '}
        · {universe?.priceNote}
      </p>
    </section>
  );
}
