'use client';

import { GitBranch } from 'lucide-react';
import type {
  RiskBudgetStatus,
  SizingPlan,
  TradingConfig,
  TradingSnapshot,
} from '@/lib/trading';

const money = (value: number, currency: 'KRW' | 'USD') =>
  new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency,
    maximumFractionDigits: currency === 'KRW' ? 0 : 2,
  }).format(value);
const shares = (value: number | null | undefined) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : `${Math.floor(value).toLocaleString('ko-KR')}주`;
const pct = (value: number | null | undefined, digits = 2) =>
  value === null || value === undefined || !Number.isFinite(value)
    ? '—'
    : `${value.toFixed(digits)}%`;

/** The newest order that carries a full sizing record, main account first. */
export function latestSizing(data?: TradingSnapshot | null) {
  if (!data) return null;
  const fromOrders = data.orders.find(
    (order) => order.side === 'buy' && order.evidence?.fillSizing,
  )?.evidence?.fillSizing;
  if (fromOrders) return fromOrders;
  return (
    data.events.find((event) => event.evidence?.fillSizing)?.evidence
      ?.fillSizing ?? null
  );
}

type Step = {
  id: SizingPlan['boundBy'] | 'signal' | 'stop' | 'distance';
  title: string;
  rule: string;
  value: string;
};

function buildSteps(config: TradingConfig, sizing: SizingPlan | null): Step[] {
  const currency = sizing?.currency ?? 'KRW';
  const amount = (value: number | null | undefined) =>
    value === null || value === undefined || !Number.isFinite(value)
      ? '—'
      : money(value, currency);
  return [
    {
      id: 'signal',
      title: '신호 발생',
      rule: `전략 조건 통과 · 확정 거래량 ≥ 평균의 ${config.minVolumeRatio ?? '—'}배`,
      value: sizing ? '통과' : '대기',
    },
    {
      id: 'stop',
      title: '손절가 결정',
      rule: `진입가 − ${config.atrStopMultiple ?? '—'} ATR`,
      value: amount(sizing?.stopPrice),
    },
    {
      id: 'distance',
      title: '손절 거리 계산',
      rule: '(진입가 − 손절가) ÷ 진입가',
      value: pct(sizing?.stopDistancePct),
    },
    {
      id: 'risk',
      title: '위험 기반 수량',
      rule: `1회 예산 ${config.riskPerTradePct ?? '—'}% (${amount(sizing?.riskBudget)}) ÷ 1주 위험 ${amount(sizing?.riskPerShare)}`,
      value: shares(sizing?.riskQuantity),
    },
    {
      id: 'cap',
      title: '종목당 상한 적용',
      rule: `자산의 ${config.allocationPct}% = ${amount(sizing?.capBudget)} · 목표가 아닌 상한`,
      value: shares(sizing?.capQuantity),
    },
    {
      id: 'sector',
      title: '업종·통화 위험 확인',
      rule: `같은 업종 ${config.maxSectorPct ?? '—'}% · 통화 위험 예산 잔여 ${amount(sizing?.availableRisk)}`,
      value: shares(sizing?.sectorQuantity),
    },
    {
      id: 'cluster',
      title: '상관 클러스터 확인',
      rule: clusterRule(config, sizing, amount),
      value: shares(sizing?.clusterQuantity),
    },
    {
      id: 'cash',
      title: '현금·호가 잔량 확인',
      rule: `현금 ${amount(sizing?.cash)} · 호가 잔량 ${shares(sizing?.liquidityQuantity)}`,
      value: shares(sizing?.cashQuantity),
    },
  ];
}

/** Name the holdings that actually move with this candidate, not their sector. */
function clusterRule(
  config: TradingConfig,
  sizing: SizingPlan | null,
  amount: (value: number | null | undefined) => string,
) {
  const limit = `상관계수 ${config.correlationThreshold ?? '—'} 이상 묶음 ${config.maxCorrelatedPct ?? '—'}%`;
  const members = sizing?.clusterMembers ?? [];
  if (!members.length) return `${limit} · 함께 움직이는 보유 종목 없음`;
  const named = members
    .slice(0, 3)
    .map(
      (member) =>
        `${member.symbol} ${member.correlation === null ? '(이력 부족)' : member.correlation.toFixed(2)}`,
    )
    .join(', ');
  return `${limit} · ${named}${members.length > 3 ? ` 외 ${members.length - 3}종목` : ''} 합계 ${amount(sizing?.clusterExposure)}`;
}

