'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowLeft,
  ArrowUpRight,
  Bot,
  CirclePause,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Wallet,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import type {
  TradingConfig,
  TradingSnapshot,
  TradingEvidence,
  TradingHorizon,
} from '@/lib/trading';
import './trading.css';
import { ResearchPanels } from './research-panels';
import { UniversePanel } from './universe-panel';
import { TradingCharts } from './trading-charts';
import { ExecutionStatus } from './execution-status';
import { RiskEnginePanel, latestSizing } from './risk-engine-panel';
import { HoldingsPanel } from './holdings-panel';
import { AccountSwitcher } from './account-switcher';
import { WeeklyReviewPanel } from './weekly-review';
import { TradingNavigation } from './trading-navigation';
import {
  EventIntelligencePanel,
  EventDetails,
} from './event-intelligence-panel';

const money = (value: number, currency: 'KRW' | 'USD') =>
  new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency,
    maximumFractionDigits: currency === 'KRW' ? 0 : 2,
  }).format(value);
const returnRate = (account: TradingSnapshot['accounts'][number]) => {
  if (account.initialCash <= 0) return '—';
  const value = (account.pnl / account.initialCash) * 100;
  return `${value > 0 ? '+' : ''}${value.toFixed(2)}%`;
};
const horizonLabel = (horizon?: TradingHorizon) =>
  horizon === 'intraday' ? '단타' : horizon === 'swing' ? '스윙' : '신호비교';
const portfolioLabel = (portfolioId: string, horizon?: TradingHorizon) => {
  if (portfolioId === 'main') return '주 계좌 자동선택';
  if (portfolioId === 'short-term') return '당일 체결 자료 수집';
  if (portfolioId === 'long-term') return '수일 이상 포지션 관찰';
  return horizon === 'signal' ? '전략 신호 독립 검증' : '독립 모의계좌';
};
const decisionRouteLabel = (route?: string) =>
  ({
    AUTO_PAPER: '자동 모의 후보',
    REVIEW: '차트 확인 추천',
    WATCH: '관찰 후보',
    BLOCK: '거래 금지',
  })[route ?? ''] ?? '판단 준비 중';
const decisionRouteClass = (route?: string) =>
  ({
    AUTO_PAPER: 'auto',
    REVIEW: 'review',
    WATCH: 'watch',
    BLOCK: 'block',
  })[route ?? ''] ?? 'watch';
const eventRiskLabel = (status?: string) =>
  ({
    clear: '활성 공시·뉴스 위험 없음',
    caution: '공시·뉴스 직접 확인',
    blocked: '중대 공시로 거래 금지',
    unknown: '공시 수집 확인 필요',
  })[status ?? 'unknown'];
const newsMatchLabel = (basis: string) =>
  ({
    'stock-code': '종목코드 일치',
    'company-name': '회사명 경계 일치',
    'ticker-tag': '명시적 티커 표기 일치',
  })[basis] ?? '연결 근거 미확인';
const confidenceRange = (low: number | null, high: number | null) =>
  low == null || high == null
    ? '표본 대기'
    : `${(low * 100).toFixed(0)}~${(high * 100).toFixed(0)}%`;
const monthlyStabilityLabel = (status: string) =>
  ({
    collecting: '표본 수집 중',
    provisional_positive: '예비 양수',
    not_stable: '안정성 미확인',
    mature_positive: '12개월 양수 근거',
    mature_unstable: '12개월 불안정',
  })[status] ?? '판단 대기';
const brokerPaperLabel = (status?: TradingSnapshot['brokerPaperSafety']) => {
  if (status && !status.readiness.configurationValid)
    return 'KIS 모의설정 불완전';
  if (!status?.readiness.credentialsConfigured) return 'KIS 모의키 미설정';
  if (!status.readiness.brokerConnected) return 'KIS 모의 연결 확인 필요';
  if (!status.readiness.approvedMarketData) return 'KIS 거래시세 확인 필요';
  if (!status.readiness.accountReadReady) return 'KIS 계좌조회 확인 필요';
  if (!status.readiness.paperSubmissionEnabled) return 'KIS 조회 전용';
  if (status.activeKillSwitches > 0) return '비상정지 작동 중';
  if (!status.submissionReady) return '계좌 대사 확인 필요';
  return 'KIS 모의주문 준비';
};
const brokerPaperDiagnostic = (
  status?: TradingSnapshot['brokerPaperSafety'],
) => {
  if (!status) return null;
  const readiness = status.readiness;
  if (!readiness.configurationValid)
    return 'KIS 모의투자 설정이 일부만 입력됐거나 계좌 형식이 올바르지 않습니다.';
  if (readiness.connectionErrorCode)
    return `KIS 인증·연결 점검 실패 (${readiness.connectionErrorCode})`;
  if (readiness.marketDataErrorCode)
    return `KIS 국내·미국 거래시세 점검 실패 (${readiness.marketDataErrorCode})`;
  if (readiness.accountErrorCode)
    return `KIS 잔고·미체결·체결 읽기 점검 실패 (${readiness.accountErrorCode})`;
  return null;
};
const hasFreshMinute = (
  data: TradingSnapshot | null,
  symbol: string,
  now: number,
) => {
  const minute = data?.instruments
    ?.find((item) => item.symbol === symbol)
    ?.intraday?.oneMinute.at(-1);
  const at = Date.parse(minute?.at ?? '');
  return Number.isFinite(at) && at <= now && now - at <= 5 * 60_000;
};
/** Plain-language rule summary for the selected account's frozen settings. */
function accountRules(
  config: TradingConfig | undefined,
  horizon?: TradingHorizon,
): string[] {
  if (!config) return ['설정 확인 중'];
  const rules: string[] = [];
  if (config.swingMinSignals)
    rules.push(`추세 신호 5개 중 ${config.swingMinSignals}개 이상`);
  if (config.swingIndexSma200) rules.push('지수가 200일 평균 위일 때만 매수');
  if (config.riskPerTradePct)
    rules.push(
      `한 번 거래 최대 손실 ${config.riskPerTradePct}% · 종목당 최대 ${config.allocationPct}%`,
    );
  rules.push(
    config.structureExit === 0
      ? `손절·목표·최대 ${config.maxHoldingDays ?? '—'}일 보유로 청산`
      : horizon === 'intraday'
        ? '30분 보유 후 청산'
        : `손절·기준선 이탈·최대 ${config.maxHoldingDays ?? '—'}일 보유로 청산`,
  );
  if (config.fractionalUsd) rules.push('미국 주식 소수점 매매');
  return rules;
}

const accountPriority = (horizon?: TradingHorizon) =>
  horizon === 'intraday' ? 0 : horizon === 'swing' ? 1 : 2;
