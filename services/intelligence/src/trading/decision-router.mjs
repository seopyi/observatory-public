import {
  DECISION_POLICY_VERSION,
  FORWARD_VALIDATION_POLICY,
} from './validation-policy.mjs';

export { DECISION_POLICY_VERSION };

export const DECISION_ROUTES = Object.freeze({
  AUTO_PAPER: 'AUTO_PAPER',
  REVIEW: 'REVIEW',
  WATCH: 'WATCH',
  BLOCK: 'BLOCK',
});

const cap = (value, max) => Math.max(0, Math.min(max, value));
const finite = (value) => Number.isFinite(value);

function component(key, label, score, max, reasons) {
  return {
    key,
    label,
    score: cap(Math.round(score * 10) / 10, max),
    max,
    reasons: reasons.filter(Boolean),
  };
}

function strategyQualification(evidence, configurationKey) {
  if (!evidence)
    return {
      qualified: false,
      reasons: ['미사용 구간 전략 성과 자료가 연결되지 않았습니다.'],
    };
  const checks = [
    [
      '고정된 forward 검증 정책 자료',
      evidence.policyVersion === FORWARD_VALIDATION_POLICY &&
        evidence.locked === true,
    ],
    [
      '현재 결정 정책과 같은 forward 표본',
      evidence.decisionPolicyVersion === DECISION_POLICY_VERSION,
    ],
    [
      '현재 전략 설정과 같은 forward 표본',
      Boolean(configurationKey) &&
        evidence.configurationKey === configurationKey,
    ],
    ['완결 포지션 200개 이상', evidence.closedTrades >= 200],
    ['비용 후 평균 손익 +0.10 R 이상', evidence.averageR >= 0.1],
    [
      '평균 손익 95% 하한이 0 R 초과 · 같은 날 진입은 한 묶음',
      evidence.averageRLow95 > 0,
    ],
    [
      '수익 팩터 1.20 이상',
      evidence.profitFactorUnbounded === true || evidence.profitFactor >= 1.2,
    ],
    ['비용 2배에서도 누적 R 양수', evidence.doubleCostCumulativeR > 0],
    ['두 개 이상의 독립 구간에서 양수', evidence.positiveWindows >= 2],
  ];
  return {
    qualified:
      evidence.eligible === true && checks.every(([, passed]) => passed),
    reasons: checks.filter(([, passed]) => !passed).map(([label]) => label),
  };
}

/**
 * Explainable shadow routing. It does not place or cancel an order. The caller
 * may expose and measure the result while the existing paper ledger continues
 * unchanged. AUTO_PAPER requires separately supplied, preregistered evidence;
 * a high setup score alone is never an automation permission.
 */
