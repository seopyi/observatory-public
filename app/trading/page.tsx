import { TradingAccountDashboard } from '@/components/trading/trading-account-dashboard';

export const metadata = {
  title: '내 자동매매 계좌 · 개인 세계 관측소',
  description:
    '보유 주식, 자동 매수·매도 내역과 종목별 손익을 확인하는 모의투자 계좌',
};

export default async function TradingPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  return (
    <TradingAccountDashboard
      initialTab={
        params.tab === 'orders' || params.tab === 'pnl' ? params.tab : 'assets'
      }
      initialAccount={
        typeof params.account === 'string' ? params.account : 'kis-paper'
      }
      initialCurrency={params.currency === 'USD' ? 'USD' : 'KRW'}
    />
  );
}
