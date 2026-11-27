import { classifyRegime, costModel } from './features.mjs';
import { floorQuantity, quantityStep } from './quantity.mjs';

export const OBSERVATION_STRATEGY = 'observation-baseline';
export const SWING_STRATEGY = 'swing-position';
export const OBSERVATION_POLICY = Object.freeze({
  holdingMinutes: 30,
  noEntryBeforeCloseMinutes: 40,
  exitBeforeCloseMinutes: 10,
});
export const SWING_POLICY = Object.freeze({
  minSignalScore: 3,
  minVolumeRatio: 0.8,
  maxHoldingDays: 30,
});

/**
 * Round-three research candidates. Registered here so the ledger, the screen and
 * the replay all name them the same way; they are not part of the router and
 * cannot be selected by it. Rationale and the pass criteria are frozen in
 * docs/strategy-preregistration-2026-09-25.md.
 */
export const RESEARCH_CANDIDATES = Object.freeze([
  {
    id: 'c1-momentum-12-1',
    name: 'C1 12-1 모멘텀',
    source: 'Jegadeesh & Titman (1993), Asness et al. (2013)',
  },
  {
    id: 'c2-high-52w',
    name: 'C2 52주 고점 근접',
    source: 'George & Hwang (2004)',
  },
  {
    id: 'c3-reversal-1m',
    name: 'C3 단기 반전',
    source: 'Jegadeesh (1990), Lehmann (1990)',
  },
  {
    id: 'c4-low-volatility',
    name: 'C4 저변동성',
    source: 'Haugen & Baker (1991), Baker et al. (2011)',
  },
  {
    id: 'c5-vol-scaled',
    name: 'C5 변동성 역가중',
    source: 'Moskowitz, Ooi & Pedersen (2012)',
  },
  {
    id: 'c6-momentum-regime',
    name: 'C6 모멘텀 + 시장 국면',
    source: 'Daniel & Moskowitz (2016)',
  },
  {
    id: 'c7-breakout-control',
    name: 'C7 돌파 (대조군)',
    source: '기존 엔진 규칙 · 새 후보의 비교 기준',
  },
]);

export const STRATEGIES = [
  {
    id: OBSERVATION_STRATEGY,
    name: '단타 관측 매매',
    status: 'comparison',
    portfolioId: 'short-term',
    horizon: 'intraday',
    description:
      '체결·손익 자료 수집용 별도 계좌. 유동성 상위 후보를 종목당 2%·한국과 미국 각각 최대 2종목으로 관측하고 30분 후 청산을 시도합니다. 급락·하락 추세에는 진입하지 않으며 수익성 검증 전략이 아닙니다.',
  },
  {
    id: SWING_STRATEGY,
    name: '스윙 포지션',
    status: 'comparison',
    portfolioId: 'long-term',
    horizon: 'swing',
    description:
      '수일~30일 보유를 가정하는 별도 모의 계좌. 상승·방향 혼재 시장에서 추세 신호 5개 중 3개 이상을 확인하고 ATR·60일선·30일 기준으로 청산합니다.',
  },
  {
    id: 'momentum',
    name: '상대강도 추세',
    status: 'paper',
    description: '상승 시장에서 지수보다 강한 종목의 추세·거래량 확인',
    source:
      'https://www.aqr.com/Insights/Research/Journal-Article/Time-Series-Momentum',
  },
  {
    id: 'breakout',
    name: '20일 고점 돌파',
    status: 'paper',
    description: '상승 시장에서 직전 20일 고가 돌파와 거래량 확인',
    source:
      'https://www.fmg.ac.uk/publications/discussion-papers/data-snooping-technical-trading-rule-performance-and-bootstrap',
  },
  {
    id: 'mean-reversion',
    name: '평균 회귀',
    status: 'comparison',
    description: '방향이 혼재한 시장의 과매도 후 반등 · 비교 계좌에서만 실행',
  },
  {
    id: 'vwap',
    name: 'VWAP 재돌파',
    status: 'unavailable',
    description: '장중 누적 VWAP·동시간대 거래량 기준 미연결',
  },
  {
    id: 'event',
    name: '실적·공시 이벤트',
    status: 'research',
    description: '공식 공시·발표 일정 반영과 독립 모의 비교 · 예상치 공급자 설정 및 긍정 공시 진입 검증 필요',
  },
  {
    id: 'orderflow',
    name: '체결·호가 흐름',
    status: 'unavailable',
    description: '개별 체결의 매수·매도 구분과 호가 잔량 미연결',
  },
];
for (const candidate of RESEARCH_CANDIDATES)
  STRATEGIES.push({
    ...candidate,
    status: 'research',
    description: `3차 검증 후보. 근거: ${candidate.source}`,
  });

