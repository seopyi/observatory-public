'use client';

import { useState, type SubmitEvent } from 'react';
import type { EventIntelligence, TradingSnapshot } from '@/lib/trading';

const date = (at?: string | null) =>
  at
    ? new Date(at).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' })
    : '시각 미확인';
const labels: Record<string, string> = {
  clear: '활성 위험 없음',
  blocked: '진입 차단',
  unknown: '수집 확인 필요',
  hold: '발표 전후 보류',
  review: '내용 검토 필요',
};
const metrics: Record<string, string> = {
  revenue: '매출',
  operating_income: '영업이익',
  eps: '주당순이익',
  guidance_revenue: '매출 전망',
};
const sourceNames: Record<string, string> = {
  'sec-filings': 'SEC 공시',
  'opendart-disclosures': 'DART 공시',
  'fed-fomc-calendar': '미국 FOMC',
  'bea-economic-calendar': '미국 GDP·소득',
  'bls-release-calendar': '미국 고용·물가',
  'bok-mpb-calendar': '한국은행',
  'kostat-release-calendar': '국내 경제통계',
};
const r = (value?: number | null) =>
  value == null ? '—' : `${value.toFixed(2)} R`;

function EarningsConnections({ data }: { data: TradingSnapshot }) {
  const evidence = data.earningsEvidence;
  if (!evidence)
    return (
      <p className="trading-muted">
        실적 일정·시장 예상치 자동 수집을 확인하고 있습니다.
      </p>
    );
  const priority = new Set(
    (data.instruments ?? [])
      .filter((item) => String(item.provider).toLowerCase().includes('kis'))
      .map((item) => item.symbol),
  );
  const symbols = [...new Set(evidence.rows.map((row) => row.symbol))].sort(
    (a, b) =>
      Number(priority.has(b)) - Number(priority.has(a)) || a.localeCompare(b),
  );
  return (
    <div className="trading-earnings-connections" id="earnings-connections">
      <h3>실적 일정·시장 예상치 자동 수집</h3>
      <p className="trading-muted">
        공개 자료를 자동 확인하고 최초 확보 시각부터 기록합니다. 미국 일정은
        공급자 예상 날짜이며, 국내 일정은 실적 발표 목적이 명시된 DART
        기업설명회 공시에서 가져옵니다.
      </p>
      <div className="trading-event-statuses">
        {evidence.providers.map((provider) => (
          <span
            key={provider.sourceId}
            className={`trading-feed-state ${provider.status === 'connected' ? 'ready' : 'closed'}`}
          >
            {provider.label}:{' '}
            {provider.status === 'connected'
              ? '수집 연결'
              : provider.status === 'partial'
                ? '일부 확인 필요'
                : provider.status === 'disabled'
                  ? '설정 필요'
                  : '확인 필요'}{' '}
            · 자료 {provider.connectedSymbols} / 없음 {provider.noDataSymbols} /
            오류 {provider.unavailableSymbols}
          </span>
        ))}
      </div>
      <p className="trading-muted">
        미국 날짜는 매시간, 예상치는 6시간마다 확인합니다. 예상 날짜 전후에는
        기존 발표 보류 규칙을 적용합니다. 회계 기준·정확한 기간·단위가 미확인인
        예상치는 실제 실적과 비교해 매수 신호로 사용하지 않습니다.
      </p>
      <details className="trading-evidence" open>
        <summary>수집한 종목별 일정·분기 예상치 {symbols.length}종목</summary>
        {symbols.slice(0, 12).map((symbol) => {
          const rows = evidence.rows.filter((row) => row.symbol === symbol);
          const schedule = rows
            .filter(
              (row) =>
                row.kind === 'schedule' &&
                row.status === 'observed' &&
                row.date,
            )
            .sort((a, b) => Date.parse(b.knownAt) - Date.parse(a.knownAt))[0];
          const forecastRow = rows.find((row) => row.kind === 'forecast');
          const forecasts = forecastRow?.forecasts ?? [];
          const period = forecasts[0]?.periodEndMonth;
          const coverage = evidence.coverage.filter(
            (row) => row.symbol === symbol,
          );
          return (
            <article key={symbol} className="trading-event-story">
              <strong>
                {symbol} · {schedule?.date ?? '발표 날짜 미확인'}
                {schedule?.timeCertainty === 'provider-estimated'
                  ? ' · 공급자 예상'
                  : schedule
                    ? ' · 공시 일정'
                    : ''}
              </strong>
              <p>
                {forecasts
                  .filter((f) => f.periodEndMonth === period)
                  .map(
                    (f) =>
                      `${f.periodLabel} ${metrics[f.metric] ?? f.metric} ${f.value.toLocaleString('ko-KR')}${f.unit === 'USD/share' ? ' USD/주' : ' (원문 단위)'}`,
                  )
                  .join(' · ') || '분기 예상치 없음'}
              </p>
              <p className="trading-muted">
                {coverage.some((row) => row.status === 'unavailable')
                  ? '최근 수집 확인 필요 · '
                  : ''}
                최근 수집 {date(forecastRow?.knownAt ?? schedule?.knownAt)} ·
                실적 대비 판정은 기간·회계 기준 확인 필요
              </p>
              {forecastRow?.sourceUrl && (
                <a
                  href={forecastRow.sourceUrl}
                  target="_blank"
                  rel="noreferrer"
                >
                  예상치 원문 ↗
                </a>
              )}
              {schedule?.sourceUrl && (
                <>
                  {' '}
                  ·{' '}
                  <a href={schedule.sourceUrl} target="_blank" rel="noreferrer">
                    일정 원문 ↗
                  </a>
                </>
              )}
            </article>
          );
        })}
        {symbols.length > 12 && (
          <p className="trading-muted">
            현재 분석 종목 {symbols.length}개를 수집하며 위에는 한투 시세 종목을
            우선한 12개를 표시합니다.
          </p>
        )}
        {!symbols.length && (
          <p className="trading-muted">첫 공급자 응답을 기다리고 있습니다.</p>
        )}
      </details>
    </div>
  );
}

