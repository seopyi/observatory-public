'use client';

import { useState } from 'react';
import { Button } from '@/components/ui/button';
import type { TradingSnapshot, TradingWeeklyReport } from '@/lib/trading';

const number = (value: number | null, suffix = '') =>
  value === null ? '—' : `${value.toFixed(2)}${suffix}`;
const date = (at: string) =>
  new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'long',
    day: 'numeric',
  }).format(new Date(at));
const LABELS: Record<string, string> = {
  minVolumeRatio: '최소 거래량 배수',
  maxAtrPct: '최대 ATR 비율',
  riskPerTradePct: '거래당 위험 비율',
};
const SCOPE_LABELS: Record<string, string> = {
  'momentum:KR': '한국 · 추세',
  'momentum:US': '미국 · 추세',
  'breakout:KR': '한국 · 돌파',
  'breakout:US': '미국 · 돌파',
};
const ACCOUNT_LABELS: Record<string, string> = {
  momentum: '상대강도 추세',
  breakout: '20일 고점 돌파',
  'mean-reversion': '평균 회귀',
};

function Report({ report }: { report: TradingWeeklyReport }) {
  const m = report.metrics;
  return (
    <div className="weekly-report">
      <strong>
        {date(report.startAt)} ~ {date(report.endAt)} ·{' '}
        {report.frozen ? '저장 완료' : '진행 중'}
        {report.partial ? ' · 일부 기간 관찰' : ''}
      </strong>
      <div className="weekly-metrics">
        <span>
          완료 <b>{m.count}건</b>
        </span>
        <span>
          순손익 <b>{number(m.totalR, ' R')}</b>
        </span>
        <span>
          평균 <b>{number(m.averageR, ' R')}</b>
        </span>
        <span>
          승률 <b>{number(m.winRate === null ? null : m.winRate * 100, '%')}</b>
        </span>
        <span>
          비용 2배 <b>{number(m.doubleCostTotalR, ' R')}</b>
        </span>
        <span>
          최대 낙폭 <b>{number(m.maxDrawdownR, ' R')}</b>
        </span>
        <span>
          미측정 <b>{m.unmeasuredClosed}건</b> · 보유 관찰{' '}
          <b>{m.openAtEnd}건</b>
        </span>
      </div>
      {report.findings.map((finding) => (
        <p key={finding}>{finding}</p>
      ))}
      {(report.accounts?.length ?? 0) > 0 && (
        <details>
          <summary>모의계좌별 관찰 성과</summary>
          <p>
            각 계좌의 이번 주 첫 관찰부터 마지막 관찰까지 비교합니다. 수익률에는
            비용과 보유 평가손익이 포함되며, 평가 시세가 누락된 기간은 수익률을
            표시하지 않습니다.
          </p>
          <div className="weekly-account-scroll">
            <table className="weekly-account-table">
              <thead>
                <tr>
                  <th>계좌</th>
                  <th>통화</th>
                  <th>관찰 수익률</th>
                  <th>실현 손익</th>
                  <th>수수료·세금</th>
                  <th>최대 낙폭</th>
                </tr>
              </thead>
              <tbody>
                {report.accounts?.map((account) => (
                  <tr key={`${account.id}:${account.currency}`}>
                    <td>{ACCOUNT_LABELS[account.id] ?? account.name}</td>
                    <td>{account.currency}</td>
                    <td>
                      {number(account.returnPct, '%')}
                      {account.staleMarks ? ' (평가 누락)' : ''}
                    </td>
                    <td>{number(account.realizedPnl)}</td>
                    <td>{number(account.fees)}</td>
                    <td>{number(account.maxDrawdownPct, '%')}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
}

export function WeeklyReviewPanel({
  data,
  busy,
  onAction,
}: {
  data: TradingSnapshot | null;
  busy: boolean;
  onAction: (action: string, detail?: Record<string, unknown>) => Promise<void>;
}) {
  const [key, setKey] = useState('minVolumeRatio');
  const [value, setValue] = useState('1.4');
  const review = data?.weeklyReview;
  if (!review) return null;
  const active = review.proposals.some(
    (proposal) => proposal.status === 'testing',
  );
  return (
    <section className="trading-panel weekly-review-panel">
      <div className="trading-panel-heading">
        <div>
          <h2>주간 성과와 전략 변경 검증</h2>
          <p>
            {review.schedule} · 다음 저장 {date(review.nextReportAt)}
          </p>
        </div>
        <span>
          독립 검증 {review.proposals.length}/{review.candidateLimit}
        </span>
      </div>
      <Report report={review.current} />
      <p className="trading-footnote">
        {review.current.claim} 변경 후보는 등록 이후 새 시세만 사용합니다. 완료
        월 2개·전략과 시장별 200건, 불확실성·비용 2배·지수 비교를 통과한 후
        적용할 수 있습니다.
      </p>
      <form
        className="weekly-candidate-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (value.trim() && Number.isFinite(Number(value)))
            void onAction('strategy_propose', {
              config: { [key]: Number(value) },
            });
        }}
      >
        <label>
          검증할 설정
          <select
            value={key}
            onChange={(event) => {
              setKey(event.target.value);
              setValue(
                String(
                  data.config[event.target.value as keyof typeof data.config],
                ),
              );
            }}
          >
            {Object.entries(LABELS).map(([option, label]) => (
              <option key={option} value={option}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          변경값
          <input
            type="number"
            step="0.1"
            required
            value={value}
            onChange={(event) => setValue(event.target.value)}
          />
        </label>
        <Button
          type="submit"
          variant="outline"
          disabled={
            busy || active || review.proposals.length >= review.candidateLimit
          }
        >
          새 후보 검증 시작
        </Button>
      </form>
      <p className="trading-footnote">
        완료 표본 20건 이상인 손실 주간은 데이터 누락이 없을 때 거래량 조건을
        강화한 후보를 자동 등록합니다. 한 번에 후보 하나만 검증합니다.
      </p>
      {review.proposals.map((proposal) => (
        <article className="weekly-candidate" key={proposal.id}>
          <strong>
            {proposal.source === 'weekly' ? '주간 분석 후보' : '직접 등록 후보'}{' '}
            ·{' '}
            {
              {
                testing: '검증 중',
                cancelled: '취소',
                applied: '적용 완료',
                stale: '기준 변경으로 종료',
              }[proposal.status]
            }
          </strong>
          <p>
            {proposal.changes
              .map(
                (change) =>
                  `${LABELS[change.key] ?? change.key}: ${change.from} → ${change.to}`,
              )
              .join(' · ')}
          </p>
          <div className="weekly-metrics">
            {proposal.gate.scopes.map((scope) => (
              <span key={scope.key}>
                {SCOPE_LABELS[scope.key] ?? scope.key}{' '}
                <b>
                  {scope.evidence?.closedTrades ?? 0}/200건 ·{' '}
                  {scope.evidence?.completedWindows ?? 0}개월
                  {scope.passed ? ' · 통과' : ''}
                </b>
                <br />
                평균 {number(scope.evidence?.averageR ?? null, ' R')} · 기준{' '}
                {number(scope.control?.averageR ?? null, ' R')} (
                {scope.control?.closedTrades ?? 0}건)
              </span>
            ))}
          </div>
          <p>{proposal.gate.reason}</p>
          {proposal.status === 'testing' && (
            <div className="weekly-actions">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() =>
                  void onAction('strategy_cancel', { proposalId: proposal.id })
                }
              >
                검증 취소
              </Button>
              <Button
                disabled={busy || !proposal.gate.canApply}
                onClick={() =>
                  void onAction('strategy_apply', { proposalId: proposal.id })
                }
              >
                검증된 변경 적용
              </Button>
            </div>
          )}
        </article>
      ))}
      {review.reports.length > 0 && (
        <details>
          <summary>저장된 주간 보고서 {review.reports.length}개</summary>
          {review.reports.map((report) => (
            <Report key={report.id} report={report} />
          ))}
        </details>
      )}
    </section>
  );
}
