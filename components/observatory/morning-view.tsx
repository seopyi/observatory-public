'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  CalendarDays,
  Check,
  ChevronRight,
  Clock3,
  CloudSun,
  Code2,
  ListChecks,
  MessageCircle,
  Radar,
  Sparkles,
} from 'lucide-react';

import { Button, buttonVariants } from '@/components/ui/button';
import {
  focusSlot,
  focusTitle,
  morningDate,
  morningTime,
  type CodexAccount,
  type MorningSnapshot,
  type MorningTask,
} from '@/lib/morning';
import type { DashboardSnapshot, Signal } from '@/lib/observatory';
import { cn } from '@/lib/utils';
import {
  observationSummary,
  safeExternalUrl,
  type SectionKey,
  type WorkspaceState,
} from './observatory-model';

type Props = {
  data: DashboardSnapshot;
  signals: Signal[];
  workspace: WorkspaceState;
  onOpenSignal: (id: string) => void;
  onNavigate: (section: SectionKey, detail?: string) => void;
};

const dateHeading = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'long',
  day: 'numeric',
  weekday: 'long',
});
const resetDate = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  month: 'numeric',
  day: 'numeric',
});

function quotaLabel(minutes: number | null, index: number) {
  if (!minutes) return index ? '추가 한도' : '기본 한도';
  if (minutes === 10_080) return '주간';
  if (minutes % 1_440 === 0) return minutes / 1_440 + '일';
  return minutes % 60 === 0 ? minutes / 60 + '시간' : minutes + '분';
}

