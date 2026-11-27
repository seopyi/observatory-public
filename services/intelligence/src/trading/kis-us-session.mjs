// NYSE and Nasdaq published calendars, verified 2026-10-02.
// https://www.nyse.com/trade/hours-calendars
// https://nasdaqtrader.com/Trader.aspx?id=Calendar
const holidays = {
  2026: [
    '01-01',
    '01-19',
    '02-16',
    '04-03',
    '05-25',
    '06-19',
    '07-03',
    '09-07',
    '11-26',
    '12-25',
  ],
  2027: [
    '01-01',
    '01-18',
    '02-15',
    '03-26',
    '05-31',
    '06-18',
    '07-05',
    '09-06',
    '11-25',
    '12-24',
  ],
  2028: [
    '01-17',
    '02-21',
    '04-14',
    '05-29',
    '06-19',
    '07-04',
    '09-04',
    '11-23',
    '12-25',
  ],
};
const early = new Set([
  '2026-11-27',
  '2026-12-24',
  '2027-11-26',
  '2028-07-03',
  '2028-11-24',
]);
export function usSessionDate(at) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(at));
}
export function usLocalTime(date, time) {
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute, second = 0] = time.split(':').map(Number);
  const desired = Date.UTC(year, month - 1, day, hour, minute, second);
  let candidate = desired;
  for (let i = 0; i < 3; i++) {
    const p = Object.fromEntries(
      new Intl.DateTimeFormat('en', {
        timeZone: 'America/New_York',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23',
      })
        .formatToParts(new Date(candidate))
        .map((x) => [x.type, x.value]),
    );
    const correction =
      desired -
      Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second);
    candidate += correction;
    if (!correction) break;
  }
  return candidate;
}
export function usSession(at) {
  const date = usSessionDate(at);
  const year = +date.slice(0, 4);
  const verified = Object.hasOwn(holidays, year);
  const weekday = new Date(`${date}T12:00:00Z`).getUTCDay();
  const openDay =
    verified &&
    weekday > 0 &&
    weekday < 6 &&
    !holidays[year].includes(date.slice(5));
  const start = usLocalTime(date, '09:30');
  const end = usLocalTime(date, early.has(date) ? '13:00' : '16:00');
  return {
    date,
    verified,
    openDay,
    start,
    end,
    earlyClose: early.has(date),
    orderAllowed: openDay && at >= start && at < end,
  };
}
export function usTradingMinuteIsValid(minuteAt, at) {
  const session = usSession(at);
  const minute = Date.parse(minuteAt ?? '');
  return (
    session.orderAllowed &&
    minute >= session.start &&
    minute < session.end &&
    minute + 60_000 <= at &&
    at - minute <= 180_000
  );
}
