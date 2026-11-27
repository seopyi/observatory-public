import type { TradingHorizon, TradingSnapshot } from '@/lib/trading';
import { IntradayExperimentPanel } from './intraday-experiment-panel';

type StrategyComparison = NonNullable<
  TradingSnapshot['strategyComparisons']
>[number];

const horizonLabel = (horizon?: TradingHorizon) =>
  horizon === 'intraday' ? '단타' : horizon === 'swing' ? '스윙' : '신호비교';
const money = (value: number, currency: 'KRW' | 'USD') =>
  new Intl.NumberFormat('ko-KR', {
    style: 'currency',
    currency,
    maximumFractionDigits: currency === 'KRW' ? 0 : 2,
  }).format(value);

function policySummary(comparison: StrategyComparison) {
  const policy = comparison.policy ?? {};
  if (comparison.horizon === 'intraday') {
    const holdingMinutes =
      typeof policy.holdingMinutes === 'number' ? policy.holdingMinutes : 30;
    const noEntryBeforeCloseMinutes =
      typeof policy.noEntryBeforeCloseMinutes === 'number'
        ? policy.noEntryBeforeCloseMinutes
        : 40;
    const exitBeforeCloseMinutes =
      typeof policy.exitBeforeCloseMinutes === 'number'
        ? policy.exitBeforeCloseMinutes
        : 10;
    return `장 마감 ${noEntryBeforeCloseMinutes}분 전 진입 종료 · ${holdingMinutes}분 관측 후 청산 시도 · 마감 ${exitBeforeCloseMinutes}분 전 청산`;
  }
  if (comparison.horizon === 'swing') {
    const minSignalScore =
      typeof policy.minSignalScore === 'number' ? policy.minSignalScore : 3;
    const minVolumeRatio =
      typeof policy.minVolumeRatio === 'number' ? policy.minVolumeRatio : 0.8;
    const maxHoldingDays =
      typeof policy.maxHoldingDays === 'number'
        ? policy.maxHoldingDays
        : comparison.config.maxHoldingDays;
    return `거래량 ${minVolumeRatio}배 기준을 포함한 추세 신호 5개 중 ${minSignalScore}개 · 최대 ${maxHoldingDays ?? '설정'}일 보유`;
  }
  return '같은 시세와 비용으로 전략 신호만 독립 비교';
}