function CodexUsage({ data }: { data: MorningSnapshot['codex'] | undefined }) {
  const accounts = data?.accounts ?? [];
  return (
    <section
      className="rounded-2xl border border-border bg-card px-4 py-4 sm:px-5"
      aria-labelledby="codex-heading"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2
          id="codex-heading"
          className="flex items-center gap-2 text-sm font-semibold"
        >
          <Code2 className="size-4 text-primary" /> 코덱스 사용 한도
        </h2>
        {data ? (
          <span className="text-xs text-muted-foreground">
            {morningTime(data.checkedAt)} KST 조회
          </span>
        ) : null}
      </div>
      {accounts.length ? (
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          {accounts.map((account: CodexAccount) => (
            <div
              key={account.id}
              className="min-w-0 rounded-xl border border-border bg-background/60 px-3 py-2.5"
            >
              <h3 className="text-xs font-semibold">
                {account.id === 'primary' ? '계정 1' : '계정 2'}
              </h3>
              {account.status === 'ready' ? (
                <dl className="mt-2 space-y-1.5">
                  {account.windows.map((window, index) => (
                    <div
                      key={index}
                      className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5 text-xs"
                    >
                      <dt className="text-muted-foreground">
                        {quotaLabel(window.minutes, index)}
                      </dt>
                      <dd className="flex flex-wrap items-baseline gap-x-2">
                        <strong
                          className={cn(
                            'tabular-nums text-primary',
                            window.remaining < 15 && 'text-warning',
                          )}
                        >
                          {Math.floor(window.remaining)}% 남음
                        </strong>
                        {window.resetsAt ? (
                          <span className="text-[11px] text-muted-foreground">
                            {resetDate.format(window.resetsAt * 1000)}{' '}
                            {morningTime(window.resetsAt * 1000)} 갱신
                          </span>
                        ) : null}
                      </dd>
                    </div>
                  ))}
                </dl>
              ) : (
                <p className="mt-2 text-xs leading-5 text-muted-foreground">
                  {account.status === 'login-required'
                    ? '이 Mac의 코덱스 프로필에 로그인 필요'
                    : account.status === 'duplicate'
                      ? '계정 1과 동일한 계정으로 연결됨'
                      : '사용 한도를 불러올 수 없음'}
                </p>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="mt-2 text-xs text-muted-foreground">
          {data === undefined
            ? '계정별 한도를 불러오는 중…'
            : '로컬 코덱스 연결을 확인해 주세요.'}
        </p>
      )}
    </section>
  );
}

export function MorningView({
  data,
  signals,
  workspace,
  onOpenSignal,
  onNavigate,
}: Props) {
  const [snapshot, setSnapshot] = useState<
    MorningSnapshot | null | undefined
  >();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [showAll, setShowAll] = useState({ schedule: false, tasks: false });
  const controller = useRef<AbortController | null>(null);
  const pendingAction = useRef(false);
  const refresh = useCallback(async () => {
    controller.current?.abort();
    const request = new AbortController();
    controller.current = request;
    try {
      const response = await fetch('/api/morning', {
        cache: 'no-store',
        signal: request.signal,
      });
      if (!response.ok) throw new Error('morning snapshot unavailable');
      const fresh = (await response.json()) as MorningSnapshot;
      if (!request.signal.aborted) setSnapshot(fresh);
    } catch {
      if (!request.signal.aborted) setSnapshot(null);
    }
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => void refresh(), 0);
    return () => {
      window.clearTimeout(timer);
      controller.current?.abort();
    };
  }, [data.generatedAt, refresh]);

  const day = data.observationDate.replaceAll('.', '-');
  const date = new Date(day + 'T00:00:00+09:00');
  const ariaHref = safeExternalUrl(snapshot?.ariaUrl);
  const now = Date.parse(snapshot?.checkedAt ?? data.generatedAt);
  const events = snapshot?.events;
  const tasks = snapshot?.tasks ?? [];
  const firstTask = tasks.find((task) => !task.completed);
  const futureEvent = events?.find(
    (event) => !event.allDay && Date.parse(event.startAt) > now,
  );
  const reserved =
    firstTask &&
    events?.find(
      (event) =>
        Date.parse(event.endAt) > now && event.title === focusTitle(firstTask),
    );
  const slot =
    firstTask && events && snapshot?.tasksLoaded && !reserved
      ? focusSlot(events, firstTask, now)
      : null;
  const needsAttention = firstTask?.dueAt && Date.parse(firstTask.dueAt) <= now;
  const nextRelease = data.economicEvents.find(
    (event) =>
      event.status !== 'released' &&
      event.importance === 3 &&
      morningDate(event.releaseAt) === day,
  );
  const isRecent = (signal: Signal) =>
    signal.evidence.some((evidence) => {
      const published = Date.parse(evidence.publishedAt ?? '');
      return published <= now && published >= now - 86_400_000;
    });
  const tracked = data.signals.find(
    (signal) =>
      workspace.trackedThemeIds.includes(signal.themeId) && isRecent(signal),
  );
  const lead = tracked ?? signals.find(isRecent);
  const leadSummary = lead ? observationSummary(lead) : '';
  const recentQuestion = workspace.quickNotes.find(
    (note) =>
      note.kind === '질문' &&
      Date.parse(note.createdAt) >= now - 48 * 3_600_000,
  );
  const weather = snapshot?.weather;
  const rainy = weather && (weather.rainProbability ?? 0) >= 50;
  const visibleEvents = showAll.schedule ? events : events?.slice(0, 3);
  const visibleTasks = showAll.tasks ? tasks : tasks.slice(0, 3);

  async function runAction(
    action: 'focus' | 'complete',
    task: MorningTask,
    startAt?: string,
  ) {
    if (pendingAction.current) return;
    pendingAction.current = true;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      const result = await fetch('/api/morning', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ action, kind: task.kind, id: task.id, startAt }),
        signal: AbortSignal.timeout(14_000),
      });
      if (!result.ok) {
        setError(
          result.status === 409
            ? '아리아 일정이나 할 일이 바뀌었어요. 새로 불러온 내용을 확인해 주세요.'
            : '아리아에 반영했는지 확인할 수 없어요. 최신 일정을 다시 불러옵니다.',
        );
      } else {
        setNotice(
          action === 'focus'
            ? '아리아 일정에 집중 시간을 추가했어요.'
            : '아리아에서 할 일을 완료했어요.',
        );
      }
    } catch {
      setError('아리아 응답을 확인할 수 없어요. 최신 내용을 다시 불러옵니다.');
    } finally {
      await refresh();
      pendingAction.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-sm font-medium text-muted-foreground">
            {dateHeading.format(date)}
          </p>
          <h1 className="mt-1 text-3xl font-semibold tracking-[-0.045em] sm:text-4xl">
            오늘의 마이페이지
          </h1>
        </div>
        {ariaHref ? (
          <a
            href={ariaHref}
            target="_blank"
            rel="noreferrer"
            className={buttonVariants({
              variant: 'outline',
              className: 'min-h-10 gap-2 bg-card px-3.5',
            })}
          >
            <MessageCircle className="size-4 text-primary" /> 아리아에게 묻기{' '}
            <ArrowUpRight className="size-3" />
          </a>
        ) : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
        <section
          className="flex min-w-0 flex-col rounded-2xl bg-[#203d32] p-5 text-[#f5faf5] sm:p-7"
          aria-labelledby="morning-headline"
        >
          <p className="flex items-center gap-2 text-sm font-semibold text-[#cfe6d8]">
            <Sparkles className="size-4" /> 아리아 브리핑
          </p>
          <h2
            id="morning-headline"
            className="mt-3 text-2xl font-semibold leading-tight tracking-[-0.035em] wrap-anywhere break-keep lg:text-3xl"
          >
            {firstTask
              ? needsAttention
                ? '마감이 지난 할 일부터 처리해요'
                : '이 할 일부터 시작해요'
              : futureEvent
                ? '다음 일정을 준비해요'
                : snapshot === undefined
                  ? '아리아의 오늘 기록을 불러오고 있어요'
                  : events && snapshot?.tasksLoaded
                    ? '오늘은 일정에 여유가 있어요'
                    : '아리아 연결을 확인해 주세요'}
          </h2>
          <p className="mt-2 text-sm leading-6 text-[#d6e7db]">
            {firstTask
              ? firstTask.dueAt
                ? morningDate(firstTask.dueAt) === day
                  ? '오늘 ' +
                    morningTime(firstTask.dueAt) +
                    ' 마감으로 아리아에 기록돼 있어요.'
                  : resetDate.format(new Date(firstTask.dueAt)) +
                    ' 마감으로 기록된 미완료 항목이에요.'
                : '아리아의 오늘 체크리스트에서 첫 번째 미완료 항목이에요.'
              : futureEvent
                ? morningTime(futureEvent.startAt) +
                  '에 ‘' +
                  futureEvent.title +
                  '’ 일정이 있어요.'
                : events && snapshot?.tasksLoaded
                  ? '남은 시간 지정 일정과 마감 할 일이 없어요.'
                  : '아리아에서 오늘의 일정과 할 일을 불러옵니다.'}
          </p>
          <div className="mt-auto pt-5">
            <div className="border-t border-white/20 pt-4">
              <p className="text-xs font-semibold text-[#d6e7db]">지금 할 일</p>
              <p className="mt-1 text-base font-semibold leading-6 wrap-anywhere sm:text-lg">
                {firstTask?.title ??
                  (futureEvent
                    ? futureEvent.title + ' 준비'
                    : rainy
                      ? '외출 전에 우산 챙기기'
                      : lead
                        ? '밤사이 들어온 주요 소식 확인'
                        : '오늘 일정과 할 일 확인')}
              </p>
              {slot && firstTask ? (
                <Button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction('focus', firstTask, slot.startAt)
                  }
                  className="mt-3 min-h-10 bg-[#e0f0e3] px-3.5 text-[#203d32] hover:bg-white focus-visible:ring-white/65"
                >
                  <Clock3 /> {morningTime(slot.startAt)}에 30분 잡기
                </Button>
              ) : !firstTask && lead && !futureEvent && !rainy ? (
                <Button
                  type="button"
                  onClick={() => onOpenSignal(lead.id)}
                  className="mt-3 min-h-10 bg-[#e0f0e3] px-3.5 text-[#203d32] hover:bg-white focus-visible:ring-white/65"
                >
                  관측 근거 보기 <ArrowRight />
                </Button>
              ) : null}
              {reserved ? (
                <p className="mt-3 flex items-center gap-2 text-xs text-[#d6e7db]">
                  <Check className="size-4" /> {morningTime(reserved.startAt)}{' '}
                  집중 시간 예약됨
                </p>
              ) : null}
              {error || notice ? (
                <p
                  role={error ? 'alert' : 'status'}
                  className="mt-3 text-xs leading-5 text-[#e3eee6]"
                >
                  {error || notice}
                </p>
              ) : null}
            </div>
          </div>
        </section>

        <section
          aria-labelledby="morning-schedule"
          className="min-w-0 rounded-2xl border border-border bg-card px-4 py-4 sm:px-5"
        >
          <div className="flex min-h-8 flex-wrap items-center justify-between gap-2">
            <h2
              id="morning-schedule"
              className="flex items-center gap-2 font-semibold"
            >
              <CalendarDays className="size-4 text-primary" /> 오늘 일정
            </h2>
            {ariaHref ? (
              <a
                className="flex min-h-8 items-center gap-1 text-xs font-medium text-primary hover:underline"
                href={ariaHref}
                target="_blank"
                rel="noreferrer"
              >
                아리아 일정 <ArrowUpRight className="size-3" />
              </a>
            ) : null}
          </div>
          {slot ? (
            <p className="mt-2 flex items-center gap-3 rounded-lg border border-dashed border-primary/30 bg-primary/[0.06] px-3 py-2.5 text-sm text-primary">
              <time
                dateTime={slot.startAt}
                className="font-semibold tabular-nums"
              >
                {morningTime(slot.startAt)}
              </time>
              집중 시간 제안
            </p>
          ) : null}
          {visibleEvents?.length ? (
            <ul className="mt-1 divide-y divide-border">
              {visibleEvents.map((event) => (
                <li key={event.id} className="flex min-h-12 gap-3 py-3 text-sm">
                  <time
                    dateTime={event.startAt}
                    className="w-11 shrink-0 font-semibold tabular-nums text-muted-foreground"
                  >
                    {event.allDay ? '종일' : morningTime(event.startAt)}
                  </time>
                  <span className="min-w-0 wrap-anywhere">{event.title}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm leading-6 text-muted-foreground">
              {events
                ? '오늘 등록된 일정이 없어요.'
                : snapshot === undefined
                  ? '일정을 불러오는 중…'
                  : '아리아 일정을 읽어오지 못했어요.'}
            </p>
          )}
          {events && events.length > 3 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1 min-h-9 text-primary"
              onClick={() =>
                setShowAll((current) => ({
                  ...current,
                  schedule: !current.schedule,
                }))
              }
            >
              {showAll.schedule
                ? '접기'
                : '일정 ' + (events.length - 3) + '건 더 보기'}
            </Button>
          ) : null}
        </section>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
        <section
          aria-labelledby="morning-tasks"
          className="min-w-0 rounded-2xl border border-border bg-card px-4 py-4 sm:px-5"
        >
          <h2
            id="morning-tasks"
            className="flex items-center gap-2 font-semibold"
          >
            <ListChecks className="size-4 text-primary" /> 오늘 처리할 일
          </h2>
          {visibleTasks.length ? (
            <ul className="mt-2 divide-y divide-border">
              {visibleTasks.map((task) => (
                <li key={task.kind + ':' + task.id}>
                  <button
                    type="button"
                    disabled={busy || task.completed}
                    onClick={() => void runAction('complete', task)}
                    className="flex min-h-12 w-full items-center gap-3 rounded-sm py-2.5 text-left text-sm hover:text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-default"
                    aria-label={
                      task.title + (task.completed ? ' 완료됨' : ' 완료하기')
                    }
                  >
                    <span
                      className={cn(
                        'grid size-4 shrink-0 place-items-center rounded border border-input',
                        task.completed &&
                          'border-primary bg-primary text-white',
                      )}
                    >
                      {task.completed ? <Check className="size-3" /> : null}
                    </span>
                    <span
                      className={cn(
                        'min-w-0 flex-1 wrap-anywhere',
                        task.completed && 'text-muted-foreground line-through',
                      )}
                    >
                      {task.title}
                    </span>
                    {task.dueAt ? (
                      <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                        {morningDate(task.dueAt) < day
                          ? '기한 지남'
                          : morningTime(task.dueAt) + ' 마감'}
                      </span>
                    ) : null}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-3 text-sm leading-6 text-muted-foreground">
              {snapshot?.tasksLoaded
                ? '오늘 체크리스트와 마감 할 일이 비어 있어요.'
                : snapshot === undefined
                  ? '할 일을 불러오는 중…'
                  : '아리아 할 일을 읽어오지 못했어요.'}
            </p>
          )}
          {tasks.length > 3 ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="mt-1 min-h-9 text-primary"
              onClick={() =>
                setShowAll((current) => ({ ...current, tasks: !current.tasks }))
              }
            >
              {showAll.tasks
                ? '접기'
                : '할 일 ' + (tasks.length - 3) + '건 더 보기'}
            </Button>
          ) : null}
        </section>

        <section
          aria-labelledby="morning-signals"
          className="min-w-0 rounded-2xl border border-border bg-card px-4 py-4 sm:px-5"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2
              id="morning-signals"
              className="flex items-center gap-2 font-semibold"
            >
              <Radar className="size-4 text-primary" /> 오늘 챙길 변화
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="min-h-8 px-1 text-primary"
              onClick={() => onNavigate('observations')}
            >
              관측 더 보기 <ArrowRight />
            </Button>
          </div>
          <div className="mt-1 divide-y divide-border">
            {weather ? (
              <div className="flex items-start gap-2.5 py-3">
                <CloudSun className="mt-0.5 size-4 shrink-0 text-primary" />
                <div>
                  <p className="text-sm font-medium">{weather.summary}</p>
                  <p className="mt-1 text-xs leading-5 text-muted-foreground">
                    {rainy
                      ? '외출 전에 우산을 챙겨요.'
                      : morningTime(weather.targetAt) + ' 무렵 예보 · 아리아'}
                  </p>
                </div>
              </div>
            ) : null}
            {nextRelease ? (
              <button
                type="button"
                onClick={() => onNavigate('market', nextRelease.id)}
                className="flex w-full items-start gap-2.5 rounded-sm py-3 text-left hover:text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Clock3 className="mt-0.5 size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    {nextRelease.title}
                  </span>
                  <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                    {nextRelease.timeCertainty === 'date-only'
                      ? '발표 시각 미정'
                      : morningTime(nextRelease.releaseAt) + ' KST'}{' '}
                    · 발표 뒤 결과 확인
                  </span>
                </span>
                <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              </button>
            ) : null}
            {lead && !nextRelease ? (
              <button
                type="button"
                onClick={() => onOpenSignal(lead.id)}
                className="flex w-full items-start gap-2.5 rounded-sm py-3 text-left hover:text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Radar className="mt-0.5 size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium wrap-anywhere">
                    {lead.title}
                  </span>
                  {tracked ? (
                    <span className="mt-1 block text-xs text-primary">
                      추적 중인 주제 · {lead.themeName}
                    </span>
                  ) : null}
                  <span className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
                    {leadSummary || lead.evidence[0]?.source}
                  </span>
                </span>
                <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              </button>
            ) : null}
            {!weather && !nextRelease && !lead ? (
              <p className="py-3 text-sm text-muted-foreground">
                오늘 표시할 새 관측이 없어요.
              </p>
            ) : null}
            {recentQuestion ? (
              <button
                type="button"
                onClick={() => onNavigate('journal', recentQuestion.id)}
                className="flex w-full items-start gap-2.5 rounded-sm py-3 text-left hover:text-primary outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                <MessageCircle className="mt-0.5 size-4 shrink-0 text-primary" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-medium">
                    최근 남긴 질문
                  </span>
                  <span className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
                    {recentQuestion.text}
                  </span>
                </span>
                <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
              </button>
            ) : null}
          </div>
        </section>
      </div>

      <CodexUsage
        data={snapshot === undefined ? undefined : (snapshot?.codex ?? null)}
      />
    </div>
  );
}
