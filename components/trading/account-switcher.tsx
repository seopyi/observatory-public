'use client';

import type { TradingHorizon } from '@/lib/trading';

type SwitchableAccount = {
  id: string;
  name: string;
  featured?: boolean;
  purpose?: string | null;
  horizon?: TradingHorizon;
  orderCount: number;
  positions: number;
  accounts: Array<{
    currency: 'KRW' | 'USD';
    initialCash: number;
    equity: number;
  }>;
};

/** Return across a book's currencies, each measured against its own capital. */
const bookReturn = (account: SwitchableAccount) => {
  const initial = account.accounts.reduce(
    (sum, book) => sum + book.initialCash,
    0,
  );
  if (!initial) return 0;
  // Currencies are not added as money; this is only for the badge's direction,
  // and each book is weighted by its own starting capital.
  return (
    account.accounts.reduce(
      (sum, book) =>
        sum +
        (book.initialCash
          ? (book.equity / book.initialCash - 1) * book.initialCash
          : 0),
      0,
    ) / initial
  );
};

const role = (id: string) =>
  id === 'toss-rehearsal'
    ? '실제로 할 방식 그대로 연습'
    : id === 'b2-signals'
      ? '로직 확인 · 신호 전부 매매'
      : id === 'main'
        ? '실제로 운용할 전략'
        : id === 'swing-position'
          ? '수일 이상 보유 관찰'
          : id === 'observation-baseline'
            ? '체결 자료 수집'
            : '신호 비교';

/**
 * Two accounts answer the questions that matter now: does the frozen B2 logic
 * hold up on new prices (every signal), and how would the real Toss-sized book
 * have done. The earlier research accounts keep their ledgers but sit folded
 * under an archive so the screen commits to one book at a time.
 */
export function AccountSwitcher({
  accounts,
  active,
  onSelect,
}: {
  accounts: SwitchableAccount[];
  active: string;
  onSelect: (id: string) => void;
}) {
  if (accounts.length < 2) return null;
  const featured = accounts.filter((account) => account.featured);
  const archived = accounts.filter((account) => !account.featured);
  const archivedActive = archived.some((account) => account.id === active);
  const pill = (account: SwitchableAccount) => {
    const rate = bookReturn(account) * 100;
    return (
      <button
        key={account.id}
        type="button"
        className={`trading-account-pill${active === account.id ? ' active' : ''}`}
        aria-pressed={active === account.id}
        onClick={() => onSelect(account.id)}
      >
        <strong>{account.name}</strong>
        <span className="trading-muted">{role(account.id)}</span>
        <span className="trading-account-stat">
          <b className={rate > 0 ? 'up' : rate < 0 ? 'down' : undefined}>
            {rate > 0 ? '+' : ''}
            {rate.toFixed(2)}%
          </b>
          {account.positions ? ` · 보유 ${account.positions}` : ' · 전액 현금'}
          {` · 체결 ${account.orderCount}`}
        </span>
        {account.purpose && (
          <span className="trading-account-purpose">{account.purpose}</span>
        )}
      </button>
    );
  };
  return (
    <section className="trading-panel trading-account-switcher">
      <div className="trading-account-heading">
        <div>
          <h2>어느 계좌를 볼까요</h2>
          <p>
            아래 모든 화면이 선택한 계좌를 따릅니다. 계좌마다 자금과 원장이
            완전히 분리돼 있고, 모두 가상 자금입니다.
          </p>
        </div>
        <button
          type="button"
          className={`trading-account-all${active === 'all' ? ' active' : ''}`}
          aria-pressed={active === 'all'}
          onClick={() => onSelect('all')}
        >
          전체 합쳐 보기
        </button>
      </div>
      <div className="trading-account-pills">
        {(featured.length ? featured : accounts).map(pill)}
      </div>
      {featured.length > 0 && archived.length > 0 && (
        <details className="trading-account-idle" open={archivedActive}>
          <summary className="trading-muted">
            보관된 계좌 {archived.length}개 · 검증에서 탈락한 이전 전략, 기록은
            그대로 보존
          </summary>
          {archived.map((account) => (
            <button
              key={account.id}
              type="button"
              className={`trading-account-mini${active === account.id ? ' active' : ''}`}
              onClick={() => onSelect(account.id)}
            >
              {account.name}
            </button>
          ))}
        </details>
      )}
    </section>
  );
}
