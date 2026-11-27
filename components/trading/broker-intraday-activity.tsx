'use client';

import { useState } from 'react';
import type { PortfolioAccount } from '@/lib/trading-portfolio';

const strategies: Record<string, string> = {
  'intraday-ema-pullback': 'EMA 눌림목',
  'intraday-vwap-reclaim': 'VWAP 재돌파',
  'intraday-orb': '개장 범위 돌파',
};
const states = {
  closed: '청산 완료',
  open: '보유 중',
  rejected: '주문 거절',
  pending: '체결 대기',
  unknown: '응답 확인 중',
  unfilled: '미체결 종료',
};
const exits: Record<string, string> = {
  stop: '손절',
  target: '목표 도달',
  holding_limit: '보유시간',
  session_close: '장 마감',
};
const money = (v: number | null, currency: string) =>
  v === null
    ? '—'
    : new Intl.NumberFormat('ko-KR', {
        style: 'currency',
        currency,
        maximumFractionDigits: currency === 'KRW' ? 0 : 2,
      }).format(v);

export function BrokerIntradayActivity({
  account,
  currency,
  onSelect,
  onHistory,
}: {
  account: PortfolioAccount;
  currency: 'KRW' | 'USD';
  onSelect: (symbol: string) => void;
  onHistory: () => void;
}) {
  const [selectedDay, setSelectedDay] = useState('');
  const all = (account.intradayTrades ?? []).filter(
    (t) => t.currency === currency,
  );
  const days = [
    ...new Set(all.map((t) => t.sessionDate).filter((d): d is string => !!d)),
  ]
    .sort()
    .reverse();
  const today = new Intl.DateTimeFormat('en-CA', {
    timeZone: currency === 'KRW' ? 'Asia/Seoul' : 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  const day = days.includes(selectedDay)
    ? selectedDay
    : days.includes(today)
      ? today
      : days[0];
  const rows = all.filter((t) => t.sessionDate === day);
  const closed = rows.filter((t) => t.status === 'closed');
  const fills = rows.reduce((n, t) => n + t.fills, 0);
  const gross = closed.reduce((n, t) => n + (t.grossRealizedPnl ?? 0), 0);
  return (
    <section className="account-activity" aria-label="한투 장중 매매 기록">
      <div className="account-activity-heading">
        <div>
          <h2>장중 매매 기록</h2>
          <p>한투 모의계좌에서 확인한 주문·체결</p>
        </div>
        <div>
          {days.length > 0 && (
            <select
              aria-label="장중 거래일 선택"
              value={day}
              onChange={(e) => setSelectedDay(e.target.value)}
            >
              {days.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          )}
          <button type="button" onClick={onHistory}>
            전체 체결 내역
          </button>
        </div>
      </div>
      {day && day !== today && (
        <p className="account-activity-note">
          오늘({today}) 장중 체결은 아직 없습니다. 최근 거래일 기록을
          표시합니다.
        </p>
      )}
      {rows.length ? (
        <>
          <div className="account-activity-totals">
            <span>
              체결 <b>{fills}건</b>
            </span>
            <span>
              청산 <b>{closed.length}건</b>
            </span>
            <span>
              주문 거절{' '}
              <b>{rows.filter((t) => t.status === 'rejected').length}건</b>
            </span>
            <span>
              청산 가격 차이 손익{' '}
              <b
                className={
                  gross > 0 ? 'account-profit' : gross < 0 ? 'account-loss' : ''
                }
              >
                {gross > 0 ? '+' : ''}
                {money(gross, currency)}
              </b>
            </span>
          </div>
          <div className="account-table-scroll">
            <table className="account-table account-activity-table">
              <caption className="sr-only">
                거래일 {day} 한투 장중 매수·매도와 청산 결과
              </caption>
              <thead>
                <tr>
                  <th>종목 / 전략</th>
                  <th>상태</th>
                  <th>매수 체결</th>
                  <th>매도 체결</th>
                  <th>가격 차이 손익</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <button
                        type="button"
                        className="account-activity-stock"
                        aria-label={`${t.name} 매매 기록 보기`}
                        onClick={() => onSelect(t.symbol)}
                      >
                        <strong>{t.name}</strong>
                        <small>
                          {t.symbol} ·{' '}
                          {strategies[t.strategyId] ?? t.strategyId}
                        </small>
                      </button>
                    </td>
                    <td>
                      {states[t.status]}
                      {t.exitReason && (
                        <small>{exits[t.exitReason] ?? t.exitReason}</small>
                      )}
                    </td>
                    <td>
                      {money(t.entryPrice, currency)}
                      {t.boughtQuantity > 0 && (
                        <small>{t.boughtQuantity}주</small>
                      )}
                    </td>
                    <td>
                      {money(t.exitPrice, currency)}
                      {t.soldQuantity > 0 && <small>{t.soldQuantity}주</small>}
                    </td>
                    <td
                      className={
                        (t.grossRealizedPnl ?? 0) > 0
                          ? 'account-profit'
                          : (t.grossRealizedPnl ?? 0) < 0
                            ? 'account-loss'
                            : ''
                      }
                    >
                      {(t.grossRealizedPnl ?? 0) > 0 ? '+' : ''}
                      {money(t.grossRealizedPnl, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="account-activity-note">
            매수·매도는 각각 1건으로 집계합니다. 손익은 체결 가격 차이이며
            총비용·순수익은 아직 확정되지 않았습니다.
          </p>
        </>
      ) : (
        <p className="account-activity-note">
          조회된 장중 주문·체결 기록이 없습니다. 새 기록이 확인되면 자동으로
          표시합니다.
        </p>
      )}
    </section>
  );
}
