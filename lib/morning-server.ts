import {
  ariaTimestamp,
  focusTitle,
  morningDate,
  overlapsFocus,
  validFocusTime,
  type MorningEvent,
  type MorningSnapshot,
  type MorningTask,
} from '@/lib/morning';

const ariaUrl = () => process.env.ARIA_API_URL ?? 'http://127.0.0.1:8000';
const usageUrl = () =>
  process.env.CODEX_USAGE_URL ?? 'http://127.0.0.1:4327/usage';

type Row = Record<string, unknown>;
const row = (value: unknown): Row | null =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Row)
    : null;
const list = (value: unknown): Row[] =>
  Array.isArray(value)
    ? value.map(row).filter((item): item is Row => item !== null)
    : [];
const text = (value: unknown) =>
  typeof value === 'string' ? value.trim() : '';

async function readJson(url: string, timeout: number): Promise<unknown> {
  try {
    const response = await fetch(url, {
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(timeout),
      headers: { accept: 'application/json' },
    });
    return response.ok ? await response.json() : null;
  } catch {
    return null;
  }
}

function parseEvent(item: Row): MorningEvent | null {
  const id = text(item.id);
  const title = text(item.title);
  const startAt = ariaTimestamp(item.start_at);
  const endAt = ariaTimestamp(item.end_at);
  return id && title && startAt && endAt && endAt > startAt
    ? {
        id,
        title,
        startAt,
        endAt,
        allDay: item.is_all_day === 1 || item.is_all_day === true,
      }
    : null;
}

function parseTask(
  item: Row,
  kind: MorningTask['kind'],
  day: string,
): MorningTask | null {
  const id = text(item.id);
  const title = text(item.title);
  const dueAt = ariaTimestamp(item.due_at);
  const completedAt = ariaTimestamp(item.completed_at);
  const completed = Boolean(
    completedAt || item.is_completed === 1 || item.is_completed === true,
  );
  if (!id || !title || /^\[(메모|캡처)\]/.test(title)) return null;
  if (kind === 'task' && (!dueAt || morningDate(dueAt) > day)) return null;
  if (
    kind === 'task' &&
    completed &&
    (!completedAt || morningDate(completedAt) !== day)
  )
    return null;
  return {
    id,
    kind,
    title,
    dueAt,
    completed,
  };
}

async function loadAriaDay(day: string) {
  const [dayPlan, regular] = await Promise.all([
    readJson(new URL('/api/day-plan?date=' + day, ariaUrl()).href, 3_500),
    readJson(
      new URL('/api/tasks?include_completed=true', ariaUrl()).href,
      3_500,
    ),
  ]);
  const plan = row(dayPlan);
  const events = Array.isArray(plan?.events)
    ? list(plan.events)
        .map(parseEvent)
        .filter((event) => event !== null)
        .sort((a, b) => a.startAt.localeCompare(b.startAt))
    : null;
  const tasks = [
    ...list(regular)
      .map((item) => parseTask(item, 'task', day))
      .filter((task) => task !== null)
      .sort((a, b) => (a.dueAt ?? '').localeCompare(b.dueAt ?? '')),
    ...list(plan?.items)
      .map((item) => parseTask(item, 'day-plan', day))
      .filter((task) => task !== null),
  ].sort((a, b) => Number(a.completed) - Number(b.completed));
  return {
    events,
    tasks,
    tasksLoaded: Array.isArray(regular) && Array.isArray(plan?.items),
  };
}

export async function loadMorningSnapshot(
  now = new Date(),
): Promise<MorningSnapshot> {
  const date = morningDate(now);
  const [aria, forecast, usage] = await Promise.all([
    loadAriaDay(date),
    readJson(new URL('/server/weather?hours_ahead=3', ariaUrl()).href, 4_000),
    readJson(usageUrl(), 8_000),
  ]);
  const report = row(row(forecast)?.report);
  const summary = text(report?.summary);
  const targetAt = ariaTimestamp(report?.target_at);
  const weather =
    summary && targetAt && morningDate(targetAt) === date
      ? {
          summary,
          targetAt,
          rainProbability:
            typeof report?.rain_probability === 'number'
              ? report.rain_probability
              : null,
        }
      : null;
  return {
    date,
    checkedAt: now.toISOString(),
    ariaUrl: process.env.ARIA_WEB_URL ?? 'http://127.0.0.1:8000/web',
    ...aria,
    weather,
    codex: usage as MorningSnapshot['codex'],
  };
}

async function writeAria(path: string, method: string, body?: object) {
  const response = await fetch(new URL(path, ariaUrl()), {
    method,
    redirect: 'manual',
    signal: AbortSignal.timeout(5_000),
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  return response.ok;
}

export async function applyMorningAction(body: unknown, now = Date.now()) {
  const input = row(body);
  const id = text(input?.id);
  const kind = input?.kind;
  const action = input?.action;
  if (
    !/^[A-Za-z0-9_-]{1,100}$/.test(id) ||
    (kind !== 'task' && kind !== 'day-plan') ||
    (action !== 'complete' && action !== 'focus')
  )
    return 400;

  const day = morningDate(now);
  const { events, tasks, tasksLoaded } = await loadAriaDay(day);
  if (!tasksLoaded) return 503;
  const task = tasks.find((item) => item.id === id && item.kind === kind);
  if (!task) return 409;

  if (action === 'complete') {
    if (task.completed) return 200;
    return (await (kind === 'day-plan'
      ? writeAria('/api/day-plan/items/' + id + '/check', 'POST', {})
      : writeAria('/api/tasks/' + id + '/done', 'PATCH')))
      ? 200
      : 502;
  }

  const slot = validFocusTime(input?.startAt, now);
  if (!slot || task.completed) return 409;
  if (!events) return 503;
  const { start, end } = slot;
  const startAt = new Date(start).toISOString();
  const endAt = new Date(end).toISOString();
  const title = focusTitle(task);
  if (
    events.some(
      (event) =>
        event.startAt === startAt &&
        event.endAt === endAt &&
        event.title === title,
    )
  )
    return 200;
  const due = task.dueAt ? Date.parse(task.dueAt) : null;
  if (due !== null && due > now && end > due) return 409;
  // The day-plan API filters by start date. Recheck meetings already in progress
  // that began on an earlier date, as well as events added since the page loaded.
  const calendar = await readJson(
    new URL(
      '/api/events?start_date=0001-01-01T00:00:00&end_date=' +
        day +
        'T23:59:59',
      ariaUrl(),
    ).href,
    3_500,
  );
  if (!Array.isArray(calendar)) return 503;
  const currentEvents = list(calendar)
    .map(parseEvent)
    .filter((event) => event !== null);
  if (
    currentEvents.some(
      (event) =>
        event.startAt === startAt &&
        event.endAt === endAt &&
        event.title === title,
    )
  )
    return 200;
  if (overlapsFocus(currentEvents, start, end)) return 409;
  return (await writeAria('/api/events', 'POST', {
    title,
    start_at: startAt,
    end_at: endAt,
    request_id: 'world-lens-focus:' + id + ':' + startAt,
  }))
    ? 200
    : 502;
}
