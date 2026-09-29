'use client';

/* oxlint-disable next/no-html-link-for-pages */

import { useEffect, useState } from 'react';
import { ArrowLeft, BarChart3, PieChart, WalletCards } from 'lucide-react';
import './allocation.css';

type StudyResult = {
  cagr: number;
  vol: number;
  maxDrawdown: number;
  worstYear: { year: string; change: number };
  longestRecoveryDays: number;
} | null;

type AllocationAccount = {
  id: string;
  name: string;
  status: 'waiting' | 'tracking';
  detail?: string;
  since?: string;
  asOf?: string;
  returnPct?: number;
  maxDrawdownPct?: number;
  weights?: Record<string, number>;
  cashWeight?: number;
  rebalances?: number;
  costPct?: number;
};

type OrderLine = {
  symbol: string;
  weight: number;
  won: number;
  currency: 'USD' | 'KRW';
  price: number;
  usd: number | null;
  shares: number;
};

type AllocationView = {
  status: string;
  start: string;
  chosen: string;
  latestPriceDate: string;
  lastSignal: string;
  schedule: string;
  accounts: AllocationAccount[];
  target: Record<string, number>;
  orders: {
    amount: number;
    usdKrw: number;
    asOf: string;
    lines: OrderLine[];
    cash: number;
  };
  study: {
    document: string;
    from: string;
    to: string;
    chosen: string;
    results: Record<string, StudyResult>;
    holdout: { from: string; to: string; A4: StudyResult } | null;
  } | null;
  caveats: string[];
  error?: string;
};

const ASSET_NAMES: Record<string, string> = {
  SPY: '미국 S&P 500',
  TLT: '미국 장기 국채 (20년 이상)',
  GLD: '금',
  IEF: '미국 7~10년 국채',
  EFA: '미국 외 선진국 주식',
  AGG: '미국 종합 채권',
  '^KS11': '코스피 지수',
};

const won = (value: number) =>
  new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency: 'KRW',
    maximumFractionDigits: 0,
  }).format(value);
const usd = (value: number) =>
  new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    maximumFractionDigits: 2,
  }).format(value);
const pct = (value: number | undefined | null, digits = 1) =>
  value == null || !Number.isFinite(value) ? '—' : `${value.toFixed(digits)}%`;
const signedPct = (value: number | undefined | null) =>
  value == null || !Number.isFinite(value)
    ? '—'
    : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
const tone = (value: number | undefined | null) =>
  value == null ? '' : value > 0 ? 'is-up' : value < 0 ? 'is-down' : '';

function AccountCard({
  account,
  chosen,
}: {
  account: AllocationAccount;
  chosen: boolean;
}) {
  return (
    <article className={`allocation-card${chosen ? ' is-chosen' : ''}`}>
      <header>
        <span className="allocation-tag">
          {chosen ? '선택된 방식' : '비교 기준'}
        </span>
        <h3>{account.name}</h3>
      </header>
      {account.status === 'waiting' ? (
        <p className="allocation-muted">{account.detail}</p>
      ) : (
        <>
          <p className={`allocation-return ${tone(account.returnPct)}`}>
            {signedPct(account.returnPct)}
          </p>
          <dl>
            <div>
              <dt>추적 시작</dt>
              <dd>{account.since}</dd>
            </div>
            <div>
              <dt>최대 낙폭</dt>
              <dd>{pct(account.maxDrawdownPct, 2)}</dd>
            </div>
            <div>
              <dt>누적 비용</dt>
              <dd>{pct(account.costPct, 2)}</dd>
            </div>
            <div>
              <dt>현금</dt>
              <dd>{pct((account.cashWeight ?? 0) * 100)}</dd>
            </div>
          </dl>
          <ul className="allocation-weights">
            {Object.entries(account.weights ?? {}).map(([symbol, weight]) => (
              <li key={symbol}>
                <span>{ASSET_NAMES[symbol] ?? symbol}</span>
                <b>{pct(weight * 100)}</b>
              </li>
            ))}
          </ul>
        </>
      )}
    </article>
  );
}

