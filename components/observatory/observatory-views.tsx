'use client';

import { useMemo, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  CalendarDays,
  Check,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  Clock3,
  ExternalLink,
  FileSearch,
  Filter,
  Inbox,
  MapPin,
  MessageSquareText,
  Minus,
  NotebookPen,
  Pencil,
  Plus,
  Radar,
  Search,
  Sparkles,
  Target,
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import type {
  DashboardSnapshot,
  EconomicEvent,
  FieldEvent,
  MacroIndicator,
  MarketAsset,
  MarketMetric,
  Signal,
  SourceHealth,
  Theme,
} from '@/lib/observatory';
import {
  evidenceTone,
  fieldStages,
  formatKstDateTime,
  relativeDay,
  safeExternalUrl,
  stateTone,
  type NoteKind,
  type MacroReview,
  type MacroDirection,
  type QuickNote,
  type SectionKey,
  type SignalMark,
  type UserThesis,
  type WorkspaceState,
} from './observatory-model';

export type ObservatoryViewProps = {
  data: DashboardSnapshot;
  workspace: WorkspaceState;
  currentDate?: string;
  completed?: boolean;
  onOpenSignal: (id: string) => void;
  onNavigate: (section: SectionKey, detail?: string) => void;
  onMarkSignal: (id: string, mark: SignalMark) => void;
  onToggleSave: (signal: Signal) => void;
  onToggleTheme: (id: string) => void;
  onEventStage: (id: string, stage: number) => void;
  onAddFieldNote: (eventId: string, kind: NoteKind, text: string) => void;
  onAddQuickNote: (kind: QuickNote['kind'], text: string) => void;
  onDeleteQuickNote: (id: string) => void;
  onOpenThesis: (thesis: UserThesis | null) => void;
  onDeleteUserThesis: (id: string) => void;
  onSaveEconomicConsensus: (id: string, value: string) => void;
  onSaveMacroReview: (review: MacroReview) => void;
  onCompleteMorning: () => void;
  onOpenSource?: (id: string) => void;
};

export type TodayViewProps = ObservatoryViewProps;
export type WorldViewProps = ObservatoryViewProps;
export type MarketViewProps = ObservatoryViewProps;
export type FieldViewProps = ObservatoryViewProps;
export type JournalViewProps = ObservatoryViewProps;

const markMeta: Record<
  SignalMark,
  { label: string; short: string; className: string }
> = {
  important: {
    label: '중요',
    short: '중요',
    className: 'border-amber-300/30 bg-amber-300/10 text-amber-200',
  },
  verify: {
    label: '더 확인',
    short: '확인',
    className: 'border-cyan-300/30 bg-cyan-300/10 text-cyan-200',
  },
  irrelevant: {
    label: '관심 없음',
    short: '제외',
    className: 'border-slate-400/20 bg-slate-400/10 text-slate-400',
  },
};

function SectionIntro({
  kicker,
  title,
  description,
  action,
}: {
  kicker: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-4 border-b border-white/8 pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <p className="font-mono text-[10px] font-semibold tracking-[0.22em] text-amber-300/80">
          {kicker}
        </p>
        <h2 className="mt-2 text-2xl font-semibold tracking-[-0.04em] text-slate-50 sm:text-3xl">
          {title}
        </h2>
        <p className="mt-1.5 max-w-2xl text-sm leading-6 text-slate-400">
          {description}
        </p>
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

function EmptyPanel({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="flex min-h-40 flex-col items-center justify-center rounded-xl border border-dashed border-white/10 bg-white/[0.015] px-6 text-center">
      <div className="mb-3 text-slate-500">{icon}</div>
      <p className="text-sm font-medium text-slate-200">{title}</p>
      <p className="mt-1 max-w-md text-xs leading-5 text-slate-500">
        {description}
      </p>
    </div>
  );
}

function MetricDirection({ metric }: { metric: MarketMetric }) {
  const Icon =
    metric.tone === 'up'
      ? TrendingUp
      : metric.tone === 'down'
        ? TrendingDown
        : Minus;
  return (
    <div
      className={cn(
        'flex shrink-0 items-center gap-1 font-mono text-[11px]',
        metric.tone === 'up' && 'text-rose-300',
        metric.tone === 'down' && 'text-cyan-300',
        metric.tone === 'neutral' && 'text-slate-500',
      )}
    >
      <Icon className="size-3" />
      <span>{metric.day || '—'}</span>
    </div>
  );
}

function MetricCell({ metric }: { metric: MarketMetric }) {
  const href = safeExternalUrl(metric.url);
  const content = (
    <>
      <div className="flex items-start justify-between gap-3">
        <p className="min-w-0 break-words text-xs font-medium text-slate-400">
          {metric.label}
        </p>
        <MetricDirection metric={metric} />
      </div>
      <p className="mt-3 font-mono text-xl font-semibold tracking-tight text-slate-50">
        {metric.value}
      </p>
      <p className="mt-2 line-clamp-2 text-[11px] leading-5 text-slate-500">
        {metric.reading}
      </p>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/6 pt-2.5">
        <span className="truncate font-mono text-[10px] text-slate-600">
          {metric.asOf}
        </span>
        {href ? <ArrowUpRight className="size-3 text-slate-600" /> : null}
      </div>
    </>
  );

  return href ? (
    <a
      id={`metric-${metric.id}`}
      href={href}
      target="_blank"
      rel="noreferrer"
      className="block scroll-mt-24 rounded-xl border border-white/8 bg-[#0b1118]/90 p-4 transition-colors hover:border-amber-300/20 hover:bg-white/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
    >
      {content}
    </a>
  ) : (
    <div
      id={`metric-${metric.id}`}
      className="scroll-mt-24 rounded-xl border border-white/8 bg-[#0b1118]/90 p-4"
    >
      {content}
    </div>
  );
}

function SignalRow({
  signal,
  index,
  mark,
  saved,
  onOpen,
  onMark,
  onSave,
  compact = false,
}: {
  signal: Signal;
  index?: number;
  mark?: SignalMark;
  saved: boolean;
  onOpen: () => void;
  onMark: (mark: SignalMark) => void;
  onSave: () => void;
  compact?: boolean;
}) {
  const evidence = signal.evidence[0];
  return (
    <article
      id={`item-${signal.id}`}
      className="group scroll-mt-24 border-b border-white/7 px-0 py-4 last:border-b-0 sm:px-1"
    >
      <div
        className={cn(
          'grid min-w-0 gap-3 sm:items-start',
          typeof index === 'number'
            ? 'sm:grid-cols-[2rem_minmax(0,1fr)_auto]'
            : 'sm:grid-cols-[minmax(0,1fr)_auto]',
        )}
      >
        {typeof index === 'number' ? (
          <span className="hidden pt-0.5 font-mono text-xs text-slate-600 sm:block">
            {String(index + 1).padStart(2, '0')}
          </span>
        ) : null}
        <button
          type="button"
          onClick={onOpen}
          className="w-full min-w-0 text-left focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
        >
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <Badge
              variant="outline"
              className={cn(
                'h-5 shrink-0 whitespace-nowrap border-white/10 bg-white/[0.025] px-1.5 font-mono text-[10px] text-slate-400',
                signal.state === '강화' &&
                  'border-emerald-300/20 text-emerald-300',
                signal.state === '약화' && 'border-rose-300/20 text-rose-300',
              )}
            >
              {signal.state}
            </Badge>
            <span className="font-mono text-[10px] text-slate-500">
              {signal.role}
            </span>
            <span className="text-slate-700">·</span>
            <span className="truncate font-mono text-[10px] text-slate-500">
              {evidence?.source ?? '출처 확인 중'}
            </span>
          </div>
          <h3
            className={cn(
              'text-[15px] font-medium leading-6 tracking-[-0.015em] text-slate-100 transition-colors group-hover:text-amber-100',
              compact && 'line-clamp-2',
            )}
          >
            {signal.title}
          </h3>
          {!compact ? (
            <p className="mt-1.5 line-clamp-2 text-xs leading-5 text-slate-500">
              {signal.change}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-slate-600">
            <span>{signal.themeName}</span>
            <span>우선도 {signal.confidence}</span>
            <span>{signal.updatedAt}</span>
          </div>
        </button>
        <div className="flex shrink-0 items-center gap-1 whitespace-nowrap sm:justify-end">
          {(['important', 'verify', 'irrelevant'] as const).map((value) => (
            <Button
              key={value}
              type="button"
              variant="ghost"
              size="xs"
              onClick={() => onMark(value)}
              aria-pressed={mark === value}
              title={markMeta[value].label}
              className={cn(
                'min-h-10 border border-transparent px-2 text-[10px] text-slate-500 sm:min-h-7',
                mark === value && markMeta[value].className,
              )}
            >
              {markMeta[value].short}
            </Button>
          ))}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onSave}
            aria-label={saved ? '저장 해제' : '근거 저장'}
            className={cn(
              'size-10 text-slate-500 sm:size-7',
              saved && 'text-amber-300',
            )}
          >
            {saved ? <BookmarkCheck /> : <Bookmark />}
          </Button>
        </div>
      </div>
    </article>
  );
}

export function TodayView(props: TodayViewProps) {
  const { data, workspace } = props;
  const signals = data.signals.slice(0, 5);
  const metrics = data.metrics.slice(0, 4);
  const events = data.events.slice(0, 3);
  const nextEconomic = data.economicEvents.find(
    (event) => event.status === 'upcoming' && event.importance === 3,
  );
  const answered = signals.filter(
    (signal) => workspace.signalMarks[signal.id],
  ).length;
  const leadQuestion =
    signals[0]?.question ??
    '오늘 관측한 정보 중 현실에서 직접 확인해야 할 것은 무엇인가?';

  return (
    <div className="space-y-7">
      <SectionIntro
        kicker="01 / MORNING BRIEF"
        title="15분 안에 오늘의 구조만 봅니다"
        description="헤드라인의 양이 아니라, 무엇이 바뀌었고 다음에 무엇을 확인할지 남기는 브리핑입니다."
        action={
          <div className="flex items-center gap-2 rounded-lg border border-white/8 bg-white/[0.025] px-3 py-2 font-mono text-[11px] text-slate-400">
            <Clock3 className="size-3.5 text-amber-300" />
            <span>
              {answered}/{signals.length} 판별
            </span>
          </div>
        }
      />

      {nextEconomic ? (
        <button
          type="button"
          onClick={() => props.onNavigate('market')}
          className="grid w-full gap-4 rounded-xl border border-amber-300/18 bg-amber-300/[0.045] p-4 text-left transition-colors hover:border-amber-300/30 hover:bg-amber-300/[0.065] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50 sm:grid-cols-[9rem_minmax(0,1fr)_auto] sm:items-center"
        >
          <div>
            <p className="text-xs font-semibold text-amber-200">다음 중요 발표</p>
            <p className="mt-1 text-sm text-slate-400">
              {economicCountdown(nextEconomic)}
            </p>
          </div>
          <div className="min-w-0">
            <p className="text-base font-semibold leading-6 text-slate-100">
              {nextEconomic.title}
            </p>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              {economicDate(nextEconomic)} · 이전 {nextEconomic.previous ?? '—'} ·
              시장 예상{' '}
              {workspace.economicConsensus[nextEconomic.id] ??
                nextEconomic.consensus ??
                '미입력'}
            </p>
          </div>
          <span className="inline-flex items-center gap-1 text-sm font-medium text-amber-200">
            경제 흐름 <ChevronRight className="size-4" />
          </span>
        </button>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.55fr)_minmax(19rem,0.75fr)]">
        <Card className="gap-0 border-0 bg-[#090f16]/90 py-0 ring-white/8">
          <CardHeader className="border-b border-white/7 py-4">
            <div>
              <CardTitle className="text-sm text-slate-100">
                오늘의 핵심 신호
              </CardTitle>
              <CardDescription className="mt-1 max-w-2xl text-xs leading-5 text-slate-500">
                정상 수집원{' '}
                {
                  data.sources.filter((source) => source.state === '정상')
                    .length
                }
                곳 · 세계·경제, 기술, 보안, 공시의 새 신호 {data.signals.length}
                건 중 출처를 분산해 고른 상위 5건
              </CardDescription>
            </div>
            <CardAction>
              <Badge
                variant="outline"
                className="border-amber-300/20 bg-amber-300/[0.06] font-mono text-[10px] text-amber-200"
              >
                TOP {signals.length}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent className="px-4 sm:px-5">
            {signals.length ? (
              signals.map((signal, index) => (
                <SignalRow
                  key={signal.id}
                  signal={signal}
                  index={index}
                  mark={workspace.signalMarks[signal.id]}
                  saved={workspace.savedIds.includes(signal.id)}
                  onOpen={() => props.onOpenSignal(signal.id)}
                  onMark={(mark) => props.onMarkSignal(signal.id, mark)}
                  onSave={() => props.onToggleSave(signal)}
                  compact
                />
              ))
            ) : (
              <EmptyPanel
                icon={<Radar className="size-5" />}
                title="아직 도착한 신호가 없습니다"
                description="수집기가 첫 항목을 가져오면 여기에 가장 우선도가 높은 다섯 건이 표시됩니다."
              />
            )}
          </CardContent>
        </Card>

        <div className="space-y-5">
          <Card className="gap-0 border-0 bg-[#0b1118]/90 py-0 ring-white/8">
            <CardHeader className="border-b border-white/7 py-4">
              <CardTitle className="text-sm text-slate-100">
                오늘의 질문
              </CardTitle>
              <CardAction>
                <Target className="size-4 text-amber-300" />
              </CardAction>
            </CardHeader>
            <CardContent className="py-4">
              <p className="text-base font-medium leading-7 tracking-[-0.02em] text-slate-100">
                {leadQuestion}
              </p>
              <p className="mt-3 text-xs leading-5 text-slate-500">
                결론을 내기보다, 오늘 더 확인할 질문 하나만 남깁니다.
              </p>
              <Button
                type="button"
                variant="outline"
                onClick={() => props.onAddQuickNote('질문', leadQuestion)}
                className="mt-4 min-h-11 w-full border-white/10 bg-white/[0.025] text-slate-200 hover:bg-white/[0.06] sm:min-h-8"
              >
                <NotebookPen />
                질문을 판단 기록에 저장
              </Button>
            </CardContent>
          </Card>

          <Card className="gap-0 border-0 bg-[#0b1118]/90 py-0 ring-white/8">
            <CardHeader className="border-b border-white/7 py-4">
              <CardTitle className="text-sm text-slate-100">
                지금 주목할 현장
              </CardTitle>
              <CardAction>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="text-slate-500"
                  onClick={() => props.onNavigate('field')}
                >
                  전체 보기 <ChevronRight />
                </Button>
              </CardAction>
            </CardHeader>
            <CardContent className="divide-y divide-white/7 px-4">
              {events.length ? (
                events.map((event) => (
                  <button
                    key={event.id}
                    type="button"
                    onClick={() => props.onNavigate('field', event.id)}
                    className="flex min-h-16 w-full items-center gap-3 py-3 text-left hover:text-amber-100 focus-visible:outline-none"
                  >
                    <div className="flex h-9 min-w-[3.4rem] shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-white/8 bg-white/[0.025] px-2 font-mono text-[10px] text-amber-300">
                      {relativeDay(event.dateLabel) ?? '예정'}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-xs font-medium text-slate-200">
                        {event.name}
                      </p>
                      <p className="mt-1 truncate text-[11px] text-slate-600">
                        {event.dateLabel} · {event.place}
                      </p>
                    </div>
                    <ChevronRight className="size-3.5 text-slate-700" />
                  </button>
                ))
              ) : (
                <p className="py-5 text-xs leading-5 text-slate-500">
                  공식 일정 수집을 기다리고 있습니다.
                </p>
              )}
            </CardContent>
          </Card>
        </div>
      </div>

      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-slate-100">시장 계기판</h3>
            <p className="mt-1 text-xs text-slate-500">
              가격 판단이 아닌 현재 환경의 실제 관측값
            </p>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => props.onNavigate('market')}
            className="text-slate-500"
          >
              경제 흐름 <ArrowRight />
          </Button>
        </div>
        {metrics.length ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {metrics.map((metric) => (
              <MetricCell key={metric.id} metric={metric} />
            ))}
          </div>
        ) : (
          <EmptyPanel
            icon={<TrendingUp className="size-5" />}
            title="시장 관측값을 수집하고 있습니다"
            description="공식 API에서 확인된 값만 표시합니다. 값이 없으면 추정치로 채우지 않습니다."
          />
        )}
      </section>

      <div
        className={cn(
          'flex flex-col gap-4 rounded-xl border p-4 sm:flex-row sm:items-center sm:justify-between',
          props.completed
            ? 'border-emerald-300/20 bg-emerald-300/[0.055]'
            : 'border-amber-300/20 bg-amber-300/[0.045]',
        )}
      >
        <div className="flex items-start gap-3">
          {props.completed ? (
            <CircleCheck className="mt-0.5 size-5 shrink-0 text-emerald-300" />
          ) : (
            <CircleAlert className="mt-0.5 size-5 shrink-0 text-amber-300" />
          )}
          <div>
            <p className="text-sm font-medium text-slate-100">
              {props.completed
                ? '오늘의 브리핑을 마쳤습니다'
                : '다섯 건을 판별하고 현실로 돌아가세요'}
            </p>
            <p className="mt-1 text-xs leading-5 text-slate-500">
              {props.completed
                ? '내일은 오늘 남긴 판단과 달라진 근거부터 이어서 봅니다.'
                : '모든 뉴스를 읽는 것이 목표가 아닙니다. 중요·확인·제외 중 하나로 분류하면 충분합니다.'}
            </p>
          </div>
        </div>
        <Button
          type="button"
          onClick={props.onCompleteMorning}
          disabled={props.completed || (signals.length > 0 && answered === 0)}
          className="min-h-11 bg-amber-300 text-slate-950 hover:bg-amber-200 sm:min-h-8"
        >
          <Check />
          {props.completed ? '완료됨' : '오늘 관측 종료'}
        </Button>
      </div>
    </div>
  );
}

function ThemeCard({ theme, props }: { theme: Theme; props: WorldViewProps }) {
  const signals = props.data.signals.filter(
    (signal) => signal.themeId === theme.id,
  );
  const sourceCount = new Set(
    signals.flatMap((signal) => signal.evidence.map((item) => item.source)),
  ).size;
  const eventIdSet = new Set(theme.eventIds);
  const events = props.data.events.filter(
    (event) => event.themeId === theme.id || eventIdSet.has(event.id),
  );
  const tracked = props.workspace.trackedThemeIds.includes(theme.id);

  return (
    <Card
      id={`theme-${theme.id}`}
      className="scroll-mt-24 gap-0 border-0 bg-[#090f16]/92 py-0 ring-white/8"
    >
      <CardHeader className="border-b border-white/7 py-4">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className={cn('font-mono text-[10px]', stateTone(theme.state))}
            >
              {theme.state}
            </Badge>
            <span className="font-mono text-[10px] text-slate-600">
              {signals.length} signals · {sourceCount} sources
            </span>
          </div>
          <CardTitle className="text-lg tracking-[-0.025em] text-slate-50">
            {theme.name}
          </CardTitle>
          <CardDescription className="mt-2 max-w-3xl text-xs leading-5 text-slate-500">
            {theme.interpretation}
          </CardDescription>
        </div>
        <CardAction>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => props.onToggleTheme(theme.id)}
            className={cn(
              'border-white/10 bg-white/[0.025] text-slate-400',
              tracked &&
                'border-amber-300/25 bg-amber-300/[0.08] text-amber-200',
            )}
          >
            {tracked ? <BookmarkCheck /> : <Bookmark />}
            {tracked ? '추적 중' : '추적'}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="grid gap-5 py-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div>
          <div className="flex items-center justify-between gap-3">
            <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-slate-500">
              OBSERVED SIGNALS
            </p>
            <span className="font-mono text-[10px] text-slate-700">
              최근 {signals.length}건
            </span>
          </div>
          <div className="mt-2 border-t border-white/7">
            {signals.length ? (
              signals
                .slice(0, 4)
                .map((signal) => (
                  <SignalRow
                    key={signal.id}
                    signal={signal}
                    mark={props.workspace.signalMarks[signal.id]}
                    saved={props.workspace.savedIds.includes(signal.id)}
                    onOpen={() => props.onOpenSignal(signal.id)}
                    onMark={(mark) => props.onMarkSignal(signal.id, mark)}
                    onSave={() => props.onToggleSave(signal)}
                    compact
                  />
                ))
            ) : (
              <p className="py-6 text-xs leading-5 text-slate-500">
                아직 이 관측 프레임에 연결된 실제 신호가 없습니다.
              </p>
            )}
          </div>
        </div>

        <div className="space-y-4 border-t border-white/7 pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
          <div>
            <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-slate-500">
              QUESTIONS TO VERIFY
            </p>
            <ol className="mt-3 space-y-2.5">
              {(theme.unknowns.length
                ? theme.unknowns
                : ['독립된 출처에서 같은 방향의 근거가 반복되는가?']
              ).map((question, index) => (
                <li
                  key={`${theme.id}-question-${index}`}
                  className="flex gap-2 text-xs leading-5 text-slate-400"
                >
                  <span className="mt-0.5 font-mono text-[10px] text-amber-300/70">
                    Q{index + 1}
                  </span>
                  <span>{question}</span>
                </li>
              ))}
            </ol>
          </div>
          <div className="border-t border-white/7 pt-4">
            <div className="flex items-center justify-between gap-2">
              <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-slate-500">
                FIELD LINKS
              </p>
              <span className="font-mono text-[10px] text-slate-700">
                {events.length}건
              </span>
            </div>
            {events.length ? (
              <div className="mt-2 space-y-1">
                {events.slice(0, 3).map((event) => (
                  <button
                    key={event.id}
                    type="button"
                    onClick={() => props.onNavigate('field', event.id)}
                    className="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-xs text-slate-400 hover:bg-white/[0.04] hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
                  >
                    <span className="truncate">{event.name}</span>
                    <span className="shrink-0 font-mono text-[10px] text-slate-600">
                      {relativeDay(event.dateLabel) ?? event.region}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs leading-5 text-slate-600">
                연결된 현장 일정이 아직 없습니다.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5 border-t border-white/7 pt-4">
            {theme.tags.slice(0, 5).map((tag) => (
              <span
                key={tag}
                className="rounded border border-white/7 bg-white/[0.02] px-1.5 py-1 font-mono text-[9px] text-slate-600"
              >
                #{tag}
              </span>
            ))}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

export function WorldView(props: WorldViewProps) {
  return (
    <div className="space-y-7">
      <SectionIntro
        kicker="02 / STRUCTURAL MAP"
        title="사건을 구조로 묶되, 결론은 서두르지 않습니다"
        description="관측 프레임은 정답이 아닙니다. 실제로 수집된 신호와 앞으로 검증할 질문을 한곳에 놓습니다."
        action={
          <div className="flex items-center gap-2 font-mono text-[11px] text-slate-500">
            <Radar className="size-3.5 text-cyan-300" />
            {props.data.themes.length} frames
          </div>
        }
      />
      {props.data.themes.length ? (
        <div className="space-y-4">
          {props.data.themes.map((theme) => (
            <ThemeCard key={theme.id} theme={theme} props={props} />
          ))}
        </div>
      ) : (
        <EmptyPanel
          icon={<FileSearch className="size-5" />}
          title="구조를 만들 만큼 신호가 쌓이지 않았습니다"
          description="서로 다른 출처의 신호가 연결되면 중립적인 관측 프레임으로 정리합니다."
        />
      )}
    </div>
  );
}

function SourceRow({
  source,
  onOpen,
}: {
  source: SourceHealth;
  onOpen?: () => void;
}) {
  const body = (
    <>
      <div className="flex min-w-0 items-center gap-3">
        <span
          className={cn(
            'size-2 shrink-0 rounded-full bg-slate-500',
            source.state === '정상' && 'bg-emerald-300',
            source.state === '지연' && 'bg-amber-300',
            source.state === '오류' && 'bg-rose-300',
            source.state === '설정 필요' && 'bg-cyan-300',
          )}
        />
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-slate-200">
            {source.name}
          </p>
          <p className="mt-1 truncate font-mono text-[10px] text-slate-600">
            {source.method} · {source.lastChecked}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
        {typeof source.itemCount === 'number' ? (
          <span className="font-mono text-[10px] text-slate-600">
            {source.itemCount.toLocaleString('ko-KR')}건
          </span>
        ) : null}
        <Badge
          variant="outline"
          className={cn(
            'shrink-0 whitespace-nowrap font-mono text-[10px]',
            stateTone(source.state),
          )}
        >
          {source.state}
        </Badge>
      </div>
    </>
  );
  return onOpen ? (
    <button
      type="button"
      onClick={onOpen}
      className="flex min-h-14 w-full items-center justify-between gap-3 border-b border-white/7 py-3 text-left last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
    >
      {body}
    </button>
  ) : (
    <div className="flex min-h-14 items-center justify-between gap-3 border-b border-white/7 py-3 last:border-b-0">
      {body}
    </div>
  );
}

function isMarketSource(source: SourceHealth) {
  return /fred|bea|fomc|bok|dart|krx|거래소|공시|ecb|treasury|재무|fiscal|market|금융|환율|경제/i.test(
    `${source.id} ${source.name}`,
  );
}

function economicDate(event: EconomicEvent) {
  const date = new Date(event.releaseAt);
  if (Number.isNaN(date.valueOf())) return '시각 확인';
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'short',
    day: 'numeric',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function economicCountdown(event: EconomicEvent, now: string | number = Date.now()) {
  if (event.status === 'released') return '발표 완료';
  if (event.status === 'awaiting-data') return '결과 확인 중';
  const hours = Math.ceil(
    (new Date(event.releaseAt).valueOf() - new Date(now).valueOf()) / 3_600_000,
  );
  if (hours <= 0) return '발표 대기';
  if (hours < 24) return `${hours}시간 후`;
  return `D-${Math.ceil(hours / 24)}`;
}

function importanceLabel(importance: number) {
  return importance === 3 ? '최상' : importance === 2 ? '중요' : '참고';
}

function EconomicEventRow({
  event,
  storedConsensus,
  generatedAt,
  onSave,
}: {
  event: EconomicEvent;
  storedConsensus?: string;
  generatedAt: string;
  onSave: (value: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState<string | null>(null);
  const consensus = storedConsensus ?? event.consensus ?? '';
  const value = draft ?? consensus;
  const sourceHref = safeExternalUrl(event.sourceUrl);
  const valueHref = safeExternalUrl(event.valueUrl);
  const actualNumber = Number.parseFloat(
    String(event.actual ?? '').replace(/[^\d.-]/g, ''),
  );
  const consensusNumber = Number.parseFloat(consensus.replace(/[^\d.-]/g, ''));
  const localSurprise =
    Number.isFinite(actualNumber) && Number.isFinite(consensusNumber)
      ? Math.abs(actualNumber - consensusNumber) < 0.0001
        ? 'inline'
        : actualNumber > consensusNumber
          ? 'above'
          : 'below'
      : 'unknown';
  const effectiveSurprise =
    event.surprise === 'unknown' ? localSurprise : event.surprise;
  const surpriseLabel =
    effectiveSurprise === 'above'
      ? '예상 상회'
      : effectiveSurprise === 'below'
        ? '예상 하회'
        : effectiveSurprise === 'inline'
          ? '예상 부합'
          : null;

  return (
    <div
      id={`economic-event-${event.id}`}
      className="scroll-mt-24 border-b border-white/7 px-4 py-4 last:border-b-0 sm:px-5"
    >
      <div className="grid min-w-0 gap-3 lg:grid-cols-[8.5rem_minmax(15rem,1fr)_6.5rem_6.5rem_6.5rem] lg:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className="border-white/10 bg-white/[0.03] text-xs text-slate-300"
            >
              {event.countryLabel}
            </Badge>
            <span className="text-xs font-medium text-amber-200">
              {economicCountdown(event, generatedAt)}
            </span>
          </div>
          <p className="mt-2 text-xs leading-5 text-slate-500">
            {economicDate(event)}
          </p>
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500">
            <span>{event.category}</span>
            <span aria-hidden>·</span>
            <span>중요도 {importanceLabel(event.importance)}</span>
          </div>
          <p className="mt-1 break-words text-sm font-medium leading-6 text-slate-100">
            {event.title}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 text-slate-500">
            {event.referencePeriod ? <span>{event.referencePeriod}</span> : null}
            <span>{event.timeLabel}</span>
            {sourceHref ? (
              <a
                href={sourceHref}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-slate-400 hover:text-amber-200"
              >
                {event.source} <ArrowUpRight className="size-3" />
              </a>
            ) : (
              <span>{event.source}</span>
            )}
            {event.timeCertainty !== 'official' ? (
              <span className="text-amber-200/70">
                시각은 {event.timeCertainty === 'typical' ? '통상 시각' : '당일 확인'}
              </span>
            ) : null}
          </div>
          {event.sourceNote ? (
            <p className="mt-1 line-clamp-2 text-xs leading-5 text-slate-600">
              {event.sourceNote}
            </p>
          ) : null}
        </div>

        <div className="rounded-lg border border-white/7 bg-white/[0.018] p-3 lg:bg-transparent lg:p-0">
          <p className="text-xs text-slate-500">이전</p>
          <p className="mt-1 text-sm font-semibold text-slate-200">
            {event.previous ?? '—'}
          </p>
        </div>

        <div className="rounded-lg border border-white/7 bg-white/[0.018] p-3 lg:bg-transparent lg:p-0">
          <p className="text-xs text-slate-500">시장 예상</p>
          {editing ? (
            <div className="mt-1 flex gap-1.5">
              <Input
                value={value}
                onChange={(input) => setDraft(input.target.value)}
                aria-label={`${event.title} 시장 예상치`}
                placeholder="예: 2.9%"
                className="h-8 min-w-0 text-sm"
              />
              <Button
                type="button"
                size="sm"
                className="h-8 px-2"
                onClick={() => {
                  onSave(value);
                  setEditing(false);
                  setDraft(null);
                }}
              >
                저장
              </Button>
            </div>
          ) : (
            <button
              type="button"
              onClick={() => {
                setDraft(consensus);
                setEditing(true);
              }}
              className="mt-1 text-left text-sm font-semibold text-slate-200 underline-offset-4 hover:text-amber-200 hover:underline"
            >
              {consensus || '직접 입력'}
            </button>
          )}
        </div>

        <div className="rounded-lg border border-white/7 bg-white/[0.018] p-3 lg:bg-transparent lg:p-0">
          <p className="text-xs text-slate-500">실제</p>
          <p
            className={cn(
              'mt-1 text-sm font-semibold',
              event.actual ? 'text-amber-200' : 'text-slate-500',
            )}
          >
            {event.actual ?? (event.status === 'upcoming' ? '발표 전' : '수집 대기')}
          </p>
          {event.actual && surpriseLabel ? (
            <p className="mt-1 text-xs text-sky-300/80">{surpriseLabel}</p>
          ) : null}
          {event.actual && event.valueSource ? (
            valueHref ? (
              <a
                href={valueHref}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-flex items-center gap-1 text-xs text-slate-600 hover:text-slate-300"
              >
                {event.valueSource} <ArrowUpRight className="size-3" />
              </a>
            ) : (
              <p className="mt-1 text-xs text-slate-600">{event.valueSource}</p>
            )
          ) : null}
        </div>
      </div>
    </div>
  );
}

function Sparkline({ asset }: { asset: MarketAsset }) {
  const points = asset.series.slice(-30);
  if (points.length < 2) {
    return (
      <div className="grid h-14 place-items-center rounded-lg bg-white/[0.018] text-xs text-slate-600">
        시계열 없음
      </div>
    );
  }
  const values = points.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;
  const polyline = points
    .map((point, index) => {
      const x = (index / (points.length - 1)) * 100;
      const y = 38 - ((point.value - min) / range) * 32;
      return `${x.toFixed(2)},${y.toFixed(2)}`;
    })
    .join(' ');
  return (
    <svg
      viewBox="0 0 100 44"
      preserveAspectRatio="none"
      aria-label={`${asset.label} 최근 30개 관측값 추이`}
      className="h-14 w-full overflow-visible"
    >
      <title>{asset.label} 최근 30개 관측값 추이</title>
      <line x1="0" y1="38" x2="100" y2="38" stroke="rgba(148,163,184,.12)" />
      <polyline
        points={polyline}
        fill="none"
        vectorEffect="non-scaling-stroke"
        stroke={asset.tone === 'up' ? '#fbbf24' : asset.tone === 'down' ? '#22d3ee' : '#94a3b8'}
        strokeWidth="1.6"
      />
    </svg>
  );
}

function MarketAssetCard({ asset }: { asset: MarketAsset }) {
  const href = safeExternalUrl(asset.url);
  return (
    <article
      id={`market-asset-${asset.id}`}
      className="min-w-0 scroll-mt-24 rounded-xl border border-white/8 bg-[#0a1119]/90 p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-slate-300">{asset.shortLabel}</p>
          <p className="mt-1 truncate text-xs text-slate-600">{asset.source}</p>
        </div>
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            aria-label={`${asset.label} 원문 열기`}
            className="rounded-md p-1 text-slate-500 hover:bg-white/[0.05] hover:text-slate-200"
          >
            <ArrowUpRight className="size-4" />
          </a>
        ) : null}
      </div>
      <div className="mt-4 flex items-end justify-between gap-3">
        <p className="font-mono text-xl font-semibold tracking-tight text-slate-50">
          {asset.value}
        </p>
        <p
          className={cn(
            'font-mono text-sm font-medium',
            asset.tone === 'up' && 'text-rose-300',
            asset.tone === 'down' && 'text-cyan-300',
            (asset.tone === 'neutral' || asset.tone === 'unavailable') &&
              'text-slate-500',
          )}
        >
          {asset.dayLabel}
        </p>
      </div>
      <div className="mt-3">
        <Sparkline asset={asset} />
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-slate-500">
        <span>전일 {asset.dayLabel}</span>
        <span>30일 {asset.monthLabel}</span>
      </div>
      <p className="mt-2 text-xs text-slate-600">
        기준 {formatKstDateTime(asset.asOf)}
      </p>
      {asset.caveat ? (
        <p className="mt-3 min-h-10 border-t border-white/7 pt-3 text-xs leading-5 text-slate-500">
          {asset.caveat}
        </p>
      ) : null}
    </article>
  );
}

function MacroIndicatorCell({ indicator }: { indicator: MacroIndicator }) {
  const Icon =
    indicator.direction === 'up'
      ? TrendingUp
      : indicator.direction === 'down'
        ? TrendingDown
        : Minus;
  const href = safeExternalUrl(indicator.url);
  return (
    <div className="rounded-xl border border-white/7 bg-white/[0.018] p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-slate-300">{indicator.label}</p>
        <Icon className="size-4 text-slate-500" />
      </div>
      <p className="mt-3 text-xl font-semibold text-slate-50">{indicator.value}</p>
      <p className="mt-1 text-xs text-slate-500">이전 {indicator.previous}</p>
      <p className="mt-3 text-xs leading-5 text-slate-500">{indicator.reading}</p>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-white/7 pt-3 text-xs text-slate-600">
        <span>{formatKstDateTime(indicator.asOf)}</span>
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 hover:text-slate-300"
          >
            {indicator.source} <ArrowUpRight className="size-3" />
          </a>
        ) : (
          <span>{indicator.source}</span>
        )}
      </div>
    </div>
  );
}

const macroDirections = [
  '상승',
  '보합',
  '하락',
  '판단 보류',
] as const satisfies readonly MacroDirection[];

type MacroAxisKey =
  | 'growth'
  | 'inflation'
  | 'rateOutlook'
  | 'dollar'
  | 'oil';

function currentWeekKey(observationDate: string) {
  const matched = observationDate.match(/^(20\d{2})\.(\d{2})\.(\d{2})$/);
  const utc = matched
    ? new Date(
        Date.UTC(Number(matched[1]), Number(matched[2]) - 1, Number(matched[3])),
      )
    : new Date();
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() - day + 1);
  return `${utc.toISOString().slice(0, 10)} 주간`;
}

function blankMacroReview(week: string): MacroReview {
  return {
    week,
    growth: '판단 보류',
    inflation: '판단 보류',
    rateOutlook: '판단 보류',
    dollar: '판단 보류',
    oil: '판단 보류',
    reason: '',
    savedAt: '',
  };
}

function MacroReviewEditor({ props }: { props: MarketViewProps }) {
  const week = currentWeekKey(props.data.observationDate);
  const saved = props.workspace.macroReviews[week];
  const [draft, setDraft] = useState<MacroReview | null>(null);
  const effective = draft ?? saved ?? blankMacroReview(week);

  const fields: Array<[MacroAxisKey, string]> = [
    ['growth', '경기'],
    ['inflation', '물가'],
    ['rateOutlook', '금리 전망'],
    ['dollar', '달러'],
    ['oil', '유가'],
  ];

  return (
    <Card className="gap-0 border-0 bg-[#0b1118]/90 py-0 ring-white/8">
      <CardHeader className="border-b border-white/7 py-4">
        <div>
          <CardTitle className="text-base text-slate-100">이번 주 경제 판단</CardTitle>
          <CardDescription className="mt-1 text-sm leading-6 text-slate-500">
            예측이 아니라, 이번 주 확인한 근거로 방향과 이유를 기록합니다.
          </CardDescription>
        </div>
        <CardAction>
          <span className="text-xs text-slate-500">{week}</span>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4 py-5">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {fields.map(([key, label]) => (
            <label key={key} className="space-y-2">
              <span className="text-sm font-medium text-slate-300">{label}</span>
              <Select
                value={effective[key]}
                onValueChange={(next) => {
                  if (!next || !macroDirections.includes(next as MacroDirection))
                    return;
                  setDraft((current) => ({
                    ...(current ?? saved ?? blankMacroReview(week)),
                    [key]: next as MacroDirection,
                  }));
                }}
              >
                <SelectTrigger className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {macroDirections.map((direction) => (
                    <SelectItem key={direction} value={direction}>
                      {direction}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </label>
          ))}
        </div>
        <div>
          <label htmlFor="macro-review-reason" className="text-sm font-medium text-slate-300">
            왜 그렇게 봤나
          </label>
          <Textarea
            id="macro-review-reason"
            value={effective.reason}
            onChange={(event) =>
              setDraft((current) => ({
                ...(current ?? saved ?? blankMacroReview(week)),
                reason: event.target.value,
              }))
            }
            placeholder="예: 물가는 둔화했지만 고용이 강했고, 10년물 금리가 다시 올랐다."
            className="mt-2 min-h-24 text-sm leading-6"
          />
        </div>
        <div className="flex flex-col gap-3 border-t border-white/7 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-5 text-slate-500">
            저장한 기록은 판단 기록에 남아 다음 주와 비교할 수 있습니다.
          </p>
          <Button
            type="button"
            onClick={() =>
              props.onSaveMacroReview({
                ...effective,
                week,
                savedAt: new Date().toISOString(),
              })
            }
          >
            <Check /> 주간 판단 저장
          </Button>
        </div>
      </CardContent>
    </Card>
  );
}

export function MarketView(props: MarketViewProps) {
  const [country, setCountry] = useState('ALL');
  const [importance, setImportance] = useState('3');
  const marketSignals = props.data.signals.filter((signal) =>
    Boolean(signal.marketLink),
  );
  const matchedSources = props.data.sources.filter(isMarketSource);
  const sources = matchedSources.length
    ? matchedSources
    : props.data.sources.slice(0, 6);
  const economicEvents = props.data.economicEvents.filter(
    (event) =>
      (country === 'ALL' || event.countryCode === country) &&
      (importance === 'ALL' || event.importance >= Number(importance)),
  );
  const nextEvent = props.data.economicEvents.find(
    (event) => event.status === 'upcoming' && event.importance === 3,
  );
  const countries = [
    ['ALL', '전체'],
    ['US', '미국'],
    ['KR', '한국'],
    ['EU', '유로존'],
    ['CN', '중국'],
    ['JP', '일본'],
  ];

  return (
    <div className="space-y-7">
      <SectionIntro
        kicker="03 / ECONOMIC FLOW"
        title="일정에서 숫자로, 숫자에서 시장 반응으로"
        description="먼저 무엇이 발표되는지 보고, 예상과 실제의 차이를 확인한 뒤 가격과 뉴스를 연결합니다. 매수·매도 신호가 아니라 경제를 읽는 훈련 화면입니다."
        action={
          <Badge
            variant="outline"
            className="border-white/10 bg-white/[0.025] text-xs text-slate-400"
          >
            {props.data.economicEvents.length}개 일정 ·{' '}
            {props.data.marketAssets.filter((asset) => asset.series.length).length}개 시장값
          </Badge>
        }
      />

      {nextEvent ? (
        <section className="grid gap-4 rounded-xl border border-amber-300/18 bg-amber-300/[0.045] p-4 lg:grid-cols-[minmax(16rem,0.8fr)_minmax(0,1.2fr)] lg:p-5">
          <div>
            <p className="text-xs font-semibold tracking-[0.12em] text-amber-200/80">
              NEXT HIGH-IMPACT RELEASE
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Badge className="bg-amber-300 text-slate-950">
                {economicCountdown(nextEvent, props.data.generatedAt)}
              </Badge>
              <span className="text-sm text-slate-400">{nextEvent.countryLabel}</span>
            </div>
            <h3 className="mt-3 text-xl font-semibold leading-8 tracking-[-0.025em] text-slate-50">
              {nextEvent.title}
            </h3>
            <p className="mt-2 text-sm leading-6 text-slate-400">
              {economicDate(nextEvent)} · {nextEvent.source}
            </p>
          </div>
          <div className="grid gap-2 sm:grid-cols-5">
            {[
              ['발표', nextEvent.category],
              ['경기·물가', '숫자가 예상보다 강한가'],
              ['금리 예상', '중앙은행 경로가 바뀌는가'],
              ['시장', '금리·달러·주가가 반응하는가'],
              ['검증', '뉴스로 이유를 교차확인'],
            ].map(([label, value], index) => (
              <div
                key={label}
                className="relative rounded-lg border border-white/8 bg-black/10 p-3"
              >
                <span className="text-xs font-medium text-amber-200/70">
                  {String(index + 1).padStart(2, '0')} {label}
                </span>
                <p className="mt-2 text-sm leading-5 text-slate-300">{value}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <Card className="gap-0 border-0 bg-[#090f16]/92 py-0 ring-white/8">
        <CardHeader className="border-b border-white/7 py-4">
          <div>
            <CardTitle className="text-base text-slate-100">경제 캘린더</CardTitle>
            <CardDescription className="mt-1 text-sm leading-6 text-slate-500">
              공식 발표 일정입니다. 정부기관은 시장 컨센서스를 제공하지 않아 그 칸은 직접 기록합니다.
            </CardDescription>
          </div>
          <CardAction className="max-sm:col-span-2 max-sm:row-start-2 max-sm:justify-self-start">
            <Select
              value={importance}
              onValueChange={(next) => next && setImportance(next)}
            >
              <SelectTrigger className="w-36">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="3">최상 중요도</SelectItem>
                <SelectItem value="2">중요 이상</SelectItem>
                <SelectItem value="ALL">모든 일정</SelectItem>
              </SelectContent>
            </Select>
          </CardAction>
        </CardHeader>
        <CardContent className="px-0">
          <div className="flex gap-2 overflow-x-auto border-b border-white/7 px-4 py-3 sm:px-5">
            {countries.map(([code, label]) => (
              <Button
                key={code}
                type="button"
                variant={country === code ? 'secondary' : 'ghost'}
                size="sm"
                onClick={() => setCountry(code)}
                className="shrink-0"
              >
                {label}
              </Button>
            ))}
          </div>
          {economicEvents.length ? (
            economicEvents.map((event) => (
              <EconomicEventRow
                key={event.id}
                event={event}
                storedConsensus={props.workspace.economicConsensus[event.id]}
                generatedAt={props.data.generatedAt}
                onSave={(value) => props.onSaveEconomicConsensus(event.id, value)}
              />
            ))
          ) : (
            <div className="p-5">
              <EmptyPanel
                icon={<CalendarDays className="size-5" />}
                title="이 조건의 공식 일정이 없습니다"
                description="필터를 넓히거나 수집원 상태를 확인하세요. 일정이 없는 나라를 임의 데이터로 채우지 않습니다."
              />
            </div>
          )}
        </CardContent>
      </Card>

      <section>
        <div className="mb-3 flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h3 className="text-base font-medium text-slate-100">시장 반응 계기판</h3>
            <p className="mt-1 text-sm leading-6 text-slate-500">
              전일과 약 30일 전을 비교합니다. 상승·하락은 방향이지 호재·악재 판정이 아닙니다.
            </p>
          </div>
          <p className="text-xs text-slate-600">장 마감·공식 고시 후 갱신</p>
        </div>
        {props.data.marketAssets.length ? (
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            {props.data.marketAssets.map((asset) => (
              <MarketAssetCard key={asset.id} asset={asset} />
            ))}
          </div>
        ) : (
          <EmptyPanel
            icon={<TrendingUp className="size-5" />}
            title="시장 시계열을 첫 수집 중입니다"
            description="FRED·미 재무부·ECB 원문에서 값이 확인되면 전일·30일 변화와 함께 표시됩니다."
          />
        )}
      </section>

      {props.data.macroIndicators.length ? (
        <section>
          <div className="mb-3">
            <h3 className="text-base font-medium text-slate-100">경제 체온</h3>
            <p className="mt-1 text-sm leading-6 text-slate-500">
              CPI·PCE·고용·GDP·소비의 최신 공식 시계열과 직전 값을 비교합니다.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {props.data.macroIndicators.map((indicator) => (
              <MacroIndicatorCell key={indicator.id} indicator={indicator} />
            ))}
          </div>
        </section>
      ) : null}

      <div className="grid gap-5 xl:grid-cols-[minmax(0,1.4fr)_minmax(18rem,0.6fr)]">
        <Card className="gap-0 border-0 bg-[#090f16]/90 py-0 ring-white/8">
          <CardHeader className="border-b border-white/7 py-4">
            <CardTitle className="text-sm text-slate-100">
              숫자와 연결해 볼 뉴스·공시
            </CardTitle>
            <CardDescription className="font-mono text-[10px] text-slate-600">
              현재 경제 관련 후보 · 인과관계 확정 아님
            </CardDescription>
          </CardHeader>
          <CardContent className="px-4 sm:px-5">
            {marketSignals.length ? (
              marketSignals
                .slice(0, 6)
                .map((signal) => (
                  <SignalRow
                    key={signal.id}
                    signal={signal}
                    mark={props.workspace.signalMarks[signal.id]}
                    saved={props.workspace.savedIds.includes(signal.id)}
                    onOpen={() => props.onOpenSignal(signal.id)}
                    onMark={(mark) => props.onMarkSignal(signal.id, mark)}
                    onSave={() => props.onToggleSave(signal)}
                  />
                ))
            ) : (
              <EmptyPanel
                icon={<FileSearch className="size-5" />}
                title="연결해 볼 뉴스가 아직 없습니다"
                description="시간과 주제가 가까운 뉴스만 후보로 보여주며, 가격 움직임의 원인이라고 단정하지 않습니다."
              />
            )}
          </CardContent>
        </Card>

        <Card className="h-fit gap-0 border-0 bg-[#0b1118]/90 py-0 ring-white/8">
          <CardHeader className="border-b border-white/7 py-4">
            <CardTitle className="text-sm text-slate-100">
              데이터 연결 상태
            </CardTitle>
            <CardDescription className="text-xs text-slate-500">
              설정이 필요한 출처도 숨기지 않습니다.
            </CardDescription>
          </CardHeader>
          <CardContent className="px-4">
            {sources.length ? (
              sources.map((source) => (
                <SourceRow
                  key={source.id}
                  source={source}
                  onOpen={
                    props.onOpenSource
                      ? () => props.onOpenSource?.(source.id)
                      : undefined
                  }
                />
              ))
            ) : (
              <p className="py-5 text-xs leading-5 text-slate-500">
                등록된 데이터 출처가 없습니다.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <MacroReviewEditor props={props} />
    </div>
  );
}

function EventCard({
  event,
  props,
}: {
  event: FieldEvent;
  props: FieldViewProps;
}) {
  const [noteKind, setNoteKind] = useState<NoteKind>('직접 봄');
  const [note, setNote] = useState('');
  const [noteOpen, setNoteOpen] = useState(false);
  const stage = Math.max(
    0,
    Math.min(
      fieldStages.length - 1,
      props.workspace.eventStages[event.id] ?? 0,
    ),
  );
  const notes = props.workspace.fieldNotes[event.id] ?? [];
  const officialUrl = safeExternalUrl(event.officialUrl);
  const registrationUrl = safeExternalUrl(event.registrationUrl);
  const day = relativeDay(event.dateLabel);

  function submitNote() {
    const value = note.trim();
    if (!value) return;
    props.onAddFieldNote(event.id, noteKind, value);
    setNote('');
  }

  return (
    <Card
      id={`event-${event.id}`}
      className="scroll-mt-24 gap-0 border-0 bg-[#090f16]/92 py-0 ring-white/8"
    >
      <CardHeader className="border-b border-white/7 py-4">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-1.5">
            <Badge
              variant="outline"
              className={cn('font-mono text-[10px]', stateTone(event.urgency))}
            >
              {day ?? event.urgency}
            </Badge>
            <Badge
              variant="outline"
              className="border-white/8 bg-white/[0.02] font-mono text-[10px] text-slate-500"
            >
              {event.verification}
            </Badge>
            <span className="font-mono text-[10px] text-slate-600">
              {event.category}
            </span>
            <span className="font-mono text-[10px] text-slate-600">
              {event.source}
            </span>
          </div>
          <CardTitle className="text-lg tracking-[-0.025em] text-slate-50">
            {event.name}
          </CardTitle>
          <CardDescription className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
            <span className="flex items-center gap-1.5">
              <CalendarDays className="size-3" /> {event.dateLabel}
            </span>
            <span className="flex items-center gap-1.5">
              <MapPin className="size-3" /> {event.place}
            </span>
          </CardDescription>
        </div>
        <CardAction className="max-sm:col-span-2 max-sm:row-start-2 max-sm:justify-self-start">
          <div className="flex flex-wrap justify-end gap-1 max-sm:justify-start">
            {officialUrl ? (
              <a
                href={officialUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-white/10 bg-white/[0.02] px-2.5 text-xs font-medium text-slate-300 transition-colors hover:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
              >
                공식 <ExternalLink className="size-3" />
              </a>
            ) : null}
            {registrationUrl ? (
              <a
                href={registrationUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-amber-300 px-2.5 text-xs font-medium text-slate-950 transition-colors hover:bg-amber-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
              >
                등록 <ArrowUpRight className="size-3" />
              </a>
            ) : null}
          </div>
        </CardAction>
      </CardHeader>

      <CardContent className="py-5">
        <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_18rem]">
          <div className="space-y-5">
            <div>
              <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-slate-500">
                FIELD MISSION
              </p>
              <p className="mt-2 text-sm leading-6 text-slate-300">
                {event.purpose}
              </p>
            </div>
            <div className="grid gap-3 sm:grid-cols-3">
              {[
                ['참관 조건', event.attendance],
                ['비용', event.price],
                ['등록 상태', event.registration],
              ].map(([label, value]) => (
                <div
                  key={label}
                  className="rounded-lg border border-white/7 bg-white/[0.02] p-3"
                >
                  <p className="font-mono text-[9px] tracking-[0.12em] text-slate-600">
                    {label}
                  </p>
                  <p className="mt-1.5 text-xs leading-5 text-slate-300">
                    {value}
                  </p>
                </div>
              ))}
            </div>
            <div>
              <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-slate-500">
                QUESTIONS ON SITE
              </p>
              <ol className="mt-2 grid gap-2 sm:grid-cols-2">
                {event.questions.map((question, index) => (
                  <li
                    key={`${event.id}-question-${index}`}
                    className="flex gap-2 rounded-lg border border-white/7 bg-white/[0.015] p-3 text-xs leading-5 text-slate-400"
                  >
                    <span className="font-mono text-[10px] text-cyan-300/70">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span>{question}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className="flex gap-2 rounded-lg border border-amber-300/12 bg-amber-300/[0.035] p-3 text-xs leading-5 text-slate-500">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-amber-300/70" />
              <span>{event.uncertainty}</span>
            </div>
          </div>

          <aside className="border-t border-white/7 pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
            <div className="flex items-center justify-between gap-2">
              <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-slate-500">
                VISIT STAGE
              </p>
              <span className="font-mono text-[10px] text-amber-300">
                {fieldStages[stage]}
              </span>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-1.5">
              {fieldStages.map((label, index) => (
                <button
                  key={label}
                  type="button"
                  onClick={() => props.onEventStage(event.id, index)}
                  aria-pressed={stage === index}
                  className={cn(
                    'min-h-10 rounded-md border border-white/7 bg-white/[0.02] px-1 text-[10px] text-slate-600 transition-colors hover:text-slate-300 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50',
                    index < stage &&
                      'border-emerald-300/15 text-emerald-300/70',
                    stage === index &&
                      'border-amber-300/30 bg-amber-300/[0.09] font-medium text-amber-200',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="mt-5 border-t border-white/7 pt-4">
              <div className="flex items-center justify-between gap-2">
                <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-slate-500">
                  FIELD NOTES
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setNoteOpen((value) => !value)}
                  className="text-slate-500"
                >
                  <Plus /> 메모
                </Button>
              </div>
              {noteOpen ? (
                <div className="mt-3 space-y-2">
                  <Select
                    value={noteKind}
                    onValueChange={(value) => setNoteKind(value as NoteKind)}
                  >
                    <SelectTrigger className="w-full border-white/10 bg-white/[0.025] text-xs">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {(
                        [
                          '직접 봄',
                          '관계자에게 들음',
                          '홍보물 주장',
                          '나의 해석',
                        ] as NoteKind[]
                      ).map((kind) => (
                        <SelectItem key={kind} value={kind}>
                          {kind}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Textarea
                    value={note}
                    onChange={(event) => setNote(event.target.value)}
                    placeholder="본 것과 해석을 분리해서 기록"
                    className="min-h-20 border-white/10 bg-white/[0.025] text-xs"
                  />
                  <Button
                    type="button"
                    onClick={submitNote}
                    disabled={!note.trim()}
                    className="w-full bg-amber-300 text-slate-950 hover:bg-amber-200"
                  >
                    기록 저장
                  </Button>
                </div>
              ) : null}
              <div className="mt-3 space-y-2">
                {notes.slice(0, 3).map((item) => (
                  <div
                    key={item.id}
                    id={`note-${item.id}`}
                    className="rounded-lg border border-white/7 bg-white/[0.02] p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[9px] text-slate-600">
                      <span>{item.kind}</span>
                      <span>{formatKstDateTime(item.createdAt)}</span>
                    </div>
                    <p className="mt-1.5 text-xs leading-5 text-slate-400">
                      {item.text}
                    </p>
                  </div>
                ))}
                {!notes.length && !noteOpen ? (
                  <p className="py-3 text-xs text-slate-600">
                    아직 직접 남긴 기록이 없습니다.
                  </p>
                ) : null}
              </div>
            </div>
          </aside>
        </div>
      </CardContent>
    </Card>
  );
}

export function FieldView(props: FieldViewProps) {
  const [query, setQuery] = useState('');
  const [region, setRegion] = useState('전체');
  const [focus, setFocus] = useState<'all' | 'finance' | 'industry'>('all');
  const regions = useMemo(
    () => ['전체', ...new Set(props.data.events.map((event) => event.region))],
    [props.data.events],
  );
  const events = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('ko-KR');
    return props.data.events.filter((event) => {
      if (region !== '전체' && event.region !== region) return false;
      const finance =
        event.themeId === 'global-capital' ||
        /자본시장|주식|증권|투자|금융|자산운용|거시경제|기업가치|밸류업|재테크|ETF|채권/i.test(
          `${event.name} ${event.category}`,
        );
      if (focus === 'finance' && !finance) return false;
      if (focus === 'industry' && finance) return false;
      if (!needle) return true;
      return `${event.name} ${event.category} ${event.place} ${event.themeName}`
        .toLocaleLowerCase('ko-KR')
        .includes(needle);
    });
  }, [props.data.events, focus, query, region]);

  const financeCount = props.data.events.filter(
    (event) =>
      event.themeId === 'global-capital' ||
      /자본시장|주식|증권|투자|금융|자산운용|거시경제|기업가치|밸류업|재테크|ETF|채권/i.test(
        `${event.name} ${event.category}`,
      ),
  ).length;

  return (
    <div className="space-y-7">
      <SectionIntro
        kicker="04 / FIELD RADAR"
        title="세미나와 현장에서 판단 재료를 직접 확인합니다"
        description="금융·자본시장 세미나와 산업 박람회를 모아, 온라인에서 세운 가설을 현실에서 검증하는 미션으로 관리합니다."
        action={
          <Badge
            variant="outline"
            className="border-white/10 bg-white/[0.025] font-mono text-[10px] text-slate-400"
          >
            {props.data.events.length} official listings
          </Badge>
        }
      />

      <div className="space-y-3 rounded-xl border border-white/8 bg-[#0b1118]/90 p-3">
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_11rem]">
          <label htmlFor="field-event-search" className="relative block">
            <span className="sr-only">행사 검색</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-slate-600" />
            <Input
              id="field-event-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="세미나, 행사명, 분야, 장소 검색"
              className="h-11 border-white/8 bg-white/[0.02] pl-9 text-sm sm:h-9"
            />
          </label>
          <Select
            value={region}
            onValueChange={(value) => setRegion(value ?? '전체')}
          >
            <SelectTrigger className="h-11 w-full border-white/8 bg-white/[0.02] text-sm sm:h-9">
              <Filter className="size-3.5 text-slate-500" />
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {regions.map((value) => (
                <SelectItem key={value} value={value}>
                  {value}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div className="flex flex-wrap gap-2" aria-label="행사 분야 선택">
          {(
            [
              ['all', `전체 ${props.data.events.length}`],
              ['finance', `투자·금융 ${financeCount}`],
              [
                'industry',
                `산업·기술 ${props.data.events.length - financeCount}`,
              ],
            ] as const
          ).map(([value, label]) => (
            <button
              key={value}
              type="button"
              aria-pressed={focus === value}
              onClick={() => setFocus(value)}
              className={cn(
                'rounded-full border border-white/8 px-3 py-1.5 text-xs text-slate-500 transition-colors hover:border-white/15 hover:text-slate-300',
                focus === value &&
                  'border-amber-300/25 bg-amber-300/[0.08] text-amber-200',
              )}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {events.length ? (
        <div className="space-y-4">
          {events.map((event) => (
            <EventCard key={event.id} event={event} props={props} />
          ))}
        </div>
      ) : (
        <EmptyPanel
          icon={<CalendarDays className="size-5" />}
          title="조건에 맞는 행사가 없습니다"
          description="검색어나 지역 필터를 바꾸거나, 다음 공식 수집을 기다려 주세요."
        />
      )}
    </div>
  );
}

function UserThesisCard({
  thesis,
  onEdit,
  onDelete,
}: {
  thesis: UserThesis;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const [deleteArmed, setDeleteArmed] = useState(false);
  return (
    <article
      id={`thesis-${thesis.id}`}
      className="scroll-mt-24 rounded-xl border border-white/8 bg-[#0b1118]/90 p-4"
    >
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-2 font-mono text-[10px] text-slate-600">
            <span>CONFIDENCE {thesis.confidence}</span>
            <span>·</span>
            <span>{formatKstDateTime(thesis.updatedAt)}</span>
          </div>
          <h3 className="text-sm font-medium leading-6 text-slate-100">
            {thesis.title}
          </h3>
        </div>
        <div className="flex shrink-0 gap-1 self-end sm:self-start">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={onEdit}
            aria-label="가설 편집"
            className="size-10 text-slate-500 sm:size-7"
          >
            <Pencil />
          </Button>
          <Button
            type="button"
            variant={deleteArmed ? 'destructive' : 'ghost'}
            size={deleteArmed ? 'sm' : 'icon-sm'}
            onClick={() => {
              if (deleteArmed) onDelete();
              else setDeleteArmed(true);
            }}
            onBlur={() => setDeleteArmed(false)}
            aria-label={deleteArmed ? '가설 삭제 확인' : '가설 삭제'}
            className="min-h-10 text-slate-500 sm:min-h-7"
          >
            <Trash2 />
            {deleteArmed ? '삭제 확인' : null}
          </Button>
        </div>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-emerald-300/12 bg-emerald-300/[0.035] p-3">
          <p className="font-mono text-[9px] tracking-[0.14em] text-emerald-300/70">
            CURRENT STATEMENT
          </p>
          <p className="mt-2 text-xs leading-5 text-slate-300">
            {thesis.statement}
          </p>
        </div>
        <div className="rounded-lg border border-rose-300/12 bg-rose-300/[0.03] p-3">
          <p className="font-mono text-[9px] tracking-[0.14em] text-rose-300/70">
            FALSIFIER
          </p>
          <p className="mt-2 text-xs leading-5 text-slate-400">
            {thesis.falsifier}
          </p>
        </div>
      </div>
    </article>
  );
}

export function JournalView(props: JournalViewProps) {
  const [noteKind, setNoteKind] = useState<QuickNote['kind']>('메모');
  const [note, setNote] = useState('');
  const savedSignals = Object.values(props.workspace.savedSignals).sort(
    (a, b) => b.savedAt.localeCompare(a.savedAt),
  );
  const macroReviews = Object.values(props.workspace.macroReviews).sort((a, b) =>
    b.week.localeCompare(a.week),
  );

  function submitQuickNote() {
    const value = note.trim();
    if (!value) return;
    props.onAddQuickNote(noteKind, value);
    setNote('');
  }

  return (
    <div className="space-y-7">
      <SectionIntro
        kicker="05 / DECISION MEMORY"
        title="생각이 바뀐 이유까지 저장합니다"
        description="질문은 빠르게 받고, 가설은 반증 조건과 함께 관리하며, 근거는 원문으로 돌아갈 수 있게 남깁니다."
        action={
          <Button
            type="button"
            onClick={() => props.onOpenThesis(null)}
            className="min-h-11 bg-amber-300 text-slate-950 hover:bg-amber-200 sm:min-h-8"
          >
            <Plus /> 새 가설
          </Button>
        }
      />

      <div className="grid gap-5 xl:grid-cols-[minmax(18rem,0.62fr)_minmax(0,1.38fr)]">
        <div className="space-y-5">
          <Card className="gap-0 border-0 bg-[#090f16]/90 py-0 ring-white/8">
            <CardHeader className="border-b border-white/7 py-4">
              <CardTitle className="flex items-center gap-2 text-sm text-slate-100">
                <Inbox className="size-4 text-cyan-300" /> 빠른 기록함
              </CardTitle>
              <CardDescription className="text-xs text-slate-500">
                정리하지 말고 먼저 붙잡아 둡니다.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3 py-4">
              <Select
                value={noteKind}
                onValueChange={(value) =>
                  setNoteKind((value ?? '메모') as QuickNote['kind'])
                }
              >
                <SelectTrigger className="w-full border-white/10 bg-white/[0.025]">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(['질문', '메모', '현장 관찰', '가설'] as const).map(
                    (kind) => (
                      <SelectItem key={kind} value={kind}>
                        {kind}
                      </SelectItem>
                    ),
                  )}
                </SelectContent>
              </Select>
              <Textarea
                value={note}
                onChange={(event) => setNote(event.target.value)}
                onKeyDown={(event) => {
                  if (
                    (event.metaKey || event.ctrlKey) &&
                    event.key === 'Enter'
                  ) {
                    event.preventDefault();
                    submitQuickNote();
                  }
                }}
                placeholder="지금 떠오른 질문이나 관찰을 기록"
                className="min-h-24 border-white/10 bg-white/[0.025] text-sm"
              />
              <Button
                type="button"
                onClick={submitQuickNote}
                disabled={!note.trim()}
                className="w-full bg-amber-300 text-slate-950 hover:bg-amber-200"
              >
                기록 추가
              </Button>

              <div className="space-y-2 border-t border-white/7 pt-3">
                {props.workspace.quickNotes.slice(0, 8).map((item) => (
                  <div
                    key={item.id}
                    id={`note-${item.id}`}
                    className="group flex items-start gap-2 rounded-lg border border-white/7 bg-white/[0.02] p-3"
                  >
                    <MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-slate-600" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2 font-mono text-[9px] text-slate-600">
                        <span>{item.kind}</span>
                        <span>{formatKstDateTime(item.createdAt)}</span>
                      </div>
                      <p className="mt-1.5 text-xs leading-5 text-slate-300">
                        {item.text}
                      </p>
                    </div>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      onClick={() => props.onDeleteQuickNote(item.id)}
                      aria-label="빠른 기록 삭제"
                      className="text-slate-700 opacity-100 hover:text-rose-300 sm:opacity-0 sm:group-hover:opacity-100"
                    >
                      <Trash2 />
                    </Button>
                  </div>
                ))}
                {!props.workspace.quickNotes.length ? (
                  <p className="py-5 text-center text-xs text-slate-600">
                    아직 빠른 기록이 없습니다.
                  </p>
                ) : null}
              </div>
            </CardContent>
          </Card>
        </div>

        <section>
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <h3 className="text-sm font-medium text-slate-100">나의 가설</h3>
              <p className="mt-1 text-xs text-slate-500">
                주장과 반증 조건을 한 쌍으로 관리합니다.
              </p>
            </div>
            <span className="font-mono text-[10px] text-slate-600">
              {props.workspace.userTheses.length} theses
            </span>
          </div>
          {props.workspace.userTheses.length ? (
            <div className="space-y-3">
              {props.workspace.userTheses.map((thesis) => (
                <UserThesisCard
                  key={thesis.id}
                  thesis={thesis}
                  onEdit={() => props.onOpenThesis(thesis)}
                  onDelete={() => props.onDeleteUserThesis(thesis.id)}
                />
              ))}
            </div>
          ) : (
            <EmptyPanel
              icon={<Sparkles className="size-5" />}
              title="아직 직접 만든 가설이 없습니다"
              description="무엇이 일어날지보다, 어떤 근거가 나오면 내 생각이 틀렸다고 인정할지부터 적어 보세요."
            />
          )}
        </section>
      </div>

      {macroReviews.length ? (
        <section>
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <h3 className="text-sm font-medium text-slate-100">주간 경제 판단</h3>
              <p className="mt-1 text-xs text-slate-500">
                매주 같은 다섯 축을 기록해 생각이 어떻게 바뀌는지 비교합니다.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => props.onNavigate('market')}
              className="text-slate-500"
            >
              이번 주 기록 <ChevronRight />
            </Button>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {macroReviews.slice(0, 6).map((review) => (
              <article
                key={review.week}
                className="rounded-xl border border-white/8 bg-[#0b1118]/90 p-4"
              >
                <div className="flex items-center justify-between gap-3">
                  <h4 className="text-sm font-medium text-slate-100">{review.week}</h4>
                  <span className="text-xs text-slate-600">
                    {formatKstDateTime(review.savedAt)}
                  </span>
                </div>
                <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
                  {[
                    ['경기', review.growth],
                    ['물가', review.inflation],
                    ['금리', review.rateOutlook],
                    ['달러', review.dollar],
                    ['유가', review.oil],
                  ].map(([label, value]) => (
                    <div
                      key={label}
                      className="rounded-lg border border-white/7 bg-white/[0.02] p-2.5"
                    >
                      <p className="text-xs text-slate-600">{label}</p>
                      <p className="mt-1 text-sm font-medium text-slate-300">{value}</p>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-sm leading-6 text-slate-400">
                  {review.reason || '이유를 따로 적지 않았습니다.'}
                </p>
              </article>
            ))}
          </div>
        </section>
      ) : null}

      <section>
        <div className="mb-3 flex items-end justify-between gap-3">
          <div>
            <h3 className="text-sm font-medium text-slate-100">저장한 근거</h3>
            <p className="mt-1 text-xs text-slate-500">
              저장 당시의 제목과 출처를 보존합니다.
            </p>
          </div>
          <span className="font-mono text-[10px] text-slate-600">
            {savedSignals.length} saved
          </span>
        </div>
        {savedSignals.length ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {savedSignals.map((item) => {
              const href = safeExternalUrl(item.url);
              return (
                <article
                  key={item.id}
                  className={cn(
                    'rounded-xl border p-4',
                    evidenceTone['출처의 주장'],
                  )}
                >
                  <div className="flex items-center justify-between gap-2 font-mono text-[9px] text-slate-600">
                    <span className="truncate">{item.source}</span>
                    <span className="shrink-0">
                      {formatKstDateTime(item.savedAt)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => props.onOpenSignal(item.id)}
                    className="mt-3 line-clamp-3 text-left text-sm font-medium leading-6 text-slate-200 hover:text-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
                  >
                    {item.title}
                  </button>
                  <p className="mt-2 line-clamp-2 text-xs leading-5 text-slate-500">
                    {item.question}
                  </p>
                  <div className="mt-4 flex items-center justify-between gap-2 border-t border-white/7 pt-3">
                    <span className="font-mono text-[9px] text-slate-600">
                      {item.themeName}
                    </span>
                    {href ? (
                      <a
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[0.8rem] font-medium text-slate-500 transition-colors hover:bg-white/[0.05] hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-300/50"
                      >
                        원문 <ArrowUpRight className="size-3" />
                      </a>
                    ) : null}
                  </div>
                </article>
              );
            })}
          </div>
        ) : (
          <EmptyPanel
            icon={<Bookmark className="size-5" />}
            title="저장한 근거가 없습니다"
            description="오늘의 신호에서 북마크를 누르면 출처와 질문이 여기에 남습니다."
          />
        )}
      </section>
    </div>
  );
}