const check = (label, passed, value) => ({
  label,
  passed: Boolean(passed),
  value: String(value),
});
const number = (v, suffix = '') =>
  Number.isFinite(v) ? `${v.toFixed(2)}${suffix}` : '자료 없음';

export function strategyAssessment(
  instrument,
  config,
  benchmarks,
  now,
  selection = 'router',
) {
  const benchmark = benchmarks.find(
    (item) => item.symbol === instrument.benchmark,
  );
  const regime = classifyRegime(benchmark, now);
  const marketTrendDown =
    benchmark?.price < benchmark?.features?.sma20 &&
    benchmark?.features?.sma20 < benchmark?.features?.sma60;
  const f = instrument.features;
  const sameDates = f && benchmark?.features?.asOf === f.asOf;
  const relativeStrength = sameDates
    ? f.return20 - benchmark.features.return20
    : null;
  const shared = [
    check('완료 일봉의 변동성 자료', f?.atr14 > 0, number(f?.atr14)),
    check('종목·지수 이력의 날짜 일치', sameDates, f?.asOf ?? '자료 없음'),
    check(
      '평균 거래대금 확보',
      f?.averageTradingValue20 >= (instrument.currency === 'KRW' ? 1e9 : 1e7),
      number(f?.averageTradingValue20),
    ),
    check(
      '추격 매수 제한 · 20일 평균에서 3 ATR 이내',
      f?.extensionAtr <= 3,
      number(f?.extensionAtr, ' ATR'),
    ),
  ];
  // A sideways market is the absence of a clear trend, not a downtrend. When
  // the operator opens it, the entry is allowed but planRisk sizes it down by
  // the same multiple, so wider participation does not raise total risk.
  const sidewaysOpen =
    (config.sidewaysRiskMultiple ?? 0) > 0 &&
    regime.code === 'SIDEWAYS' &&
    benchmark?.state === 'ready';
  const marketOpen = regime.allowsEntry || sidewaysOpen;
  const trend = [
    check(
      sidewaysOpen
        ? '시장 상승 추세 또는 방향 혼재 · 최신 지수'
        : '시장 상승 추세 · 최신 지수',
      marketOpen,
      sidewaysOpen
        ? `${regime.label} · 위험 ${(config.sidewaysRiskMultiple * 100).toFixed(0)}%로 축소`
        : regime.label,
    ),
    ...shared,
  ];
  // The ATR stop sits 1.5 ATR under the entry, so a name whose daily range is a
  // tenth of its price is a 15% stop and a runaway small cap can be a 30% one.
  // Sizing keeps the money at risk the same, but a gap or a limit-down through
  // a stop that wide is not the loss R describes. The default is the cost
  // model's own WILD_ATR_PCT, set before any result was looked at.
  const atrPct =
    f?.atr14 > 0 && instrument.price > 0
      ? (f.atr14 / instrument.price) * 100
      : null;
  const volatilityCap =
    config.maxAtrPct > 0
      ? [
          check(
            `일간 변동폭(ATR)이 가격의 ${config.maxAtrPct}% 이하`,
            atrPct > 0 && atrPct <= config.maxAtrPct,
            number(atrPct, '%'),
          ),
        ]
      : [];
  const momentum = [
    ...trend,
    ...volatilityCap,
    check(
      '20거래일 수익률이 지수보다 높음',
      relativeStrength > 0,
      number(relativeStrength, '%p'),
    ),
    check(
      '가격 > 20일 평균 > 60일 평균',
      instrument.price > f?.sma20 && f.sma20 > f.sma60,
      number(instrument.price),
    ),
    check('60거래일 수익률 양수', f?.return60 > 0, number(f?.return60, '%')),
    check(
      '확정 거래량 배율',
      instrument.indicators?.volumeRatio >= config.minVolumeRatio,
      number(instrument.indicators?.volumeRatio, '배'),
    ),
  ];
  const breakout = [
    ...trend,
    ...volatilityCap,
    check(
      '직전 20거래일 고가 돌파',
      instrument.price > f?.high20,
      number(f?.high20),
    ),
    check(
      '돌파 후 1 ATR 이상 추격하지 않음',
      f?.atr14 > 0 && instrument.price - f.high20 <= f.atr14,
      number(f?.atr14),
    ),
    check(
      '20거래일 상대강도 양수',
      relativeStrength > 0,
      number(relativeStrength, '%p'),
    ),
    check(
      '확정 거래량 1.5배 이상',
      instrument.indicators?.volumeRatio >=
        Math.max(1.5, config.minVolumeRatio),
      number(instrument.indicators?.volumeRatio, '배'),
    ),
  ];
  const reversion = [
    check(
      '방향 혼재 시장 · 최신 지수',
      regime.code === 'SIDEWAYS' && benchmark?.state === 'ready',
      regime.label,
    ),
    ...shared,
    check(
      '20일 평균 대비 -1.5 표준편차 이하',
      f?.zScore20 != null && f.zScore20 <= -1.5,
      number(f?.zScore20),
    ),
    check('최근 5거래일 하락', f?.return5 <= -2, number(f?.return5, '%')),
    check(
      '직전 종가 위로 반등',
      instrument.price > instrument.indicators?.lastClose,
      number(instrument.indicators?.lastClose),
    ),
  ];
  const observation = [
    check(
      '관측 계좌 · 최신 지수와 허용 시장 상태',
      benchmark?.state === 'ready' &&
        ['TREND_UP', 'SIDEWAYS', 'HIGH_VOLATILITY'].includes(regime.code) &&
        [
          benchmark.price,
          benchmark.features?.sma20,
          benchmark.features?.sma60,
          benchmark.features?.dayChangePct,
          benchmark.features?.realizedVol20,
        ].every(Number.isFinite) &&
        !marketTrendDown,
      regime.label,
    ),
    ...shared.slice(0, 3),
    check(
      '갱신된 전체 시장 후보 · 저가 종목 제외',
      instrument.entryUniverseAllowed === true &&
        !instrument.excludedReason &&
        instrument.price >= (instrument.currency === 'KRW' ? 1000 : 5),
      instrument.entryUniverseAllowed === true ? '최신 후보' : '후보 확인 필요',
    ),
    check(
      '급등락 추격 제한 · 20일 평균에서 ±3 ATR 이내',
      Number.isFinite(f?.extensionAtr) && Math.abs(f.extensionAtr) <= 3,
      number(f?.extensionAtr, ' ATR'),
    ),
    check(
      `장 마감 ${OBSERVATION_POLICY.noEntryBeforeCloseMinutes}분 전 신규 진입 종료`,
      Date.parse(instrument.sessionEnd) - now >
        OBSERVATION_POLICY.noEntryBeforeCloseMinutes * 60_000,
      instrument.sessionEnd ?? '거래시간 없음',
    ),
  ];
  const swingSignals = [
    check(
      '신호 · 가격 > 20일 평균',
      instrument.price > f?.sma20,
      `${number(instrument.price)} / ${number(f?.sma20)}`,
    ),
    check(
      '신호 · 20일 평균 > 60일 평균',
      f?.sma20 > f?.sma60,
      `${number(f?.sma20)} / ${number(f?.sma60)}`,
    ),
    check(
      '신호 · 60거래일 수익률 양수',
      f?.return60 > 0,
      number(f?.return60, '%'),
    ),
    check(
      '신호 · 20거래일 상대강도 양수',
      relativeStrength > 0,
      number(relativeStrength, '%p'),
    ),
    check(
      `신호 · 확정 거래량 ${SWING_POLICY.minVolumeRatio}배 이상`,
      instrument.indicators?.volumeRatio >= SWING_POLICY.minVolumeRatio,
      number(instrument.indicators?.volumeRatio, '배'),
    ),
  ];
  const swingSignalScore = swingSignals.filter((item) => item.passed).length;
  // Research replays may raise the vote count; live accounts keep the policy.
  const swingMinSignals =
    config?.swingMinSignals ?? SWING_POLICY.minSignalScore;
  const swingRegimes = config?.swingTrendOnly
    ? ['TREND_UP']
    : ['TREND_UP', 'SIDEWAYS'];
  // Research gate from the long-trend literature: hold stocks only while the
  // index trades above its 200-day average. An unknown average blocks entry.
  const indexSma200 = benchmark?.features?.sma200;
  const researchGates = config?.swingIndexSma200
    ? [
        check(
          '연구 필터 · 지수가 200일 평균 위',
          Number.isFinite(indexSma200) && benchmark.price > indexSma200,
          `${number(benchmark?.price)} / ${number(indexSma200)}`,
        ),
      ]
    : [];
  const swingRequired = [
    check(
      config?.swingTrendOnly
        ? '스윙 계좌 · 상승 추세 시장'
        : '스윙 계좌 · 상승 또는 방향 혼재 시장',
      benchmark?.state === 'ready' &&
        swingRegimes.includes(regime.code) &&
        [
          benchmark.price,
          benchmark.features?.sma20,
          benchmark.features?.sma60,
          benchmark.features?.dayChangePct,
          benchmark.features?.realizedVol20,
        ].every(Number.isFinite) &&
        !marketTrendDown,
      regime.label,
    ),
    ...researchGates,
    ...shared,
    check(
      `추세 신호 5개 중 ${swingMinSignals}개 이상`,
      swingSignalScore >= swingMinSignals,
      `${swingSignalScore}/5`,
    ),
  ];
  const swing = {
    id: SWING_STRATEGY,
    checks: [...swingRequired, ...swingSignals],
    eligible:
      swingRequired.every((item) => item.passed) &&
      swingSignalScore >= swingMinSignals,
    signalScore: swingSignalScore,
  };
  // Round-three candidates, frozen in docs/strategy-preregistration-2026-09-25.md
  // before any of them was scored. Each is the published definition: a
  // cross-sectional sort against the rest of the market on the same day, not a
  // threshold on the raw number. That distinction is the strategy, not a detail
  // of implementation - "12-month return above zero" buys nearly everything in a
  // rising market and nothing in a falling one, while "top quintile" holds the
  // same count either way, which is what the literature measured.
  //
  // `features.ranks` is filled by withCrossSectionRanks over the day's whole
  // candidate set. When it is absent the check fails closed: a rank that could
  // not be computed is not permission to fall back to an absolute threshold.
  const rank = (key) => f?.ranks?.[key];
  const topQuintile = (key, label) =>
    check(
      `${label} 상위 20%`,
      Number.isFinite(rank(key)) && rank(key) >= 0.8,
      Number.isFinite(rank(key))
        ? `상위 ${((1 - rank(key)) * 100).toFixed(0)}%`
        : '순위 없음',
    );
  const bottomQuintile = (key, label) =>
    check(
      `${label} 하위 20%`,
      Number.isFinite(rank(key)) && rank(key) <= 0.2,
      Number.isFinite(rank(key))
        ? `하위 ${(rank(key) * 100).toFixed(0)}%`
        : '순위 없음',
    );

  const research = [
    {
      id: 'c1-momentum-12-1',
      checks: [...shared, topQuintile('momentum12m1', '12-1 모멘텀')],
    },
    {
      id: 'c2-high-52w',
      checks: [...shared, topQuintile('high252Position', '52주 범위 위치')],
    },
    {
      // Reversal buys the losers, so it is the bottom of the same sort.
      id: 'c3-reversal-1m',
      checks: [...shared, bottomQuintile('reversal1m', '최근 1개월 수익률')],
    },
    {
      id: 'c4-low-volatility',
      checks: [...shared, bottomQuintile('realizedVol60', '60일 실현 변동성')],
    },
    {
      // Same names as C1 by design; the difference is the size, applied in
      // planRisk when volatilityScaled is set, not the selection.
      id: 'c5-vol-scaled',
      checks: [
        ...shared,
        topQuintile('momentum12m1', '12-1 모멘텀'),
        check(
          '변동성 자료 확보 · 역가중 배분',
          f?.realizedVol60 > 0,
          number(f?.realizedVol60, '%'),
        ),
      ],
    },
    {
      id: 'c6-momentum-regime',
      checks: [
        ...shared,
        topQuintile('momentum12m1', '12-1 모멘텀'),
        check(
          '지수가 200일 평균 위',
          Number.isFinite(benchmark?.features?.sma200) &&
            benchmark.price > benchmark.features.sma200,
          `${number(benchmark?.price)} / ${number(benchmark?.features?.sma200)}`,
        ),
      ],
    },
    // C7 is the existing breakout rule, entered as the control. A new candidate
    // that cannot beat it has not earned anything.
    { id: 'c7-breakout-control', checks: breakout },
  ];

  const candidates = [
    { id: 'breakout', checks: breakout },
    { id: 'momentum', checks: momentum },
    { id: 'mean-reversion', checks: reversion },
    { id: OBSERVATION_STRATEGY, checks: observation },
    swing,
    ...research,
  ].map((item) => ({
    ...item,
    name: STRATEGIES.find((s) => s.id === item.id)?.name ?? item.id,
    eligible: item.eligible ?? item.checks.every((c) => c.passed),
  }));
  const chosen =
    selection === 'router'
      ? candidates.find(
          (item) => ['breakout', 'momentum'].includes(item.id) && item.eligible,
        )
      : candidates.find((item) => item.id === selection);
  const display = chosen ?? candidates.find((item) => item.id === 'momentum');
  const eligible = Boolean(chosen?.eligible);
  return {
    eligible,
    strategyId: eligible ? chosen.id : null,
    setup: eligible ? chosen.name : '진입 보류',
    reason: eligible
      ? `${chosen.name} 조건 충족`
      : display.checks
          .filter((c) => !c.passed)
          .map((c) => c.label)
          .join(' · '),
    checks: display.checks,
    candidates,
    regime,
    marketTrendDown,
    relativeStrength,
    missingEvidence: [
      '시장 전체 상승·하락 종목 수',
      '업종 지수 상대강도',
      '동시간대 거래량',
      '실적 예상치',
      '개별 체결·호가',
    ],
    confidence: null,
  };
}