export function RiskEnginePanel({
  config,
  sizing,
  riskBudgets,
}: {
  config: TradingConfig;
  sizing: SizingPlan | null;
  riskBudgets?: RiskBudgetStatus[];
}) {
  const steps = buildSteps(config, sizing);
  const conflicts = (riskBudgets ?? []).filter((item) => item.slotsConflict);
  return (
    <section className="trading-panel trading-risk-engine">
      <div className="trading-panel-heading">
        <div>
          <h2>주문 파이프라인</h2>
          <p>
            매수 버튼 하나가 아니라 아래 순서로 수량이 결정됩니다. 각 단계는
            바로 앞 단계의 결과를 좁히기만 합니다.
          </p>
        </div>
        <GitBranch size={20} />
      </div>

      <ol className="trading-pipeline">
        {steps.map((step, index) => (
          <li
            key={step.id}
            className={sizing?.boundBy === step.id ? 'bound' : undefined}
          >
            <span className="trading-pipeline-index">{index + 1}</span>
            <div>
              <strong>{step.title}</strong>
              <span className="trading-muted">{step.rule}</span>
            </div>
            <b>{step.value}</b>
          </li>
        ))}
      </ol>

      <p className="trading-pipeline-result">
        {sizing ? (
          <>
            최종 주문 <strong>{shares(sizing.quantity)}</strong> · 실제 투입
            비중 <strong>{pct(sizing.weightPct)}</strong> ·{' '}
            <em>{sizing.boundLabel}</em>
          </>
        ) : (
          '아직 체결된 매수가 없습니다. 첫 주문이 나가면 각 단계의 실제 숫자가 여기 채워집니다.'
        )}
      </p>

      {sizing?.cost && (
        <div className="trading-rule-definition">
          <h3>이 종목에 적용된 거래 비용</h3>
          <dl>
            <div>
              <dt>불리한 체결 가정</dt>
              <dd>
                기준 {sizing.cost.baselineSlippageBps}bp ×{' '}
                {sizing.cost.multiple.toFixed(2)}배 ={' '}
                <strong>{sizing.cost.slippageBps.toFixed(1)}bp</strong> (편도)
              </dd>
            </div>
            <div>
              <dt>배수를 정한 요인</dt>
              <dd>
                {sizing.cost.basis === 'volatility' ? '변동성' : '유동성'} ·
                거래대금 배수 {sizing.cost.liquidityFactor.toFixed(2)} / 변동성
                배수 {sizing.cost.volatilityFactor.toFixed(2)} 중 불리한 쪽
              </dd>
            </div>
            <div>
              <dt>근거 수치</dt>
              <dd>
                20일 평균 거래대금{' '}
                {sizing.cost.averageTradingValue20 === null
                  ? '자료 없음'
                  : money(
                      sizing.cost.averageTradingValue20,
                      sizing.currency,
                    )}{' '}
                · ATR {pct(sizing.cost.atrPct, 1)}
              </dd>
            </div>
            <div>
              <dt>왕복 총비용</dt>
              <dd>
                약{' '}
                {((sizing.cost.slippageBps + sizing.cost.feeBps) * 2).toFixed(
                  0,
                )}
                bp · 수수료는 종목과 무관하게 {sizing.cost.feeBps}bp 고정
              </dd>
            </div>
          </dl>
        </div>
      )}

      <div className="trading-rule-definition">
        <h3>ATR 기준 정의</h3>
        <dl>
          <div>
            <dt>ATR 기간 · 기준 봉</dt>
            <dd>14 · 확정 일봉(수정주가, Wilder 평활)</dd>
          </div>
          <div>
            <dt>손절 기준</dt>
            <dd>진입가 − {config.atrStopMultiple ?? '—'} ATR</dd>
          </div>
          <div>
            <dt>목표 수익</dt>
            <dd>
              진입가 + {config.rewardRiskMultiple ?? '—'} R
              {config.partialExitPct
                ? ` · ${config.partialExitPct}% 부분 익절 후 잔량은 추적 손절`
                : ' · 전량 청산'}
            </dd>
          </div>
          <div>
            <dt>추적 손절 활성화</dt>
            <dd>
              최고 종가가 진입가 + {config.trailActivateR ?? '—'} R에 도달한
              뒤부터
            </dd>
          </div>
          <div>
            <dt>추적 손절 기준</dt>
            <dd>
              최고 <strong>종가</strong> − {config.atrTrailMultiple ?? '—'} ATR
              (장중 고가가 아니므로 백테스트와 같은 값)
            </dd>
          </div>
        </dl>
      </div>

      {!!riskBudgets?.length && (
        <div className="trading-risk-budgets">
          <h3>통화별 위험 예산</h3>
          {riskBudgets.map((budget) => (
            <p key={budget.currency}>
              <strong>{budget.currency}</strong>
              <span>
                보유 {budget.openPositions}종목 · 계획 손실 합계{' '}
                {money(budget.committedRisk, budget.currency)} /{' '}
                {money(budget.currencyBudget, budget.currency)} · 잔여{' '}
                {money(budget.availableRisk, budget.currency)}
              </span>
            </p>
          ))}
        </div>
      )}

      {conflicts.map((budget) => (
        <p className="trading-warning" key={`conflict-${budget.currency}`}>
          {budget.currency}: 최대 보유 {budget.maxPositions}종목으로 설정했지만
          통화 위험 예산 {config.maxPortfolioRiskPct}% ÷ 1회 예산{' '}
          {config.riskPerTradePct}% = 위험을 다 쓰는 종목 기준{' '}
          {budget.fullRiskSlots}종목에서 예산이 소진됩니다. 손절이 좁은 종목은
          예산을 덜 쓰므로 더 담길 수 있지만, 두 설정은 지금 서로 다른 개수를
          말하고 있습니다.
        </p>
      ))}
    </section>
  );
}
