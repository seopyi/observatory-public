import { PortfolioDashboard } from '@/components/trading/portfolio-dashboard';

export const metadata = {
  title: '내 모의계좌 · 개인 세계 관측소',
  description:
    '보유 종목, 평가손익, 주문 진행 상태와 확인할 추천을 한눈에 보는 모의계좌 관제 화면',
};

export default function PortfolioPage() {
  return <PortfolioDashboard />;
}