const time = (value: string | null) =>
  value
    ? new Date(value).toLocaleTimeString('ko-KR', {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '아직 실행 전';
async function readSnapshot(response: Response): Promise<TradingSnapshot> {
  const payload = (await response.json()) as Partial<TradingSnapshot> & {
    error?: string;
  };
  if (!response.ok)
    throw new Error(payload.error ?? '요청을 처리하지 못했습니다.');
  if (
    payload.mode !== 'market-paper' ||
    !Array.isArray(payload.accounts) ||
    !payload.config ||
    !payload.collector
  )
    throw new Error('모의매매 상태 응답이 올바르지 않습니다.');
  return payload as TradingSnapshot;
}
// The engine refreshes quotes once a minute, so polling every few seconds only
// repeats the same snapshot. A conditional request answers 304 with no body, but
// the round trip is not free: at a few seconds it was 20 requests per update.
// Actions call pollNow() directly, so this delay never slows down a user action.
const POLL_INTERVAL_MS = 15_000;

const configFields: Array<{
  key: keyof TradingConfig;
  label: string;
  unit: string;
  min: number;
  max: number;
  step?: number;
}> = [
  {
    key: 'allocationPct',
    label: '종목당 최대 투자',
    unit: '%',
    min: 1,
    max: 25,
  },
  {
    key: 'maxPositions',
    label: '시장별 최대 보유 종목',
    unit: '개',
    min: 1,
    max: 8,
  },
  {
    key: 'atrStopMultiple',
    label: '초기 손절 거리',
    unit: 'ATR',
    min: 0.5,
    max: 5,
    step: 0.5,
  },
  {
    key: 'rewardRiskMultiple',
    label: '목표 수익 / 초기 가격 위험',
    unit: '배',
    min: 1,
    max: 5,
    step: 0.5,
  },
  {
    key: 'maxHoldingDays',
    label: '최대 보유',
    unit: '일',
    min: 1,
    max: 60,
  },
  {
    key: 'dailyLossPct',
    label: '일일 손실 시 신규 매수 중단',
    unit: '%',
    min: 0.5,
    max: 10,
    step: 0.5,
  },
  { key: 'feeBps', label: '편도 수수료 가정', unit: 'bp', min: 0, max: 100 },
  {
    key: 'slippageBps',
    label: '불리한 체결가격 가정',
    unit: 'bp',
    min: 0,
    max: 200,
  },
  {
    key: 'minVolumeRatio',
    label: '최소 확정 거래량 배율',
    unit: '배',
    min: 0.5,
    max: 5,
    step: 0.1,
  },
  {
    key: 'riskPerTradePct',
    label: '1회 계획 손실 예산',
    unit: '%',
    min: 0.1,
    max: 2,
    step: 0.1,
  },
  {
    key: 'maxPortfolioRiskPct',
    label: '통화별 총 계획 손실 예산',
    unit: '%',
    min: 0.1,
    max: 5,
    step: 0.1,
  },
  {
    key: 'maxSectorPct',
    label: '같은 업종 최대 비중',
    unit: '%',
    min: 5,
    max: 50,
  },
  {
    key: 'atrTrailMultiple',
    label: '추적 손절 거리',
    unit: 'ATR',
    min: 1,
    max: 5,
    step: 0.5,
  },
  {
    key: 'trailActivateR',
    label: '추적 손절 활성화',
    unit: 'R',
    min: 0,
    max: 5,
    step: 0.5,
  },
  {
    key: 'partialExitPct',
    label: '목표 도달 시 부분 익절',
    unit: '%',
    min: 0,
    max: 100,
    step: 10,
  },
  {
    key: 'maxCorrelatedPct',
    label: '상관 클러스터 최대 비중',
    unit: '%',
    min: 5,
    max: 100,
  },
  {
    key: 'correlationThreshold',
    label: '같은 클러스터로 보는 상관계수',
    unit: '',
    min: 0.3,
    max: 0.95,
    step: 0.05,
  },
  {
    key: 'slippageIlliquidMultiple',
    label: '저유동·고변동 비용 배수',
    unit: '배',
    min: 1,
    max: 10,
    step: 0.5,
  },
];

const outageLength = (minutes: number) => {
  const hours = Math.floor(minutes / 60);
  return hours ? `${hours}시간 ${minutes % 60}분` : `${minutes}분`;
};

const datedTime = (at?: string | null) =>
  at
    ? new Date(at).toLocaleString('ko-KR', {
        year: 'numeric',
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      })
    : '수신 대기';

function EvidenceDetails({ evidence }: { evidence?: TradingEvidence }) {
  if (!evidence) return null;
  return (
    <details className="trading-evidence">
      <summary>판단 당시 근거 보기</summary>
      <p>
        {evidence.strategy} · 판단 {datedTime(evidence.decisionAt)}
      </p>
      <p>
        시세 기준 {datedTime(evidence.marketAt)} · 수신{' '}
        {datedTime(evidence.receivedAt)}
      </p>
      <p>확정 일별 자료 {evidence.indicators.asOf} 기준</p>
      {evidence.regime && (
        <p>
          시장: {evidence.regime.benchmark} · {evidence.regime.label} / 20일
          상대강도 {evidence.relativeStrength?.toFixed(2) ?? '—'}%p
        </p>
      )}
      {(evidence.fillRisk ?? evidence.risk) && (
        <p>
          초기 손절 {(evidence.fillRisk ?? evidence.risk)!.stopPrice.toFixed(2)}{' '}
          · 목표 {(evidence.fillRisk ?? evidence.risk)!.targetPrice.toFixed(2)}{' '}
          · 계획 손실 예산{' '}
          {(evidence.fillRisk ?? evidence.risk)!.riskBudget.toFixed(2)} (급변 시
          초과 가능)
        </p>
      )}
      <ul>
        {evidence.checks.map((check) => (
          <li key={check.label}>
            <span
              className={check.passed ? 'trading-positive' : 'trading-negative'}
            >
              {check.passed ? '통과' : '미충족'}
            </span>{' '}
            {check.label}
            <strong>{check.value}</strong>
          </li>
        ))}
      </ul>
      <a href={evidence.sourceUrl} target="_blank" rel="noreferrer">
        {evidence.source} 원본 시세 ↗
      </a>
    </details>
  );
}

export function TradingDashboard() {
  const [showAllCandidates, setShowAllCandidates] = useState(false);
  // A real portfolio is one account. The screen opens on the Toss-sized book
  // and follows one account at a time instead of showing all of them at once.
  const [activeAccount, setActiveAccount] = useState('toss-rehearsal');
  const [showArchivedRows, setShowArchivedRows] = useState(false);
  const [data, setData] = useState<TradingSnapshot | null>(null);
  const [draft, setDraft] = useState<TradingConfig | null>(null);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [checkedAt, setCheckedAt] = useState(() => Date.now());
  const mounted = useRef(false);
  const actionPending = useRef(false);
  const refreshController = useRef<AbortController | null>(null);
  const snapshotEtag = useRef<string | null>(null);
  const retryCount = useRef(0);
  const pollNow = useRef<(manual?: boolean) => void>(() => {});
  const cancelPoll = useRef<() => void>(() => {});
  const refresh = useCallback(async (manual = false) => {
    if (
      !mounted.current ||
      actionPending.current ||
      document.visibilityState !== 'visible' ||
      refreshController.current
    )
      return;
    const controller = new AbortController();
    refreshController.current = controller;
    if (manual) setRefreshing(true);
    try {
      const response = await fetch('/api/trading', {
        cache: 'no-store',
        headers: snapshotEtag.current
          ? { 'if-none-match': snapshotEtag.current }
          : undefined,
        signal: AbortSignal.any([
          controller.signal,
          AbortSignal.timeout(10_000),
        ]),
      });
      if (controller.signal.aborted || !mounted.current) return;
      if (response.status === 304) {
        retryCount.current = 0;
        setError('');
        return;
      }
      const payload = await readSnapshot(response);
      if (
        controller.signal.aborted ||
        !mounted.current ||
        actionPending.current ||
        refreshController.current !== controller
      )
        return;
      snapshotEtag.current = response.headers.get('etag');
      retryCount.current = 0;
      setData(payload);
      setCheckedAt(Date.now());
      setDraft((current) => current ?? payload.config);
      setError('');
    } catch (err) {
      if (!controller.signal.aborted && mounted.current) {
        retryCount.current = Math.min(retryCount.current + 1, 5);
        setError(
          err instanceof Error ? err.message : '상태를 불러오지 못했습니다.',
        );
      }
    } finally {
      if (refreshController.current === controller) {
        refreshController.current = null;
        if (manual && mounted.current) setRefreshing(false);
      }
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    let active = true;
    let timer: number | undefined;
    let cycle = 0;
    const cancel = () => {
      cycle += 1;
      window.clearTimeout(timer);
      refreshController.current?.abort();
      refreshController.current = null;
      if (mounted.current) setRefreshing(false);
    };
    const poll = (manual = false) => {
      cancel();
      if (
        !active ||
        actionPending.current ||
        document.visibilityState !== 'visible'
      )
        return;
      const currentCycle = cycle;
      void refresh(manual).finally(() => {
        if (
          active &&
          currentCycle === cycle &&
          !actionPending.current &&
          document.visibilityState === 'visible'
        ) {
          const delay = Math.min(
            60_000,
            POLL_INTERVAL_MS * 2 ** retryCount.current,
          );
          timer = window.setTimeout(() => poll(), delay);
        }
      });
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') poll();
      else cancel();
    };
    pollNow.current = poll;
    cancelPoll.current = cancel;
    document.addEventListener('visibilitychange', onVisibility);
    poll();
    return () => {
      active = false;
      mounted.current = false;
      cancel();
      pollNow.current = () => {};
      cancelPoll.current = () => {};
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [refresh]);
  useEffect(() => {
    const marketAt = Date.parse(data?.marketData?.checkedAt ?? '');
    const remaining = marketAt + 150_001 - Date.now();
    if (!Number.isFinite(marketAt) || remaining <= 0) return;
    const timer = window.setTimeout(() => setCheckedAt(Date.now()), remaining);
    return () => window.clearTimeout(timer);
  }, [data?.marketData?.checkedAt]);
  const act = async (action: string, detail: Record<string, unknown> = {}) => {
    if (actionPending.current) return;
    actionPending.current = true;
    cancelPoll.current();
    snapshotEtag.current = null;
    setBusy(true);
    setActionError('');
    setNotice('');
    try {
      const response = await fetch('/api/trading', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          action,
          requestId: crypto.randomUUID(),
          ...(action === 'configure' ? { config: draft } : {}),
          ...detail,
        }),
      });
      const payload = await readSnapshot(response);
      if (!mounted.current) return;
      setData(payload);
      setCheckedAt(Date.now());
      setDraft(payload.config);
      setError('');
      setNotice(
        (
          {
            start: '자동 모의매매를 시작했습니다.',
            pause:
              '매매를 일시정지하고 대기 주문을 취소했습니다. 시세 관찰은 계속됩니다.',
            stop: '자동 실행을 중단했습니다. 보유 내역은 유지됩니다.',
            configure: '운용 설정을 저장했습니다.',
            review: '추천 판단을 기록했습니다. 새 시세에서 다시 검증합니다.',
            strategy_propose: '전략 후보를 등록하고 독립 검증을 시작했습니다.',
            strategy_cancel: '후보 검증을 취소했습니다. 기록은 보존됩니다.',
            strategy_apply: '검증된 변경을 모의계좌에 적용했습니다.',
            broker_baseline:
              '비어 있는 KIS 모의계좌의 대사 기준점을 승인했습니다.',
            broker_release_kill_switch:
              '복구 상태를 확인하고 broker paper 비상정지를 해제했습니다.',
            broker_resolve_unknown_cancel:
              '브로커 조회에서 사라진 취소 주문을 마감했습니다. 다음 대사 일치를 확인해 주세요.',
          } as Record<string, string>
        )[action] ?? '완료했습니다.',
      );
    } catch (err) {
      if (mounted.current)
        setActionError(
          `${err instanceof Error ? err.message : '요청하지 못했습니다.'} 요청 결과를 확인하지 못했습니다. 아래 운용 상태를 확인한 뒤 다시 시도해 주세요.`,
        );
    } finally {
      actionPending.current = false;
      if (mounted.current) {
        setBusy(false);
        retryCount.current = 0;
        pollNow.current();
      }
    }
  };
  const running = data?.status === 'running';
  const feedStale =
    !!data?.marketData?.checkedAt &&
    checkedAt - Date.parse(data.marketData.checkedAt) > 150_000;
  const recommendations = data?.recommendations ?? [];
  const autoPaperTrades = data?.autoPaperTrades ?? [];
  const validationScopes = Object.values(
    data?.recommendationPerformance?.promotionByStrategy ?? {},
  ).sort((a, b) => a.evidenceKey.localeCompare(b.evidenceKey));
  const visibleRecommendations = [
    ...recommendations.filter((item) =>
      ['pending', 'held', 'approved_pending_revalidation'].includes(
        item.status,
      ),
    ),
    ...recommendations.filter(
      (item) =>
        !['pending', 'held', 'approved_pending_revalidation'].includes(
          item.status,
        ),
    ),
  ].slice(0, 8);
  const resultAccounts = data
    ? [
        {
          id: 'main',
          name: '주 모의계좌',
          featured: false,
          purpose: null,
          portfolioId: 'main',
          horizon: 'swing' as const,
          policy: { maxHoldingDays: data.config.maxHoldingDays ?? 10 },
          status: data.status,
          accounts: data.accounts,
          orderCount: data.orderCount,
          positions: data.positions.length,
          positionsDetail: data.positions,
          pending: data.pendingOrders?.length ?? 0,
          pendingOrders: data.pendingOrders ?? [],
          orders: data.orders,
        },
        ...(data.strategyComparisons ?? [])
          .map((comparison) => ({
            ...comparison,
            portfolioId: comparison.portfolioId ?? 'signal-comparison',
            horizon: comparison.horizon ?? ('signal' as const),
            positionsDetail: comparison.positionsDetail ?? [],
            pendingOrders: comparison.pendingOrders ?? [],
            orders: comparison.lastOrders ?? [],
          }))
          .sort(
            (a, b) =>
              Number(b.featured === true) - Number(a.featured === true) ||
              accountPriority(a.horizon) - accountPriority(b.horizon),
          ),
      ]
    : [];
  // An account the server does not report (yet) falls back to the first one
  // listed instead of rendering an empty screen.
  const selectedAccount =
    activeAccount === 'all' ||
    resultAccounts.some((account) => account.id === activeAccount)
      ? activeAccount
      : (resultAccounts.find((account) => account.featured)?.id ??
        resultAccounts[0]?.id ??
        'main');
  // The table leads with the featured accounts; archived research books stay
  // one click away with their ledgers intact.
  const hasFeatured = resultAccounts.some((account) => account.featured);
  const archivedCount = hasFeatured
    ? resultAccounts.filter((account) => !account.featured).length
    : 0;
  const tableAccounts =
    showArchivedRows || !hasFeatured
      ? resultAccounts
      : resultAccounts.filter((account) => account.featured);
  // The summary cards follow the selected account; "all" falls back to the
  // account the screen leads with.
  const focusAccount =
    resultAccounts.find((account) => account.id === selectedAccount) ??
    resultAccounts.find((account) => account.featured) ??
    resultAccounts[0];
  const focusConfig =
    focusAccount && 'config' in focusAccount
      ? focusAccount.config
      : data?.config;
  const focusMaxPositions =
    (focusConfig?.maxPositions ?? 0) >= 100
      ? '제한 없음'
      : (focusConfig?.maxPositions ?? '—');
  const focusHoldings = {
    KRW:
      focusAccount?.positionsDetail.filter((item) => item.currency === 'KRW')
        .length ?? 0,
    USD:
      focusAccount?.positionsDetail.filter((item) => item.currency === 'USD')
        .length ?? 0,
  };
  const focusRules = accountRules(focusConfig, focusAccount?.horizon);
  const visibleAccounts = resultAccounts.filter(
    (account) => selectedAccount === 'all' || account.id === selectedAccount,
  );
  const visibleOrderCount = visibleAccounts.reduce(
    (sum, account) => sum + account.orderCount,
    0,
  );
  const visibleOrders = visibleAccounts
    .flatMap((account) =>
      account.orders.map((order) => ({
        ...order,
        accountId: account.id,
        accountName: account.name,
      })),
    )
    .sort((a, b) => Date.parse(b.filledAt) - Date.parse(a.filledAt))
    .slice(0, 12);
  const totalOrderCount = resultAccounts.reduce(
    (sum, account) => sum + account.orderCount,
    0,
  );
  const comparisonOrderCount = totalOrderCount - (data?.orderCount ?? 0);
  const allPositions = visibleAccounts.flatMap((account) =>
    account.positionsDetail.map((position) => ({
      ...position,
      accountId: account.id,
      accountName: account.name,
      horizon: account.horizon,
    })),
  );
  const allPendingOrders = visibleAccounts.flatMap((account) =>
    account.pendingOrders.map((order) => ({
      ...order,
      accountId: account.id,
      accountName: account.name,
      horizon: account.horizon,
    })),
  );
  return (
    <main className="trading-shell">
      <header className="trading-header">
        <div className="trading-brand">
          <span className="trading-logo">
            <Bot size={23} />
          </span>
          <div>
            <div className="trading-eyebrow">OBSERVATORY / PAPER TRADING</div>
            <h1>전략·설정</h1>
          </div>
        </div>
        <div className="trading-header-links">
          {/* Full-page navigation avoids vinext's failing client navigation handler. */}
          {/* oxlint-disable-next-line next/no-html-link-for-pages */}
          <a href="/portfolio" className="trading-back">
            <Wallet size={16} /> 내 모의계좌
          </a>
          {/* oxlint-disable-next-line next/no-html-link-for-pages */}
          <a href="/" className="trading-back">
            <ArrowLeft size={16} /> 관측소로 돌아가기
          </a>
        </div>
      </header>
      <TradingNavigation active="research" />
      <section className="trading-control">
        <div>
          <span className="trading-tag">실제 시장 데이터 · 모의 자금</span>
          <h2>실제 시세로 판단하고, 가상 자금으로 검증합니다.</h2>
          <p>
            한국·미국 상장 목록에서 후보를 선별하고, 후보·보유 종목의 시장
            상태·가격·거래량을 약 60초마다 확인합니다. 공개 참고 시세로 모의
            체결하며, 실계좌 주문은 전송하지 않습니다. KIS 모의주문은 별도 안전
            승격을 모두 통과했을 때만 전송합니다.
          </p>
        </div>
        <div className="trading-actions">
          <Button
            className="trading-main-button"
            disabled={
              !data ||
              busy ||
              (!running &&
                (!!error ||
                  !data.marketData?.checkedAt ||
                  feedStale ||
                  data.marketData.status === 'error'))
            }
            onClick={() => void act(running ? 'pause' : 'start')}
          >
            {running ? <CirclePause /> : <Play />}
            {running ? '일시정지' : '자동 모의매매 시작'}
          </Button>
          <Button
            variant="destructive"
            disabled={!data || busy || data.status === 'stopped'}
            onClick={() => void act('stop')}
          >
            <Square />
            실행 중단
          </Button>
        </div>
      </section>
      <div className="trading-statusbar">
        <span>
          <Activity size={15} />
          {error
            ? '연결 확인 필요'
            : feedStale || data?.marketData?.status === 'error'
              ? '시세 수집 확인 필요'
              : !data
                ? '서버 상태 확인 중'
                : running
                  ? '자동 모의매매 조건 확인 중'
                  : data?.status === 'stopped'
                    ? '실행 중단됨'
                    : '실행 대기'}
        </span>
        <span>
          최근 시세 확인 {datedTime(data?.marketData?.checkedAt)} ·{' '}
          {data?.marketData?.provider ?? '공급자 연결 중'} · 화면 약 3초 / 시세
          약 {data?.marketData?.intervalSeconds ?? 60}초 간격
        </span>
        <span>
          실계좌 주문 꺼짐 · {brokerPaperLabel(data?.brokerPaperSafety)}
        </span>
        <button
          aria-label={refreshing ? '상태 새로고침 중' : '상태 새로고침'}
          disabled={refreshing || busy}
          onClick={() => pollNow.current(true)}
        >
          <RefreshCw size={15} />
        </button>
      </div>
      {(feedStale || data?.marketData?.status === 'error') && (
        <div className="trading-error" role="alert">
          시세 수집이 지연되거나 공급자에 연결할 수 없습니다. 새로운 유효 시세가
          들어오기 전까지 체결하지 않습니다.
        </div>
      )}
      {data?.brokerPaperSafety &&
        (data.brokerPaperSafety.readiness.credentialsConfigured ||
          !data.brokerPaperSafety.readiness.configurationValid) && (
          <section
            className="broker-paper-panel"
            aria-label="KIS 모의계좌 안전 확인"
          >
            <div>
              <strong>KIS 모의계좌 안전 확인</strong>
              <p>
                실계좌 주문은 항상 꺼져 있습니다. KIS 모의주문은 서버의 별도
                승격 스위치를 따르며, 보유·당일 체결·외부 미체결이 모두 0인 전용
                모의계좌만 기준점으로 승인할 수 있습니다.
              </p>
              <p className="trading-muted">
                연동 규격 확인{' '}
                {data.brokerPaperSafety.readiness.contractVerifiedAt ?? '대기'}{' '}
                · 최근 자동 점검{' '}
                {datedTime(data.brokerPaperSafety.readiness.checkedAt)}
              </p>
            </div>
            {brokerPaperDiagnostic(data.brokerPaperSafety) && (
              <div className="trading-error" role="alert">
                {brokerPaperDiagnostic(data.brokerPaperSafety)} · 비밀값은
                화면과 원장에 저장하지 않았습니다.
              </div>
            )}
            <div className="broker-paper-next-step">
              <strong>{data.brokerPaperSafety.oneShareRehearsal.title}</strong>
              <span>{data.brokerPaperSafety.oneShareRehearsal.detail}</span>
            </div>
            <div className="broker-paper-performance">
              <div>
                <strong>실제 모의계좌 월수익 측정</strong>
                <span>
                  일별 순자산{' '}
                  {data.brokerPaperSafety.performance.dailySnapshots}
                  회 · 종료 월{' '}
                  {data.brokerPaperSafety.performance.completedMonths}
                  개 · 검증 가능 월{' '}
                  {data.brokerPaperSafety.performance.qualifiedMonths}개
                </span>
              </div>
              <p>
                KIS 현금과 보유주식 평가액을 합산합니다. 월초·월말과 15일 이상의
                평일 기록, 7일 이하 공백, 전 구간 계좌 대사 일치를 모두 만족한
                달만 수익률 근거로 인정합니다.
              </p>
              <div className="broker-paper-performance-grid">
                {data.brokerPaperSafety.performance.accounts.map((account) => (
                  <article key={account.accountId}>
                    <strong>
                      {account.currency === 'KRW' ? '국내 KRW' : '미국 USD'}
                    </strong>
                    <span>
                      {account.valuationReady &&
                      account.latestEquity !== null &&
                      account.currency
                        ? `최근 순자산 ${money(account.latestEquity, account.currency)}`
                        : '평가액 수집 대기'}
                    </span>
                    <span>
                      일별 {account.dailySnapshots}회 · 이번 달{' '}
                      {account.collectingMonth.observedDays}일 · 검증 월{' '}
                      {account.qualifiedMonthCount}개
                    </span>
                    {account.latestQualifiedMonth?.returnPct !== null &&
                    account.latestQualifiedMonth ? (
                      <span>
                        최근 검증 {account.latestQualifiedMonth.month} · 수익률{' '}
                        {account.latestQualifiedMonth.returnPct > 0 ? '+' : ''}
                        {account.latestQualifiedMonth.returnPct.toFixed(2)}% ·
                        최대낙폭{' '}
                        {account.latestQualifiedMonth.maxDrawdownPct.toFixed(2)}
                        %
                      </span>
                    ) : (
                      <span>첫 완전한 월이 끝날 때까지 수집 중</span>
                    )}
                  </article>
                ))}
              </div>
            </div>
            <div className="broker-paper-accounts">
              {data.brokerPaperSafety.accounts.length === 0 && (
                <p>
                  KIS 계좌 관측값을 아직 받지 못했습니다. 연결 상태를 확인해
                  주세요.
                </p>
              )}
              {data.brokerPaperSafety.accounts.map((account) => (
                <article key={account.accountId}>
                  <div>
                    <strong>
                      {account.currency === 'KRW' ? '국내 KRW' : '미국 USD'}
                    </strong>
                    <span>
                      보유 {account.positions} · 미체결 {account.openOrders} ·
                      당일 체결 {account.executions}
                      {account.unknownOrders > 0
                        ? ` · 원인 불명 ${account.unknownOrders}`
                        : ''}
                    </span>
                  </div>
                  <span>
                    {account.baselineAt
                      ? account.reconciliationStatus === 'matched'
                        ? '대사 일치'
                        : account.reconciliationStatus === 'operational'
                          ? '거래 대사 확인 · 비용 확인 중'
                          : account.reconciliationStatus === 'checking'
                            ? '금액 재확인 · 주문 잠시 대기'
                            : '대사 확인 필요'
                      : account.cleanForBaseline && account.observationFresh
                        ? '기준점 승인 필요'
                        : !account.observationFresh
                          ? '최신 계좌 조회 필요'
                          : '계좌를 먼저 비워야 함'}
                  </span>
                  {!account.baselineAt && (
                    <Button
                      variant="outline"
                      disabled={
                        busy ||
                        !account.cleanForBaseline ||
                        !account.observationFresh
                      }
                      onClick={() =>
                        void act('broker_baseline', {
                          accountId: account.accountId,
                          actor: 'local-owner',
                          reason:
                            '전용 모의계좌의 보유·당일 체결·외부 미체결 0건을 화면에서 확인함',
                        })
                      }
                    >
                      빈 계좌 기준점 승인
                    </Button>
                  )}
                  {account.resolvableUnknownCancelOrderIds?.[0] && (
                    <Button
                      variant="outline"
                      disabled={
                        busy ||
                        !account.observationFresh ||
                        account.openOrders !== 0 ||
                        account.reconciliationStatus !== 'blocked'
                      }
                      onClick={() =>
                        void act('broker_resolve_unknown_cancel', {
                          clientOrderId:
                            account.resolvableUnknownCancelOrderIds[0],
                          actor: 'local-owner',
                          reason:
                            '최신 KIS 조회에서 해당 주문이 미체결 목록에 없고 취소 주문 1건 외의 대사 차이가 없음을 화면에서 확인함',
                        })
                      }
                    >
                      확인된 취소 주문 마감
                    </Button>
                  )}
                </article>
              ))}
            </div>
            {data.brokerPaperSafety.killSwitches.length > 0 && (
              <div className="broker-paper-switches">
                <strong>활성 비상정지</strong>
                {data.brokerPaperSafety.killSwitches.map((item) => {
                  const account = data.brokerPaperSafety?.accounts.find(
                    (candidate) => candidate.accountId === item.id,
                  );
                  const allMatched =
                    data.brokerPaperSafety!.accounts.length > 0 &&
                    data.brokerPaperSafety!.accounts.every(
                      (candidate) =>
                        (candidate.reconciliationStatus === 'matched' ||
                          candidate.reconciliationTradingReady === true) &&
                        candidate.observationFresh &&
                        candidate.unknownOrders === 0,
                    );
                  const recovered =
                    item.scope === 'account'
                      ? data.brokerPaperSafety!.readiness.brokerConnected &&
                        data.brokerPaperSafety!.readiness.approvedMarketData &&
                        data.brokerPaperSafety!.readiness.accountReadReady &&
                        (account?.reconciliationStatus === 'matched' ||
                          account?.reconciliationTradingReady === true) &&
                        account.observationFresh &&
                        account.unknownOrders === 0
                      : ['system', 'strategy'].includes(item.scope)
                        ? data.brokerPaperSafety!.readiness.brokerConnected &&
                          data.brokerPaperSafety!.readiness
                            .approvedMarketData &&
                          data.brokerPaperSafety!.readiness.accountReadReady &&
                          allMatched
                        : false;
                  return (
                    <article key={`${item.scope}:${item.id ?? 'all'}`}>
                      <span>{item.reason}</span>
                      <Button
                        variant="outline"
                        disabled={busy || !recovered}
                        onClick={() =>
                          void act('broker_release_kill_switch', {
                            scope: item.scope,
                            ...(item.id ? { targetId: item.id } : {}),
                            actor: 'local-owner',
                            reason:
                              '화면에서 KIS 연결과 계좌 대사가 복구됐음을 확인함',
                          })
                        }
                      >
                        복구 확인 후 해제
                      </Button>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}
      {data?.outages?.[0] && (
        <output className="trading-warning">
          최근 중단: {datedTime(data.outages[0].from)} ~{' '}
          {datedTime(data.outages[0].to)} (
          {outageLength(data.outages[0].minutes)}) 동안 시세가 들어오지
          않았습니다. 그 구간의 신호와 청산은 소급 체결하지 않으므로, 이 계좌의
          성과는 중단 구간과 분리해서 읽어야 합니다.
          {data.uptime && (
            <>
              {' '}
              {datedTime(data.uptime.since)}부터 가동률{' '}
              {data.uptime.uptimePct.toFixed(2)}% · 중단{' '}
              {data.uptime.outageCount}회{' '}
              {outageLength(data.uptime.downtimeMinutes)}.
            </>
          )}
        </output>
      )}
      {error && (
        <div className="trading-error" role="alert">
          {error}
          {data && ' · 아래 값은 마지막으로 수신한 상태입니다.'}
        </div>
      )}
      {actionError && (
        <div className="trading-error" role="alert">
          {actionError}
        </div>
      )}
      {notice && <output className="trading-notice">{notice}</output>}
      <section
        className="trading-accounts"
        aria-label={`${focusAccount?.name ?? '선택한 계좌'} 잔액과 보유 현황`}
      >
        {(['KRW', 'USD'] as const).map((currency) => {
          const account = focusAccount?.accounts.find(
            (item) => item.currency === currency,
          );
          const pnl = account?.pnl ?? 0;
          return (
            <article className="trading-account" key={currency}>
              <div className="trading-account-top">
                <span>
                  <Wallet size={17} />
                  {focusAccount?.name ?? '계좌'} ·{' '}
                  {currency === 'KRW' ? '한국 주식' : '미국 주식'}
                </span>
                <span>{currency}</span>
              </div>
              <p className="trading-account-value-label">
                총자산 · 현금 + 주식 평가액
              </p>
              <strong>{account ? money(account.equity, currency) : '—'}</strong>
              <div className="trading-account-bottom">
                <span
                  className={pnl < 0 ? 'trading-negative' : 'trading-positive'}
                >
                  수익률 {account ? returnRate(account) : '—'} · 총 손익{' '}
                  {account
                    ? `${pnl >= 0 ? '+' : ''}${money(pnl, currency)}`
                    : '—'}
                </span>
                <span>
                  현금 {account ? money(account.cash, currency) : '—'}
                </span>
              </div>
              {account?.blocked && (
                <p className="trading-negative">
                  일일 손실 한도 도달 · 신규 매수 중단
                </p>
              )}
            </article>
          );
        })}
        <article className="trading-account trading-active-account">
          <div className="trading-account-top">
            <span>
              <Activity size={17} />
              보유·주문 현황
            </span>
            <span>{focusAccount?.name ?? '—'}</span>
          </div>
          <p className="trading-account-value-label">지금 보유한 종목</p>
          <strong>
            {focusAccount?.positions ?? 0}
            <small> 종목</small>
          </strong>
          <div className="trading-account-bottom">
            <span>
              한국 {focusHoldings.KRW} / {focusMaxPositions} · 미국{' '}
              {focusHoldings.USD} / {focusMaxPositions}
            </span>
            <span>
              대기 주문 {focusAccount?.pending ?? 0}건 · 누적 체결{' '}
              {focusAccount?.orderCount ?? 0}건
            </span>
          </div>
        </article>
        <article className="trading-account trading-risk-summary">
          <div className="trading-account-top">
            <span>
              <ShieldCheck size={18} />
              운용 규칙
            </span>
            <span>모의 자금</span>
          </div>
          <ul className="trading-rule-list">
            {focusRules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
        </article>
      </section>
      <AccountSwitcher
        accounts={resultAccounts}
        active={selectedAccount}
        onSelect={setActiveAccount}
      />
      <ExecutionStatus
        data={data}
        connectionError={!!error}
        feedStale={feedStale}
      />
      <section
        className="trading-panel trading-results"
        aria-label="계좌별 수익률"
      >
        <div className="trading-panel-heading">
          <div>
            <h2>계좌별 수익률과 거래</h2>
            <p>
              계좌마다 별도의 가상 자금으로 운용합니다. 위 요약 카드는 선택한
              계좌 기준입니다.
            </p>
          </div>
          <span>전체 체결 {data ? totalOrderCount : '—'}건</span>
        </div>
        {showArchivedRows &&
          data &&
          data.orderCount === 0 &&
          comparisonOrderCount > 0 && (
            <p className="trading-results-empty">
              주 모의계좌는 체결 0건으로 초기 현금을 유지하고 있습니다. 독립
              계좌에서 체결된 {comparisonOrderCount}건은 해당 계좌의 현금과 보유
              주식에 반영되며, 주 모의계좌 잔액은 바뀌지 않습니다.
            </p>
          )}
        {data && totalOrderCount === 0 && (
          <p className="trading-results-empty">
            아직 매수·매도가 체결되지 않아 수익률은 0.00%입니다. 시세 확인과
            관망 판단은 거래 실적에 포함되지 않습니다. 위 현재 주문 상태에서
            미체결 사유를 확인할 수 있습니다.
          </p>
        )}
        <div className="trading-results-scroll">
          <table className="trading-results-table">
            <caption className="sr-only">
              주 계좌와 비교 계좌의 통화별 수익률 및 체결 현황
            </caption>
            <thead>
              <tr>
                <th scope="col">계좌</th>
                <th scope="col">운용 구분</th>
                <th scope="col">한국 주식 · KRW</th>
                <th scope="col">미국 주식 · USD</th>
                <th scope="col">체결</th>
                <th scope="col">보유</th>
                <th scope="col">대기 주문</th>
              </tr>
            </thead>
            <tbody>
              {tableAccounts.map((result) => (
                <tr key={result.id}>
                  <th scope="row">
                    {result.name}
                    <small>
                      {result.status === 'running'
                        ? '자동매매 실행 중'
                        : result.status === 'paused'
                          ? '일시정지'
                          : '실행 중단'}
                    </small>
                  </th>
                  <td>
                    <span className={`trading-horizon ${result.horizon}`}>
                      {horizonLabel(result.horizon)}
                    </span>
                    <small>
                      {portfolioLabel(result.portfolioId, result.horizon)}
                    </small>
                  </td>
                  {(['KRW', 'USD'] as const).map((currency) => {
                    const account = result.accounts.find(
                      (item) => item.currency === currency,
                    );
                    return (
                      <td key={currency}>
                        <strong
                          className={
                            account && account.pnl < 0
                              ? 'trading-negative'
                              : 'trading-positive'
                          }
                        >
                          {account ? returnRate(account) : '—'}
                        </strong>
                        <small>
                          손익 {account ? money(account.pnl, currency) : '—'}
                        </small>
                        <small>
                          자산 {account ? money(account.equity, currency) : '—'}
                        </small>
                        <small>
                          현금 {account ? money(account.cash, currency) : '—'}
                        </small>
                        <small>
                          주식 평가액{' '}
                          {account
                            ? money(account.equity - account.cash, currency)
                            : '—'}
                        </small>
                        {account?.blocked && (
                          <small className="trading-negative">
                            일일 손실 한도 · 신규 매수 중단
                          </small>
                        )}
                      </td>
                    );
                  })}
                  <td>{result.orderCount}건</td>
                  <td>{result.positions}종목</td>
                  <td>{result.pending}건</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {archivedCount > 0 && (
          <button
            type="button"
            className="trading-results-toggle"
            aria-expanded={showArchivedRows}
            onClick={() => setShowArchivedRows((shown) => !shown)}
          >
            {showArchivedRows
              ? '보관된 계좌 접기'
              : `보관된 계좌 ${archivedCount}개 펼치기 · 검증에서 탈락한 이전 전략`}
          </button>
        )}
        <p className="trading-results-note">
          수익률 = 초기 자금 대비 현재 총손익. 보유 주식 평가손익과 수수료 포함
          · 계좌와 통화별로 독립 계산합니다. 거래 내역에서는 계좌를 선택해
          매수·매도 사유를 확인할 수 있습니다. 체결은 매수와 매도를 각각 1건으로
          집계하며, 보유 건수는 같은 종목도 계좌마다 따로 셉니다.
        </p>
      </section>
      <TradingCharts data={data} />
      <UniversePanel data={data} />
      <ResearchPanels data={data} />
      <EventIntelligencePanel data={data} />
      <WeeklyReviewPanel data={data} busy={busy} onAction={act} />
      <section className="trading-panel trading-recommendations-panel">
        <div className="trading-panel-heading">
          <div>
            <h2>직접 확인할 추천</h2>
            <p>
              자동 승격 근거가 부족하지만 기술 조건을 통과한 후보입니다. 승인을
              눌러도 즉시 주문하지 않고 새 시세에서 다시 검사합니다.
            </p>
          </div>
          <span>
            검토 대기{' '}
            {
              recommendations.filter((item) =>
                ['pending', 'held'].includes(item.status),
              ).length
            }
            건{' · '}공시{' '}
            {data?.eventCoverage?.status === 'connected' ? '연결' : '확인 필요'}
          </span>
        </div>
        {data?.recommendationPerformance && (
          <div className="trading-recommendation-performance">
            <span>
              종료 표본 <b>{data.recommendationPerformance.count}건</b>
            </span>
            <span>
              평균{' '}
              <b>
                {data.recommendationPerformance.averageR == null
                  ? '표본 대기'
                  : `${data.recommendationPerformance.averageR.toFixed(2)}R`}
              </b>
            </span>
            <span>
              손익비{' '}
              <b>
                {data.recommendationPerformance.count === 0
                  ? '표본 대기'
                  : typeof data.recommendationPerformance.profitFactor ===
                        'number' &&
                      Number.isFinite(
                        data.recommendationPerformance.profitFactor,
                      )
                    ? data.recommendationPerformance.profitFactor.toFixed(2)
                    : '손실 0'}
              </b>
            </span>
            <span>
              추적 중 <b>{data.recommendationPerformance.open}건</b>
            </span>
            <span>
              승률 95% 범위{' '}
              <b>
                {confidenceRange(
                  data.recommendationPerformance.winRateLow95,
                  data.recommendationPerformance.winRateHigh95,
                )}
              </b>
            </span>
            <span>
              최대 낙폭{' '}
              <b>{data.recommendationPerformance.maxDrawdownR.toFixed(2)}R</b>
            </span>
            <span>
              비용 2배 누적{' '}
              <b>
                {data.recommendationPerformance.doubleCostTotalR.toFixed(2)}R
              </b>
            </span>
            <p>{data.recommendationPerformance.claim}</p>
          </div>
        )}
        {data?.recommendationPerformance && (
          <div className="trading-monthly-stability">
            <div>
              <h3>월수익 판단 준비</h3>
              <p>
                자동 승격과 월 안정성은 다른 판정입니다. 최소 6개 완료
                월·400건·2개 국면 전에는 월수익 범위를 표시하지 않습니다.
              </p>
            </div>
            {validationScopes.length ? (
              <div className="trading-monthly-stability-list">
                {validationScopes.map((evidence) => {
                  const stability = evidence.monthlyStability;
                  const strategyName =
                    data.strategies?.find(
                      (strategy) => strategy.id === evidence.strategyId,
                    )?.name ?? evidence.strategyId;
                  return (
                    <article key={evidence.evidenceKey}>
                      <div>
                        <b>
                          {strategyName} · {evidence.market}
                        </b>
                        <span>
                          {monthlyStabilityLabel(stability.status)} · 완료{' '}
                          {stability.completedMonths}개월 ·{' '}
                          {stability.closedTrades}건 · {stability.regimes}개
                          국면
                        </span>
                      </div>
                      {stability.ready && (
                        <strong>
                          월 평균 95% {stability.meanMonthlyRLow95?.toFixed(2)}~
                          {stability.meanMonthlyRHigh95?.toFixed(2)}R
                        </strong>
                      )}
                      <p>{stability.claim}</p>
                    </article>
                  );
                })}
              </div>
            ) : (
              <p className="trading-muted">
                전략·시장별 완결 표본이 아직 없어 월수익을 추정하지 않습니다.
              </p>
            )}
          </div>
        )}
        {data?.autoPaperPerformance && (
          <div className="trading-auto-paper-summary">
            <div>
              <h3>승격 후 자동 모의매매</h3>
              <p>
                검증 기준을 모두 통과한 전략만 다음 완성 분봉에서 다시 확인한 뒤
                별도 원장에 가상 체결합니다. KIS 모의계좌까지 승인된 경우에만
                같은 거래 ID로 모의주문을 연결하며 실계좌는 바뀌지 않습니다.
              </p>
            </div>
            <div className="trading-recommendation-performance">
              <span>
                진입 대기 <b>{data.autoPaperPerformance.awaitingEntry}건</b>
              </span>
              <span>
                보유 추적 <b>{data.autoPaperPerformance.open}건</b>
              </span>
              <span>
                종료 표본 <b>{data.autoPaperPerformance.count}건</b>
              </span>
              <span>
                평균{' '}
                <b>
                  {data.autoPaperPerformance.averageR == null
                    ? '표본 대기'
                    : `${data.autoPaperPerformance.averageR.toFixed(2)}R`}
                </b>
              </span>
              <span>
                최대 낙폭{' '}
                <b>{data.autoPaperPerformance.maxDrawdownR.toFixed(2)}R</b>
              </span>
              <p>{data.autoPaperPerformance.claim}</p>
            </div>
            {!!autoPaperTrades.length && (
              <ul className="trading-auto-paper-list">
                {autoPaperTrades.slice(0, 3).map((trade) => (
                  <li key={trade.id}>
                    <b>{trade.name}</b> ·{' '}
                    {trade.status === 'awaiting_entry'
                      ? '다음 분봉 재검증 대기'
                      : trade.status === 'open'
                        ? `${trade.quantity}주 가상 체결 · 결과 추적 중`
                        : trade.status === 'closed'
                          ? `${trade.outcome?.exitKind ?? '종료'} · ${trade.outcome?.r?.toFixed(2) ?? '—'}R${trade.outcome?.intrabarAmbiguous ? ' · 분봉 내 순서 불명, 손절 우선 계산' : ''}`
                          : trade.status === 'ambiguous'
                            ? '분봉 내 순서 불명 · 통계 제외'
                            : (trade.closeReason ?? '진입 취소')}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
        <div className="trading-recommendation-grid">
          {visibleRecommendations.map((recommendation) => (
            <article
              className={`trading-recommendation ${recommendation.status}`}
              key={recommendation.id}
            >
              <div className="trading-recommendation-title">
                <div>
                  <h3>{recommendation.name}</h3>
                  <span>
                    {recommendation.symbol} · {recommendation.setup}
                  </span>
                </div>
                <strong>{recommendation.latestScore.toFixed(0)}점</strong>
              </div>
              <div className="trading-recommendation-plan">
                <span>
                  판단가{' '}
                  <b>{money(recommendation.price, recommendation.currency)}</b>
                </span>
                <span>
                  계획 진입{' '}
                  <b>
                    {recommendation.plan
                      ? money(
                          recommendation.plan.entryPrice,
                          recommendation.currency,
                        )
                      : '계산 대기'}
                  </b>
                </span>
                <span>
                  진입 기준{' '}
                  <b>
                    {recommendation.plan?.triggerPrice
                      ? money(
                          recommendation.plan.triggerPrice,
                          recommendation.currency,
                        )
                      : '별도 기준 없음'}
                  </b>
                </span>
                <span>
                  손절{' '}
                  <b>
                    {recommendation.plan
                      ? money(
                          recommendation.plan.stopPrice,
                          recommendation.currency,
                        )
                      : '계산 대기'}
                  </b>
                </span>
                <span>
                  무효화{' '}
                  <b>
                    {recommendation.plan
                      ? money(
                          recommendation.plan.invalidationPrice ??
                            recommendation.plan.stopPrice,
                          recommendation.currency,
                        )
                      : '계산 대기'}
                  </b>
                </span>
                <span>
                  목표{' '}
                  <b>
                    {recommendation.plan
                      ? money(
                          recommendation.plan.targetPrice,
                          recommendation.currency,
                        )
                      : '계산 대기'}
                  </b>
                </span>
                <span>
                  최대 <b>{recommendation.plan?.maxQuantity ?? 0}주</b>
                </span>
              </div>
              <p className="trading-muted">
                승인하더라도 즉시 진입하지 않습니다. 다음 새 시세에서 전략·시장·
                공시 조건과 무효화 가격을 다시 통과해야 shadow 진입으로
                기록됩니다.
              </p>
              <p className="trading-muted">
                {recommendation.status === 'pending'
                  ? `추천 유효 ${datedTime(recommendation.expiresAt)}까지`
                  : recommendation.status === 'held'
                    ? '사용자 확인 보류'
                    : recommendation.status === 'approved_pending_revalidation'
                      ? '승인 기록 · 다음 새 시세 재검증 대기'
                      : (recommendation.closeReason ?? '검토 기록 완료')}
              </p>
              {recommendation.outcome && (
                <p className="trading-muted">
                  사후 추적:{' '}
                  {recommendation.outcome.status === 'awaiting_entry'
                    ? '새 완성 분봉 확인 후 관측 가격 체결 대기'
                    : recommendation.outcome.status === 'unfilled'
                      ? '다음 분봉에서 신호가 유지되지 않아 미체결 · 통계 제외'
                      : recommendation.outcome.status === 'open'
                        ? `${recommendation.outcome.observedBars ?? 0}개 분봉 관찰 중`
                        : recommendation.outcome.status === 'ambiguous'
                          ? '같은 분봉에서 손절·목표가 함께 닿아 통계 제외'
                          : `${recommendation.outcome.exitKind ?? '종료'} · ${
                              recommendation.outcome.r?.toFixed(2) ?? '—'
                            }R${
                              recommendation.outcome.intrabarAmbiguous
                                ? ' · 분봉 내 순서 불명, 손절 우선 계산'
                                : ''
                            }${
                              recommendation.outcome.excessReturn != null
                                ? ` · 지수 대비 ${(recommendation.outcome.excessReturn * 100).toFixed(2)}%p`
                                : ''
                            }`}
                </p>
              )}
              <details className="trading-evidence">
                <summary>자동으로 보내지 않은 이유</summary>
                <ul>
                  {recommendation.reasons.slice(0, 6).map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
                <p>{recommendation.scoreMeaning}</p>
              </details>
              {['pending', 'held'].includes(recommendation.status) && (
                <div className="trading-recommendation-actions">
                  <Button
                    disabled={
                      busy ||
                      feedStale ||
                      !hasFreshMinute(data, recommendation.symbol, checkedAt)
                    }
                    onClick={() =>
                      void act('review', {
                        recommendationId: recommendation.id,
                        verdict: 'approve',
                      })
                    }
                  >
                    승인 기록
                  </Button>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() =>
                      void act('review', {
                        recommendationId: recommendation.id,
                        verdict: 'hold',
                      })
                    }
                  >
                    보류
                  </Button>
                  <Button
                    variant="destructive"
                    disabled={busy}
                    onClick={() =>
                      void act('review', {
                        recommendationId: recommendation.id,
                        verdict: 'reject',
                      })
                    }
                  >
                    거절
                  </Button>
                </div>
              )}
            </article>
          ))}
          {!visibleRecommendations.length && (
            <div className="trading-empty compact">
              현재 직접 확인할 추천이 없습니다. 조건을 통과한 종목만 여기에
              나타납니다.
            </div>
          )}
        </div>
        <p className="trading-results-note">
          직접 확인 추천은 분리된 shadow 원장에만 기록되며 사용자의
          승인·보류·거절은 주문을 만들지 않습니다. 자동 모의매매도 먼저 같은
          원장에 기록하고, 모든 승격·계좌 대사 조건을 통과한 경우에만 KIS
          모의주문으로 이어집니다.
        </p>
      </section>
      <section className="trading-panel trading-market-panel">
        <div className="trading-panel-heading">
          <div>
            <h2>실제 종목과 판단 근거</h2>
            <p>
              전체 시장에서 추린 후보와 기존 보유·대기 종목입니다. 조건이 맞아도
              위험 한도를 통과해야 매수합니다.
            </p>
          </div>
          <span>{data?.instruments?.length ?? 0}종목 분석 · 약 60초 간격</span>
        </div>
        <div className="trading-instruments">
          {data?.instruments
            ?.slice(0, showAllCandidates ? undefined : 8)
            .map((instrument) => (
              <article className="trading-instrument" key={instrument.symbol}>
                <div className="trading-instrument-top">
                  <div>
                    <h3>{instrument.name}</h3>
                    <span>
                      {instrument.symbol} · {instrument.market}
                    </span>
                  </div>
                  <span className={`trading-feed-state ${instrument.state}`}>
                    {
                      {
                        ready: '시세 수신',
                        closed: '장 종료',
                        stale: '시세 지연',
                        error: '연결 오류',
                      }[instrument.state]
                    }
                  </span>
                </div>
                <strong className="trading-market-price">
                  {instrument.price != null
                    ? money(instrument.price, instrument.currency)
                    : '—'}
                </strong>
                <p className="trading-market-time">
                  시세 {datedTime(instrument.at)}
                  <br />
                  수신 {datedTime(instrument.receivedAt)}
                </p>
                {instrument.assessment.decisionRoute && (
                  <div
                    className={`trading-decision-route ${decisionRouteClass(instrument.assessment.decisionRoute.route)}`}
                  >
                    <div>
                      <strong>
                        {decisionRouteLabel(
                          instrument.assessment.decisionRoute.route,
                        )}
                      </strong>
                      <span>
                        자동 적합도{' '}
                        {instrument.assessment.decisionRoute.score.toFixed(0)}점
                      </span>
                    </div>
                    <p>
                      {instrument.assessment.decisionRoute.route === 'BLOCK'
                        ? instrument.assessment.decisionRoute.hardBlocks[0]
                        : instrument.assessment.decisionRoute.route === 'REVIEW'
                          ? '조건은 확인됐지만 자동 승격 근거가 부족해 직접 확인이 필요합니다.'
                          : instrument.assessment.decisionRoute.route ===
                              'AUTO_PAPER'
                            ? '사전 검증 기준을 통과한 자동 모의매매 후보입니다.'
                            : '진입 조건이 완성될 때까지 관찰합니다.'}
                    </p>
                    <small>
                      이 점수는 예상 승률이 아닙니다 · 현재 shadow 판단
                    </small>
                  </div>
                )}
                {instrument.indicators && (
                  <div className="trading-market-metrics">
                    <span>
                      20일 평균{' '}
                      <b>
                        {money(
                          instrument.indicators.sma20,
                          instrument.currency,
                        )}
                      </b>
                    </span>
                    <span>
                      60일 평균{' '}
                      <b>
                        {money(
                          instrument.indicators.sma60,
                          instrument.currency,
                        )}
                      </b>
                    </span>
                    <span>
                      확정 거래량{' '}
                      <b>{instrument.indicators.volumeRatio.toFixed(2)}배</b>
                    </span>
                  </div>
                )}
                {instrument.features && (
                  <p className="trading-muted">
                    ATR {instrument.features.atr14?.toFixed(2) ?? '—'} · 20일
                    상대강도{' '}
                    {instrument.assessment.relativeStrength?.toFixed(2) ?? '—'}
                    %p
                    <br />
                    52주 고점 대비{' '}
                    {instrument.features.distanceHigh252Pct?.toFixed(2) ?? '—'}%
                  </p>
                )}
                <p className="trading-muted">
                  선별: {instrument.selectionReason ?? '기존 추적 종목'}
                </p>
                <p
                  className={
                    instrument.assessment.eligible
                      ? 'trading-positive'
                      : 'trading-muted'
                  }
                >
                  {instrument.state !== 'ready'
                    ? instrument.detail
                    : instrument.assessment.eligible
                      ? `${instrument.assessment.setup ?? '조건 충족'} · 위험 한도 확인 후 진입 후보`
                      : `${instrument.assessment.regime?.label ?? '조건 미충족'} · 관망`}
                </p>
                <details className="trading-evidence">
                  <summary>조건별 근거 확인</summary>
                  <ul>
                    {instrument.assessment.checks.map((check) => (
                      <li key={check.label}>
                        <span
                          className={
                            check.passed
                              ? 'trading-positive'
                              : 'trading-negative'
                          }
                        >
                          {check.passed ? '통과' : '미충족'}
                        </span>{' '}
                        {check.label}
                        <strong>{check.value}</strong>
                      </li>
                    ))}
                  </ul>
                  <p>{instrument.detail}</p>
                  <p>
                    거래량·평균가격 기준{' '}
                    {instrument.indicators?.asOf ?? '자료 없음'} · LLM 미사용
                  </p>
                  {instrument.sourceUrl && (
                    <a
                      href={instrument.sourceUrl}
                      target="_blank"
                      rel="noreferrer"
                    >
                      원본 시세 ↗
                    </a>
                  )}
                </details>
                {instrument.assessment.decisionRoute && (
                  <details className="trading-evidence">
                    <summary>자동·추천 판단 점수 확인</summary>
                    <ul>
                      {instrument.assessment.decisionRoute.components.map(
                        (item) => (
                          <li key={item.key}>
                            {item.label}
                            <strong>
                              {item.score.toFixed(0)} / {item.max}점
                            </strong>
                            {!!item.reasons.length && (
                              <span>{item.reasons.join(' · ')}</span>
                            )}
                          </li>
                        ),
                      )}
                    </ul>
                    <p>
                      정책 {instrument.assessment.decisionRoute.policyVersion} ·
                      5분 뒤에는 새 시세로 다시 판단합니다.
                    </p>
                  </details>
                )}
                <EventDetails intelligence={instrument.eventIntelligence} />
                {instrument.eventRisk && (
                  <details className="trading-evidence">
                    <summary>
                      {eventRiskLabel(instrument.eventRisk.status)}
                    </summary>
                    <ul>
                      {instrument.eventRisk.reasons.map((reason) => (
                        <li key={reason}>{reason}</li>
                      ))}
                    </ul>
                    {!!instrument.eventRisk.officialItems.length && (
                      <>
                        {instrument.eventRisk.officialItems.map((item) => (
                          <p key={item.id}>
                            {item.url ? (
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {item.title} ↗
                              </a>
                            ) : (
                              item.title
                            )}
                          </p>
                        ))}
                      </>
                    )}
                    {!!instrument.eventRisk.trustedNewsItems?.length && (
                      <>
                        {instrument.eventRisk.trustedNewsItems.map((item) => (
                          <p key={item.id}>
                            {item.url ? (
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noreferrer"
                              >
                                {item.title} ↗
                              </a>
                            ) : (
                              item.title
                            )}{' '}
                            · {item.source} · {item.trustLabel} ·{' '}
                            {newsMatchLabel(item.matchBasis)}
                          </p>
                        ))}
                      </>
                    )}
                    <p>
                      공식 OpenDART·SEC 중대 공시 하드 차단 · 신뢰 언론 보도는
                      자동매매를 멈추고 검토로 전환 · 미검증 뉴스{' '}
                      {instrument.eventRisk.unverifiedNewsCount}건과
                      시각·만료·중복 제외{' '}
                      {instrument.eventRisk.ignoredNewsCount ?? 0}건은 참고 전용
                    </p>
                  </details>
                )}
                {!!instrument.relatedNews?.length && (
                  <details className="trading-evidence">
                    <summary>
                      관련 실제 뉴스·공시 {instrument.relatedNews.length}건
                    </summary>
                    <p>
                      공식 공시의 중대 위험만 차단합니다. 최근 신뢰 언론 보도는
                      사람 검토로 전환하지만 일반 뉴스와 긍정 공시는 매수
                      가중치에 사용하지 않습니다.
                    </p>
                    {instrument.relatedNews.map((news) => (
                      <p key={news.id}>
                        {news.url ? (
                          <a href={news.url} target="_blank" rel="noreferrer">
                            {news.title} ↗
                          </a>
                        ) : (
                          news.title
                        )}
                      </p>
                    ))}
                  </details>
                )}
              </article>
            ))}
          {!data?.instruments?.length && (
            <div className="trading-empty compact">
              실제 종목의 가격 이력을 처음 수집하고 있습니다. 데이터가 없으면
              거래하지 않습니다.
            </div>
          )}
        </div>
        {(data?.instruments?.length ?? 0) > 8 && (
          <button
            className="trading-text-button"
            onClick={() => setShowAllCandidates((v) => !v)}
          >
            {showAllCandidates
              ? '상위 8개만 보기'
              : `분석 중인 ${data?.instruments?.length}종목 모두 보기`}
          </button>
        )}
      </section>
      {!!allPendingOrders.length && (
        <section className="trading-panel trading-pending">
          <div className="trading-panel-heading">
            <div>
              <h2>새 시세를 기다리는 주문</h2>
              <p>
                판단 시점보다 늦은 시장 시각의 새 시세가 들어오면 조건을 다시
                확인합니다.
              </p>
            </div>
            <span>{allPendingOrders.length}건</span>
          </div>
          {allPendingOrders.map((order) => (
            <p key={`${order.accountId}-${order.id}`}>
              <strong>
                {order.symbol} · {order.side === 'buy' ? '매수' : '매도'} 대기
              </strong>
              <span>
                {order.accountName} · {horizonLabel(order.horizon)} ·{' '}
                {order.reason} · 판단 {datedTime(order.createdAt)}
              </span>
            </p>
          ))}
        </section>
      )}
      <div className="trading-grid">
        <div className="trading-main-column">
          {data && (
            <RiskEnginePanel
              config={data.config}
              sizing={latestSizing(data)}
              riskBudgets={data.riskBudgets}
            />
          )}
          <section className="trading-panel">
            <div className="trading-panel-heading">
              <div>
                <h2>주 모의계좌 자동 판단 기록</h2>
                <p>주 계좌의 신호별 실행·관망 사유를 기록합니다.</p>
              </div>
              <span className="trading-muted">실제 데이터 · 규칙 기반</span>
            </div>
            {!data?.events.length ? (
              <div className="trading-empty">
                <Bot size={30} />
                <strong>자동 매매 판단을 기다립니다.</strong>
                <p>실제 시세를 확인한 뒤 자동 모의매매를 시작해 보세요.</p>
              </div>
            ) : (
              <div className="trading-event-list">
                {data.events.slice(0, 8).map((event) => (
                  <article className="trading-event" key={event.id}>
                    <span className={`trading-decision ${event.decision}`}>
                      {event.decision === 'buy'
                        ? '매수'
                        : event.decision === 'exit'
                          ? '청산'
                          : '관망'}
                    </span>
                    <div>
                      <div className="trading-event-meta">
                        {event.name} · {event.kind} · {time(event.observedAt)}
                      </div>
                      <h3>{event.title}</h3>
                      <p>{event.reason}</p>
                      <EvidenceDetails evidence={event.evidence} />
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
          <HoldingsPanel
            positions={allPositions}
            accounts={visibleAccounts}
            updatedAt={data?.updatedAt}
          />
          <section className="trading-panel">
            <div className="trading-panel-heading">
              <div>
                <h2>모의 체결 내역</h2>
                <p>주 계좌와 비교 계좌의 매수·매도, 사유와 비용</p>
              </div>
              <span>총 {visibleOrderCount}건 · 최근 12건</span>
            </div>
            <div
              className="trading-order-filters"
              aria-label="거래 내역 계좌 선택"
            >
              {[{ id: 'all', name: '전체 계좌' }, ...resultAccounts].map(
                (account) => (
                  <button
                    key={account.id}
                    aria-pressed={selectedAccount === account.id}
                    onClick={() => setActiveAccount(account.id)}
                  >
                    {account.name}
                  </button>
                ),
              )}
            </div>
            {!visibleOrders.length ? (
              <div className="trading-empty compact">
                <strong>
                  {visibleOrderCount
                    ? '최근 체결 내역을 불러오지 못했습니다.'
                    : '아직 체결된 매수·매도가 없습니다.'}
                </strong>
                <p>
                  조건이 맞으면 자동 주문하고, 이후 새 시세로 체결되면 이곳에
                  계좌·종목·수량·가격·시간을 기록합니다. 매수 전 관망 판단은
                  자동 매매 판단 기록에서 확인할 수 있습니다.
                </p>
              </div>
            ) : (
              <div className="trading-order-list">
                {visibleOrders.map((order) => (
                  <article key={`${order.accountId}-${order.id}`}>
                    <span
                      className={
                        order.side === 'buy'
                          ? 'trading-positive'
                          : 'trading-negative'
                      }
                    >
                      {order.side === 'buy' ? '매수' : '매도'}
                    </span>
                    <div>
                      <p className="trading-order-account">
                        {order.accountName}
                      </p>
                      <strong>
                        {order.name} · {order.quantity}주
                      </strong>
                      <p>
                        {order.reason} · {datedTime(order.filledAt)}
                      </p>
                      <EvidenceDetails evidence={order.evidence} />
                    </div>
                    <div>
                      <strong>{money(order.price, order.currency)}</strong>
                      <p>수수료 {money(order.fee, order.currency)}</p>
                      {order.quote && (
                        <p>체결 근거 시세 {datedTime(order.quote.at)}</p>
                      )}
                    </div>
                  </article>
                ))}
              </div>
            )}
          </section>
        </div>
        <aside className="trading-side-column">
          <section className="trading-panel">
            <div className="trading-panel-heading">
              <div>
                <h2>주 모의계좌 전략 설정</h2>
                <p>주 계좌에 적용 · 단타·스윙·신호 비교 계좌는 별도 설정</p>
              </div>
              <ShieldCheck size={20} />
            </div>
            <form
              className="trading-settings"
              onSubmit={(event) => {
                event.preventDefault();
                void act('configure');
              }}
            >
              {configFields.map((field) => (
                <label key={field.key}>
                  <span>{field.label}</span>
                  <div>
                    <input
                      type="number"
                      aria-label={field.label}
                      required
                      min={field.min}
                      max={field.max}
                      step={field.step ?? 1}
                      disabled={!draft || running || busy}
                      value={
                        draft && Number.isFinite(draft[field.key])
                          ? draft[field.key]
                          : ''
                      }
                      onChange={(event) =>
                        setDraft((previous) =>
                          previous
                            ? {
                                ...previous,
                                [field.key]:
                                  event.target.value === ''
                                    ? NaN
                                    : Number(event.target.value),
                              }
                            : null,
                        )
                      }
                    />
                    <span>{field.unit}</span>
                  </div>
                </label>
              ))}
              <p>
                1bp = 0.01%. 60초마다 실제 시세를 확인합니다. 거래량은 직전 확정
                거래일 / 이전 20일 평균입니다. 최대 보유는 달력상 일수이며,
                설정은 일시정지 후 변경할 수 있습니다.
              </p>
              <p>
                불리한 체결가격은 대형·저변동 종목 기준값입니다. 거래대금이
                적거나 변동성이 큰 종목에는 저유동·고변동 비용 배수까지
                곱해집니다. 상관 클러스터는 업종 코드가 달라도 60일 수익률이
                함께 움직이는 종목을 하나로 묶어 비중을 제한합니다.
              </p>
              <Button
                type="submit"
                variant="outline"
                disabled={!draft || running || busy || !!error}
              >
                설정 저장
              </Button>
            </form>
          </section>
          <section className="trading-panel">
            <div className="trading-panel-heading">
              <div>
                <h2>실제 뉴스·공시 관찰</h2>
                <p>
                  {data?.collector.connected
                    ? '관측소 수집기에 연결됨'
                    : '수집기 연결 대기'}
                </p>
              </div>
              <Activity size={18} />
            </div>
            <div className="trading-live-news">
              <p className="trading-source-note">
                DART·SEC 중대 공시와 주요 발표 전후에는 신규 매수를 보류합니다.
                관련 보도는 내용 검토로 전환하며, 공식 수치·발표 전 확보한
                예상치·가격 반응은 독립 모의 비교에서 검증합니다. AI가 추출한
                후보는 원문 확인 후 별도로 등록해야 합니다.
              </p>
              {data?.collector.items.slice(0, 4).map((item) => (
                <article key={item.id}>
                  <span>{item.source}</span>
                  {item.url ? (
                    <a href={item.url} target="_blank" rel="noreferrer">
                      {item.title}
                      <ArrowUpRight size={15} />
                    </a>
                  ) : (
                    <strong>{item.title}</strong>
                  )}
                </article>
              ))}
              {!data?.collector.items.length && (
                <p>수집된 뉴스가 아직 없습니다.</p>
              )}
            </div>
          </section>
          <section className="trading-panel">
            <div className="trading-panel-heading">
              <div>
                <h2>운용 기록</h2>
                <p>시작·정지·손실 제한·설정 변경</p>
              </div>
            </div>
            <div className="trading-journal">
              {data?.journal.slice(0, 6).map((item) => (
                <p key={item.id}>
                  <time>{time(item.at)}</time>
                  {item.message}
                </p>
              ))}
              {!data?.journal.length && <p>서버 연결 후 기록이 표시됩니다.</p>}
            </div>
          </section>
        </aside>
      </div>
      <footer className="trading-footer">
        실제 시장 데이터: Yahoo Finance 공개 참고 시세(지연 가능). 모의 체결은
        관측 가격에 비용 가정을 적용한 것이며 실제 호가 체결을 보장하지
        않습니다. 전략 수익성은 아직 검증되지 않았습니다. 주식분할 감지 시
        보유분 처리를 보류하며 배당·세금·환전은 손익에 미포함입니다.
        {data?.archivedSimulation && (
          <p>
            이전 가상 시나리오 거래 {data.archivedSimulation.orderCount}건은
            별도로 보관되어 현재 계좌 손익에 포함되지 않습니다.
          </p>
        )}
      </footer>
    </main>
  );
}
