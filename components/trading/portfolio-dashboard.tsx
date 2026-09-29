'use client';

/* oxlint-disable next/no-html-link-for-pages */

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowRight,
  BarChart3,
  BellRing,
  Bot,
  CheckCircle2,
  ChevronRight,
  CircleDollarSign,
  Clock3,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  WalletCards,
  Wifi,
} from 'lucide-react';
import type {
  TradingPendingOrder,
  TradingPosition,
  TradingRecommendation,
  TradingSnapshot,
} from '@/lib/trading';
import './portfolio.css';

type PortfolioAccount = {
  id: string;
  name: string;
  featured?: boolean;
  purpose?: string | null;
  orderCount: number;
  positions: TradingPosition[];
  pendingOrders: TradingPendingOrder[];
  orders: TradingSnapshot['orders'];
  accounts: TradingSnapshot['accounts'];
};

const money = (value: number, currency: 'KRW' | 'USD') =>
  new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency,
    maximumFractionDigits: currency === 'KRW' ? 0 : 2,
  }).format(value);

const number = (value: number, maximumFractionDigits = 2) =>
  new Intl.NumberFormat('ko-KR', { maximumFractionDigits }).format(value);

const signedMoney = (value: number, currency: 'KRW' | 'USD') =>
  `${value > 0 ? '+' : ''}${money(value, currency)}`;

const signedPct = (value: number) =>
  Number.isFinite(value) ? `${value > 0 ? '+' : ''}${value.toFixed(2)}%` : '—';

const tone = (value: number) =>
  value > 0 ? 'is-up' : value < 0 ? 'is-down' : 'is-flat';

const clock = (value?: string | null, seconds = false) =>
  value
    ? new Date(value).toLocaleTimeString('ko-KR', {
        hour: '2-digit',
        minute: '2-digit',
        ...(seconds ? { second: '2-digit' } : {}),
      })
    : '대기 중';

const positionReturn = (position: TradingPosition) => {
  const value = position.lastPrice * position.quantity;
  const cost = value - position.pnl;
  return cost > 0 ? (position.pnl / cost) * 100 : Number.NaN;
};

const recommendationStatus = (item: TradingRecommendation) => {
  if (item.status === 'approved_pending_revalidation') return '승인 · 재검증 대기';
  if (item.status === 'held') return '보류 중';
  if (item.status === 'pending') return '내 확인 필요';
  return '기록 완료';
};

