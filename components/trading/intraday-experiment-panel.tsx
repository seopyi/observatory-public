import type { TradingSnapshot } from '@/lib/trading';
import './intraday-experiment.css';

const explanations: Record<string, string> = {
  blocked: '주문 대기',
  submitted: '한투 접수',
  submission_rejected: '주문 거절',
  submission_unknown: '주문 응답 확인 필요',
  broker_order_accepted: '한투 접수 완료 · 체결 조회 대기',
  strategy_research_only: '관측 전용 전략·시장',
  strategy_policy_updated: '전략 버전 갱신 · 이전 후보 종료',
  expired: '기한 만료',
  signal: '진입 후보',
  market_closed: '거래시간 확인',
  quote_error: '시세 확인 실패',
  preflight_timeout: '주문 전 조회 시간 초과',
  selection_changed: '조회 중 후보 조건 변경',
  BROKER_ORDER_READ_DEADLINE: '신호 유효시간 내 브로커 조회 미완료',
  fresh_signal_selection_changed: '조회 중 신호 만료·시장·계좌 조건 변경',
  ask_above_entry_ceiling: '현재 매수호가가 진입 상한을 초과',
  signal_price_drift: '신호 가격 대비 하락 허용범위 초과',
  signal_trigger_invalidated: '매수 근거가 된 기준선 아래로 되돌림',
  signal_bar_stale: '현재 진입에 필요한 최신 완성봉이 아님',
  signal_evidence_missing: '매수 판단 근거를 확인할 수 없음',
  submission_precondition: '제출 직전 차단',
  one_share_allocation_budget: '1주 가격이 종목별 배분 예산을 초과',
  one_share_risk_budget: '1주 위험이 허용 예산을 초과',
  portfolio_risk_budget: '총 위험 예산 부족',
  available_cash: '주문 가능 현금 부족',
  unknown_position_risk: '기존 보유 위험 확인 필요',
  quantity_below_one: '예산 내 주문 수량 0주',
  fresh_realtime_required: '최신 실시간 체결가 대기',
  fresh_book_required: '최신 호가 대기',
  market_reference_missing: '지수 5분 흐름 확인 대기',
  market_selloff: '시장 급락',
  recent_liquidity: '최근 거래대금 부족',
  wide_spread: '매수·매도 호가 차이 큼',
  signal_expired: '신호 유효시간 경과',
  signal_expired_without_submission: '제출 전 신호 만료',
  account_position_limit: '보유·미체결 종목 한도',
  exploratory_position_limit: '탐색 종목 한도',
  existing_symbol: '이미 보유하거나 주문 중인 종목',
  account_reconciliation: '계좌 대사 확인 필요',
  account_or_existing_exposure_gate: '계좌 상태·기존 주문 확인 필요',
  account_observation_stale: '계좌 조회가 2분 이상 지연됨',
  account_baseline_missing: '승인된 계좌 기준점 확인 필요',
  existing_order_exposure: '같은 종목의 기존 주문·보유가 있음',
  entry_below_stop: '현재 매수호가가 손절가 이하로 내려감',
  invalid_risk_plan: '현재 호가에 유효한 위험 계획이 없음',
  plan_quantity_invalid: '계획 주문 수량 확인 필요',
  portfolio_risk_configuration: '총 위험 한도 설정 확인 필요',
  candidate_rotated: '현재 탐색 후보에서 제외',
  stop_distance: '손절 거리 초과',
  session_cutoff: '신규 주문 시간 종료',
  exact_vwap_required: '누적 거래대금 VWAP 확인 필요',
  trial_loss_budget: '실험 손실 한도·평가 상태 확인 필요',
  halt_or_confirmed_event: '거래정지·확인된 이벤트 위험',
};
const explain = (reason: string) =>
  reason
    .split(', ')
    .map((r) => explanations[r] ?? r)
    .join(' · ');

