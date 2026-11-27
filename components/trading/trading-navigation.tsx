'use client';

/* oxlint-disable next/no-html-link-for-pages */
import './trading-navigation.css';

export type TradingTab = 'assets' | 'orders' | 'pnl';
const tabs: Array<{ id: TradingTab; label: string }> = [
  { id: 'assets', label: '보유자산' },
  { id: 'orders', label: '거래내역' },
  { id: 'pnl', label: '종목별 손익' },
];

export function TradingNavigation({
  active,
  onSelect,
}: {
  active: TradingTab | 'research';
  onSelect?: (tab: TradingTab) => void;
}) {
  return (
    <nav className="account-navigation" aria-label="자동매매 화면">
      {tabs.map((tab) =>
        onSelect ? (
          <button
            key={tab.id}
            type="button"
            className={active === tab.id ? 'active' : ''}
            aria-current={active === tab.id ? 'page' : undefined}
            onClick={() => onSelect(tab.id)}
          >
            {tab.label}
          </button>
        ) : (
          <a
            key={tab.id}
            href={`/trading${tab.id === 'assets' ? '' : `?tab=${tab.id}`}`}
          >
            {tab.label}
          </a>
        ),
      )}
      <a
        href="/trading/research"
        className={
          active === 'research'
            ? 'active account-navigation-research'
            : 'account-navigation-research'
        }
        aria-current={active === 'research' ? 'page' : undefined}
      >
        전략·설정
      </a>
    </nav>
  );
}
