export const FINANCIAL_POLICY = 'kr-financial-quality-v1';
const at = (s) => Date.parse(s ?? '');
const growth = (v) =>
  v?.previous > 0 ? (v.current / v.previous - 1) * 100 : null;

export function assessFinancials(report, now = Date.now()) {
  const reasons = [];
  const known = at(report?.knownAt),
    checked = at(report?.checkedAt);
  const end = at(report?.period?.end);
  if (!report) reasons.push('재무자료 수집 대기');
  else {
    if (!(known <= now && end < now && now - end <= 200 * 86400000))
      reasons.push('최신 정기 실적 확인 필요');
    if (
      !(
        checked <= now &&
        now - checked <= 24 * 3600000 &&
        report.coverageStatus === 'connected'
      )
    )
      reasons.push('재무자료 갱신 확인 필요');
    if (
      report.unit !== 'KRW' ||
      !['consolidated', 'standalone'].includes(report.scope)
    )
      reasons.push('재무 단위·연결 기준 확인 필요');
  }
  const revenueGrowthPct = growth(report?.revenue);
  const operatingGrowthPct = growth(report?.operatingIncome);
  const profitable = report?.operatingIncome?.current > 0;
  const improving =
    report?.operatingIncome?.current > report?.operatingIncome?.previous;
  const salesGrowing = revenueGrowthPct !== null && revenueGrowthPct > 0;
  const balanceKnown =
    ['assets', 'liabilities', 'equity'].every((k) =>
      Number.isFinite(report?.[k]),
    ) &&
    report.assets > 0 &&
    report.liabilities >= 0;
  const balanceSound =
    balanceKnown && report.equity > 0 && report.liabilities < report.assets;
  const cashPositive =
    Number.isFinite(report?.operatingCashFlow) && report.operatingCashFlow > 0;
  const checks = {
    swing: [
      { label: '전년 동기 누적 매출 증가', passed: salesGrowing },
      {
        label: '영업흑자와 전년 동기 이익 개선',
        passed: profitable && improving,
      },
    ],
    longterm: [
      { label: '전년 동기 누적 매출 증가', passed: salesGrowing },
      {
        label: '영업흑자와 전년 동기 이익 개선',
        passed: profitable && improving,
      },
      { label: '양의 영업현금흐름', passed: cashPositive },
      { label: '양의 자본과 자산 대비 부채 확인', passed: balanceSound },
    ],
  };
  return {
    policyVersion: FINANCIAL_POLICY,
    assessedAt: new Date(now).toISOString(),
    status: reasons.length ? 'unknown' : 'ready',
    reasons,
    reportId: report?.id ?? null,
    knownAt: report?.knownAt ?? null,
    sourceUrl: report?.sourceUrl ?? null,
    period: report?.period ?? null,
    basis: report?.basis ?? null,
    scope: report?.scope ?? null,
    revenueGrowthPct,
    operatingGrowthPct,
    operatingIncome: report?.operatingIncome?.current ?? null,
    operatingCashFlow: report?.operatingCashFlow ?? null,
    liabilitiesToAssets: balanceKnown
      ? report.liabilities / report.assets
      : null,
    consensusSurprise: null,
    valuation: null,
    gaps: [
      '동일 기준의 발표 전 컨센서스 미확보',
      '검증된 주식 수·가치평가 자료 미연결',
    ],
    checks,
    eligible: Object.fromEntries(
      Object.entries(checks).map(([h, cs]) => [
        h,
        !reasons.length && cs.every((c) => c.passed),
      ]),
    ),
    profitabilityValidated: false,
  };
}

export function financialEntryCheck(instrument, horizon, now) {
  const a = instrument?.financialAssessment;
  return {
    label:
      horizon === 'swing' ? '실적 성장과 영업흑자' : '실적·현금흐름·재무건전성',
    passed: Boolean(
      a?.policyVersion === FINANCIAL_POLICY &&
      a.eligible?.[horizon] &&
      at(a.assessedAt) <= now &&
      now - at(a.assessedAt) <= 120000,
    ),
    details: [
      ...(a?.reasons ?? ['재무자료 수집 대기']).map((label) => ({
        label,
        passed: false,
      })),
      ...(a?.checks?.[horizon] ?? []),
    ],
  };
}
