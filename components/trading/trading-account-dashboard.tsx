'use client';

/* oxlint-disable next/no-html-link-for-pages */
import { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowDownLeft,
  ArrowUpRight,
  Bot,
  ChevronRight,
  RefreshCw,
  Search,
  Wallet,
  X,
} from 'lucide-react';
import type {
  PortfolioAccount,
  PortfolioFill,
  PortfolioPosition,
  PortfolioSnapshot,
} from '@/lib/trading-portfolio';
import { TradingNavigation, type TradingTab } from './trading-navigation';
import './trading-account.css';
import { IntradayExperimentPanel } from './intraday-experiment-panel';
import { BrokerIntradayActivity } from './broker-intraday-activity';
import { BrokerPositionStrategies } from './broker-position-strategies';

type Currency = 'KRW' | 'USD';
const money = (value: number | null, currency: Currency) =>
  value === null
    ? '확인 필요'
    : new Intl.NumberFormat('ko-KR', {
        style: 'currency',
        currency,
        currencyDisplay: 'narrowSymbol',
        maximumFractionDigits: currency === 'KRW' ? 0 : 2,
      }).format(value);
const signed = (value: number | null, currency: Currency) =>
  value === null
    ? '확인 필요'
    : `${value > 0 ? '+' : ''}${money(value, currency)}`;
