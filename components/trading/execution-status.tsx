import type { TradingSnapshot } from '@/lib/trading';

export function ExecutionStatus({
  data,
  connectionError,
  feedStale,
}: {
  data: TradingSnapshot | null;
  connectionError: boolean;
  feedStale: boolean;
}) {
  const stocks = data?.instruments ?? [];
  const closed = stocks.filter((s) => s.state === 'closed').length;
  const unavailable = stocks.filter(
    (s) => s.state === 'error' || s.state === 'stale',
  ).length;
  const ready = stocks.filter((s) => s.state === 'ready' && s.tradable);
  const holdings = new Set(data?.positions.map((s) => s.symbol) ?? []);
  const entries = ready.filter(
    (s) =>
      s.assessment.eligible &&
      s.entryUniverseAllowed !== false &&
      !holdings.has(s.symbol),
  );
  const pending = data?.pendingOrders ?? [];
  let title = '서버 상태 확인 중';
  let detail = '모의매매 서버의 실행 상태와 최근 수신 자료를 확인합니다.';
  if (connectionError) {
    title = '운용 상태 갱신 실패';
    detail =
      '최신 실행 여부를 확인할 수 없습니다. 아래 수치는 마지막 수신 기록이며, 상태 새로고침으로 다시 확인할 수 있습니다.';
  } else if (data) {
    if (feedStale || data.marketData?.status === 'error') {
      title = '시세 수집 지연 · 체결 확인 필요';
      detail =
        '새 유효 시세를 받기 전에는 주문을 체결하지 않습니다. 아래 수치는 마지막 수신 기록입니다.';
    } else if (data.status !== 'running') {
      title = data.status === 'paused' ? '자동매매 일시정지' : '자동매매 중단';
      detail =
        '시세 관찰은 계속되며, 자동 모의매매 시작을 누르면 조건을 확인해 주문합니다.';
    } else if (!stocks.length) {
      title = '분석할 종목 수집 대기';
      detail = '상장 목록과 후보 시세 수신이 완료되면 매수 조건을 확인합니다.';
    } else if (
      closed &&
      stocks.every((s) => s.state === 'closed' || s.state === 'error')
    ) {
      title = '정규장 종료 · 다음 개장 대기';
      detail = `시세를 확인한 ${closed}개 종목의 정규장이 끝났습니다. 모의매매도 정규장 안의 새 시세로만 체결합니다.${unavailable ? ` ${unavailable}개 종목은 자료 확인이 필요합니다.` : ''}`;
    } else if (!ready.length) {
      title = '주문 가능한 시세 대기';
      detail =
        '시세 지연·자료 부족·최근 거래량 부족으로 지금 체결할 수 있는 종목이 없습니다.';
    } else if (pending.length) {
      title = `대기 주문 ${pending.length}건 · 새 시세 확인 중`;
      detail =
        '판단 시각 이후의 새 가격과 거래량을 기다립니다. 매수는 체결 전 조건과 위험 한도를 다시 확인합니다.';
    } else if (!entries.length) {
      title = holdings.size
        ? '보유 종목 관리 · 신규 매수 조건 대기'
        : '매수 조건을 기다리는 중';
      detail =
        '자동 계좌는 시장 상승 추세와 종목 조건이 함께 맞을 때 진입합니다. 충족하지 않으면 현금을 유지합니다.';
    } else {
      title = '매수 조건 통과 · 주문 한도 확인';
      detail =
        '조건을 통과한 종목도 현금·위험 예산·업종 비중·보유 한도·당일 재진입 제한에 따라 주문이 보류될 수 있습니다.';
    }
  }
  const failures = new Map<string, number>();
  for (const stock of ready.filter((s) => !holdings.has(s.symbol))) {
    for (const check of stock.assessment.checks.filter((c) => !c.passed))
      failures.set(check.label, (failures.get(check.label) ?? 0) + 1);
  }
  const blockers = [...failures].sort((a, b) => b[1] - a[1]).slice(0, 3);
  return (
    <section
      className="trading-panel trading-execution-status"
      aria-label="현재 주문 상태"
    >
      <div className="trading-panel-heading">
        <div>
          <h2>{title}</h2>
          <p>{detail}</p>
        </div>
        <span>주 모의계좌 기준</span>
      </div>
      <div className="trading-execution-counts">
        {[
          ['분석 종목', stocks.length],
          ['정상 시세·거래량', ready.length],
          ['신규 매수 조건 통과', entries.length],
          ['대기 주문', pending.length],
          ['주 계좌 누적 체결', data?.orderCount ?? 0],
        ].map(([label, value]) => (
          <div key={label}>
            <strong>{data ? value : '—'}</strong>
            <span>{label}</span>
          </div>
        ))}
      </div>
      {!!data && (
        <p className="trading-execution-note">
          장 종료 {closed}개 · 자료 확인 필요 {unavailable}개 · 단타·스윙·신호
          비교 계좌의 체결과 보유는 아래 계좌별 현황에서 확인합니다.
        </p>
      )}
      {!connectionError &&
        !feedStale &&
        data?.status === 'running' &&
        !!blockers.length && (
          <p className="trading-execution-note">
            현재 미충족 조건:{' '}
            {blockers
              .map(([label, count]) => `${label} ${count}개`)
              .join(' · ')}
            . 한 종목이 여러 조건에 포함될 수 있습니다.
          </p>
        )}
      {!!pending.length && (
        <p className="trading-execution-note">
          {pending
            .slice(0, 4)
            .map(
              (p) => `${p.symbol} ${p.side === 'buy' ? '매수' : '매도'} 대기`,
            )
            .join(' · ')}
        </p>
      )}
    </section>
  );
}
