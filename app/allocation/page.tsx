import { AllocationDashboard } from '@/components/trading/allocation-dashboard';

export const metadata = {
  title: '맡겨두는 배분 계좌 · 개인 세계 관측소',
  description:
    '사전등록 검증으로 고른 자산배분 방식을 앞으로의 시세로 추적하고, 매달 토스에서 넣을 주문을 보여주는 화면',
};

export default function AllocationPage() {
  return <AllocationDashboard />;
}