export function ResearchPanels({ data }: { data: TradingSnapshot | null }) {
  if (!data?.strategies) return null;
  return (
    <>
      <IntradayExperimentPanel experiment={data.intradayExperiment} />
      <section className="trading-panel trading-market-panel">
        <div className="trading-panel-heading">
          <div>
            <h2>시장 상태 → 전략 선택 → 위험 한도</h2>
            <p>
              지표를 합산한 확률 점수는 사용하지 않습니다. 각 전략이 필요한
              조건을 따로 확인합니다.
            </p>
          </div>
          <span>지수 4개</span>
        </div>
        <div className="trading-instruments">
          {data.benchmarks?.map((item) => (
            <article className="trading-instrument" key={item.symbol}>
              <div className="trading-instrument-top">
                <h3>{item.name}</h3>
                <span className={`trading-feed-state ${item.state}`}>
                  {item.state === 'closed'
                    ? '장 종료'
                    : item.state === 'ready'
                      ? '수신 정상'
                      : '확인 필요'}
                </span>
              </div>
              <strong className="trading-market-price">
                {item.price?.toLocaleString('ko-KR', {
                  maximumFractionDigits: 2,
                }) ?? '—'}
              </strong>
              <p>{item.regime.label}</p>
              <p className="trading-muted">
                20일 수익률 {item.regime.return20?.toFixed(2) ?? '—'}% · 연환산
                변동성 {item.regime.volatility?.toFixed(1) ?? '—'}%
              </p>
              <a
                href={item.sourceUrl}
                target="_blank"
                rel="noreferrer"
                className="trading-muted"
              >
                기준{' '}
                {item.at ? new Date(item.at).toLocaleString('ko-KR') : '미수신'}{' '}
                ↗
              </a>
            </article>
          ))}
        </div>
        <p className="trading-research-note">
          한국 종목은 소속 시장의 KOSPI·KOSDAQ, 미국 종목은 S&P 500을 기준으로
          판단합니다. 나스닥 지수는 참고 표시입니다. 시장 전체 상승·하락 종목
          수와 업종 지수는 아직 사용하지 않습니다.
        </p>
      </section>
      <section className="trading-panel trading-market-panel">
        <div className="trading-panel-heading">
          <div>
            <h2>단타·스윙 전략과 신호 비교 계좌</h2>
            <p>
              같은 시세·초기 자금·비용으로 따로 실행합니다. 짧은 관측 결과만으로
              승자를 정하거나 실전으로 전환하지 않습니다.
            </p>
          </div>
          <span>과거 검증 미완료</span>
        </div>
        <div className="trading-strategy-grid">
          {data.strategies.map((strategy) => {
            const comparison = data.strategyComparisons?.find(
              (item) => item.id === strategy.id,
            );
            return (
              <article className="trading-instrument" key={strategy.id}>
                <div className="trading-instrument-top">
                  <h3>{strategy.name}</h3>
                  <div className="trading-strategy-badges">
                    {comparison && (
                      <span
                        className={`trading-horizon ${comparison.horizon ?? 'signal'}`}
                      >
                        {horizonLabel(comparison.horizon)}
                      </span>
                    )}
                    <span
                      className={`trading-feed-state ${strategy.status === 'unavailable' ? 'closed' : 'ready'}`}
                    >
                      {strategy.id === 'event'
                        ? '모의 비교 검증'
                        : strategy.status === 'unavailable'
                          ? '자료 미연결'
                          : strategy.status === 'comparison'
                            ? '비교 전용'
                            : '자동 모의매매'}
                    </span>
                  </div>
                </div>
                <p>{strategy.description}</p>
                {comparison && (
                  <>
                    <p className="trading-strategy-policy">
                      <strong>{horizonLabel(comparison.horizon)} 운용</strong>
                      {policySummary(comparison)}
                    </p>
                    <p className="trading-muted">
                      체결 {comparison.orderCount}건 · 보유{' '}
                      {comparison.positions}종목 · 대기 {comparison.pending}건
                    </p>
                    {!!comparison.positionsDetail?.length && (
                      <p className="trading-strategy-holdings">
                        현재 보유{' '}
                        {comparison.positionsDetail
                          .map(
                            (position) =>
                              `${position.name}(${position.symbol}) ${position.quantity}주`,
                          )
                          .join(' · ')}
                      </p>
                    )}
                    <div className="trading-market-metrics trading-strategy-balances">
                      {comparison.accounts.map((account) => (
                        <span key={account.currency}>
                          {account.currency} 순손익{' '}
                          <b
                            className={
                              account.pnl < 0
                                ? 'trading-negative'
                                : 'trading-positive'
                            }
                          >
                            {money(account.pnl, account.currency)}
                          </b>
                          <small>
                            현금 {money(account.cash, account.currency)}
                          </small>
                          <small>
                            주식 평가액{' '}
                            {money(
                              account.equity - account.cash,
                              account.currency,
                            )}
                          </small>
                          <small>
                            총자산 {money(account.equity, account.currency)}
                          </small>
                          <small>
                            최대 낙폭{' '}
                            {comparison.performance[
                              account.currency
                            ]?.maxDrawdownPct.toFixed(2) ?? '0.00'}
                            %
                          </small>
                        </span>
                      ))}
                    </div>
                    <details className="trading-evidence">
                      <summary>이 계좌의 최근 판단</summary>
                      <p>{comparison.lastDecision}</p>
                      <p>
                        관측 시작{' '}
                        {new Date(comparison.startedAt).toLocaleString('ko-KR')}
                      </p>
                    </details>
                  </>
                )}
                {strategy.source && (
                  <a
                    href={strategy.source}
                    target="_blank"
                    rel="noreferrer"
                    className="trading-muted"
                  >
                    연구 참고 자료 ↗
                  </a>
                )}
              </article>
            );
          })}
        </div>
        <p className="trading-research-note">
          단타 계좌는 당일 체결 자료를 빠르게 쌓고, 스윙 계좌는 수일 이상 추세를
          관찰합니다. 기존 돌파·상대강도·평균회귀 계좌는 같은 신호를 독립
          검증하는 비교 계좌입니다. 각 계좌의 자금과 손익은 서로 합산하지 않으며
          설정은 연구 시작값으로 고정합니다. 연구 가설이며 수익성을 보장하지
          않습니다.
        </p>
      </section>
    </>
  );
}
