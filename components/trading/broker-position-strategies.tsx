'use client';

import type { PortfolioAccount } from '@/lib/trading-portfolio';

const won = (value: number | null | undefined) =>
  value == null ? '—' : `${Math.round(value).toLocaleString('ko-KR')}원`;
const statuses: Record<string, string> = {
  awaiting_entry: '진입 대기',
  open: '보유 중',
  exiting: '청산 대기',
  closed: '청산 완료',
  expired: '미체결 종료',
};

export function BrokerPositionStrategies({
  account,
  intradayActive,
  onSelect,
}: {
  account: PortfolioAccount;
  intradayActive: boolean;
  onSelect: (symbol: string) => void;
}) {
  const run = account.positionStrategies;
  if (!run?.enabled) return null;
  const executionReady =
    account.books.find((b) => b.currency === 'KRW')?.executionReady ??
    account.executionStatus === 'ready';
  return (
    <section className="account-activity" aria-label="단타 스윙 장기 병행 운용">
      <div className="account-activity-heading">
        <div>
          <h2>단타 · 스윙 · 장기 병행 운용</h2>
          <p>
            스윙은 실적 성장과 추세, 장기는 현금흐름·재무건전성까지 함께
            확인합니다.
          </p>
        </div>
      </div>
      <div className="account-table-scroll">
        <table className="account-table account-horizon-table">
          <caption className="sr-only">전략별 운용 현황과 최근 판단</caption>
          <thead>
            <tr>
              <th>전략 / 보유기간</th>
              <th>운용 상태</th>
              <th>보유·진입 대기</th>
              <th>전용 자금 / 가용 현금</th>
              <th>최근 판단</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>
                <strong>단타</strong>
                <small>15~30분 · 장 마감 전 청산</small>
              </td>
              <td>
                {intradayActive && executionReady
                  ? '가동 중'
                  : '계좌 확인 대기'}
              </td>
              <td>최대 2종목</td>
              <td>기존 단타 전용 자금</td>
              <td>VWAP 재돌파 · 개장 돌파 · EMA 눌림목</td>
            </tr>
            {run.sleeves.map((s) => (
              <tr key={s.horizon}>
                <td>
                  <strong>{s.name}</strong>
                  <small>
                    {s.horizon === 'swing' ? '수일~30일' : '수개월~365일'} ·
                    최대 1주씩
                  </small>
                  <small>
                    {s.horizon === 'swing'
                      ? '매출 증가 · 영업흑자·이익 개선'
                      : '실적 개선 · 영업현금 · 자본·부채'}
                  </small>
                </td>
                <td>
                  {s.haltedAt
                    ? '손실 한도 중단'
                    : executionReady
                      ? '가동 중'
                      : '계좌 확인 대기'}
                </td>
                <td>
                  {s.active}/{s.maxPositions}종목
                  <small>
                    진입 대기 {s.pending} · 청산 완료 {s.closed}
                  </small>
                </td>
                <td>
                  {won(s.capital)}
                  <small>가용 {won(s.budget?.availableCash)}</small>
                </td>
                <td>
                  {s.lastDecision ? (
                    <>
                      {s.lastDecision.symbol}
                      <small>
                        {s.lastDecision.stage === 'signal'
                          ? '조건 통과 · 주문 확인 중'
                          : (s.lastDecision.checks
                              ?.find(
                                (c) =>
                                  c.label === '스윙 추세 조건' && !c.passed,
                              )
                              ?.details?.find((c) => !c.passed)?.value ??
                            s.lastDecision.reasons.join(' · '))}
                      </small>
                      {s.lastDecision.checks
                        ?.filter((c) => !c.passed && /실적|재무/.test(c.label))
                        .map((c) => (
                          <small key={c.label}>
                            {c.details
                              ?.filter((d) => !d.passed)
                              .map((d) => d.label)
                              .filter(Boolean)
                              .slice(0, 2)
                              .join(' · ') || c.label}
                          </small>
                        ))}
                    </>
                  ) : (
                    '다음 시세에서 조건 평가'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p>
        미체결은 데이터 확인 대기·자금 한도·진입 조건을 구분해 점검합니다. 실적
        조건의 수익성은 별도 비교 관측 중입니다.
      </p>
      {run.sleeves.map((s) => (
        <details key={s.horizon}>
          <summary>
            {s.name} 거래 기록 · {s.trades.length}건
          </summary>
          <p>
            {s.horizon === 'swing'
              ? '추세 신호 5개 중 3개와 시장·거래량을 확인합니다. ATR 손절·목표·확정 종가의 60일선 이탈·30일 한도로 청산합니다.'
              : '종목과 시장의 200일 추세·상대강도·과열을 확인합니다. ATR 손절·목표·확정 종가의 2일 연속 200일선 이탈·365일 한도로 청산합니다.'}
          </p>
          {s.trades.length === 0 ? (
            <p>아직 조건을 통과한 진입이 없습니다.</p>
          ) : (
            <div className="account-table-scroll">
              <table className="account-table">
                <thead>
                  <tr>
                    <th>종목</th>
                    <th>상태</th>
                    <th>매수 체결가</th>
                    <th>청산 사유</th>
                  </tr>
                </thead>
                <tbody>
                  {[...s.trades].reverse().map((t) => (
                    <tr key={t.id}>
                      <td>
                        <button
                          type="button"
                          className="account-activity-stock"
                          onClick={() => onSelect(t.symbol)}
                        >
                          {t.name}
                          <small>{t.symbol}</small>
                        </button>
                      </td>
                      <td>{statuses[t.status] ?? t.status}</td>
                      <td>{won(t.entryPrice)}</td>
                      <td>{t.exitReason ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </details>
      ))}
    </section>
  );
}
