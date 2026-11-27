export type MorningTask = {
  id: string;
  kind: 'day-plan' | 'task';
  title: string;
  dueAt: string | null;
  completed: boolean;
};

export type MorningEvent = {
  id: string;
  title: string;
  startAt: string;
  endAt: string;
  allDay: boolean;
};

export type CodexAccount = {
  id: 'primary' | 'secondary';
  status: 'ready' | 'login-required' | 'unavailable' | 'duplicate';
  windows: {
    remaining: number;
    minutes: number | null;
    resetsAt: number | null;
  }[];
};

export type MorningSnapshot = {
  date: string;
  checkedAt: string;
  ariaUrl: string;
  events: MorningEvent[] | null;
  tasks: MorningTask[];
  tasksLoaded: boolean;
  weather: {
    summary: string;
    targetAt: string;
    rainProbability: number | null;
  } | null;
  codex: { checkedAt: string; accounts: CodexAccount[] } | null;
};

const inSeoul = { timeZone: 'Asia/Seoul' };
const kstDay = new Intl.DateTimeFormat('en-CA', {
  ...inSeoul,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});
const kstTime = new Intl.DateTimeFormat('ko-KR', {
  ...inSeoul,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});
const halfHour = 30 * 60_000;
const fiveMinutes = 5 * 60_000;

export function morningDate(value: string | number | Date) {
  return kstDay.format(new Date(value));
}

export function morningTime(value: string | number) {
  return kstTime.format(new Date(value));
}

// Aria stores calendar timestamps as timezone-naive Korea Standard Time.
export function ariaTimestamp(value: unknown) {
  if (typeof value !== 'string') return null;
  const local = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(value);
  const date = new Date(local ? value + '+09:00' : value);
  return Number.isFinite(date.valueOf()) ? date.toISOString() : null;
}

export function overlapsFocus(
  events: MorningEvent[],
  start: number,
  end: number,
) {
  return events.some(
    (event) =>
      !event.allDay &&
      Date.parse(event.startAt) < end &&
      Date.parse(event.endAt) > start,
  );
}

export function focusTitle(task: MorningTask) {
  return '집중 시간 · ' + task.title;
}

export function focusSlot(
  events: MorningEvent[],
  task: MorningTask,
  now: number,
) {
  const day = morningDate(now);
  const endOfDay = Date.parse(day + 'T00:00:00+09:00') + 86_400_000;
  const due = task.dueAt ? Date.parse(task.dueAt) : null;
  const deadline =
    due !== null && due > now ? Math.min(endOfDay, due) : endOfDay;
  let start = Math.ceil((now + 60_000) / fiveMinutes) * fiveMinutes;
  for (const event of events) {
    if (event.allDay || Date.parse(event.endAt) <= start) continue;
    if (Date.parse(event.startAt) >= start + halfHour) break;
    start = Math.ceil(Date.parse(event.endAt) / fiveMinutes) * fiveMinutes;
  }
  return start + halfHour <= deadline
    ? {
        startAt: new Date(start).toISOString(),
        endAt: new Date(start + halfHour).toISOString(),
      }
    : null;
}

export function validFocusTime(value: unknown, now: number) {
  if (typeof value !== 'string') return null;
  const start = Date.parse(value);
  if (!Number.isFinite(start) || start <= now || start % fiveMinutes !== 0)
    return null;
  const end = start + halfHour;
  return morningDate(start) === morningDate(now) &&
    morningDate(end - 1) === morningDate(now)
    ? { start, end }
    : null;
}