export function IntradayExperimentPanel({
  experiment,
}: {
  experiment?: TradingSnapshot['intradayExperiment'];
}) {
  if (!experiment) return null;
  const r = experiment;
  const strategyName = (id: string) =>
    r.strategies?.find((s) => s.id === id)?.name ?? id;
  const strategyMode = (mode: string) =>
    mode === 'paper'
      ? '소액 모의주문'
      : mode === 'awaiting-feed'
        ? '뉴스 피드 연결 대기'
        : '비교 관측';
  const feed =
    r.feed.state === 'connected'
      ? '실시간 연결'
      : r.feed.state === 'unconfigured'
        ? '시세 인증 대기'
        : '실시간 연결 확인 중';
  return (
    <section className="intraday-experiment" aria-label="장중 모의 실험">
      <div className="intraday-heading">
        <div>
          <h2>장중 모의 실험</h2>
          <p>
            소형주·테마주도 탐색 · 완화 45점 / 보수 65점 · 같은 신호의 이후 결과
            비교
          </p>
        </div>
        <span>{feed}</span>
      </div>
      <div className="intraday-metrics">
        <div>
          <span>시장 후보</span>
          <strong>{r.candidates}</strong>
        </div>
        <div>
          <span>감시 종목</span>
          <strong>{r.watched}</strong>
        </div>
        <div>
          <span>비교 신호</span>
          <strong>{Math.floor(r.counts.signals / 2)}</strong>
        </div>
        <div>
          <span>허용 / 탈락 관측</span>
          <strong>
            {r.counts.accepted} / {r.counts.rejected}
          </strong>
        </div>
        <div>
          <span>한투 체결 / 종료</span>
          <strong>
            {r.broker?.filled ?? 0} / {r.broker?.closed ?? 0}
          </strong>
        </div>
      </div>
      <p className="intraday-note">
        공개 순위 5분 갱신 · 실시간 시세로 진입 판단 ·{' '}
        {r.broker?.enabled
          ? '한투 모의 1주 실험 활성 · 기존 보유 포함 통화별 최대 2종목'
          : '관측 데이터 수집 중'}{' '}
        · 전략별 15~30분 청산 판단 · 재진입 10분 대기
      </p>
      {!!r.watchOverflow && (
        <p className="intraday-note">
          감시 한도 초과 {r.watchOverflow}종목 · 실제 보유·주문을 우선 감시하며
          관측 공백을 기록합니다.
        </p>
      )}
      {r.broker?.lastDecision && (
        <p className="intraday-note">
          마지막 후보 기록 (
          {new Date(r.broker.lastDecision.at).toLocaleString('ko-KR', {
            timeZone: 'Asia/Seoul',
            month: 'numeric',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit',
          })}
          ): {r.broker.lastDecision.symbol ?? ''}{' '}
          {explain(r.broker.lastDecision.reason)}
        </p>
      )}
      {r.broker?.accountReadiness && (
        <p className="intraday-note">
          계좌 주문 준비: 국내{' '}
          {r.broker.accountReadiness.KRW.ready
            ? '가능'
            : `차단 · ${r.broker.accountReadiness.KRW.blockers.join(' ')}`}{' '}
          / 미국{' '}
          {r.broker.accountReadiness.USD.ready
            ? '가능'
            : `차단 · ${r.broker.accountReadiness.USD.blockers.join(' ')}`}
        </p>
      )}
      {!!r.strategies?.length && (
        <div className="intraday-table-wrap">
          <table aria-label="장중 전략 후보와 운용 상태">
            <thead>
              <tr>
                <th>장중 전략</th>
                <th>현재 단계</th>
                <th>보유시간 조건</th>
              </tr>
            </thead>
            <tbody>
              {r.strategies.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>
                    {strategyMode(s.mode)}
                    {s.mode === 'paper' && (
                      <small>국내 모의 1주 · 수익성 검증 전</small>
                    )}
                  </td>
                  <td>{s.holdingMinutes}분</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {r.review && (
        <details open>
          <summary>전략별 실제 주문·체결 진단</summary>
          <div className="intraday-table-wrap">
            <table aria-label="전략별 실제 주문과 체결 결과">
              <thead>
                <tr>
                  <th>전략 / 거래일</th>
                  <th>관측 신호 / 허용</th>
                  <th>주문 후보</th>
                  <th>제출 / 접수</th>
                  <th>진입 체결 / 청산</th>
                  <th>보완할 부분</th>
                </tr>
              </thead>
              <tbody>
                {r.review.groups.map((g) => (
                  <tr
                    key={`${g.sessionDate}:${g.configurationKey}:${g.strategyId}:${g.currency}`}
                  >
                    <td>
                      {g.name}
                      <small>
                        {g.sessionDate} · {g.currency} · {g.policyVersion}
                      </small>
                    </td>
                    <td>
                      {g.signals} / {g.acceptedSignals}
                      <small>
                        이후 관측 종료 {g.observationClosed} · 시세 공백{' '}
                        {g.dataGaps}
                      </small>
                    </td>
                    <td>{g.candidates}</td>
                    <td>
                      {g.submitted} / {g.acknowledged}
                      <small>
                        거절 {g.rejected} · 응답 미확정 {g.unknown}
                      </small>
                    </td>
                    <td>
                      {g.filled} / {g.closed}
                      <small>제출 전 만료 {g.expiredBeforeSubmission}</small>
                    </td>
                    <td>
                      {g.proposals.map((p) => p.reason).join(' · ') ||
                        '추가 결과 수집 중'}
                      <small>
                        {Object.entries(g.blocks)
                          .sort((a, b) => b[1] - a[1])
                          .slice(0, 3)
                          .map(([reason, n]) => `${explain(reason)} ${n}회`)
                          .join(' · ')}
                      </small>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="intraday-note">
            한투 조회로 확인한 체결만 집계합니다. 체결차익과 총비용·순수익
            검증을 구분하며, 관측 성과만으로 전략을 자동 승격하지 않습니다. 약
            1분마다 갱신합니다.
          </p>
        </details>
      )}
      <details>
        <summary>감시 종목과 최근 비교 기록</summary>
        {!!r.broker?.executionDecisions?.length && (
          <div className="intraday-table-wrap">
            <table aria-label="실제 모의주문 진행과 차단 사유">
              <thead>
                <tr>
                  <th>실제 주문 후보</th>
                  <th>주문 진행</th>
                  <th>차단·만료 사유</th>
                </tr>
              </thead>
              <tbody>
                {r.broker.executionDecisions.map((d) => (
                  <tr key={d.id}>
                    <td>
                      {d.name ?? d.symbol}
                      <small>{d.symbol}</small>
                    </td>
                    <td>{explain(d.stage)}</td>
                    <td>
                      {d.reasons.map(explain).join(' · ') || '조건 확인 중'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="intraday-watch">
          {r.watch.map((a) => (
            <span key={a.symbol}>
              {a.name ?? a.symbol}{' '}
              <small>
                {a.symbol} · {a.price?.toLocaleString('ko-KR') ?? '수신 대기'}
              </small>
            </span>
          ))}
        </div>
        <div className="intraday-table-wrap">
          <table>
            <thead>
              <tr>
                <th>종목</th>
                <th>정책 / 점수</th>
                <th>진입 판단</th>
                <th>이후 결과</th>
              </tr>
            </thead>
            <tbody>
              {r.recent.map((o) => (
                <tr key={o.id}>
                  <td>
                    {o.name ?? o.symbol}
                    <small>{strategyName(o.strategyId)}</small>
                  </td>
                  <td>
                    {o.variant === 'relaxed' ? '완화' : '보수'} · {o.score}
                    <small>
                      {o.cohort.startsWith('exact')
                        ? '누적 거래대금 VWAP'
                        : '근사 VWAP'}
                    </small>
                  </td>
                  <td>
                    {o.accepted ? '관측 진입' : o.reasons.join(', ')}
                    <small>{o.annotations.join(', ')}</small>
                  </td>
                  <td>
                    {o.outcome.status === 'open'
                      ? '추적 중'
                      : o.outcome.status === 'data_gap'
                        ? '시세 공백'
                        : `${o.outcome.netR?.toFixed(2) ?? '—'}R`}
                    <small>
                      {o.outcome.status === 'closed'
                        ? '비용 가정 적용'
                        : '모의 관측'}
                    </small>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="intraday-note">
          허용·탈락 신호 모두 전략에 따라 이후 10~30분을 추적합니다. 관측
          손익에는 가정 비용을 적용하며, 한투 실제 체결 수와 따로 집계합니다.
          미국 VWAP는 단위 확인 전까지 근사 관측으로 기록합니다. 시세 공백{' '}
          {r.counts.gaps}건.
        </p>
      </details>
    </section>
  );
}
