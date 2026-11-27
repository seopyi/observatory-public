'use client';
import { useState } from 'react';
import {
  CartesianGrid,
  Line,
  LineChart,
  ReferenceLine,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import type { TradingSnapshot } from '@/lib/trading';
const clock = (n: number) =>
  new Date(n).toLocaleTimeString('ko-KR', {
    hour: '2-digit',
    minute: '2-digit',
  });
const date = (n: number) =>
  new Date(n).toLocaleDateString('ko-KR', { month: 'numeric', day: 'numeric' });
export function TradingCharts({ data }: { data: TradingSnapshot | null }) {
  const [selected, setSelected] = useState(''),
    [range, setRange] = useState('5m'),
    [currency, setCurrency] = useState<'KRW' | 'USD'>('USD');
  const instrument =
    data?.instruments?.find((r) => r.symbol === selected) ??
    data?.instruments?.find((r) => r.state === 'ready') ??
    data?.instruments?.[0];
  const live = instrument
    ? (data?.priceHistory?.[instrument.symbol] ?? [])
    : [];
  const points = (
    range === '1m'
      ? (instrument?.intraday?.oneMinute.map((r) => ({
          ...r,
          at: Date.parse(r.at),
          price: r.close,
        })) ?? [])
      : range === '5m'
        ? (instrument?.intraday?.fiveMinute.map((r) => ({
            ...r,
            at: Date.parse(r.at),
            price: r.close,
          })) ?? [])
        : range === 'observed'
          ? live.map((r) => ({ at: Date.parse(r.at), price: r.price }))
          : (instrument?.bars?.map((r) => ({
              at: Date.parse(r.at),
              price: r.close,
            })) ?? [])
  ).filter((r) => Number.isFinite(r.at) && r.price > 0);
  const account = data?.accounts.find((r) => r.currency === currency);
  const returnPct =
    account && account.initialCash > 0
      ? (account.pnl / account.initialCash) * 100
      : null;
  const equity = (data?.equityHistory ?? []).map((r) => ({
    at: Date.parse(r.at),
    pnl: r[currency] - (account?.initialCash ?? 0),
  }));
  const orders =
    data?.orders.filter((o) => o.symbol === instrument?.symbol) ?? [];
  const position = data?.positions.find((p) => p.symbol === instrument?.symbol);
  const snapshotAt = Date.parse(data?.updatedAt ?? '');
  const recommendation = data?.recommendations?.find(
    (item) =>
      item.symbol === instrument?.symbol &&
      (!Number.isFinite(snapshotAt) ||
        Date.parse(item.expiresAt) > snapshotAt) &&
      ['pending', 'held', 'approved_pending_revalidation'].includes(
        item.status,
      ),
  );
  const minuteRange = range === '1m' || range === '5m';
  return (
    <section className="trading-panel trading-market-panel">
      <div className="trading-panel-heading">
        <div>
          <h2>시세와 모의계좌 흐름</h2>
          <p>
            새로 수신한 관측값만 추가합니다. 장 마감·시세 지연 시 선이 멈추며,
            값을 만들어 움직이지 않습니다.
          </p>
        </div>
        <span>약 60초마다 갱신</span>
      </div>
      <div className="trading-charts-grid">
        <div className="trading-chart-block">
          <div className="trading-chart-controls">
            <select
              aria-label="차트 종목"
              value={instrument?.symbol ?? ''}
              onChange={(e) => setSelected(e.target.value)}
            >
              {data?.instruments?.map((r) => (
                <option key={r.symbol} value={r.symbol}>
                  {r.name} · {r.symbol}
                </option>
              ))}
            </select>
            <div className="trading-chart-tabs">
              <button
                aria-pressed={range === '1m'}
                onClick={() => setRange('1m')}
              >
                1분
              </button>
              <button
                aria-pressed={range === '5m'}
                onClick={() => setRange('5m')}
              >
                5분
              </button>
              <button
                aria-pressed={range === 'observed'}
                onClick={() => setRange('observed')}
              >
                수신 시세
              </button>
              <button
                aria-pressed={range === 'daily'}
                onClick={() => setRange('daily')}
              >
                확정 일봉
              </button>
            </div>
          </div>
          <div className="trading-chart-caption">
            <strong>
              {instrument?.name ?? '종목 수신 대기'}{' '}
              {instrument?.price?.toLocaleString('ko-KR', {
                maximumFractionDigits: 2,
              }) ?? '—'}{' '}
              {instrument?.currency}
            </strong>
            <span>
              {range === 'daily'
                ? '확정 일별 종가'
                : `${points.length}개 ${range === '1m' ? '완성 1분봉' : range === '5m' ? '완성 5분봉' : '관측점'} · ${instrument?.state === 'closed' ? '장 종료' : instrument?.state === 'ready' ? '시세 수신' : '새 시세 확인 필요'}`}
            </span>
          </div>
          <div className="trading-chart-canvas">
            {points.length ? (
              <LineChart
                responsive
                width="100%"
                height="100%"
                data={points}
                margin={{ top: 12, right: 18, left: 2, bottom: 12 }}
              >
                <CartesianGrid stroke="var(--border)" vertical={false} />
                <XAxis
                  dataKey="at"
                  type="number"
                  domain={['dataMin', 'dataMax']}
                  tickFormatter={range === 'daily' ? date : clock}
                  minTickGap={45}
                  stroke="var(--muted-foreground)"
                  tick={{ fontSize: 12 }}
                />
                <YAxis
                  domain={['auto', 'auto']}
                  tickFormatter={(n) =>
                    n.toLocaleString('en-US', { maximumFractionDigits: 1 })
                  }
                  width={65}
                  stroke="var(--muted-foreground)"
                  tick={{ fontSize: 12 }}
                />
                <Tooltip
                  contentStyle={{
                    background: 'var(--card)',
                    border: '1px solid var(--border)',
                    color: 'var(--foreground)',
                  }}
                  labelFormatter={(v) =>
                    new Date(Number(v)).toLocaleString('ko-KR')
                  }
                  formatter={(v, name, item) => {
                    const volume = Number(item.payload?.volume);
                    const formatted = Number(v).toLocaleString('ko-KR', {
                      maximumFractionDigits: 2,
                    });
                    return [
                      minuteRange && name === '종가' && Number.isFinite(volume)
                        ? `${formatted} · 거래량 ${volume.toLocaleString('ko-KR')}`
                        : formatted,
                      String(name),
                    ];
                  }}
                />
                {minuteRange && (
                  <>
                    <Line
                      type="linear"
                      dataKey="high"
                      name="고가"
                      stroke="var(--success)"
                      strokeWidth={1}
                      strokeOpacity={0.55}
                      dot={false}
                      isAnimationActive={false}
                    />
                    <Line
                      type="linear"
                      dataKey="open"
                      name="시가"
                      stroke="var(--muted-foreground)"
                      strokeWidth={1}
                      strokeOpacity={0.35}
                      dot={false}
                      isAnimationActive={false}
                    />
                    <Line
                      type="linear"
                      dataKey="low"
                      name="저가"
                      stroke="var(--destructive)"
                      strokeWidth={1}
                      strokeOpacity={0.55}
                      dot={false}
                      isAnimationActive={false}
                    />
                  </>
                )}
                <Line
                  type="linear"
                  dataKey="price"
                  name={minuteRange ? '종가' : '가격'}
                  stroke="var(--primary)"
                  strokeWidth={2}
                  dot={points.length < 2}
                  isAnimationActive={false}
                />
                {range === 'observed' &&
                  orders
                    .filter(
                      (o) =>
                        Date.parse(o.filledAt) >= points[0].at &&
                        Date.parse(o.filledAt) <= points.at(-1)!.at,
                    )
                    .map((o) => (
                      <ReferenceLine
                        key={o.id}
                        x={Date.parse(o.filledAt)}
                        stroke={
                          o.side === 'buy'
                            ? 'var(--success)'
                            : 'var(--destructive)'
                        }
                        label={{
                          value: o.side === 'buy' ? '매수' : '매도',
                          fill: 'var(--foreground)',
                          fontSize: 12,
                        }}
                      />
                    ))}
                {position?.risk && (
                  <ReferenceLine
                    y={position.risk.stopPrice}
                    stroke="var(--destructive)"
                    strokeDasharray="4 4"
                    label={{
                      value: '손절선',
                      fill: 'var(--destructive)',
                      fontSize: 12,
                    }}
                  />
                )}
                {range !== 'daily' && recommendation?.plan && (
                  <>
                    <ReferenceLine
                      y={recommendation.price}
                      stroke="var(--muted-foreground)"
                      strokeDasharray="2 4"
                      label={{
                        value: '판단 시세',
                        fill: 'var(--muted-foreground)',
                        fontSize: 11,
                      }}
                    />
                    <ReferenceLine
                      y={recommendation.plan.entryPrice}
                      stroke="var(--warning)"
                      strokeDasharray="3 3"
                      label={{
                        value: '계획 진입',
                        fill: 'var(--warning)',
                        fontSize: 11,
                      }}
                    />
                    {recommendation.plan.triggerPrice && (
                      <ReferenceLine
                        y={recommendation.plan.triggerPrice}
                        stroke="var(--chart-3)"
                        strokeDasharray="2 5"
                        label={{
                          value: '진입 기준',
                          fill: 'var(--chart-3)',
                          fontSize: 11,
                        }}
                      />
                    )}
                    <ReferenceLine
                      y={
                        recommendation.plan.invalidationPrice ??
                        recommendation.plan.stopPrice
                      }
                      stroke="var(--destructive)"
                      strokeDasharray="4 4"
                      label={{
                        value: '손절·무효화',
                        fill: 'var(--destructive)',
                        fontSize: 11,
                      }}
                    />
                    <ReferenceLine
                      y={recommendation.plan.targetPrice}
                      stroke="var(--success)"
                      strokeDasharray="4 4"
                      label={{
                        value: '추천 목표',
                        fill: 'var(--success)',
                        fontSize: 11,
                      }}
                    />
                  </>
                )}
              </LineChart>
            ) : (
              <div className="trading-empty compact">
                시세를 수집하면 첫 관측점이 표시됩니다.
              </div>
            )}
          </div>
          <p className="trading-muted">
            {points.length === 1 && range === 'observed'
              ? '첫 가격을 받았습니다. 다음 새 시세부터 선이 이어집니다. '
              : ''}
            기준{' '}
            {instrument?.at
              ? new Date(instrument.at).toLocaleString('ko-KR')
              : '미수신'}{' '}
            · 출처 Yahoo Finance · 공개 참고 분봉은 지연·누락 가능 · 추천선은
            유효한 shadow 추천에만 표시
          </p>
          {recommendation?.plan && range !== 'daily' && (
            <p className="trading-muted">
              판단 시세는 추천을 만든 관측값, 계획 진입은 비용 가정을 반영한
              가격입니다. 승인 뒤에도 다음 새 시세에서 전략·시장·공시 조건을
              다시 확인하며, 무효화선 이하이거나 조건이 바뀌면 진입하지
              않습니다.
            </p>
          )}
        </div>
        <div className="trading-chart-block">
          <div className="trading-chart-controls">
            <strong>주 모의계좌 순손익</strong>
            <div className="trading-chart-tabs">
              <button
                aria-pressed={currency === 'USD'}
                onClick={() => setCurrency('USD')}
              >
                USD
              </button>
              <button
                aria-pressed={currency === 'KRW'}
                onClick={() => setCurrency('KRW')}
              >
                KRW
              </button>
            </div>
          </div>
          <div className="trading-chart-caption">
            <strong>
              {returnPct !== null
                ? `${returnPct > 0 ? '+' : ''}${returnPct.toFixed(2)}% · `
                : ''}
              {account
                ? new Intl.NumberFormat('ko-KR', {
                    style: 'currency',
                    currency,
                  }).format(account.pnl)
                : '—'}
            </strong>
            <span>평가손익 포함 · 비교계좌 제외</span>
          </div>
          <div className="trading-chart-canvas">
            <LineChart
              responsive
              width="100%"
              height="100%"
              data={equity}
              margin={{ top: 12, right: 18, left: 2, bottom: 12 }}
            >
              <CartesianGrid stroke="var(--border)" vertical={false} />
              <XAxis
                dataKey="at"
                type="number"
                domain={['dataMin', 'dataMax']}
                tickFormatter={clock}
                minTickGap={45}
                stroke="var(--muted-foreground)"
                tick={{ fontSize: 12 }}
              />
              <YAxis
                domain={([min, max]) =>
                  min === max ? [min - 1, max + 1] : [min, max]
                }
                width={65}
                stroke="var(--muted-foreground)"
                tick={{ fontSize: 12 }}
              />
              <Tooltip
                contentStyle={{
                  background: 'var(--card)',
                  border: '1px solid var(--border)',
                  color: 'var(--foreground)',
                }}
                labelFormatter={(v) =>
                  new Date(Number(v)).toLocaleString('ko-KR')
                }
                formatter={(v) => [
                  Number(v).toFixed(currency === 'KRW' ? 0 : 2),
                  `${currency} 순손익`,
                ]}
              />
              <ReferenceLine
                y={0}
                stroke="var(--muted-foreground)"
                strokeDasharray="3 3"
              />
              <Line
                dataKey="pnl"
                type="linear"
                stroke={
                  (account?.pnl ?? 0) < 0
                    ? 'var(--destructive)'
                    : 'var(--success)'
                }
                strokeWidth={2}
                dot={false}
                isAnimationActive={false}
              />
            </LineChart>
          </div>
          <p className="trading-muted">
            체결이 없으면 0선이 유지됩니다. 수수료 가정 포함 · 세금·배당 미포함.
          </p>
        </div>
      </div>
    </section>
  );
}