export function EventDetails({
  intelligence,
}: {
  intelligence?: EventIntelligence;
}) {
  if (!intelligence) return null;
  return (
    <details className="trading-evidence trading-event-details">
      <summary>뉴스·발표 판단 · {labels[intelligence.status]}</summary>
      <ul>
        {intelligence.reasons.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
      <p>{intelligence.positionReason}</p>
      {intelligence.newsEvidence && (
        <p className="trading-muted">
          출처 확인 {intelligence.newsEvidence.verifiedEvents}건 · 미확인 소문{' '}
          {intelligence.newsEvidence.ignoredRumors}건 매수 근거 제외 · 같은
          사건의 반복 기사로 점수를 올리지 않음
        </p>
      )}
      {intelligence.positiveCandidateCount > 0 && (
        <p>
          예상 상회·가격 반응을 확인한 모의 연구 후보{' '}
          {intelligence.positiveCandidateCount}건 · 자동매수 승격 전
        </p>
      )}
      {intelligence.events.map((event) => (
        <article className="trading-event-story" key={event.id}>
          <strong>
            {event.url ? (
              <a href={event.url} target="_blank" rel="noreferrer">
                {event.title} ↗
              </a>
            ) : (
              event.title
            )}
          </strong>
          <p className="trading-muted">
            {event.trust === 'official'
              ? '공식 원본'
              : event.trust === 'publisher'
                ? '신뢰 언론'
                : '미검증'}{' '}
            ·{' '}
            {event.publishedTimeKnown
              ? `공개 ${date(event.publishedAt)}`
              : `공개일 ${event.publishedAt ? new Date(event.publishedAt).toLocaleDateString('ko-KR', { timeZone: 'Asia/Seoul' }) : '미확인'} · 공개 시각 미확인`}{' '}
            · 최초 수신 {date(event.firstSeenAt)} · 중복 {event.duplicateCount}
            건 통합
          </p>
          {event.comparisons
            .filter((comparison) => comparison.actual || comparison.consensus)
            .map((comparison) => (
              <div key={comparison.metric}>
                <p>
                  {metrics[comparison.metric]}: 실제{' '}
                  {comparison.actual?.value.toLocaleString('ko-KR') ?? '미확인'}{' '}
                  {comparison.actual?.unit} · 발표 전 예상{' '}
                  {comparison.consensus?.value.toLocaleString('ko-KR') ??
                    '자료 없음'}
                  {comparison.surprisePct != null && (
                    <> · 예상 대비 {comparison.surprisePct.toFixed(2)}%</>
                  )}
                </p>
                {comparison.actual && (
                  <small>
                    {comparison.actual.period} · {comparison.actual.scope} ·
                    수치 수신 {date(comparison.actual.knownAt)}
                    <br />
                    근거: {comparison.actual.evidence}
                  </small>
                )}
                {comparison.revisionPct != null && (
                  <p>
                    이전 회사 전망 대비 {comparison.revisionPct.toFixed(2)}% ·
                    이전 전망{' '}
                    {comparison.previous?.value.toLocaleString('ko-KR')}{' '}
                    {comparison.previous?.unit}
                  </p>
                )}
              </div>
            ))}
          {!event.comparisons.some((comparison) => comparison.actual) &&
            event.category === 'earnings' && (
              <p>
                실적 수치 또는 비교 가능한 발표 전 예상치가 없어 호재 여부를
                확정하지 않습니다.
              </p>
            )}
          {!!event.proposals?.length && (
            <details>
              <summary>
                원문 대조가 필요한 AI 추출 후보 {event.proposals.length}개
              </summary>
              {event.proposals.map((fact, index) => (
                <p key={`${fact.metric}:${index}`}>
                  {metrics[fact.metric] ?? fact.metric}{' '}
                  {fact.value.toLocaleString('ko-KR')} {fact.unit} ·{' '}
                  {fact.period}
                  <br />
                  {fact.evidence}
                  <br />
                  <small>
                    투자 판단에 미반영 · 확인 후 위의 공시 수치 등록에서 저장
                  </small>
                </p>
              ))}
            </details>
          )}
          {event.materiality.contractRevenuePct && (
            <p>
              계약 규모 / 공시에 기재된 연매출{' '}
              {event.materiality.contractRevenuePct.value.toFixed(2)}%
            </p>
          )}
          {event.materiality.dilutionPct && (
            <p>
              신주 / 기존 주식 {event.materiality.dilutionPct.value.toFixed(2)}%
            </p>
          )}
          <p>
            시스템 관측 후 가격 변화{' '}
            {event.reaction.priceChangePct?.toFixed(2) ?? '미확인'}% · 분당
            거래량 {event.reaction.volumeRatio?.toFixed(2) ?? '미확인'}배 · 평균
            대비 {event.reaction.extensionAtr?.toFixed(2) ?? '미확인'} ATR
          </p>
          <small>가격에 완전히 반영됐는지는 확정할 수 없습니다.</small>
          {intelligence.newsEvidence?.events
            .filter((value) => value.id === event.id)
            .map((value) => (
              <details key={value.id}>
                <summary>출처·중요도·신선도·가격 반응 근거</summary>
                <p>
                  출처 {Math.round(value.components.trust * 100)} · 중요도{' '}
                  {value.components.materiality == null
                    ? '자료 부족'
                    : Math.round(value.components.materiality * 100)}{' '}
                  · 신선도{' '}
                  {value.components.freshness == null
                    ? '시각 미확인'
                    : Math.round(value.components.freshness * 100)}{' '}
                  · 가격 반응{' '}
                  {value.components.reaction == null
                    ? '자료 부족'
                    : Math.round(value.components.reaction * 100)}
                </p>
                <p>
                  각 항목은 0~100의 근거 우선순위이며 사실일 확률이나 수익확률이
                  아닙니다.
                </p>
                <ul>
                  {value.reasons.map((reason) => (
                    <li key={reason}>{reason}</li>
                  ))}
                </ul>
                <p>
                  {value.scores
                    .map(
                      (score) =>
                        `${intelligence.newsEvidence?.models.find((model) => model.id === score.id)?.label}: ${score.score ?? '필수 자료 부족'}`,
                    )
                    .join(' · ')}
                </p>
              </details>
            ))}
        </article>
      ))}
      <p className="trading-muted">판단 {date(intelligence.assessedAt)}</p>
    </details>
  );
}

function EvidenceForm({ data }: { data: TradingSnapshot }) {
  const [kind, setKind] = useState('consensus');
  const [symbol, setSymbol] = useState(data.instruments?.[0]?.symbol ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  async function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setMessage('');
    const form = new FormData(event.currentTarget);
    const get = (key: string) => {
      const value = form.get(key);
      return typeof value === 'string' ? value : '';
    };
    try {
      const publishedAt = new Date(`${get('publishedAt')}+09:00`).toISOString();
      const payload =
        kind === 'schedule'
          ? {
              symbol: get('symbol'),
              eventId: `earnings:${get('eventId')}`,
              kind: 'schedule',
              title: get('title'),
              startsAt: new Date(`${get('startsAt')}+09:00`).toISOString(),
              publishedAt,
              timeCertainty: get('timeCertainty'),
              sourceUrl: get('sourceUrl'),
            }
          : {
              symbol: get('symbol'),
              eventId: get('eventId'),
              kind: 'facts',
              facts: [
                {
                  metric: get('metric'),
                  value: Number(get('value')),
                  role: kind,
                  unit: get('unit'),
                  period: get('period'),
                  scope: get('scope'),
                  publishedAt,
                  asOf: publishedAt,
                  sourceUrl: get('sourceUrl'),
                  evidence: get('evidence'),
                  provider: get('provider'),
                },
              ],
            };
      const response = await fetch('/api/trading/event-evidence', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = (await response.json()) as {
        error?: string;
        knownAt?: string;
      };
      if (!response.ok) throw new Error(result.error ?? '저장하지 못했습니다.');
      setMessage(
        `저장 완료 · 최초 확보 ${date(result.knownAt)} · 다음 수집에서 반영됩니다.`,
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : '입력값을 확인해 주세요.',
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="trading-evidence">
      <summary>시장 예상치·기업 발표 일정·확인한 수치 등록</summary>
      <p>
        원문을 확인한 자료만 등록하세요. 저장한 시각을 확보 시각으로 기록하며,
        발표 후 등록한 예상치는 해당 발표의 비교에 사용하지 않습니다.
      </p>
      <form className="trading-event-form" onSubmit={submit}>
        <label>
          자료 종류
          <select
            aria-label="자료 종류"
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            <option value="consensus">시장 예상치</option>
            <option value="schedule">기업 실적 발표 일정</option>
            <option value="actual">확인한 공시 수치</option>
            <option value="previous">회사 이전 전망</option>
          </select>
        </label>
        <label>
          종목
          <select
            aria-label="종목"
            name="symbol"
            value={symbol || data.instruments?.[0]?.symbol || ''}
            onChange={(event) => setSymbol(event.target.value)}
            required
          >
            {data.instruments?.map((item) => (
              <option key={item.symbol} value={item.symbol}>
                {item.name} · {item.symbol}
              </option>
            ))}
          </select>
        </label>
        <label>
          {kind === 'schedule'
            ? '발표 기간 (예: 2026-Q3)'
            : kind === 'actual'
              ? '확인한 공시'
              : kind === 'previous'
                ? '이전 전망 자료 이름'
                : '예상치 자료 이름'}
          {kind === 'actual' ? (
            <select name="eventId" aria-label="확인한 공시" required>
              <option value="">공시 선택</option>
              {data.instruments
                ?.find(
                  (item) =>
                    item.symbol === (symbol || data.instruments?.[0]?.symbol),
                )
                ?.eventIntelligence?.events.filter(
                  (item) => item.trust === 'official',
                )
                .map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.title}
                  </option>
                ))}
            </select>
          ) : (
            <input
              name="eventId"
              required
              maxLength={140}
              placeholder="2026-Q3"
            />
          )}
        </label>
        <label>
          자료 공개 시각 (한국 시간)
          <input name="publishedAt" type="datetime-local" required />
        </label>
        {kind === 'schedule' ? (
          <>
            <label>
              발표 이름
              <input
                name="title"
                required
                placeholder="2026년 3분기 실적 발표"
              />
            </label>
            <label>
              발표 예정 시각 (한국 시간)
              <input name="startsAt" type="datetime-local" required />
            </label>
            <label>
              시각 확정 수준
              <select name="timeCertainty" aria-label="시각 확정 수준">
                <option value="company-confirmed">기업이 시각까지 공지</option>
                <option value="date-only">날짜만 공지</option>
              </select>
            </label>
          </>
        ) : (
          <>
            <label>
              수치 종류
              <select name="metric" aria-label="수치 종류">
                {Object.entries(metrics)
                  .filter(
                    ([key]) =>
                      kind !== 'previous' || key === 'guidance_revenue',
                  )
                  .map(([key, label]) => (
                    <option key={key} value={key}>
                      {label}
                    </option>
                  ))}
                {kind !== 'previous' && (
                  <>
                    <option value="contract_value">계약 금액</option>
                    <option value="annual_revenue">공시 기재 연매출</option>
                    <option value="new_shares">신주 수</option>
                    <option value="existing_shares">기존 주식 수</option>
                  </>
                )}
              </select>
            </label>
            <label>
              값<input name="value" type="number" step="any" required />
            </label>
            <label>
              단위
              <select name="unit" aria-label="단위">
                <option>KRW</option>
                <option>USD</option>
                <option>KRW/share</option>
                <option>USD/share</option>
                <option>shares</option>
              </select>
            </label>
            <label>
              실적 기간 (원문과 동일)
              <input
                name="period"
                required
                placeholder="2026-07-01/2026-09-30"
              />
            </label>
            <label>
              연결·별도 기준
              <select name="scope" aria-label="연결·별도 기준">
                <option value="consolidated">연결</option>
                <option value="standalone">별도</option>
                <option value="as-reported">계약·주식 수 공시 기재 기준</option>
              </select>
            </label>
            <label>
              자료 제공자
              <input
                name="provider"
                required
                placeholder="자료 제공기관 이름"
              />
            </label>
            <label className="wide">
              수치가 있는 근거 문장
              <textarea name="evidence" required maxLength={1200} />
            </label>
          </>
        )}
        <label className="wide">
          원문 링크
          <input
            name="sourceUrl"
            type="url"
            required
            placeholder="https://..."
          />
        </label>
        <button type="submit" disabled={busy || !data.instruments?.length}>
          {busy ? '저장 중…' : '원문을 확인한 자료 저장'}
        </button>
        {message && <output className="wide">{message}</output>}
      </form>
    </details>
  );
}

export function EventIntelligencePanel({
  data,
}: {
  data: TradingSnapshot | null;
}) {
  if (!data) return null;
  const instruments = data.instruments ?? [];
  const study = data.eventStudy;
  const upcoming = [
    ...new Map(
      instruments
        .flatMap((item) => item.eventIntelligence?.upcoming ?? [])
        .map((event) => [event.id, event]),
    ).values(),
  ]
    .sort((a, b) => Date.parse(a.startsAt) - Date.parse(b.startsAt))
    .slice(0, 8);
  const coverage = [
    ...new Map(
      instruments
        .flatMap((item) => item.eventIntelligence?.coverage ?? [])
        .filter((row) => row.role !== 'stock-disclosure')
        .map((row) => [row.sourceId, row]),
    ).values(),
  ];
  return (
    <section
      className="trading-panel trading-market-panel"
      id="event-intelligence"
    >
      <div className="trading-panel-heading">
        <div>
          <h2>뉴스·발표와 투자 판단</h2>
          <p>
            예정된 발표, 공식 수치, 발표 전 예상치와 관측 후 가격 반응을 함께
            확인합니다.
          </p>
        </div>
        <span>모의 비교 검증</span>
      </div>
      <div className="trading-event-statuses">
        {coverage.map((row) => (
          <span
            key={row.sourceId}
            className={`trading-feed-state ${row.status === 'connected' ? 'ready' : 'closed'}`}
          >
            {sourceNames[row.sourceId] ?? row.sourceId}:{' '}
            {row.status === 'connected' ? '수집 정상' : '확인 필요'}
          </span>
        ))}
      </div>
      <EarningsConnections data={data} />
      <div className="trading-event-upcoming">
        {upcoming.map((event) => (
          <article className="trading-instrument" key={event.id}>
            <strong>
              {event.url ? (
                <a href={event.url} target="_blank" rel="noreferrer">
                  {event.title} ↗
                </a>
              ) : (
                event.title
              )}
            </strong>
            <p>
              {date(event.startsAt)} ·{' '}
              {['official', 'company-confirmed'].includes(event.timeCertainty)
                ? '발표 시각 확인'
                : event.timeCertainty === 'provider-estimated'
                  ? '공급자 예상 날짜 · 시각 미확인'
                  : '공시 날짜 확인 · 시각 미확인'}
            </p>
            <small>
              {event.active
                ? '현재 신규 매수 보류'
                : `보류 시작 ${date(event.windowStart)}`}{' '}
              · 종료 {date(event.windowEnd)}
            </small>
          </article>
        ))}
        {!upcoming.length && (
          <p className="trading-muted">
            현재 수집 범위에서 7일 이내 발표가 없습니다. 더 먼 예상 날짜와
            공급자 상태는 위 자동 수집에서 확인할 수 있습니다.
          </p>
        )}
      </div>
      {!upcoming.some((event) => event.category === 'earnings') && (
        <p className="trading-muted">
          7일 이내에 수집된 기업 실적 일정이 없습니다. 공급자의 예상 날짜는
          기업이 확인한 발표 시각과 구분합니다.
        </p>
      )}
      {study?.newsModels && (
        <>
          <h3>뉴스 신뢰도·가중치 비교</h3>
          <p>
            출처와 원문 주소를 함께 확인하고, 같은 사건의 반복 기사는 묶습니다.
            중요도는 실제 수치, 신선도는 원래 발표 시각, 반응은 관측한
            가격·거래량으로 평가합니다.
          </p>
          <p className="trading-muted">
            아래 비중은 검증할 초기 후보입니다. 수익확률이 아니며 주문량을
            늘리는 데 사용하지 않습니다. 미확인 소문과 수치·발표 시각·가격
            반응이 부족한 사건은 호재로 승격하지 않습니다.
          </p>
          <div className="trading-event-comparison-table">
            <table>
              <thead>
                <tr>
                  <th>가중치 후보</th>
                  <th>출처/중요/신선/반응 비중</th>
                  <th>측정 비교 / 확인된 사건</th>
                  <th>비용 후</th>
                  <th>비용 2배</th>
                  <th>최대 낙폭</th>
                </tr>
              </thead>
              <tbody>
                {study.newsModels.models.map((model) => (
                  <tr key={model.id}>
                    <th>{model.label}</th>
                    <td>
                      {[
                        model.weights.trust,
                        model.weights.materiality,
                        model.weights.freshness,
                        model.weights.reaction,
                      ]
                        .map((weight) => Math.round(weight * 100))
                        .join(' / ')}
                      %
                    </td>
                    <td>
                      {model.measuredPairs}쌍 / {model.informativePairs}쌍
                    </td>
                    <td>{r(model.cumulativeR)}</td>
                    <td>{r(model.doubleCostR)}</td>
                    <td>{r(model.maxDrawdownR)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="trading-muted">
            같은 기술 신호·비용으로 비교하며, 보류한 진입은 현금 보유 0 R입니다.
            관련 사건이 없었던 신호를 가중치의 효과 검증 표본으로 세지 않습니다.
          </p>
          {study.newsModels.models.map((model) => (
            <details className="trading-evidence" key={model.id}>
              <summary>
                {model.label} ·{' '}
                {model.verdict === 'eligible_for_review'
                  ? '승격 검토 가능'
                  : '검증 근거 축적 중'}
              </summary>
              <p>
                관측 중 {model.pendingPairs}쌍 · 관측 공백 등 측정 미완료{' '}
                {model.unmeasuredPairs}쌍 · 보류 {model.skippedEntries}건
              </p>
              <ul>
                {model.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
              <p>검증 전 자동 승격하거나 가중치를 자동 변경하지 않습니다.</p>
            </details>
          ))}
        </>
      )}
      {study && (
        <>
          <h3>같은 매수 신호의 뉴스 반영 전후 비교</h3>
          <p>
            누적 {study.totalPairs}쌍 · 측정 가능 {study.measuredPairs}쌍 · 관측
            중 {study.pendingPairs}쌍 · 관측 공백 등 측정 미완료{' '}
            {study.unmeasuredPairs}쌍 · 뉴스 조건으로 건너뛴 진입{' '}
            {study.skippedEntries}건
          </p>
          <div className="trading-event-comparison-table">
            <table>
              <thead>
                <tr>
                  <th>조건</th>
                  <th>완결 거래</th>
                  <th>비용 후 누적</th>
                  <th>비용 2배</th>
                  <th>누적 R 최대 낙폭</th>
                </tr>
              </thead>
              <tbody>
                {[
                  { label: '기존 가격·거래량', value: study.baseline },
                  { label: '뉴스·발표 반영', value: study.events },
                ].map(({ label, value }) => (
                  <tr key={label}>
                    <th>{label}</th>
                    <td>{value.trades}</td>
                    <td>{r(value.cumulativeR)}</td>
                    <td>{r(value.doubleCostR)}</td>
                    <td>{r(value.maxDrawdownR)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p>
            신호당 평균 개선 {r(study.difference.average)} · 같은 날 신호를 묶은
            t=3 하한 {r(study.difference.lowerT3)}
          </p>
          <p className="trading-muted">
            R은 각 거래의 최초 계획 손실 기준입니다. 계좌 수익률과 다르며,
            건너뛴 진입은 현금 보유 0 R로 비교합니다. 관측 공백이 해결되지 않은
            결과는 제외 건수를 함께 확인합니다.
          </p>
          <details className="trading-evidence">
            <summary>
              {study.verdict === 'eligible_for_review'
                ? '승격 검토 기준 통과'
                : '검증 근거 축적 중'}
            </summary>
            <ul>
              {study.reasons.map((reason) => (
                <li key={reason}>{reason}</li>
              ))}
            </ul>
            <p>
              자동 승격하지 않습니다. 새 규칙의 기록을 기존 전략 승격 자료와
              섞지 않습니다.
            </p>
          </details>
          <details className="trading-evidence">
            <summary>최근 비교 신호</summary>
            {study.recent.map((pair) => (
              <p key={pair.id}>
                {pair.symbol} · {date(pair.createdAt)} · 기존{' '}
                {pair.baselineStatus} {r(pair.baselineR)} / 반영{' '}
                {pair.eventsStatus} {r(pair.eventsR)}
                <br />
                {pair.reasons.join(' · ')}
              </p>
            ))}
          </details>
        </>
      )}
      <EvidenceForm data={data} />
      <div className="trading-event-instruments">
        {instruments
          .filter(
            (item) =>
              item.eventIntelligence &&
              (item.eventIntelligence.events.length ||
                item.eventIntelligence.status !== 'clear'),
          )
          .slice(0, 12)
          .map((item) => (
            <article key={item.symbol}>
              <h3>
                {item.name} · {item.symbol}
              </h3>
              <EventDetails intelligence={item.eventIntelligence} />
            </article>
          ))}
      </div>
    </section>
  );
}