export function planRisk(
  instrument,
  assessment,
  config,
  accountEquity,
  positions = [],
) {
  const f = instrument.features;
  if (!f?.atr14 || !assessment.strategyId) return null;
  const cost = costModel(instrument, config);
  const entry = instrument.price * (1 + cost.slippageBps / 10000);
  const stop = entry - f.atr14 * config.atrStopMultiple;
  // Round-trip cost belongs in the per-share risk: a stop that fills at the
  // planned price still loses the spread twice.
  const riskPerShare =
    entry -
    stop +
    (entry * (cost.feeBps + cost.slippageBps)) / 10000 +
    (stop * (cost.feeBps + cost.sellTaxBps + cost.slippageBps)) / 10000;
  if (!(stop > 0 && riskPerShare > 0)) return null;
  const committedRisk = positions
    .filter((p) => p.currency === instrument.currency)
    .reduce(
      (sum, p) =>
        sum +
        (p.risk?.riskPerShare ?? (p.entryPrice * config.stopLossPct) / 100) *
          p.quantity,
      0,
    );
  const availableRisk = Math.max(
    0,
    (accountEquity * config.maxPortfolioRiskPct) / 100 - committedRisk,
  );
  // Conviction sets size. A sideways entry spends a fraction of the budget a
  // trending one does, so opening that regime widens participation without
  // widening the loss the account can plan for.
  //
  // Only the two strategies gated on an uptrend are rescaled. Mean reversion,
  // swing and the intraday baseline reach sideways markets through their own
  // conditions and carry their own risk settings; this knob is not theirs.
  const scaledByRegime = ['breakout', 'momentum'].includes(
    assessment.strategyId,
  );
  const regimeMultiple =
    scaledByRegime &&
    assessment.regime?.code === 'SIDEWAYS' &&
    !assessment.regime?.allowsEntry
      ? (config.sidewaysRiskMultiple ?? 0)
      : 1;
  if (!(regimeMultiple > 0)) return null;
  // Inverse-volatility sizing (C5): the same names as the momentum candidate,
  // but a quieter one is given more of the budget and a wild one less, so each
  // position contributes a comparable amount of variance instead of a
  // comparable amount of money. Scaled against a reference volatility so the
  // average position keeps the configured risk rather than drifting with
  // whatever the market's overall volatility happens to be, and clamped so one
  // very quiet name cannot take several positions' worth of budget.
  //
  // This is the whole difference between C5 and C1. Without it the two
  // candidates are the same strategy under two names, and comparing them would
  // measure nothing.
  const volatilityMultiple =
    config.volatilityScaled && f.realizedVol60 > 0
      ? Math.min(
          config.volatilityScaleCap ?? 2,
          Math.max(
            config.volatilityScaleFloor ?? 0.5,
            (config.volatilityTarget ?? 30) / f.realizedVol60,
          ),
        )
      : 1;
  const tradeBudget =
    (accountEquity *
      config.riskPerTradePct *
      regimeMultiple *
      volatilityMultiple) /
    100;
  const riskBudget = Math.min(tradeBudget, availableRisk);
  // R is the initial price risk per share. Costs sit in riskPerShare for sizing,
  // but the trail and target ladder are measured against the stop distance alone.
  const initialRisk = entry - stop;
  return {
    cost,
    regimeCode: assessment.regime?.code ?? null,
    regimeRiskMultiple: regimeMultiple,
    volatilityRiskMultiple: volatilityMultiple,
    atrAtEntry: f.atr14,
    atrPeriod: 14,
    atrBasis: '확정 일봉 · 수정주가 · Wilder 평활',
    entryPrice: entry,
    stopPrice: stop,
    initialStop: stop,
    stopDistancePct: (initialRisk / entry) * 100,
    initialRisk,
    targetPrice: entry + initialRisk * config.rewardRiskMultiple,
    trailActivatePrice: entry + initialRisk * (config.trailActivateR ?? 1),
    trailActive: false,
    partialExitDone: false,
    riskPerShare,
    tradeBudget,
    committedRisk,
    availableRisk,
    riskBudget,
    maxQuantity: floorQuantity(
      riskBudget / riskPerShare,
      quantityStep(config, instrument.currency),
    ),
    peakPrice: instrument.price,
    peakClose: instrument.price,
    strategyId: assessment.strategyId,
    sector: instrument.sector,
    structureLevel: assessment.strategyId === 'breakout' ? f.high20 : f.sma20,
    disclaimer:
      '가격 급변·지연·체결 실패 시 실제 손실은 이 예산을 넘을 수 있습니다.',
  };
}