function Sparkline({ values }: { values: number[] }) {
  if (values.length < 2) return <div className="portfolio-spark-empty" />;
  const sample = values.slice(-36);
  const low = Math.min(...sample);
  const high = Math.max(...sample);
  const range = high - low || 1;
  const points = sample
    .map((value, index) => {
      const x = (index / Math.max(1, sample.length - 1)) * 100;
      const y = 34 - ((value - low) / range) * 28;
      return `${x},${y}`;
    })
    .join(' ');
  const rising = sample.at(-1)! >= sample[0];
  return (
    <svg
      className={`portfolio-spark ${rising ? 'is-up' : 'is-down'}`}
      viewBox="0 0 100 38"
      preserveAspectRatio="none"
      aria-label={`최근 가격 흐름 ${rising ? '상승' : '하락'}`}
    >
      <polyline points={points} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

function PositionCard({
  position,
  history,
}: {
  position: TradingPosition;
  history: number[];
}) {
  const currency = position.currency;
  const value = position.lastPrice * position.quantity;
  const rate = positionReturn(position);
  const stop = position.risk?.stopPrice;
  const target = position.risk?.targetPrice;
  const stopDistance = stop ? ((position.lastPrice / stop - 1) * 100) : null;
  const targetDistance = target
    ? ((target / position.lastPrice - 1) * 100)
    : null;
  const state = position.corporateActionBlocked
    ? '기업행동 확인 필요'
    : position.markStale
      ? '장 마감 · 마지막 가격'
      : position.risk?.trailActive
        ? '추적 손절 작동 중'
        : '보유 조건 유지';
  return (
    <article className="portfolio-position-card">
      <div className="portfolio-position-head">
        <div>
          <div className="portfolio-symbol-line">
            <h3>{position.name}</h3>
            <span>{position.symbol}</span>
          </div>
          <p className="portfolio-state"><span />{state}</p>
        </div>
        <div className={`portfolio-position-return ${tone(position.pnl)}`}>
          <strong>{signedPct(rate)}</strong>
          <span>{signedMoney(position.pnl, currency)}</span>
        </div>
      </div>

      <div className="portfolio-live-price">
        <div>
          <span>현재가</span>
          <strong key={position.lastPrice} className="portfolio-price-flash">
            {money(position.lastPrice, currency)}
          </strong>
          <small>{clock(position.markedAt, true)} 기준</small>
        </div>
        <Sparkline values={history} />
      </div>

      <div className="portfolio-position-facts">
        <div><span>보유</span><b>{number(position.quantity, 4)}주</b></div>
        <div><span>평균 매수가</span><b>{money(position.entryPrice, currency)}</b></div>
        <div><span>평가액</span><b>{money(value, currency)}</b></div>
      </div>

      {(stop || target) && (
        <div className="portfolio-risk-line">
          <div>
            <span>손절선</span>
            <b>{stop ? money(stop, currency) : '—'}</b>
            {stopDistance !== null && <small>현재가 아래 {stopDistance.toFixed(1)}%</small>}
          </div>
          <div className="portfolio-risk-track" aria-hidden="true">
            <span />
          </div>
          <div>
            <span>목표가</span>
            <b>{target ? money(target, currency) : '—'}</b>
            {targetDistance !== null && <small>앞으로 {targetDistance.toFixed(1)}%</small>}
          </div>
        </div>
      )}
    </article>
  );
}

function AccountBook({
  book,
  positions,
}: {
  book: TradingSnapshot['accounts'][number];
  positions: TradingPosition[];
}) {
  const unrealized = positions
    .filter((position) => position.currency === book.currency)
    .reduce((sum, position) => sum + position.pnl, 0);
  const rate = book.initialCash ? (book.pnl / book.initialCash) * 100 : 0;
  return (
    <article className="portfolio-book">
      <div className="portfolio-book-label">
        <span>{book.currency === 'KRW' ? '한국 주식 계좌' : '미국 주식 계좌'}</span>
        <b>{book.currency}</b>
      </div>
      <strong className="portfolio-equity">{money(book.equity, book.currency)}</strong>
      <div className={`portfolio-total-return ${tone(book.pnl)}`}>
        <span>{signedMoney(book.pnl, book.currency)}</span>
        <b>{signedPct(rate)}</b>
      </div>
      <div className="portfolio-book-grid">
        <div><span>주문 가능 현금</span><b>{money(book.cash, book.currency)}</b></div>
        <div><span>보유 평가손익</span><b className={tone(unrealized)}>{signedMoney(unrealized, book.currency)}</b></div>
        <div><span>확정 손익</span><b className={tone(book.realizedPnl)}>{signedMoney(book.realizedPnl, book.currency)}</b></div>
      </div>
    </article>
  );
}

function BrokerBar({ status }: { status?: TradingSnapshot['brokerPaperSafety'] }) {
  if (!status) return null;
  const connected =
    status.readiness.brokerConnected &&
    status.readiness.approvedMarketData &&
    status.readiness.accountReadReady;
  const matched =
    status.accounts.length > 0 &&
    status.accounts.every((account) => account.reconciliationStatus === 'matched');
  const safe = connected && matched && status.activeKillSwitches === 0;
  return (
    <section className={`portfolio-broker-bar ${safe ? 'is-safe' : 'is-alert'}`}>
      <div className="portfolio-broker-icon">
        {safe ? <ShieldCheck /> : <ShieldAlert />}
      </div>
      <div className="portfolio-broker-copy">
        <b>{safe ? 'KIS 모의계좌 안전 상태 정상' : 'KIS 모의계좌 안전 확인 필요'}</b>
        <span>
          {connected ? '시세·잔고 연결됨' : '연결 확인 필요'} ·{' '}
          {matched ? '국내·미국 대사 일치' : '계좌 대사 확인 필요'} ·{' '}
          {status.readiness.paperSubmissionEnabled ? '모의주문 허용' : '주문 제출 잠금'}
        </span>
      </div>
      <div className="portfolio-broker-stats">
        <span>보유 {status.accounts.reduce((sum, item) => sum + item.positions, 0)}</span>
        <span>미체결 {status.accounts.reduce((sum, item) => sum + item.openOrders, 0)}</span>
        <span>비상정지 {status.activeKillSwitches}</span>
      </div>
      <a href="/trading">안전 상세 <ChevronRight /></a>
    </section>
  );
}

function Orders({ account }: { account: PortfolioAccount }) {
  const recent = account.orders.slice(0, 5);
  return (
    <section className="portfolio-panel portfolio-orders">
      <div className="portfolio-panel-title">
        <div><Clock3 /><div><h2>주문 진행</h2><p>대기부터 체결까지 한 흐름으로 봅니다</p></div></div>
        <span>{account.pendingOrders.length}건 대기</span>
      </div>
      {!account.pendingOrders.length && !recent.length ? (
        <div className="portfolio-empty"><CheckCircle2 /><b>진행 중인 주문이 없습니다</b><span>조건이 맞을 때 이곳에 주문 단계가 나타납니다.</span></div>
      ) : (
        <div className="portfolio-order-list">
          {account.pendingOrders.map((order) => (
            <article key={order.id}>
              <span className="portfolio-order-dot is-waiting" />
              <div><b>{order.symbol} · {order.side === 'buy' ? '매수' : '매도'} 대기</b><span>{order.reason}</span></div>
              <time>{clock(order.createdAt)}</time>
            </article>
          ))}
          {recent.map((order) => (
            <article key={order.id}>
              <span className="portfolio-order-dot is-filled" />
              <div><b>{order.name} · {order.side === 'buy' ? '매수' : '매도'} 체결</b><span>{number(order.quantity, 4)}주 · {money(order.price, order.currency)}</span></div>
              <time>{clock(order.filledAt)}</time>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

function Recommendations({ items }: { items: TradingRecommendation[] }) {
  const active = items
    .filter((item) => ['pending', 'held', 'approved_pending_revalidation'].includes(item.status))
    .slice(0, 4);
  return (
    <section className="portfolio-panel portfolio-recommendations">
      <div className="portfolio-panel-title">
        <div><BellRing /><div><h2>지금 확인할 추천</h2><p>직접 판단이 필요한 후보만 모았습니다</p></div></div>
        <a href="/trading">전체 분석 <ArrowRight /></a>
      </div>
      {!active.length ? (
        <div className="portfolio-empty"><Bot /><b>지금 확인할 추천이 없습니다</b><span>억지로 매매하지 않고 조건을 기다리는 중입니다.</span></div>
      ) : (
        <div className="portfolio-recommendation-list">
          {active.map((item) => (
            <article key={item.id}>
              <div className="portfolio-rec-score"><strong>{item.latestScore}</strong><span>점</span></div>
              <div className="portfolio-rec-copy"><div><h3>{item.name}</h3><span>{item.symbol}</span><b>{recommendationStatus(item)}</b></div><p>{item.reasons.slice(0, 2).join(' · ') || item.scoreMeaning}</p></div>
              <div className="portfolio-rec-plan"><span>진입 {item.plan ? money(item.plan.entryPrice, item.currency) : '—'}</span><span>손절 {item.plan ? money(item.plan.stopPrice, item.currency) : '—'}</span><time>{clock(item.expiresAt)}까지</time></div>
            </article>
          ))}
        </div>
      )}
    </section>
  );
}

export function PortfolioDashboard() {
  const [data, setData] = useState<TradingSnapshot | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [now, setNow] = useState(0);
  const etag = useRef<string | null>(null);

  useEffect(() => {
    let active = true;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    const poll = async () => {
      controller?.abort();
      controller = new AbortController();
      try {
        const response = await fetch('/api/trading', {
          cache: 'no-store',
          headers: etag.current ? { 'if-none-match': etag.current } : {},
          signal: controller.signal,
        });
        if (response.status !== 304) {
          const payload = (await response.json()) as TradingSnapshot & { error?: string };
          if (!response.ok || payload.mode !== 'market-paper')
            throw new Error(payload.error ?? '모의계좌를 불러오지 못했습니다.');
          etag.current = response.headers.get('etag');
          if (active) setData(payload);
        }
        if (active) {
          setError('');
          setNow(Date.now());
        }
      } catch (caught) {
        if (active && !(caught instanceof DOMException && caught.name === 'AbortError'))
          setError(caught instanceof Error ? caught.message : '연결을 확인해 주세요.');
      } finally {
        if (active) timer = window.setTimeout(poll, 5_000);
      }
    };
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller?.abort();
    };
  }, []);

  const accounts = useMemo<PortfolioAccount[]>(() => {
    if (!data) return [];
    const main: PortfolioAccount = {
      id: 'main',
      name: '주 모의계좌',
      purpose: '실제 운용 후보 전략',
      orderCount: data.orderCount,
      positions: data.positions,
      pendingOrders: data.pendingOrders ?? [],
      orders: data.orders,
      accounts: data.accounts,
    };
    const comparisons = (data.strategyComparisons ?? []).map((item) => ({
      id: item.id,
      name: item.name,
      featured: item.featured,
      purpose: item.purpose,
      orderCount: item.orderCount,
      positions: item.positionsDetail ?? [],
      pendingOrders: item.pendingOrders ?? [],
      orders: item.lastOrders ?? [],
      accounts: item.accounts,
    }));
    const featured = comparisons.filter((item) => item.featured);
    return featured.length ? featured : [main, ...comparisons.slice(0, 2)];
  }, [data]);

  const activeId = accounts.some((item) => item.id === selected)
    ? selected
    : (accounts.find((item) => item.id === 'toss-rehearsal')?.id ?? accounts[0]?.id ?? '');
  const account = accounts.find((item) => item.id === activeId) ?? null;
  const marketAt = Date.parse(data?.marketData?.checkedAt ?? '');
  const fresh = Number.isFinite(marketAt) && now - marketAt < 150_000;
  const priceHistory = data?.priceHistory ?? {};

  return (
    <main className="portfolio-shell">
      <header className="portfolio-header">
        <div className="portfolio-brand">
          <span><WalletCards /></span>
          <div><small>OBSERVATORY / MY PAPER</small><h1>내 모의계좌</h1></div>
        </div>
        <nav>
          <a href="/" className="portfolio-nav-home"><ArrowLeft /> 관측소</a>
          <a href="/trading"><BarChart3 /> 분석 연구실</a>
        </nav>
      </header>

      <section className="portfolio-livebar">
        <div className={fresh && !error ? 'is-live' : 'is-warn'}><span /><b>{error ? '연결 확인 필요' : fresh ? '시세 연결됨' : '최근 시세 확인 중'}</b></div>
        <p>{error || `가격이 들어오는 즉시 반영 · 현재 수집 주기 ${data?.marketData?.intervalSeconds ?? 60}초`}</p>
        <time><RefreshCw /> 마지막 자료 {clock(data?.marketData?.checkedAt, true)}</time>
      </section>

      {accounts.length > 1 && (
        <div className="portfolio-account-tabs" aria-label="운용 계좌 선택">
          {accounts.map((item) => (
            <button key={item.id} type="button" className={item.id === activeId ? 'is-active' : undefined} onClick={() => setSelected(item.id)}>
              <span>{item.name}</span><small>{item.purpose ?? '독립 모의계좌'}</small>
            </button>
          ))}
        </div>
      )}

      {!data || !account ? (
        <section className="portfolio-loading"><Activity /><b>모의계좌를 불러오는 중입니다</b><span>시세와 원장을 연결하고 있습니다.</span></section>
      ) : (
        <>
          <section className="portfolio-overview">
            <div className="portfolio-overview-copy">
              <span className="portfolio-kicker">선택한 운용 계좌</span>
              <h2>{account.name}</h2>
              <p>{account.purpose ?? '독립된 자금과 원장으로 운영 중입니다.'}</p>
              <div className="portfolio-overview-badges"><span><Wifi /> 시세 수신</span><span><CircleDollarSign /> 누적 체결 {account.orderCount}건</span><span><Activity /> 보유 {account.positions.length}종목</span></div>
            </div>
            <div className="portfolio-books">
              {account.accounts.map((book) => <AccountBook key={book.currency} book={book} positions={account.positions} />)}
            </div>
          </section>

          <BrokerBar status={data.brokerPaperSafety} />

          <section className="portfolio-holdings">
            <div className="portfolio-section-heading"><div><span className="portfolio-kicker">LIVE HOLDINGS</span><h2>내가 보유한 종목</h2><p>평가손익과 손절·목표 위치를 현재 가격과 함께 봅니다.</p></div><span>{account.positions.length}종목</span></div>
            {!account.positions.length ? (
              <div className="portfolio-empty portfolio-empty-large"><WalletCards /><b>현재 보유 종목이 없습니다</b><span>전액 현금 상태입니다. 매수 체결이 생기면 이곳에서 가격과 손익이 움직입니다.</span></div>
            ) : (
              <div className="portfolio-position-grid">
                {[...account.positions].sort((a, b) => b.pnl - a.pnl).map((position) => (
                  <PositionCard key={position.id} position={position} history={(priceHistory[position.symbol] ?? []).map((point) => point.price)} />
                ))}
              </div>
            )}
          </section>

          <div className="portfolio-bottom-grid">
            <Orders account={account} />
            <Recommendations items={data.recommendations ?? []} />
          </div>

          <footer className="portfolio-footer"><span>이 화면은 선택한 모의계좌만 보여줍니다. 전략 비교와 검증 자료는 분석 연구실에 보존됩니다.</span><a href="/trading">분석 연구실 열기 <ArrowRight /></a></footer>
        </>
      )}
    </main>
  );
}