export function AllocationDashboard() {
  const [amount, setAmount] = useState(1_000_000);
  const [view, setView] = useState<AllocationView | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const response = await fetch(`/api/allocation?amount=${amount}`, {
          cache: 'no-store',
          signal: controller.signal,
        });
        const payload = (await response.json()) as AllocationView;
        if (!response.ok)
          throw new Error(payload.error ?? '불러오지 못했습니다.');
        setView(payload);
        setError('');
      } catch (caught) {
        if (!controller.signal.aborted)
          setError(
            caught instanceof Error ? caught.message : '불러오지 못했습니다.',
          );
      }
    }, 300);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [amount]);

  const study = view?.study;
  return (
    <main className="allocation-shell">
      <nav className="allocation-nav">
        <a href="/">
          <ArrowLeft /> 관측소
        </a>
        <a href="/portfolio">
          <WalletCards /> 내 모의계좌
        </a>
        <a href="/trading">
          <BarChart3 /> 분석 연구실
        </a>
      </nav>

      <header className="allocation-header">
        <span className="allocation-icon">
          <PieChart />
        </span>
        <div>
          <h1>맡겨두는 배분 계좌</h1>
          <p>
            종목을 고르지 않고, 한 달에 한 번 정해진 비중만 맞춥니다. 사전등록
            검증으로 고른 방식을 {view?.start ?? '2026-10-01'}부터 실제 시세로
            추적합니다.
          </p>
        </div>
      </header>

      {error && <p className="allocation-error">{error}</p>}
      {!view && !error && <p className="allocation-muted">불러오는 중…</p>}

      {view && (
        <>
          <section className="allocation-cards" aria-label="모의 배분 계좌">
            {view.accounts.map((account) => (
              <AccountCard
                key={account.id}
                account={account}
                chosen={account.id === view.chosen}
              />
            ))}
          </section>
          <p className="allocation-muted allocation-schedule">
            {view.schedule} 최근 가격 {view.latestPriceDate} · 마지막 확정 월말{' '}
            {view.lastSignal}
          </p>

          <section className="allocation-panel" aria-labelledby="orders-title">
            <div className="allocation-panel-head">
              <h2 id="orders-title">토스에서 넣을 주문</h2>
              <label>
                투자 금액
                <input
                  type="number"
                  min={100000}
                  step={100000}
                  value={amount}
                  onChange={(event) =>
                    setAmount(Number(event.target.value) || 0)
                  }
                />
                원
              </label>
            </div>
            <table className="allocation-table">
              <thead>
                <tr>
                  <th>자산</th>
                  <th>비중</th>
                  <th>금액</th>
                  <th>달러</th>
                  <th>수량(소수점)</th>
                </tr>
              </thead>
              <tbody>
                {view.orders.lines.map((line) => (
                  <tr key={line.symbol}>
                    <td>
                      <b>{line.symbol}</b> {ASSET_NAMES[line.symbol] ?? ''}
                    </td>
                    <td>{pct(line.weight * 100, 0)}</td>
                    <td>{won(line.won)}</td>
                    <td>{line.usd == null ? '—' : usd(line.usd)}</td>
                    <td>{line.shares.toFixed(4)}주</td>
                  </tr>
                ))}
                <tr>
                  <td>
                    <b>현금</b> 원화 예금·파킹통장
                  </td>
                  <td>
                    {pct((view.orders.cash / view.orders.amount) * 100, 0)}
                  </td>
                  <td>{won(view.orders.cash)}</td>
                  <td>—</td>
                  <td>—</td>
                </tr>
              </tbody>
            </table>
            <p className="allocation-muted">
              {view.orders.asOf} 종가, 원/달러 {view.orders.usdKrw.toFixed(1)}{' '}
              기준. 이미 보유 중이면 목표 금액과의 차이만큼만 사고팝니다. 토스는
              미국 주식 소수점 주문을 지원합니다.
            </p>
          </section>

          {study && (
            <section className="allocation-panel" aria-labelledby="study-title">
              <h2 id="study-title">왜 이 방식인가 — 과거 검증</h2>
              <p>
                결과를 보기 전에 기준을 정해 두고, 추세 추종·듀얼 모멘텀·변동성
                목표·영구 포트폴리오 네 가지를 {study.from.slice(0, 7)}~
                {study.to.slice(0, 7)} 원화 기준·비용 후로 시험했습니다. 규칙이
                고른 것은 영구 포트폴리오지만,{' '}
                <b>어떤 후보도 가장 단순한 60/40을 넘지 못했습니다.</b> 그래서
                둘을 나란히 추적합니다.
              </p>
              <table className="allocation-table">
                <thead>
                  <tr>
                    <th>방식</th>
                    <th>연복리</th>
                    <th>최대 낙폭</th>
                    <th>최악의 해</th>
                    <th>최장 회복</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ['A4', '영구 포트폴리오 (선택)'],
                      ['B3', '60/40'],
                      ['B1', 'S&P 500 100%'],
                    ] as const
                  ).map(([id, label]) => {
                    const result = study.results[id];
                    return (
                      result && (
                        <tr key={id}>
                          <td>{label}</td>
                          <td>{pct(result.cagr * 100)}</td>
                          <td>{pct(result.maxDrawdown * 100)}</td>
                          <td>
                            {result.worstYear.year}{' '}
                            {pct(result.worstYear.change * 100)}
                          </td>
                          <td>{result.longestRecoveryDays}일</td>
                        </tr>
                      )
                    );
                  })}
                </tbody>
              </table>
              {study.holdout?.A4 && (
                <p className="allocation-muted">
                  검증에 쓰지 않고 남겨 둔 {study.holdout.from.slice(0, 7)}~
                  {study.holdout.to.slice(0, 7)}에 선택된 방식은{' '}
                  {signedPct(study.holdout.A4.worstYear.change * 100)}, 최대
                  낙폭 {pct(study.holdout.A4.maxDrawdown * 100)}였습니다.
                  9개월이라 성과 판정에는 쓰지 않습니다.
                </p>
              )}
            </section>
          )}

          <section
            className="allocation-panel allocation-caveats"
            aria-label="주의"
          >
            <h2>알고 넣어야 할 것</h2>
            <ul>
              {view.caveats.map((caveat) => (
                <li key={caveat}>{caveat}</li>
              ))}
            </ul>
          </section>
        </>
      )}
    </main>
  );
}
