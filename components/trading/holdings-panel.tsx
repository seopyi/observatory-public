'use client';

import { useState } from 'react';
import { Wallet } from 'lucide-react';
import type { TradingPosition, TradingHorizon } from '@/lib/trading';

type HeldPosition = TradingPosition & {
  accountId: string;
  accountName: string;
  horizon?: TradingHorizon;
};

type AccountBook = {
  currency: 'KRW' | 'USD';
  initialCash: number;
  cash: number;
  equity: number;
  pnl: number;
  realizedPnl: number;
};

type PaperAccount = {
  id: string;
  name: string;
  horizon?: TradingHorizon;
  orderCount: number;
  accounts: AccountBook[];
};

const money = (value: number, currency: 'KRW' | 'USD') =>
  new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency,
    maximumFractionDigits: currency === 'KRW' ? 0 : 2,
  }).format(value);
const signed = (value: number, currency: 'KRW' | 'USD') =>
  `${value > 0 ? '+' : ''}${money(value, currency)}`;
const signedPct = (value: number) =>
  Number.isFinite(value) ? `${value > 0 ? '+' : ''}${value.toFixed(2)}%` : '—';
const tone = (value: number) =>
  value > 0 ? 'up' : value < 0 ? 'down' : 'flat';
const clock = (at?: string | null) =>
  at
    ? new Date(at).toLocaleTimeString('ko-KR', {
        hour: '2-digit',
        minute: '2-digit',
      })
    : '—';

/**
 * Cost basis is not sent separately, but profit is value minus cost, so the
 * cost the return is measured against is recoverable exactly. Deriving it here
 * keeps the percentage consistent with the ledger's own profit figure, fees
 * included, instead of re-deriving it from the entry price and losing them.
 */
const returnPct = (position: TradingPosition) => {
  const value = position.lastPrice * position.quantity;
  const cost = value - position.pnl;
  return cost > 0 ? (position.pnl / cost) * 100 : Number.NaN;
};

/** Where the price sits between the stop and the target, as a percentage. */
const gaugeAt = (position: TradingPosition) => {
  const stop = position.risk?.stopPrice;
  const target = position.risk?.targetPrice;
  if (!stop || !target || target <= stop) return null;
  const span = (position.lastPrice - stop) / (target - stop);
  return Math.min(100, Math.max(0, span * 100));
};

/**
 * Each paper account is its own book with its own starting cash, so the totals
 * are never merged: adding six accounts that mostly never traded would bury the
 * one result that exists under five untouched balances. Idle books collapse
 * into a single line instead of taking a card each.
 */
function AccountCard({
  account,
  positions,
}: {
  account: PaperAccount;
  positions: HeldPosition[];
}) {
  const held = positions.filter(
    (position) => position.accountId === account.id,
  );
  return (
    <article className="trading-holding-summary">
      <header>
        <span>{account.name}</span>
        <span className="trading-muted">
          {held.length ? `보유 ${held.length}종목` : '전액 현금'} · 체결{' '}
          {account.orderCount}건
        </span>
      </header>
      {account.accounts.map((book) => {
        const total = book.equity - book.initialCash;
        const rate =
          book.initialCash > 0 ? (total / book.initialCash) * 100 : 0;
        const unrealized = held
          .filter((position) => position.currency === book.currency)
          .reduce((sum, position) => sum + position.pnl, 0);
        return (
          <div className="trading-holding-book" key={book.currency}>
            <span className="trading-muted">{book.currency}</span>
            <strong>{money(book.equity, book.currency)}</strong>
            <p className={`trading-holding-delta ${tone(total)}`}>
              {signed(total, book.currency)} <span>{signedPct(rate)}</span>
            </p>
            <span className="trading-muted">
              현금 {money(book.cash, book.currency)}
              {unrealized !== 0
                ? ` · 평가손익 ${signed(unrealized, book.currency)}`
                : ''}
            </span>
          </div>
        );
      })}
    </article>
  );
}

function IdleAccounts({ accounts }: { accounts: PaperAccount[] }) {
  if (!accounts.length) return null;
  return (
    <p className="trading-holding-idle">
      아직 한 번도 매매하지 않은 계좌 {accounts.length}개 —{' '}
      {accounts.map((account) => account.name).join(', ')} · 모두 시작 자금
      그대로입니다.
    </p>
  );
}