export function routeTradeDecision({
  instrument,
  assessment,
  risk = null,
  strategyEvidence = null,
  configurationKey = null,
  eventRisk = null,
  operational = {},
  now = Date.now(),
}) {
  const hardBlocks = [];
  if (instrument?.state !== 'ready' || instrument?.tradable !== true)
    hardBlocks.push('거래 가능한 최신 시세가 아닙니다.');
  if (!(instrument?.price > 0)) hardBlocks.push('유효한 가격이 없습니다.');
  if (!finite(Date.parse(instrument?.at ?? '')))
    hardBlocks.push('시장 시각을 확인할 수 없습니다.');
  else if (Date.parse(instrument.at) > now)
    hardBlocks.push('미래 시각의 시세는 사용할 수 없습니다.');
  if (instrument?.entryUniverseAllowed === false)
    hardBlocks.push('현재 진입 후보군에서 제외된 종목입니다.');
  if (operational.accountBlocked)
    hardBlocks.push('계좌 손실 한도 또는 운영 차단이 활성화됐습니다.');
  if (operational.unpricedBook)
    hardBlocks.push('보유 종목의 최신 평가가격을 확인할 수 없습니다.');
  if (eventRisk?.status === 'blocked')
    hardBlocks.push(
      ...(eventRisk.reasons?.length
        ? eventRisk.reasons
        : ['중대 뉴스·공시 위험이 확인됐습니다.']),
    );

  const checks = assessment?.checks ?? [];
  const passedChecks = checks.filter((item) => item.passed).length;
  const checkRatio = checks.length ? passedChecks / checks.length : 0;
  const timestampsKnown = [instrument?.at, instrument?.receivedAt].every(
    (value) => finite(Date.parse(value ?? '')),
  );
  const data = component(
    'data',
    '데이터 완전성',
    (instrument?.state === 'ready' ? 7 : 0) +
      (instrument?.tradable ? 4 : 0) +
      (timestampsKnown ? 4 : 0) +
      (instrument?.indicators && instrument?.features ? 5 : 0),
    20,
    [
      !timestampsKnown && '시장·수신 시각 일부가 없습니다.',
      (!instrument?.indicators || !instrument?.features) &&
        '기술 지표 또는 장기 특징값이 없습니다.',
    ],
  );
  const setup = component(
    'setup',
    '전략 조건',
    checkRatio * 14 + (assessment?.eligible ? 6 : 0),
    20,
    assessment?.eligible
      ? [`${passedChecks}/${checks.length}개 조건 통과`]
      : [`${checks.length - passedChecks}개 조건 미충족`],
  );
  const averageValue = instrument?.features?.averageTradingValue20;
  const liquidityMinimum = instrument?.currency === 'KRW' ? 1e9 : 1e7;
  const liquidity = component(
    'liquidity',
    '유동성과 체결',
    (averageValue >= liquidityMinimum ? 8 : 0) +
      (instrument?.availableQuantity > 0 ? 4 : 0) +
      (risk?.cost?.multiple <= 1.5 ? 3 : 0),
    15,
    [
      !(averageValue >= liquidityMinimum) &&
        '평균 거래대금 기준을 확인하지 못했습니다.',
      !(instrument?.availableQuantity > 0) &&
        '관측 거래량으로 체결 가능 수량을 확인하지 못했습니다.',
      risk?.cost?.multiple > 1.5 && '예상 불리한 체결가격이 기준보다 큽니다.',
    ],
  );
  const riskComponent = component(
    'risk',
    '손실 한도와 주문 계획',
    (risk?.stopPrice > 0 ? 7 : 0) +
      (risk?.targetPrice > risk?.stopPrice ? 4 : 0) +
      (risk?.maxQuantity > 0 ? 5 : 0) +
      (!operational.accountBlocked && !operational.unpricedBook ? 4 : 0),
    20,
    [
      !risk && '현재 계좌 기준 주문 위험 계획이 없습니다.',
      risk &&
        !(risk.maxQuantity > 0) &&
        '위험 예산으로 주문 가능한 수량이 없습니다.',
    ],
  );
  const eventStatus = eventRisk?.status ?? 'unknown';
  const event = component(
    'event',
    '뉴스·공시 위험',
    eventStatus === 'clear' ? 10 : eventStatus === 'caution' ? 3 : 5,
    10,
    eventRisk?.reasons?.length
      ? eventRisk.reasons
      : ['뉴스·공시가 아직 거래 차단 규칙과 연결되지 않았습니다.'],
  );
  const qualification = strategyQualification(
    strategyEvidence,
    configurationKey,
  );
  const validation = component(
    'validation',
    '전략 검증',
    qualification.qualified ? 15 : 0,
    15,
    qualification.qualified
      ? ['사전등록된 자동 모의매매 승격 기준을 통과했습니다.']
      : qualification.reasons,
  );
  const components = [data, setup, liquidity, riskComponent, event, validation];
  const score = components.reduce((sum, item) => sum + item.score, 0);
  const reviewReasons = components.flatMap((item) => item.reasons);
  let route;
  if (hardBlocks.length) route = DECISION_ROUTES.BLOCK;
  else if (!assessment?.eligible) route = DECISION_ROUTES.WATCH;
  else if (
    qualification.qualified &&
    score >= 80 &&
    risk?.maxQuantity > 0 &&
    eventStatus === 'clear'
  )
    route = DECISION_ROUTES.AUTO_PAPER;
  else route = DECISION_ROUTES.REVIEW;

  return {
    route,
    score,
    scoreMeaning: '자동매매 적합도이며 예상 승률이 아닙니다.',
    policyVersion: DECISION_POLICY_VERSION,
    configurationKey,
    evaluatedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + 5 * 60_000).toISOString(),
    strategyId: assessment?.strategyId ?? null,
    hardBlocks,
    reviewReasons: [...new Set(reviewReasons)],
    components,
    plan: risk
      ? {
          entryPrice: risk.entryPrice,
          triggerPrice: risk.structureLevel,
          stopPrice: risk.stopPrice,
          invalidationPrice: risk.stopPrice,
          targetPrice: risk.targetPrice,
          initialRisk: risk.initialRisk,
          maxQuantity: risk.maxQuantity,
          riskBudget: risk.riskBudget,
          stopDistancePct: risk.stopDistancePct,
          cost: risk.cost,
        }
      : null,
    shadow: true,
    automationEligible: route === DECISION_ROUTES.AUTO_PAPER,
  };
}
