import { TradingDashboard } from '@/components/trading/trading-dashboard';

export const metadata = {
  title: '자동매매 실험실 · 개인 세계 관측소',
  description:
    '한국·미국 실제 종목의 가격과 거래량으로 판단하고 가상 자금으로 자동 모의매매하는 실험실',
};

export default function TradingPage() {
  return <TradingDashboard />;
}