function Row({ position }: { position: HeldPosition }) {
  const value = position.lastPrice * position.quantity;
  const rate = returnPct(position);
  const gauge = gaugeAt(position);
  const currency = position.currency;
  return (
    <li className="trading-holding-row">
      <div className="trading-holding-name">
        <strong>{position.name}</strong>
        <span className="trading-muted">
          {position.symbol}
          <b className="trading-holding-tag">{position.accountName}</b>
          {position.markStale && (
            <b className="trading-holding-tag stale">장 마감</b>
          )}
          {position.corporateActionBlocked && (
            <b className="trading-holding-tag halt">분할 확인</b>
          )}
        </span>
      </div>
      <div className="trading-holding-cell">
        <span className="trading-muted">보유</span>
        <b>{position.quantity.toLocaleString('ko-KR')}주</b>
        <span className="trading-muted">
          평단 {money(position.entryPrice, currency)}
        </span>
      </div>
      <div className="trading-holding-cell">
        <span className="trading-muted">현재가</span>
        <b>{money(position.lastPrice, currency)}</b>
        <span className="trading-muted">{clock(position.markedAt)} 기준</span>
      </div>
      <div className="trading-holding-cell">
        <span className="trading-muted">평가액</span>
        <b>{money(value, currency)}</b>
      </div>
      <div className={`trading-holding-pnl ${tone(position.pnl)}`}>
        <b>{signed(position.pnl, currency)}</b>
        <span>{signedPct(rate)}</span>
      </div>
      {gauge !== null && position.risk && (
        <div className="trading-holding-gauge">
          <div className="trading-holding-track">
            <span style={{ left: `${gauge}%` }} />
          </div>
          <div className="trading-holding-ends">
            <span>손절 {money(position.risk.stopPrice, currency)}</span>
            <span>
              {position.risk.trailActive ? '추적 손절 작동 중' : '초기 손절'}
            </span>
            <span>목표 {money(position.risk.targetPrice, currency)}</span>
          </div>
        </div>
      )}
    </li>
  );
}

type SortKey = 'pnl' | 'value' | 'rate';
const sorters: Record<SortKey, (a: HeldPosition, b: HeldPosition) => number> = {
  pnl: (a, b) => b.pnl - a.pnl,
  value: (a, b) => b.lastPrice * b.quantity - a.lastPrice * a.quantity,
  rate: (a, b) => returnPct(b) - returnPct(a),
};
const sortLabels: Record<SortKey, string> = {
  pnl: '평가 손익순',
  value: '평가액순',
  rate: '수익률순',
};

export function HoldingsPanel({
  positions,
  accounts,
  updatedAt,
}: {
  positions: HeldPosition[];
  accounts: PaperAccount[];
  updatedAt?: string | null;
}) {
  const [sortKey, setSortKey] = useState<SortKey>('pnl');
  const active = accounts.filter(
    (account) =>
      account.orderCount > 0 ||
      positions.some((position) => position.accountId === account.id),
  );
  const idle = accounts.filter((account) => !active.includes(account));
  const sorted = [...positions].sort(sorters[sortKey]);
  return (
    <section className="trading-panel trading-holdings">
      <div className="trading-panel-heading">
        <div>
          <h2>내 보유 종목</h2>
          <p>
            {positions.length
              ? `${positions.length}종목 · 장중에는 60초마다 평가가 갱신됩니다`
              : '보유 중인 종목이 없습니다'}
          </p>
        </div>
        <Wallet size={20} />
      </div>

      <div className="trading-holding-summaries">
        {active.map((account) => (
          <AccountCard
            key={account.id}
            account={account}
            positions={positions}
          />
        ))}
      </div>
      <IdleAccounts accounts={idle} />

      {!positions.length ? (
        <div className="trading-empty compact">
          현재 보유 중인 종목이 없습니다. 전액 현금이라 시세가 움직여도 평가액은
          변하지 않습니다.
        </div>
      ) : (
        <>
          <div className="trading-holding-sort">
            {(Object.keys(sortLabels) as SortKey[]).map((key) => (
              <button
                key={key}
                type="button"
                className={sortKey === key ? 'active' : undefined}
                onClick={() => setSortKey(key)}
              >
                {sortLabels[key]}
              </button>
            ))}
            <span className="trading-muted">
              마지막 갱신 {clock(updatedAt)}
            </span>
          </div>
          <ul className="trading-holding-list">
            {sorted.map((position) => (
              <Row
                key={`${position.accountId}-${position.id}`}
                position={position}
              />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