const percent = (value: number | null) =>
  value === null ? '—' : `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
const positionRate = (position: PortfolioPosition) =>
  position.pnl === null ||
  position.entryPrice === null ||
  position.entryPrice <= 0
    ? null
    : (position.pnl / (position.entryPrice * position.quantity)) * 100;
const fillLabel = (fill: PortfolioFill) => {
  if (fill.side === 'unknown') return '구분 확인';
  const prefix =
    fill.origin === 'rehearsal'
      ? '검증용'
      : fill.origin === 'external'
        ? '계좌'
        : '자동';
  return `${prefix} ${fill.side === 'buy' ? '매수' : '매도'}`;
};
const tone = (value: number | null) =>
  value === null || value === 0
    ? ''
    : value > 0
      ? 'account-profit'
      : 'account-loss';
const quantity = (value: number) =>
  new Intl.NumberFormat('ko-KR', { maximumFractionDigits: 6 }).format(value);
const dateTime = (value?: string | null) =>
  value
    ? new Date(value).toLocaleString('ko-KR', {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        hour12: false,
      })
    : '—';
const priceTime = (value?: string | null) =>
  value
    ? new Date(value).toLocaleTimeString('ko-KR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })
    : '—';
const matches = (item: { name: string; symbol: string }, search: string) =>
  `${item.name} ${item.symbol}`
    .toLocaleLowerCase()
    .includes(search.trim().toLocaleLowerCase());

function StockName({
  name,
  symbol,
  compactDetail,
  onSelect,
}: {
  name: string;
  symbol: string;
  compactDetail?: string;
  onSelect: () => void;
}) {
  return (
    <button type="button" className="account-stock" onClick={onSelect}>
      <span className="account-stock-icon">{name.slice(0, 1)}</span>
      <span>
        <strong>{name}</strong>
        <small>
          {symbol}
          {compactDetail && (
            <span className="account-stock-compact"> · {compactDetail}</span>
          )}
        </small>
      </span>
      <ChevronRight size={14} />
    </button>
  );
}

function FillList({
  orders,
  currency,
  onSelect,
  broker = false,
}: {
  orders: PortfolioFill[];
  currency: Currency;
  onSelect: (symbol: string) => void;
  broker?: boolean;
}) {
  return (
    <div className="account-table-scroll">
      <table className="account-table account-fills">
        <caption className="sr-only">
          {broker ? '한투 계좌 체결 내역' : '자동 매수·매도 체결 내역'}
        </caption>
        <thead>
          <tr>
            <th>{broker ? '체결 확인 시각' : '체결 일시'}</th>
            <th>종목</th>
            <th>구분</th>
            <th>수량</th>
            <th>체결가</th>
            <th>거래금액</th>
            <th>{broker ? '매도 손익·비용 전' : '매도 확정손익'}</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((order) => (
            <tr key={order.id}>
              <td className="account-date">{dateTime(order.filledAt)}</td>
              <td>
                <StockName
                  name={order.name}
                  symbol={order.symbol}
                  compactDetail={`${broker ? '체결 확인 ' : ''}${dateTime(order.filledAt)}`}
                  onSelect={() => onSelect(order.symbol)}
                />
              </td>
              <td>
                <span className={`account-side ${order.side}`}>
                  {fillLabel(order)}
                </span>
              </td>
              <td>{quantity(order.quantity)}주</td>
              <td>{money(order.price, currency)}</td>
              <td>
                {money(order.price * order.quantity, currency)}
                <small>
                  {order.fee === null
                    ? '비용: 계좌 합계'
                    : `수수료 ${money(order.fee, currency)}`}
                </small>
              </td>
              <td className={tone(order.realizedPnl)}>
                {order.side === 'sell'
                  ? signed(order.realizedPnl, currency)
                  : '—'}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function StockDetail({
  account,
  symbol,
  currency,
  onClose,
}: {
  account: PortfolioAccount;
  symbol: string;
  currency: Currency;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => element?.close();
  }, []);
  const position = account.positions.find(
    (item) => item.symbol === symbol && item.currency === currency,
  );
  const result = account.symbols.find(
    (item) => item.symbol === symbol && item.currency === currency,
  );
  const orders = account.orders.filter(
    (item) => item.symbol === symbol && item.currency === currency,
  );
  const name = position?.name ?? result?.name ?? orders[0]?.name ?? symbol;
  const broker = account.source === 'kis-paper';
  return (
    <dialog
      ref={dialog}
      className="account-detail"
      aria-label={`${name} 매매 상세`}
      onCancel={onClose}
      onClose={onClose}
    >
      <header>
        <div>
          <small>
            {symbol} · {account.name}
          </small>
          <h2>{name}</h2>
        </div>
        <button type="button" aria-label="종목 상세 닫기" onClick={onClose}>
          <X />
        </button>
      </header>
      <div className="account-detail-summary">
        <div>
          <span>이 종목 총손익{broker ? ' · 비용 전' : ''}</span>
          <strong className={tone(result?.totalPnl ?? null)}>
            {signed(result?.totalPnl ?? null, currency)}
          </strong>
        </div>
        <div>
          <span>{broker ? '매도 손익 · 비용 전' : '매도 확정손익'}</span>
          <b className={tone(result?.realizedPnl ?? null)}>
            {signed(result?.realizedPnl ?? null, currency)}
          </b>
        </div>
        <div>
          <span>보유 평가손익{broker ? ' · 비용 전' : ''}</span>
          <b className={tone(result?.unrealizedPnl ?? null)}>
            {signed(result?.unrealizedPnl ?? null, currency)}
          </b>
        </div>
        <div>
          <span>현재 보유</span>
          <b>{quantity(position?.quantity ?? 0)}주</b>
        </div>
      </div>
      {position && (
        <p className="account-detail-price">
          평균 매수가 {money(position.entryPrice, currency)} · 최근 시세{' '}
          {money(position.lastPrice, currency)}
          <small>
            {dateTime(position.markedAt)} 기준
            {position.markStale ? ' · 이전 시세' : ''}
          </small>
        </p>
      )}
      <h3>{broker ? '한투 계좌 체결 기록' : '자동매매 기록'}</h3>
      {broker && (
        <p className="account-detail-price">
          시각은 체결을 확인한 시각입니다. 거래 비용은 계좌 합계에서 확인할 수
          있습니다.
        </p>
      )}
      <div className="account-detail-timeline">
        {orders.map((order) => (
          <article key={order.id}>
            <span className={`account-timeline-icon ${order.side}`}>
              {order.side === 'unknown' ? (
                <Bot size={17} />
              ) : order.side === 'buy' ? (
                <ArrowDownLeft size={17} />
              ) : (
                <ArrowUpRight size={17} />
              )}
            </span>
            <div>
              <div className="account-timeline-title">
                <b>
                  {fillLabel(order)} · {quantity(order.quantity)}주
                </b>
                <time>
                  {broker ? '체결 확인 ' : ''}
                  {dateTime(order.filledAt)}
                </time>
              </div>
              <p>
                {money(order.price, currency)}에 체결
                {order.fee === null
                  ? ' · 비용은 계좌 합계에서 확인'
                  : ` · 수수료 ${money(order.fee, currency)}`}
              </p>
              <p className="account-trade-reason">{order.reason}</p>
              {order.orderAt && (
                <p>증권사 주문 시각 {dateTime(order.orderAt)}</p>
              )}
              {order.side === 'sell' && (
                <strong className={tone(order.realizedPnl)}>
                  {broker ? '비용 전 손익' : '확정손익'}{' '}
                  {signed(order.realizedPnl, currency)}
                </strong>
              )}
            </div>
          </article>
        ))}
      </div>
      {!orders.length && (
        <p className="account-empty">이 종목의 체결 기록이 없습니다.</p>
      )}
      {result?.coverage === 'incomplete' && (
        <p className="account-warning">
          이전 매매 기록이 일부 없어 종목 손익을 완전히 확인할 수 없습니다.
        </p>
      )}
    </dialog>
  );
}

export function TradingAccountDashboard({
  initialTab = 'assets',
  initialAccount = 'kis-paper',
  initialCurrency = 'KRW',
}: {
  initialTab?: TradingTab;
  initialAccount?: string;
  initialCurrency?: Currency;
} = {}) {
  const [data, setData] = useState<PortfolioSnapshot | null>(null);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState(initialAccount);
  const [currency, setCurrency] = useState<Currency>(initialCurrency);
  const [tab, setTab] = useState<TradingTab>(initialTab);
  const [search, setSearch] = useState('');
  const [side, setSide] = useState('all');
  const [sort, setSort] = useState('value');
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<string | null>(null);
  const [now, setNow] = useState(0);
  const [refreshing, setRefreshing] = useState(false);
  const etag = useRef<string | null>(null);
  const manualRefresh = useRef<() => void>(() => {});

  useEffect(() => {
    let active = true;
    let pending = false;
    let timer: number | undefined;
    let controller: AbortController | null = null;
    const poll = async () => {
      window.clearTimeout(timer);
      if (!active || pending || document.visibilityState === 'hidden') return;
      pending = true;
      controller = new AbortController();
      setRefreshing(true);
      try {
        const response = await fetch('/api/trading/portfolio', {
          cache: 'no-store',
          headers: etag.current ? { 'if-none-match': etag.current } : {},
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(10_000),
          ]),
        });
        if (response.status !== 304) {
          const payload = (await response.json()) as PortfolioSnapshot & {
            error?: string;
          };
          if (
            !response.ok ||
            payload.mode !== 'market-paper' ||
            !Array.isArray(payload.accounts)
          )
            throw new Error(
              payload.error ?? '계좌 정보를 확인하지 못했습니다.',
            );
          if (active) {
            setData(payload);
            etag.current = response.headers.get('etag');
          }
        }
        if (active) {
          setError('');
          setNow(Date.now());
        }
      } catch (caught) {
        if (active && !controller.signal.aborted)
          setError(
            caught instanceof Error ? caught.message : '연결을 확인해 주세요.',
          );
      } finally {
        pending = false;
        if (active) {
          setRefreshing(false);
          setNow(Date.now());
          timer = window.setTimeout(() => void poll(), 3_000);
        }
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible') void poll();
    };
    manualRefresh.current = () => void poll();
    document.addEventListener('visibilitychange', onVisible);
    void poll();
    return () => {
      active = false;
      window.clearTimeout(timer);
      controller?.abort();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, []);

  const accounts = [...(data?.accounts ?? [])].sort(
    (a, b) =>
      Number(b.source === 'kis-paper') - Number(a.source === 'kis-paper') ||
      Number(b.featured) - Number(a.featured),
  );
  const account =
    accounts.find((item) => item.id === selected) ??
    accounts.find((item) => item.id === 'kis-paper') ??
    accounts[0];
  const activeId = account?.id;
  useEffect(() => {
    if (!activeId) return;
    const url = new URL(window.location.href);
    url.searchParams.set('tab', tab);
    url.searchParams.set('account', activeId);
    url.searchParams.set('currency', currency);
    window.history.replaceState(window.history.state, '', url);
  }, [activeId, currency, tab]);
  const book = account?.books.find((item) => item.currency === currency);
  const broker = account?.source === 'kis-paper';
  const intradayActive =
    broker && currency === 'KRW' && data?.intradayExperiment?.broker?.enabled;
  const experiment =
    account?.experiments?.[currency] ??
    (currency === 'KRW' ? account?.experiment : null);
  const positions = (account?.positions ?? [])
    .filter((item) => item.currency === currency && matches(item, search))
    .sort((a, b) =>
      sort === 'pnl'
        ? (b.pnl ?? -Infinity) - (a.pnl ?? -Infinity)
        : sort === 'rate'
          ? (positionRate(b) ?? -Infinity) - (positionRate(a) ?? -Infinity)
          : (b.marketValue ?? -Infinity) - (a.marketValue ?? -Infinity),
    );
  const orders = (account?.orders ?? []).filter(
    (item) =>
      item.currency === currency &&
      matches(item, search) &&
      (side === 'all' || item.side === side),
  );
  const pages = Math.max(1, Math.ceil(orders.length / 20));
  const currentPage = Math.min(page, pages);
  const symbols = (account?.symbols ?? [])
    .filter((item) => item.currency === currency && matches(item, search))
    .sort((a, b) => (a.totalPnl ?? Infinity) - (b.totalPnl ?? Infinity));
  const pending = (account?.pendingOrders ?? []).filter(
    (item) => item.currency === currency,
  );
  const marketAt = Date.parse(
    (broker ? book?.observedAt : data?.marketData?.checkedAt) ?? '',
  );
  const stale =
    Number.isFinite(marketAt) &&
    (marketAt > now || now - marketAt > (broker ? 120_000 : 150_000));
  const rate =
    book &&
    book.initialCash !== null &&
    book.initialCash > 0 &&
    book.pnl !== null
      ? (book.pnl / book.initialCash) * 100
      : null;
  const holdingCount =
    account?.positions.filter((item) => item.currency === currency).length ?? 0;
  const resetFilters = () => {
    setSearch('');
    setPage(1);
    setDetail(null);
  };
  const selectTab = (value: TradingTab) => {
    setTab(value);
    resetFilters();
  };

  return (
    <main className="account-shell">
      <header className="account-header">
        <div className="account-brand">
          <span>
            <Wallet size={22} />
          </span>
          <div>
            <h1>내 자동매매 계좌</h1>
            <p>
              모의투자 <i /> 실제 돈으로 주문하지 않습니다
            </p>
          </div>
        </div>
        <a href="/">
          <ArrowLeft size={15} /> 관측소
        </a>
      </header>
      <TradingNavigation active={tab} onSelect={selectTab} />
      <div className="account-toolbar">
        <label className="account-select">
          <span>계좌</span>
          <select
            aria-label="모의계좌 선택"
            value={account?.id ?? selected}
            onChange={(event) => {
              setSelected(event.target.value);
              resetFilters();
            }}
          >
            {!accounts.length && <option value={selected}>불러오는 중</option>}
            {(['kis-paper', 'virtual'] as const).map((source) => (
              <optgroup
                key={source}
                label={
                  source === 'kis-paper' ? '증권사 모의계좌' : '가상 전략 계좌'
                }
              >
                {accounts
                  .filter((item) => item.source === source)
                  .map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}
                    </option>
                  ))}
              </optgroup>
            ))}
          </select>
        </label>
        <div className="account-markets" aria-label="주식 시장 선택">
          {(['KRW', 'USD'] as const).map((value) => (
            <button
              key={value}
              type="button"
              aria-pressed={currency === value}
              onClick={() => {
                setCurrency(value);
                resetFilters();
              }}
            >
              {value === 'KRW' ? '한국 주식' : '미국 주식'}{' '}
              <small>{value}</small>
            </button>
          ))}
        </div>
        <span className="account-running">
          <i
            className={
              error || stale
                ? 'warn'
                : broker
                  ? account?.status === 'connected'
                    ? 'running'
                    : 'warn'
                  : account?.status === 'running'
                    ? 'running'
                    : ''
            }
          />
          {!data
            ? '연결 중'
            : error || stale
              ? '연결 확인 필요'
              : broker
                ? account?.status !== 'connected'
                  ? '계좌 연결 확인 필요'
                  : (book?.executionReady ??
                      account.executionStatus === 'ready')
                    ? experiment?.enabled && !experiment.haltedAt
                      ? book?.cashReview?.confirmed
                        ? '모의 자동매매 가동 · 비용 확인 중'
                        : '모의 수익검증 가동 중'
                      : '계좌 조회 · 주문 준비'
                    : '주문 중지 · 계좌 조회 정상'
                : account?.status === 'running'
                  ? '자동매매 가동 중'
                  : '자동매매 대기'}
        </span>
        <button
          type="button"
          className="account-refresh"
          aria-label="계좌 새로고침"
          disabled={refreshing}
          onClick={() => manualRefresh.current()}
        >
          <RefreshCw size={16} className={refreshing ? 'spinning' : ''} />
        </button>
      </div>
      {broker && currency === 'KRW' && account && book?.available !== false && (
        <BrokerPositionStrategies
          account={account}
          intradayActive={Boolean(intradayActive)}
          onSelect={setDetail}
        />
      )}
      {broker && account && book?.available !== false && (
        <BrokerIntradayActivity
          account={account}
          currency={currency}
          onSelect={setDetail}
          onHistory={() => selectTab('orders')}
        />
      )}
      <details className="account-strategy-details">
        <summary>전략 운용·시세 수집 진단</summary>
        <IntradayExperimentPanel experiment={data?.intradayExperiment} />
      </details>
      {broker && book?.cashReview && (
        <p className="account-warning" aria-live="polite">
          {book.cashReview.confirmed
            ? book.executionReady
              ? '체결·보유 확인 완료 · 모의매매 계속 가동'
              : '체결·보유 확인 완료 · 주문 중지 사유 확인 필요'
            : `계좌 재확인 ${book.cashReview.confirmations}/3 · 신규 주문 잠시 대기`}
          <br />
          {book.cashReview.reason}
        </p>
      )}
      {intradayActive && (
        <p className="account-experiment">
          국내 단타 운용 ·{' '}
          {data?.intradayExperiment?.strategies
            ?.filter((s) => s.mode === 'paper')
            .map((s) => s.name)
            .join(' / ') ?? 'VWAP 재돌파'}{' '}
          · 기존 보유는 청산 조건을 별도로 관리합니다.
        </p>
      )}
      {broker && experiment && (
        <p className="account-warning">
          이전 스윙 검증 기록 · 시작 {dateTime(experiment.startedAt)} ·{' '}
          {experiment.entriesEnabled === false
            ? '기존 보유 관리'
            : '신규 진입 활성'}{' '}
          · 최대 1주
          {' · '}매수 체결 {experiment.filledEntries}건{' · '}청산 완료{' '}
          {experiment.completedTrades}건{' · '}계좌 기준점 대비 손익{' '}
          {signed(experiment.pnl, currency)}
          <br />
          {experiment.haltedAt
            ? '손실 한도에 도달해 신규 진입을 중지했습니다.'
            : experiment.entriesEnabled === false
              ? '기존 보유의 손절·청산 조건을 계속 관리합니다.'
              : experiment.lastDecision.reason}
        </p>
      )}
      {(error || stale) && (
        <p className="account-warning" role="alert">
          {error ||
            (broker
              ? '한투 계좌 조회가 지연되고 있습니다.'
              : '시세 갱신이 지연되고 있습니다.')}{' '}
          · 아래 금액은 마지막으로 수신한 자료 기준입니다.
        </p>
      )}
      {!data || !account || !book || book.available === false ? (
        <section className="account-loading" aria-live="polite">
          <Wallet />
          <h2>
            {book?.available === false
              ? '한투 모의계좌 연결을 기다리고 있습니다'
              : error
                ? '계좌 연결을 다시 확인하고 있습니다'
                : '내 계좌를 불러오고 있습니다'}
          </h2>
          <p>
            {book?.available === false
              ? '전략·설정에서 한투 API 연결 상태를 확인할 수 있습니다.'
              : '보유 종목과 거래 기록을 연결합니다.'}
          </p>
        </section>
      ) : (
        <>
          <section
            className="account-summary"
            aria-label="선택한 계좌 손익 요약"
          >
            <article>
              <span>
                총 보유자산 <small>{currency}</small>
              </span>
              <strong>{money(book.equity, currency)}</strong>
              <p>
                {book.cashBasis === 'paper-buying-power'
                  ? '모의 주문가능'
                  : '현금'}{' '}
                {money(
                  book.cashBasis === 'paper-buying-power'
                    ? (book.buyingPower ?? null)
                    : book.cash,
                  currency,
                )}{' '}
                · 보유 {holdingCount}종목
              </p>
            </article>
            <article>
              <span>
                {book.budgetPnl != null
                  ? '주문가능금액 기준 손익'
                  : broker
                    ? '등록 이후 총손익'
                    : '총손익'}
                {book.budgetPnl != null && <small>잠정</small>}
              </span>
              <strong className={tone(book.pnl ?? book.budgetPnl ?? null)}>
                {signed(book.pnl ?? book.budgetPnl ?? null, currency)}
              </strong>
              <p className={tone(book.pnl)}>
                {book.budgetPnl != null
                  ? '비용 확정 후 수익검증 반영'
                  : percent(rate)}{' '}
                <small>
                  {broker ? '등록 기준' : '초기 자금'}{' '}
                  {money(book.initialCash, currency)} 대비
                </small>
              </p>
            </article>
            <article>
              <span>
                {broker ? '매도 손익' : '매도 확정손익'}
                {broker && <small>비용 전</small>}
              </span>
              <strong className={tone(book.realizedPnl)}>
                {signed(book.realizedPnl, currency)}
              </strong>
              <p>팔아서 확정된 수익·손실</p>
            </article>
            <article>
              <span>보유 평가손익{broker && <small>비용 전</small>}</span>
              <strong className={tone(book.unrealizedPnl)}>
                {signed(book.unrealizedPnl, currency)}
              </strong>
              <p>아직 보유 중인 주식의 손익</p>
            </article>
          </section>
          <div className="account-section-bar">
            <div>
              <h2>
                {tab === 'assets'
                  ? '보유 종목'
                  : tab === 'orders'
                    ? broker
                      ? '한투 계좌 거래내역'
                      : '자동매매 거래내역'
                    : '어떤 종목에서 벌고 잃었나요'}
              </h2>
              <span>
                {tab === 'assets'
                  ? `${holdingCount}종목`
                  : tab === 'orders'
                    ? `${orders.length}건`
                    : `${symbols.length}종목`}
              </span>
            </div>
            <label className="account-search">
              <Search size={15} />
              <input
                aria-label="종목 검색"
                placeholder="종목명 또는 코드 검색"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setPage(1);
                }}
              />
            </label>
          </div>
          {tab === 'assets' && (
            <>
              <div className="account-table-options">
                <span>
                  종목을 누르면 {broker ? '한투 계좌 체결' : '자동 매수·매도'}{' '}
                  기록을 볼 수 있습니다.
                </span>
                <select
                  aria-label="보유 종목 정렬"
                  value={sort}
                  onChange={(event) => setSort(event.target.value)}
                >
                  <option value="value">평가금액순</option>
                  <option value="pnl">평가손익순</option>
                  <option value="rate">수익률순</option>
                </select>
              </div>
              {positions.length ? (
                <div className="account-table-scroll">
                  <table className="account-table account-holdings">
                    <caption className="sr-only">
                      선택한 계좌의 보유 종목과 평가손익
                    </caption>
                    <thead>
                      <tr>
                        <th>종목</th>
                        <th>보유수량</th>
                        <th>평균 매수가</th>
                        <th>최근 시세</th>
                        <th>평가금액</th>
                        <th>평가손익</th>
                        <th>수익률</th>
                      </tr>
                    </thead>
                    <tbody>
                      {positions.map((position) => {
                        return (
                          <tr key={position.id}>
                            <td>
                              <StockName
                                name={position.name}
                                symbol={position.symbol}
                                compactDetail={`${quantity(position.quantity)}주`}
                                onSelect={() => setDetail(position.symbol)}
                              />
                            </td>
                            <td>{quantity(position.quantity)}주</td>
                            <td>{money(position.entryPrice, currency)}</td>
                            <td>
                              {money(position.lastPrice, currency)}
                              <small>
                                {position.corporateActionBlocked
                                  ? '기업행동 확인 필요'
                                  : position.quoteState === 'closed'
                                    ? '장 마감'
                                    : position.markStale
                                      ? '이전 시세'
                                      : priceTime(position.markedAt)}
                              </small>
                            </td>
                            <td>{money(position.marketValue, currency)}</td>
                            <td className={tone(position.pnl)}>
                              {signed(position.pnl, currency)}
                            </td>
                            <td className={tone(position.pnl)}>
                              {percent(positionRate(position))}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="account-empty">
                  <Wallet />
                  <h3>
                    {search
                      ? '검색한 종목이 없습니다'
                      : '현재 보유 중인 종목이 없습니다'}
                  </h3>
                  <p>
                    {search
                      ? '다른 종목명이나 코드로 검색해 보세요.'
                      : broker
                        ? '한투 모의계좌의 보유 주식이 이곳에 표시됩니다.'
                        : '자동 매수가 체결되면 이곳에 표시됩니다.'}
                  </p>
                </div>
              )}
              {pending.length > 0 && (
                <details className="account-pending">
                  <summary>체결 대기 주문 {pending.length}건</summary>
                  {pending.map((item) => (
                    <p key={item.id}>
                      {item.symbol} ·{' '}
                      {item.side === 'buy'
                        ? '매수'
                        : item.side === 'sell'
                          ? '매도'
                          : '구분 확인'}{' '}
                      대기 · {item.reason}
                    </p>
                  ))}
                </details>
              )}
            </>
          )}
          {tab === 'orders' && (
            <>
              <div className="account-table-options">
                <div className="account-side-filters">
                  {[
                    { id: 'all', label: '전체' },
                    { id: 'buy', label: '매수' },
                    { id: 'sell', label: '매도' },
                  ].map((item) => (
                    <button
                      type="button"
                      key={item.id}
                      aria-pressed={side === item.id}
                      onClick={() => {
                        setSide(item.id);
                        setPage(1);
                      }}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <span>종목을 누르면 매매 사유를 확인할 수 있습니다.</span>
              </div>
              {orders.length ? (
                <>
                  <FillList
                    broker={broker}
                    orders={orders.slice(
                      (currentPage - 1) * 20,
                      currentPage * 20,
                    )}
                    currency={currency}
                    onSelect={setDetail}
                  />
                  <div className="account-pagination">
                    <button
                      type="button"
                      disabled={currentPage <= 1}
                      onClick={() => setPage(currentPage - 1)}
                    >
                      이전
                    </button>
                    <span>
                      {currentPage} / {pages}
                    </span>
                    <button
                      type="button"
                      disabled={currentPage >= pages}
                      onClick={() => setPage(currentPage + 1)}
                    >
                      다음
                    </button>
                  </div>
                </>
              ) : (
                <div className="account-empty">
                  <Bot />
                  <h3>
                    {search || side !== 'all'
                      ? '조건에 맞는 거래가 없습니다'
                      : broker
                        ? '조회된 체결 기록이 없습니다'
                        : '아직 체결된 거래가 없습니다'}
                  </h3>
                </div>
              )}
            </>
          )}
          {tab === 'pnl' && (
            <>
              <div className="account-gains">
                <div>
                  <span>매도로 벌었던 수익</span>
                  <b className="account-profit">
                    {signed(book.realizedProfit, currency)}
                  </b>
                </div>
                <div>
                  <span>매도로 발생한 손실</span>
                  <b className="account-loss">
                    {signed(book.realizedLoss, currency)}
                  </b>
                </div>
                <p>
                  {broker ? '비용 전 손익' : '수수료 포함'} · 종목을 눌러 손익이
                  발생한 매매를 확인하세요.
                </p>
              </div>
              {symbols.length ? (
                <div className="account-table-scroll">
                  <table className="account-table account-symbols">
                    <caption className="sr-only">
                      종목별 누적 확정손익과 보유 평가손익
                    </caption>
                    <thead>
                      <tr>
                        <th>종목</th>
                        <th>현재 보유</th>
                        <th>매도 확정손익</th>
                        <th>보유 평가손익</th>
                        <th>총손익</th>
                        <th>최근 거래</th>
                      </tr>
                    </thead>
                    <tbody>
                      {symbols.map((item) => (
                        <tr key={item.symbol}>
                          <td>
                            <StockName
                              name={item.name}
                              symbol={item.symbol}
                              compactDetail={
                                item.heldQuantity > 0
                                  ? `${quantity(item.heldQuantity)}주`
                                  : '전량 매도'
                              }
                              onSelect={() => setDetail(item.symbol)}
                            />
                          </td>
                          <td>
                            {item.heldQuantity > 0
                              ? `${quantity(item.heldQuantity)}주`
                              : '전량 매도'}
                          </td>
                          <td className={tone(item.realizedPnl)}>
                            {signed(item.realizedPnl, currency)}
                          </td>
                          <td className={tone(item.unrealizedPnl)}>
                            {signed(item.unrealizedPnl, currency)}
                          </td>
                          <td className={tone(item.totalPnl)}>
                            <strong>{signed(item.totalPnl, currency)}</strong>
                            {item.coverage === 'incomplete' && (
                              <small>일부 기록 확인 필요</small>
                            )}
                          </td>
                          <td className="account-date">
                            {dateTime(item.lastTradeAt)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <div className="account-empty">
                  <Bot />
                  <h3>아직 매매한 종목이 없습니다</h3>
                </div>
              )}
            </>
          )}
          {!book.historyComplete && tab !== 'assets' && (
            <p className="account-warning">
              {broker
                ? '이전 매매 기록 또는 원가를 확인하지 못해 일부 손익을 계산할 수 없습니다.'
                : '이전 거래 기록이 일부 부족해 종목별 손익을 완전히 확인할 수 없습니다. 위 계좌 총손익은 실제 모의 원장 기준입니다.'}
            </p>
          )}
          <footer className="account-footer">
            <span>
              {broker
                ? book.cashReview
                  ? '잠정 손익은 주문가능금액 기준 · 종목 손익은 비용 전 · 비용·예약금 확인 중'
                  : `총손익은 비용 반영 · 종목 손익은 비용 전 · 계좌 비용 ${money(book.fees, currency)}`
                : '수수료 포함 · 보유 평가는 마지막 수신 시세 기준'}
            </span>
            <time>
              {broker ? '계좌 조회' : '시세 확인'}{' '}
              {priceTime(broker ? book.observedAt : data.marketData?.checkedAt)}
            </time>
          </footer>
          {detail && (
            <StockDetail
              key={`${account.id}-${currency}-${detail}`}
              account={account}
              symbol={detail}
              currency={currency}
              onClose={() => setDetail(null)}
            />
          )}
        </>
      )}
    </main>
  );
}
