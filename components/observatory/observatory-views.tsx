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
  Trash2,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button, buttonVariants } from '@/components/ui/button';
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
import { ObservationLinks } from './observation-links';
import type {
  DashboardSnapshot,
  EconomicEvent,
  FieldEvent,
  MacroIndicator,
  MarketAsset,
  Signal,
  SourceHealth,
  Theme,
} from '@/lib/observatory';
import {
  evidenceTone,
  fieldStages,
  formatKstDateTime,
  formatKstTime,
  kstDateKey,
  observationSummary,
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
  onOpenSource?: (id?: string) => void;
};

export type TodayViewProps = ObservatoryViewProps & {
  signals: Signal[];
  reviewedCount: number;
};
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
    className: 'border-primary/30 bg-primary/10 text-primary',
  },
  verify: {
    label: '더 확인',
    short: '확인',
    className: 'border-info/30 bg-info/10 text-info',
  },
  irrelevant: {
    label: '관심 없음',
    short: '제외',
    className: 'border-border bg-muted text-muted-foreground',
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
    <div className="flex flex-col gap-4 border-b border-border pb-5 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <p className="font-mono text-[10px] font-semibold tracking-[0.22em] text-primary">
          {kicker}
        </p>
        <h2 className="mt-2 text-2xl font-semibold tracking-[-0.04em] text-foreground sm:text-3xl">
          {title}
        </h2>
        <p className="mt-1.5 max-w-2xl text-sm leading-6 text-muted-foreground">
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
    <div className="flex min-h-40 flex-col items-center justify-center rounded-xl border border-dashed border-border bg-muted/60 px-6 text-center">
      <div className="mb-3 text-muted-foreground">{icon}</div>
      <p className="text-sm font-medium text-foreground">{title}</p>
      <p className="mt-1 max-w-md text-xs leading-5 text-muted-foreground">
        {description}
      </p>
    </div>
  );
}

type SignalActionProps = {
  mark?: SignalMark;
  saved: boolean;
  onMark: (mark: SignalMark) => void;
  onSave: () => void;
};

function SignalActions({
  mark,
  saved,
  onMark,
  onSave,
  onDark = false,
}: SignalActionProps & { onDark?: boolean }) {
  return (
    <fieldset className="flex min-w-0 flex-wrap items-center gap-1">
      <legend className="sr-only">신호 판별</legend>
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
            'min-h-10 border border-transparent px-2.5 sm:min-h-8',
            onDark
              ? 'border-white/15 text-[#d5e5db] hover:bg-white/10 hover:text-white focus-visible:ring-white/60'
              : 'text-muted-foreground',
            mark === value &&
              (onDark
                ? 'border-[#d8e8dc] bg-[#d8e8dc] text-[#203d32] hover:bg-white hover:text-[#203d32]'
                : markMeta[value].className),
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
        aria-pressed={saved}
        aria-label={saved ? '저장 해제' : '근거 저장'}
        className={cn(
          'size-10 sm:size-8',
          onDark
            ? 'text-[#d5e5db] hover:bg-white/10 hover:text-white focus-visible:ring-white/60'
            : 'text-muted-foreground',
          saved && (onDark ? 'bg-white/15 text-white' : 'text-primary'),
        )}
      >
        {saved ? <BookmarkCheck /> : <Bookmark />}
      </Button>
    </fieldset>
  );
}

function SignalRow({
  signal,
  mark,
  saved,
  onOpen,
  onMark,
  onSave,
  compact = false,
  showPublishedAt = false,
}: SignalActionProps & {
  signal: Signal;
  onOpen: () => void;
  compact?: boolean;
  showPublishedAt?: boolean;
}) {
  const evidence = signal.evidence[0];
  const summary = showPublishedAt ? observationSummary(signal) : signal.change;
  return (
    <article
      id={`item-${signal.id}`}
      className="group scroll-mt-24 border-b border-border px-0 py-4 last:border-b-0 sm:px-1"
    >
      <div className="grid min-w-0 gap-2 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-start sm:gap-3">
        <button
          type="button"
          onClick={onOpen}
          className="w-full min-w-0 text-left focus-visible:rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
        >
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5">
            <Badge
              variant="outline"
              className={cn(
                'h-5 shrink-0 whitespace-nowrap border-border bg-muted/60 px-1.5 font-mono text-[10px] text-muted-foreground',
                signal.state === '강화' && 'border-success/20 text-success',
                signal.state === '약화' &&
                  'border-destructive/20 text-destructive',
              )}
            >
              {signal.state}
            </Badge>
            <span className="font-mono text-[10px] text-muted-foreground">
              {signal.role}
            </span>
            <span className="text-muted-foreground">·</span>
            <span className="truncate font-mono text-[10px] text-muted-foreground">
              {evidence?.source ?? '출처 확인 중'}
            </span>
          </div>
          <h3
            className={cn(
              'text-[15px] font-medium leading-6 tracking-[-0.015em] text-foreground transition-colors group-hover:text-primary',
              compact && 'line-clamp-2',
            )}
          >
            {signal.title}
          </h3>
          {!compact && summary ? (
            <p className="mt-1.5 line-clamp-2 text-xs leading-5 text-muted-foreground">
              {summary}
            </p>
          ) : null}
          <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 font-mono text-[10px] text-muted-foreground">
            <span>{signal.themeName}</span>
            <span>우선도 {signal.confidence}</span>
            <span>
              {showPublishedAt
                ? evidence?.publishedAt
                  ? `게시 ${formatKstDateTime(evidence.publishedAt)}`
                  : '게시 시각 미제공'
                : signal.updatedAt}
            </span>
          </div>
        </button>
        <SignalActions
          mark={mark}
          saved={saved}
          onMark={onMark}
          onSave={onSave}
        />
      </div>
    </article>
  );
}

const observationDateLabel = new Intl.DateTimeFormat('ko-KR', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  weekday: 'long',
});

function TodayLead({
  signal,
  props,
}: {
  signal: Signal;
  props: TodayViewProps;
}) {
  const evidence = signal.evidence[0];
  const href = safeExternalUrl(evidence?.url);
  const published = kstDateKey(evidence?.publishedAt);
  const isNew = published === props.data.observationDate.replaceAll('.', '-');
  const summary = observationSummary(signal);

  return (
    <article
      id={'item-' + signal.id}
      className="flex min-w-0 scroll-mt-24 flex-col rounded-2xl bg-[#203d32] bg-[radial-gradient(ellipse_at_top_right,#365748,transparent_70%)] p-5 text-white sm:p-7"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-[#d5e5db]">
        <span className="inline-flex items-center gap-2 font-semibold">
          <Radar className="size-4" />{' '}
          {isNew ? '오늘의 핵심 신호' : '최근 핵심 신호'}
        </span>
        <span className="rounded-full border border-white/20 px-2.5 py-0.5">
          {signal.themeName}
        </span>
      </div>
      <h2 className="mt-4 text-2xl font-semibold leading-[1.2] tracking-[-0.035em] wrap-anywhere break-keep lg:text-3xl">
        {signal.title}
      </h2>
      {summary ? (
        <p className="mt-3 line-clamp-3 max-w-2xl text-sm leading-6 text-[#e2eee6]">
          {summary}
        </p>
      ) : null}
      <p className="mt-4 flex flex-wrap gap-x-2 gap-y-1 text-xs leading-5 text-[#c4d9cd]">
        <span>{evidence?.source ?? '출처 미상'}</span>
        {evidence ? <span>· {evidence.kind}</span> : null}
        <span>
          ·{' '}
          {published && evidence?.publishedAt
            ? '게시 ' + formatKstDateTime(evidence.publishedAt)
            : '게시 시각 미제공'}
        </span>
      </p>
      <div className="mt-auto pt-5">
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-white/15 pt-3">
          <div className="flex flex-wrap items-center gap-1">
            <Button
              type="button"
              onClick={() => props.onOpenSignal(signal.id)}
              className="min-h-10 bg-[#e1eee4] text-[#203d32] hover:bg-white focus-visible:ring-white/60 sm:min-h-8"
            >
              근거 보기 <ArrowRight />
            </Button>
            {href ? (
              <a
                href={href}
                target="_blank"
                rel="noreferrer"
                className={buttonVariants({
                  variant: 'ghost',
                  size: 'sm',
                  className:
                    'min-h-10 text-[#d5e5db] hover:bg-white/10 hover:text-white focus-visible:ring-white/60 sm:min-h-8',
                })}
              >
                원문 <ArrowUpRight />
              </a>
            ) : null}
          </div>
          <SignalActions
            mark={props.workspace.signalMarks[signal.id]}
            saved={props.workspace.savedIds.includes(signal.id)}
            onMark={(mark) => props.onMarkSignal(signal.id, mark)}
            onSave={() => props.onToggleSave(signal)}
            onDark
          />
        </div>
      </div>
    </article>
  );
}

function TodayAgenda({ data, workspace, onNavigate }: TodayViewProps) {
  const now = new Date(data.generatedAt);
  const day = data.observationDate.replaceAll('.', '-');
  const nextEconomic = data.economicEvents.find(
    (event) =>
      event.status === 'upcoming' &&
      event.importance === 3 &&
      (event.timeCertainty === 'date-only'
        ? kstDateKey(event.releaseAt) >= day
        : Date.parse(event.releaseAt) > now.valueOf()),
  );
  const nextField = data.events[0];
  const consensus = nextEconomic
    ? (workspace.economicConsensus[nextEconomic.id] ?? nextEconomic.consensus)
    : undefined;

  return (
    <section
      aria-labelledby="today-agenda-heading"
      className="flex min-w-0 flex-col rounded-2xl border border-border bg-card px-4 sm:px-5"
    >
      <h2
        id="today-agenda-heading"
        className="border-b border-border py-3.5 text-sm font-semibold"
      >
        다음 일정
      </h2>
      <div className="flex flex-1 flex-col justify-center divide-y divide-border">
        <button
          type="button"
          onClick={() => onNavigate('market', nextEconomic?.id)}
          className="group flex w-full items-start gap-3 rounded-sm py-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <CalendarDays className="mt-0.5 size-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-medium text-muted-foreground">
              경제 발표
            </span>
            <span className="mt-1 block text-sm font-semibold leading-5 break-keep group-hover:text-primary">
              {nextEconomic?.title ?? '예정된 주요 발표 없음'}
            </span>
            {nextEconomic ? (
              <>
                <span className="mt-1.5 block text-xs leading-5 text-muted-foreground">
                  {nextEconomic.timeCertainty === 'date-only'
                    ? kstDateKey(nextEconomic.releaseAt)
                        .slice(5)
                        .replace('-', '/') + ' · 시각 미정'
                    : economicDate(nextEconomic) +
                      (nextEconomic.timeCertainty === 'typical'
                        ? ' · 통상 시각'
                        : '')}
                </span>
                {nextEconomic.previous || consensus ? (
                  <span className="mt-1 block text-xs leading-5 text-muted-foreground">
                    {[
                      nextEconomic.previous && '이전 ' + nextEconomic.previous,
                      consensus && '예상 ' + consensus,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                ) : null}
              </>
            ) : null}
          </span>
          <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
        </button>
        <button
          type="button"
          onClick={() => onNavigate('field', nextField?.id)}
          className="group flex w-full items-start gap-3 rounded-sm py-3.5 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <MapPin className="mt-0.5 size-4 shrink-0 text-primary" />
          <span className="min-w-0 flex-1">
            <span className="block text-xs font-medium text-muted-foreground">
              현장 후보
            </span>
            <span className="mt-1 block text-sm font-semibold leading-5 break-keep group-hover:text-primary">
              {nextField?.name ?? '수집된 현장 일정 없음'}
            </span>
            {nextField ? (
              <>
                <span className="mt-1.5 block text-xs leading-5 text-muted-foreground">
                  {nextField.dateLabel} · {nextField.place}
                </span>
                <span className="mt-1 block text-xs font-medium text-primary">
                  {[
                    relativeDay(
                      nextField.dateLabel,
                      new Date(day + 'T00:00:00+09:00'),
                    ),
                    nextField.urgency,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </>
            ) : null}
          </span>
          <ChevronRight className="mt-0.5 size-4 shrink-0 text-muted-foreground group-hover:text-primary" />
        </button>
      </div>
    </section>
  );
}

const observationMarketKeys = [
  'derived_usd_krw',
  'market_us_10y_yield',
  'market_sp500',
  'market_wti_spot',
];

function TodayMarket({ data, onNavigate }: TodayViewProps) {
  const assets = observationMarketKeys.flatMap((key) => {
    const asset = data.marketAssets.find(
      (item) => item.key === key && item.tone !== 'unavailable',
    );
    return asset
      ? [
          {
            id: asset.id,
            label: asset.shortLabel,
            value: asset.value,
            change: asset.dayLabel,
            tone: asset.tone,
            asOf: asset.asOf.match(/^\d{4}-\d{2}-\d{2}/)?.[0],
            isAsset: true,
          },
        ]
      : [];
  });
  const readings = assets.length
    ? assets
    : data.metrics.slice(0, 4).map((metric) => ({
        id: metric.id,
        label: metric.label,
        value: metric.value,
        change: metric.day,
        tone: metric.tone,
        asOf: metric.asOf,
        isAsset: false,
      }));

  return (
    <section
      aria-labelledby="today-market-heading"
      className="min-w-0 rounded-2xl border border-border bg-card"
    >
      <div className="flex items-center justify-between gap-1 border-b border-border px-4 py-2 sm:px-5">
        <h2 id="today-market-heading" className="text-sm font-semibold">
          시장 스냅샷
        </h2>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onNavigate('market')}
          className="min-h-9 text-primary"
        >
          경제 흐름 <ArrowRight />
        </Button>
      </div>
      {readings.length ? (
        <ul className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,9rem),1fr))] gap-px overflow-hidden rounded-b-2xl bg-border">
          {readings.map((reading) => (
            <li key={reading.id} className="min-w-0 bg-card">
              <button
                type="button"
                onClick={() =>
                  onNavigate('market', reading.isAsset ? reading.id : undefined)
                }
                className="grid h-full w-full content-start gap-1.5 px-4 py-3 text-left hover:bg-muted/60 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:px-5"
              >
                <span className="text-xs font-medium text-muted-foreground">
                  {reading.label}
                </span>
                <span className="font-mono text-lg font-semibold leading-tight tracking-tight wrap-anywhere">
                  {reading.value}
                </span>
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] leading-4 text-muted-foreground">
                  {reading.change !== '—' && reading.change ? (
                    <span
                      className={cn(
                        'font-mono font-medium',
                        reading.tone === 'up' && 'text-destructive',
                        reading.tone === 'down' && 'text-info',
                      )}
                    >
                      {reading.change}
                    </span>
                  ) : null}
                  <span>
                    {reading.asOf ? reading.asOf + ' 기준' : '기준일 확인'}
                  </span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="px-4 py-4 text-sm text-muted-foreground sm:px-5">
          수집된 시장 관측값이 없습니다.
        </p>
      )}
    </section>
  );
}

function TodayReview({
  props,
  lead,
}: {
  props: TodayViewProps;
  lead?: Signal;
}) {
  const total = props.signals.length;
  const remaining = total - props.reviewedCount;
  const followUps = props.data.signals.filter(
    (signal) => props.workspace.signalMarks[signal.id] === 'verify',
  );
  const questionNote = lead ? [lead.title, lead.question].join('\n') : '';
  const questionSaved = props.workspace.quickNotes.some(
    (note) => note.kind === '질문' && note.text === questionNote,
  );

  return (
    <section
      aria-labelledby="today-review-heading"
      className="min-w-0 rounded-2xl border border-border bg-card px-4 sm:px-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 py-3.5">
        <h2 id="today-review-heading" className="text-sm font-semibold">
          관측 기록
        </h2>
        {props.completed ? (
          <span className="inline-flex items-center gap-1 text-xs font-medium text-success">
            <Check className="size-4" /> 오늘 관측 완료
          </span>
        ) : total ? (
          <span
            className="text-xs tabular-nums text-muted-foreground"
            aria-live="polite"
          >
            {props.reviewedCount}/{total}건 판별
          </span>
        ) : null}
      </div>
      {lead ? (
        <div className="rounded-xl bg-muted/70 p-3.5">
          <h3 className="text-xs font-semibold text-primary">이어 볼 질문</h3>
          <p className="mt-1.5 text-sm leading-6">{lead.question}</p>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="mt-1.5 min-h-9 px-0 text-primary hover:bg-transparent hover:text-primary hover:underline"
            onClick={() =>
              questionSaved
                ? props.onNavigate('journal')
                : props.onAddQuickNote('질문', questionNote)
            }
          >
            {questionSaved ? <Check /> : <NotebookPen />}
            {questionSaved ? '저장한 질문 보기' : '질문 기록에 저장'}
          </Button>
        </div>
      ) : null}
      {followUps.length ? (
        <div className="py-3.5">
          <h3 className="text-xs font-semibold text-info">
            더 확인할 신호 {followUps.length}건
          </h3>
          <ul className="mt-2 divide-y divide-border">
            {followUps.map((signal) => (
              <li key={signal.id}>
                <button
                  type="button"
                  onClick={() => props.onOpenSignal(signal.id)}
                  className="flex min-h-10 w-full items-center gap-2 rounded-sm py-2 text-left text-xs leading-5 hover:text-primary focus-visible:outline-2 focus-visible:outline-ring"
                >
                  <span className="flex-1 wrap-anywhere">{signal.title}</span>
                  <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div
        className={cn(
          'space-y-3 py-3.5',
          (lead || followUps.length > 0) && 'mt-3 border-t border-border',
        )}
      >
        {props.completed ? (
          <Button
            type="button"
            variant="outline"
            onClick={() => props.onNavigate('journal')}
            className="min-h-10 w-full"
          >
            판단 기록 보기 <ArrowRight />
          </Button>
        ) : total ? (
          <>
            <progress
              aria-label="신호 판별 진행률"
              max={total}
              value={props.reviewedCount}
              className="block h-1.5 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-moz-progress-bar]:bg-primary [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:bg-primary"
            />
            <p className="text-xs leading-5 text-muted-foreground">
              {remaining
                ? '판별할 신호 ' + remaining + '건이 남았습니다.'
                : '모든 핵심 신호에 판단을 남겼습니다.'}
            </p>
            <Button
              type="button"
              disabled={remaining > 0}
              onClick={props.onCompleteMorning}
              className="min-h-10 w-full"
            >
              <Check /> 오늘 관측 종료
            </Button>
          </>
        ) : (
          <p className="text-xs leading-5 text-muted-foreground">
            판별할 신호가 아직 없습니다.
          </p>
        )}
      </div>
    </section>
  );
}

export function TodayView(props: TodayViewProps) {
  const { data, workspace, signals } = props;
  const [lead, ...otherSignals] = signals;
  const day = new Date(
    data.observationDate.replaceAll('.', '-') + 'T00:00:00+09:00',
  );
  const sourceProblem = data.sources.some(
    (source) => source.state === '오류' || source.state === '지연',
  );
  const sourceLabel =
    data.mode === 'offline'
      ? '수집 서버 연결 끊김'
      : sourceProblem
        ? '일부 출처 지연·오류'
        : data.mode === 'partial' && !lead
          ? '신호 수집 대기'
          : '수집 ' + formatKstTime(data.generatedAt) + ' KST';

  return (
    <div className="space-y-4 sm:space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-x-4 gap-y-2">
        <div>
          <p className="text-xs font-medium text-muted-foreground">
            {Number.isNaN(day.valueOf())
              ? data.observationDate
              : observationDateLabel.format(day)}
          </p>
          <h1 className="mt-1 text-3xl font-semibold tracking-[-0.045em] sm:text-4xl">
            오늘의 관측
          </h1>
        </div>
        {props.onOpenSource ? (
          <Button
            type="button"
            variant="outline"
            size="sm"
            aria-label={sourceLabel + ' · 수집 상태 보기'}
            onClick={() => props.onOpenSource?.()}
            className={cn(
              'min-h-9 bg-card text-muted-foreground',
              (data.mode === 'offline' || sourceProblem) &&
                'border-warning/25 text-warning',
            )}
          >
            {data.mode === 'offline' || sourceProblem ? (
              <CircleAlert />
            ) : (
              <span className="size-1.5 rounded-full bg-success" />
            )}
            {sourceLabel}
            <ChevronRight />
          </Button>
        ) : null}
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1.9fr)_minmax(16rem,1fr)] xl:gap-5">
        {lead ? (
          <TodayLead signal={lead} props={props} />
        ) : (
          <EmptyPanel
            icon={<Radar className="size-5" />}
            title={
              data.mode === 'offline'
                ? '수집 서버에 연결할 수 없습니다'
                : '아직 도착한 신호가 없습니다'
            }
            description={
              data.mode === 'offline'
                ? '연결 상태를 확인한 뒤 새로고침하면 브리핑을 다시 불러옵니다.'
                : '수집기가 항목을 가져오면 게시 시각과 함께 표시됩니다.'
            }
          />
        )}
        <TodayAgenda {...props} />
      </div>

      <TodayMarket {...props} />

      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.9fr)_minmax(16rem,1fr)] xl:gap-5">
        {otherSignals.length ? (
          <section
            aria-labelledby="today-signals-heading"
            className="min-w-0 rounded-2xl border border-border bg-card px-4 sm:px-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-x-3 border-b border-border py-2">
              <h2 id="today-signals-heading" className="text-sm font-semibold">
                함께 볼 신호
              </h2>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => props.onNavigate('world')}
                className="min-h-9 text-primary"
              >
                세계 구조 <ArrowRight />
              </Button>
            </div>
            {otherSignals.map((signal) => (
              <SignalRow
                key={signal.id}
                signal={signal}
                mark={workspace.signalMarks[signal.id]}
                saved={workspace.savedIds.includes(signal.id)}
                onOpen={() => props.onOpenSignal(signal.id)}
                onMark={(mark) => props.onMarkSignal(signal.id, mark)}
                onSave={() => props.onToggleSave(signal)}
                showPublishedAt
              />
            ))}
          </section>
        ) : null}
        <TodayReview props={props} lead={lead} />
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
      className="scroll-mt-24 gap-0 border-0 bg-card py-0 ring-border"
    >
      <CardHeader className="border-b border-border py-4">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className={cn('font-mono text-[10px]', stateTone(theme.state))}
            >
              {theme.state}
            </Badge>
            <span className="font-mono text-[10px] text-muted-foreground">
              {signals.length} signals · {sourceCount} sources
            </span>
          </div>
          <CardTitle className="text-lg tracking-[-0.025em] text-foreground">
            {theme.name}
          </CardTitle>
          <CardDescription className="mt-2 max-w-3xl text-xs leading-5 text-muted-foreground">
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
              'border-border bg-muted/60 text-muted-foreground',
              tracked &&
                'border-primary/25 bg-primary/[0.08] text-primary',
            )}
          >
            {tracked ? <BookmarkCheck /> : <Bookmark />}
            {tracked ? '추적 중' : '추적'}
          </Button>
        </CardAction>
      </CardHeader>
      <div className="px-4 pt-5 sm:px-5">
        <p className="text-xs text-primary">최근 관측 · {theme.changed}</p>
        <p className="mt-3 text-xs leading-5 text-muted-foreground">
          아래는 확인할 연결 경로입니다. 각 단계의 영향이 입증됐다는 뜻은
          아닙니다.
        </p>
        <ol className="mt-3 grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
          {theme.structure.map((step, index) => (
            <li
              key={`${step.label}-${index}`}
              className="rounded-lg border border-border bg-muted/60 p-3"
            >
              <p className="text-xs font-medium text-info">
                {index + 1}. {step.label}
              </p>
              <p className="mt-2 text-sm leading-6 text-foreground">
                {step.value}
              </p>
            </li>
          ))}
        </ol>
        {theme.timeline.length > 0 && (
          <details className="mt-4 rounded-lg border border-border p-3">
            <summary className="cursor-pointer text-xs text-muted-foreground">
              근거가 들어온 순서 보기
            </summary>
            <ol className="mt-3 space-y-3">
              {[...theme.timeline]
                .sort((a, b) => a.date.localeCompare(b.date))
                .map((item, index) => (
                  <li
                    key={`${item.date}-${index}`}
                    className="text-xs leading-5 text-foreground"
                  >
                    <span className="mr-3 text-muted-foreground">
                      {formatKstDateTime(item.date)}
                    </span>
                    {item.title}
                  </li>
                ))}
            </ol>
          </details>
        )}
        <ObservationLinks themeId={theme.id} props={props} />
      </div>
      <CardContent className="grid gap-5 py-5 lg:grid-cols-[minmax(0,1fr)_17rem]">
        <div>
          <div className="flex items-center justify-between gap-3">
            <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">
              OBSERVED SIGNALS
            </p>
            <span className="font-mono text-[10px] text-muted-foreground">
              최근 {signals.length}건
            </span>
          </div>
          <div className="mt-2 border-t border-border">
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
              <p className="py-6 text-xs leading-5 text-muted-foreground">
                아직 이 관측 프레임에 연결된 실제 신호가 없습니다.
              </p>
            )}
          </div>
        </div>

        <div className="space-y-4 border-t border-border pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
          <div>
            <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">
              QUESTIONS TO VERIFY
            </p>
            <ol className="mt-3 space-y-2.5">
              {(theme.unknowns.length
                ? theme.unknowns
                : ['독립된 출처에서 같은 방향의 근거가 반복되는가?']
              ).map((question, index) => (
                <li
                  key={`${theme.id}-question-${index}`}
                  className="flex gap-2 text-xs leading-5 text-muted-foreground"
                >
                  <span className="mt-0.5 font-mono text-[10px] text-primary">
                    Q{index + 1}
                  </span>
                  <span>{question}</span>
                </li>
              ))}
            </ol>
          </div>
          <div className="border-t border-border pt-4">
            <div className="flex items-center justify-between gap-2">
              <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">
                FIELD LINKS
              </p>
              <span className="font-mono text-[10px] text-muted-foreground">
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
                    className="flex min-h-10 w-full items-center justify-between gap-2 rounded-lg px-2 text-left text-xs text-muted-foreground hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                  >
                    <span className="truncate">{event.name}</span>
                    <span className="shrink-0 font-mono text-[10px] text-muted-foreground">
                      {relativeDay(event.dateLabel) ?? event.region}
                    </span>
                  </button>
                ))}
              </div>
            ) : (
              <p className="mt-2 text-xs leading-5 text-muted-foreground">
                연결된 현장 일정이 아직 없습니다.
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-1.5 border-t border-border pt-4">
            {theme.tags.slice(0, 5).map((tag) => (
              <span
                key={tag}
                className="rounded border border-border bg-muted/60 px-1.5 py-1 font-mono text-[9px] text-muted-foreground"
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
          <div className="flex items-center gap-2 font-mono text-[11px] text-muted-foreground">
            <Radar className="size-3.5 text-info" />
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
            'size-2 shrink-0 rounded-full bg-muted-foreground',
            source.state === '정상' && 'bg-success',
            source.state === '지연' && 'bg-warning',
            source.state === '오류' && 'bg-destructive',
            source.state === '설정 필요' && 'bg-info',
          )}
        />
        <div className="min-w-0">
          <p className="truncate text-xs font-medium text-foreground">
            {source.name}
          </p>
          <p className="mt-1 truncate font-mono text-[10px] text-muted-foreground">
            {source.method} · {source.lastChecked}
          </p>
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-2 whitespace-nowrap">
        {typeof source.itemCount === 'number' ? (
          <span className="font-mono text-[10px] text-muted-foreground">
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
      className="flex min-h-14 w-full items-center justify-between gap-3 border-b border-border py-3 text-left last:border-b-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
    >
      {body}
    </button>
  ) : (
    <div className="flex min-h-14 items-center justify-between gap-3 border-b border-border py-3 last:border-b-0">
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

function economicCountdown(
  event: EconomicEvent,
  now: string | number = Date.now(),
) {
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
      className="scroll-mt-24 border-b border-border px-4 py-4 last:border-b-0 sm:px-5"
    >
      <div className="grid min-w-0 gap-3 lg:grid-cols-[8.5rem_minmax(15rem,1fr)_6.5rem_6.5rem_6.5rem] lg:items-center">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <Badge
              variant="outline"
              className="border-border bg-muted/60 text-xs text-foreground"
            >
              {event.countryLabel}
            </Badge>
            <span className="text-xs font-medium text-primary">
              {economicCountdown(event, generatedAt)}
            </span>
          </div>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">
            {economicDate(event)}
          </p>
        </div>

        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <span>{event.category}</span>
            <span aria-hidden>·</span>
            <span>중요도 {importanceLabel(event.importance)}</span>
          </div>
          <p className="mt-1 break-words text-sm font-medium leading-6 text-foreground">
            {event.title}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs leading-5 text-muted-foreground">
            {event.referencePeriod ? (
              <span>{event.referencePeriod}</span>
            ) : null}
            <span>{event.timeLabel}</span>
            {sourceHref ? (
              <a
                href={sourceHref}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-muted-foreground hover:text-primary"
              >
                {event.source} <ArrowUpRight className="size-3" />
              </a>
            ) : (
              <span>{event.source}</span>
            )}
            {event.timeCertainty !== 'official' ? (
              <span className="text-primary">
                시각은{' '}
                {event.timeCertainty === 'typical' ? '통상 시각' : '당일 확인'}
              </span>
            ) : null}
          </div>
          {event.sourceNote ? (
            <p className="mt-1 line-clamp-2 text-xs leading-5 text-muted-foreground">
              {event.sourceNote}
            </p>
          ) : null}
        </div>

        <div className="rounded-lg border border-border bg-muted/60 p-3 lg:bg-transparent lg:p-0">
          <p className="text-xs text-muted-foreground">이전</p>
          <p className="mt-1 text-sm font-semibold text-foreground">
            {event.previous ?? '—'}
          </p>
        </div>

        <div className="rounded-lg border border-border bg-muted/60 p-3 lg:bg-transparent lg:p-0">
          <p className="text-xs text-muted-foreground">시장 예상</p>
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
              className="mt-1 text-left text-sm font-semibold text-foreground underline-offset-4 hover:text-primary hover:underline"
            >
              {consensus || '직접 입력'}
            </button>
          )}
        </div>

        <div className="rounded-lg border border-border bg-muted/60 p-3 lg:bg-transparent lg:p-0">
          <p className="text-xs text-muted-foreground">실제</p>
          <p
            className={cn(
              'mt-1 text-sm font-semibold',
              event.actual ? 'text-primary' : 'text-muted-foreground',
            )}
          >
            {event.actual ??
              (event.status === 'upcoming' ? '발표 전' : '수집 대기')}
          </p>
          {event.actual && surpriseLabel ? (
            <p className="mt-1 text-xs text-info">{surpriseLabel}</p>
          ) : null}
          {event.actual && event.valueSource ? (
            valueHref ? (
              <a
                href={valueHref}
                target="_blank"
                rel="noreferrer"
                className="mt-1 inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              >
                {event.valueSource} <ArrowUpRight className="size-3" />
              </a>
            ) : (
              <p className="mt-1 text-xs text-muted-foreground">{event.valueSource}</p>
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
      <div className="grid h-14 place-items-center rounded-lg bg-muted/60 text-xs text-muted-foreground">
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
        stroke={
          asset.tone === 'up'
            ? 'var(--primary)'
            : asset.tone === 'down'
              ? 'var(--info)'
              : 'var(--muted-foreground)'
        }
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
      className="min-w-0 scroll-mt-24 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium text-foreground">
            {asset.shortLabel}
          </p>
          <p className="mt-1 truncate text-xs text-muted-foreground">{asset.source}</p>
        </div>
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            aria-label={`${asset.label} 원문 열기`}
            className="rounded-md p-1 text-muted-foreground hover:bg-muted/60 hover:text-foreground"
          >
            <ArrowUpRight className="size-4" />
          </a>
        ) : null}
      </div>
      <div className="mt-4 flex items-end justify-between gap-3">
        <p className="font-mono text-xl font-semibold tracking-tight text-foreground">
          {asset.value}
        </p>
        <p
          className={cn(
            'font-mono text-sm font-medium',
            asset.tone === 'up' && 'text-destructive',
            asset.tone === 'down' && 'text-info',
            (asset.tone === 'neutral' || asset.tone === 'unavailable') &&
              'text-muted-foreground',
          )}
        >
          {asset.dayLabel}
        </p>
      </div>
      <div className="mt-3">
        <Sparkline asset={asset} />
      </div>
      <div className="mt-2 flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span>전일 {asset.dayLabel}</span>
        <span>30일 {asset.monthLabel}</span>
      </div>
      <p className="mt-2 text-xs text-muted-foreground">
        기준 {formatKstDateTime(asset.asOf)}
      </p>
      {asset.caveat ? (
        <p className="mt-3 min-h-10 border-t border-border pt-3 text-xs leading-5 text-muted-foreground">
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
    <div className="rounded-xl border border-border bg-muted/60 p-4">
      <div className="flex items-center justify-between gap-3">
        <p className="text-sm font-medium text-foreground">{indicator.label}</p>
        <Icon className="size-4 text-muted-foreground" />
      </div>
      <p className="mt-3 text-xl font-semibold text-foreground">
        {indicator.value}
      </p>
      <p className="mt-1 text-xs text-muted-foreground">이전 {indicator.previous}</p>
      <p className="mt-3 text-xs leading-5 text-muted-foreground">
        {indicator.reading}
      </p>
      <div className="mt-3 flex items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
        <span>{formatKstDateTime(indicator.asOf)}</span>
        {href ? (
          <a
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 hover:text-foreground"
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

type MacroAxisKey = 'growth' | 'inflation' | 'rateOutlook' | 'dollar' | 'oil';

function currentWeekKey(observationDate: string) {
  const matched = observationDate.match(/^(20\d{2})\.(\d{2})\.(\d{2})$/);
  const utc = matched
    ? new Date(
        Date.UTC(
          Number(matched[1]),
          Number(matched[2]) - 1,
          Number(matched[3]),
        ),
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
    <Card className="gap-0 border-0 bg-card py-0 ring-border">
      <CardHeader className="border-b border-border py-4">
        <div>
          <CardTitle className="text-base text-foreground">
            이번 주 경제 판단
          </CardTitle>
          <CardDescription className="mt-1 text-sm leading-6 text-muted-foreground">
            예측이 아니라, 이번 주 확인한 근거로 방향과 이유를 기록합니다.
          </CardDescription>
        </div>
        <CardAction>
          <span className="text-xs text-muted-foreground">{week}</span>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4 py-5">
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
          {fields.map(([key, label]) => (
            <label key={key} className="space-y-2">
              <span className="text-sm font-medium text-foreground">
                {label}
              </span>
              <Select
                value={effective[key]}
                onValueChange={(next) => {
                  if (
                    !next ||
                    !macroDirections.includes(next as MacroDirection)
                  )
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
          <label
            htmlFor="macro-review-reason"
            className="text-sm font-medium text-foreground"
          >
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
        <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
          <p className="text-xs leading-5 text-muted-foreground">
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
            className="border-border bg-muted/60 text-xs text-muted-foreground"
          >
            {props.data.economicEvents.length}개 일정 ·{' '}
            {
              props.data.marketAssets.filter((asset) => asset.series.length)
                .length
            }
            개 시장값
          </Badge>
        }
      />

      {nextEvent ? (
        <section className="grid gap-4 rounded-xl border border-primary/18 bg-primary/[0.045] p-4 lg:grid-cols-[minmax(16rem,0.8fr)_minmax(0,1.2fr)] lg:p-5">
          <div>
            <p className="text-xs font-semibold tracking-[0.12em] text-primary">
              NEXT HIGH-IMPACT RELEASE
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Badge className="bg-primary text-primary-foreground">
                {economicCountdown(nextEvent, props.data.generatedAt)}
              </Badge>
              <span className="text-sm text-muted-foreground">
                {nextEvent.countryLabel}
              </span>
            </div>
            <h3 className="mt-3 text-xl font-semibold leading-8 tracking-[-0.025em] text-foreground">
              {nextEvent.title}
            </h3>
            <p className="mt-2 text-sm leading-6 text-muted-foreground">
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
                className="relative rounded-lg border border-border bg-background p-3"
              >
                <span className="text-xs font-medium text-primary">
                  {String(index + 1).padStart(2, '0')} {label}
                </span>
                <p className="mt-2 text-sm leading-5 text-foreground">{value}</p>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <Card className="gap-0 border-0 bg-card py-0 ring-border">
        <CardHeader className="border-b border-border py-4">
          <div>
            <CardTitle className="text-base text-foreground">
              경제 캘린더
            </CardTitle>
            <CardDescription className="mt-1 text-sm leading-6 text-muted-foreground">
              공식 발표 일정입니다. 정부기관은 시장 컨센서스를 제공하지 않아 그
              칸은 직접 기록합니다.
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
          <div className="flex gap-2 overflow-x-auto border-b border-border px-4 py-3 sm:px-5">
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
                onSave={(value) =>
                  props.onSaveEconomicConsensus(event.id, value)
                }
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
            <h3 className="text-base font-medium text-foreground">
              시장 반응 계기판
            </h3>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
              전일과 약 30일 전을 비교합니다. 상승·하락은 방향이지 호재·악재
              판정이 아닙니다.
            </p>
          </div>
          <p className="text-xs text-muted-foreground">장 마감·공식 고시 후 갱신</p>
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
            <h3 className="text-base font-medium text-foreground">경제 체온</h3>
            <p className="mt-1 text-sm leading-6 text-muted-foreground">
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
        <Card className="gap-0 border-0 bg-card py-0 ring-border">
          <CardHeader className="border-b border-border py-4">
            <CardTitle className="text-sm text-foreground">
              숫자와 연결해 볼 뉴스·공시
            </CardTitle>
            <CardDescription className="font-mono text-[10px] text-muted-foreground">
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

        <Card className="h-fit gap-0 border-0 bg-card py-0 ring-border">
          <CardHeader className="border-b border-border py-4">
            <CardTitle className="text-sm text-foreground">
              데이터 연결 상태
            </CardTitle>
            <CardDescription className="text-xs text-muted-foreground">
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
              <p className="py-5 text-xs leading-5 text-muted-foreground">
                등록된 데이터 출처가 없습니다.
              </p>
            )}
          </CardContent>
        </Card>
      </div>

      <section className="rounded-xl border border-border bg-card p-4 sm:p-5">
        <h3 className="text-sm font-medium text-foreground">
          발표 후 이어서 확인하기
        </h3>
        <p className="mt-1 text-xs leading-5 text-muted-foreground">
          발표값과 시장 예상의 차이를 기록하고, 시장 계기판에서 방향을
          비교하세요. 계기판은 일별 관측값이며 발표 직후 반응을 측정한 값은
          아닙니다.
        </p>
        <div className="mt-3 space-y-3">
          {economicEvents
            .filter((event) => event.status === 'released')
            .slice(0, 3)
            .map((event) => {
              const expected =
                props.workspace.economicConsensus[event.id] ||
                event.consensus ||
                '미입력';
              const question = `${event.title}: 예상 ${expected}, 실제 ${event.actual ?? '확인 중'}. 금리·달러·주가의 방향은 어떻게 달라졌고, 다른 설명은 무엇인가?`;
              return (
                <div
                  key={event.id}
                  className="flex flex-col gap-3 rounded-lg border border-border p-3 sm:flex-row sm:items-center sm:justify-between"
                >
                  <p className="text-sm leading-6 text-foreground">{question}</p>
                  <Button
                    className="shrink-0"
                    variant="outline"
                    onClick={() => props.onAddQuickNote('질문', question)}
                  >
                    판단 기록에 질문 저장
                  </Button>
                </div>
              );
            })}
        </div>
        {!economicEvents.some((event) => event.status === 'released') && (
          <p className="mt-3 text-sm text-muted-foreground">
            선택한 조건에서 발표가 완료된 일정이 없습니다.
          </p>
        )}
      </section>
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
      className="scroll-mt-24 gap-0 border-0 bg-card py-0 ring-border"
    >
      <CardHeader className="border-b border-border py-4">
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
              className="border-border bg-muted/60 font-mono text-[10px] text-muted-foreground"
            >
              {event.verification}
            </Badge>
            <span className="font-mono text-[10px] text-muted-foreground">
              {event.category}
            </span>
            <span className="font-mono text-[10px] text-muted-foreground">
              {event.source}
            </span>
          </div>
          <CardTitle className="text-lg tracking-[-0.025em] text-foreground">
            {event.name}
          </CardTitle>
          <CardDescription className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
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
                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-border bg-muted/60 px-2.5 text-xs font-medium text-foreground transition-colors hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
              >
                공식 <ExternalLink className="size-3" />
              </a>
            ) : null}
            {registrationUrl ? (
              <a
                href={registrationUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex h-8 items-center gap-1.5 rounded-lg bg-primary px-2.5 text-xs font-medium text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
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
              <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">
                FIELD MISSION
              </p>
              <p className="mt-2 text-sm leading-6 text-foreground">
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
                  className="rounded-lg border border-border bg-muted/60 p-3"
                >
                  <p className="font-mono text-[9px] tracking-[0.12em] text-muted-foreground">
                    {label}
                  </p>
                  <p className="mt-1.5 text-xs leading-5 text-foreground">
                    {value}
                  </p>
                </div>
              ))}
            </div>
            <div>
              <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">
                QUESTIONS ON SITE
              </p>
              <ol className="mt-2 grid gap-2 sm:grid-cols-2">
                {event.questions.map((question, index) => (
                  <li
                    key={`${event.id}-question-${index}`}
                    className="flex gap-2 rounded-lg border border-border bg-muted/60 p-3 text-xs leading-5 text-muted-foreground"
                  >
                    <span className="font-mono text-[10px] text-info">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span>{question}</span>
                  </li>
                ))}
              </ol>
            </div>
            <div className="flex gap-2 rounded-lg border border-primary/12 bg-primary/[0.035] p-3 text-xs leading-5 text-muted-foreground">
              <CircleAlert className="mt-0.5 size-3.5 shrink-0 text-primary" />
              <span>{event.uncertainty}</span>
            </div>
          </div>

          <aside className="border-t border-border pt-5 lg:border-t-0 lg:border-l lg:pt-0 lg:pl-5">
            <div className="flex items-center justify-between gap-2">
              <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">
                VISIT STAGE
              </p>
              <span className="font-mono text-[10px] text-primary">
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
                    'min-h-10 rounded-md border border-border bg-muted/60 px-1 text-[10px] text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50',
                    index < stage &&
                      'border-success/15 text-success',
                    stage === index &&
                      'border-primary/30 bg-primary/[0.09] font-medium text-primary',
                  )}
                >
                  {label}
                </button>
              ))}
            </div>

            <div className="mt-5 border-t border-border pt-4">
              <div className="flex items-center justify-between gap-2">
                <p className="font-mono text-[10px] font-semibold tracking-[0.16em] text-muted-foreground">
                  FIELD NOTES
                </p>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setNoteOpen((value) => !value)}
                  className="text-muted-foreground"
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
                    <SelectTrigger className="w-full border-border bg-muted/60 text-xs">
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
                    className="min-h-20 border-border bg-muted/60 text-xs"
                  />
                  <Button
                    type="button"
                    onClick={submitNote}
                    disabled={!note.trim()}
                    className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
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
                    className="rounded-lg border border-border bg-muted/60 p-2.5"
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[9px] text-muted-foreground">
                      <span>{item.kind}</span>
                      <span>{formatKstDateTime(item.createdAt)}</span>
                    </div>
                    <p className="mt-1.5 text-xs leading-5 text-muted-foreground">
                      {item.text}
                    </p>
                  </div>
                ))}
                {!notes.length && !noteOpen ? (
                  <p className="py-3 text-xs text-muted-foreground">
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
  const [trackedOnly, setTrackedOnly] = useState(false);
  const regions = useMemo(
    () => ['전체', ...new Set(props.data.events.map((event) => event.region))],
    [props.data.events],
  );
  const events = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase('ko-KR');
    return props.data.events.filter((event) => {
      if (
        trackedOnly &&
        !props.workspace.trackedThemeIds.includes(event.themeId)
      )
        return false;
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
  }, [
    props.data.events,
    focus,
    query,
    region,
    trackedOnly,
    props.workspace.trackedThemeIds,
  ]);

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
            className="border-border bg-muted/60 font-mono text-[10px] text-muted-foreground"
          >
            {props.data.events.length} official listings
          </Badge>
        }
      />

      <div className="space-y-3 rounded-xl border border-border bg-card p-3">
        <div className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_11rem]">
          <label htmlFor="field-event-search" className="relative block">
            <span className="sr-only">행사 검색</span>
            <Search className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              id="field-event-search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="세미나, 행사명, 분야, 장소 검색"
              className="h-11 border-border bg-muted/60 pl-9 text-sm sm:h-9"
            />
          </label>
          <Select
            value={region}
            onValueChange={(value) => setRegion(value ?? '전체')}
          >
            <SelectTrigger className="h-11 w-full border-border bg-muted/60 text-sm sm:h-9">
              <Filter className="size-3.5 text-muted-foreground" />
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
        <label className="flex items-center gap-2 py-2 text-sm text-foreground">
          <input
            type="checkbox"
            checked={trackedOnly}
            onChange={(event) => setTrackedOnly(event.target.checked)}
          />{' '}
          추적 중인 테마의 행사만 보기
        </label>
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
                'rounded-full border border-border px-3 py-1.5 text-xs text-muted-foreground transition-colors hover:border-border hover:text-foreground',
                focus === value &&
                  'border-primary/25 bg-primary/[0.08] text-primary',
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
            <div key={event.id}>
              <EventCard event={event} props={props} />
              <ObservationLinks themeId={event.themeId} props={props} />
            </div>
          ))}
        </div>
      ) : (
        <EmptyPanel
          icon={<CalendarDays className="size-5" />}
          title="조건에 맞는 행사가 없습니다"
          description={
            trackedOnly && !props.workspace.trackedThemeIds.length
              ? '세계 구조에서 관심 테마를 먼저 추적하거나, 추적 테마 필터를 해제하세요.'
              : '검색어나 지역·분야 필터를 바꾸거나, 다음 공식 수집을 기다려 주세요.'
          }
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
      className="scroll-mt-24 rounded-xl border border-border bg-card p-4"
    >
      <div className="flex flex-col items-start gap-3 sm:flex-row sm:justify-between">
        <div className="min-w-0">
          <div className="mb-2 flex flex-wrap items-center gap-2 font-mono text-[10px] text-muted-foreground">
            <span>CONFIDENCE {thesis.confidence}</span>
            <span>·</span>
            <span>{formatKstDateTime(thesis.updatedAt)}</span>
          </div>
          <h3 className="text-sm font-medium leading-6 text-foreground">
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
            className="size-10 text-muted-foreground sm:size-7"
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
            className="min-h-10 text-muted-foreground sm:min-h-7"
          >
            <Trash2 />
            {deleteArmed ? '삭제 확인' : null}
          </Button>
        </div>
      </div>
      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-success/12 bg-success/[0.035] p-3">
          <p className="font-mono text-[9px] tracking-[0.14em] text-success">
            CURRENT STATEMENT
          </p>
          <p className="mt-2 text-xs leading-5 text-foreground">
            {thesis.statement}
          </p>
        </div>
        <div className="rounded-lg border border-destructive/12 bg-destructive/[0.03] p-3">
          <p className="font-mono text-[9px] tracking-[0.14em] text-destructive">
            FALSIFIER
          </p>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">
            {thesis.falsifier}
          </p>
        </div>
      </div>
    </article>
  );
}

export function JournalView(props: JournalViewProps) {
  const [search, setSearch] = useState('');
  const matches = (...values: string[]) =>
    values
      .join(' ')
      .toLocaleLowerCase('ko-KR')
      .includes(search.trim().toLocaleLowerCase('ko-KR'));

  const [noteKind, setNoteKind] = useState<QuickNote['kind']>('메모');
  const [note, setNote] = useState('');
  const savedSignals = Object.values(props.workspace.savedSignals).sort(
    (a, b) => b.savedAt.localeCompare(a.savedAt),
  );
  const fieldNotes = Object.entries(props.workspace.fieldNotes).flatMap(
    ([eventId, notes]) =>
      notes.map((note) => ({
        ...note,
        eventId,
        eventName:
          props.data.events.find((event) => event.id === eventId)?.name ??
          '보관된 행사',
      })),
  );
  const resultCount =
    fieldNotes.filter((item) => matches(item.text, item.kind, item.eventName))
      .length +
    props.workspace.quickNotes.filter((item) => matches(item.text, item.kind))
      .length +
    props.workspace.userTheses.filter((item) =>
      matches(item.title, item.statement, item.falsifier),
    ).length +
    savedSignals.filter((item) =>
      matches(item.title, item.source, item.question, item.themeName),
    ).length +
    Object.values(props.workspace.macroReviews).filter((review) =>
      matches(
        review.week,
        review.reason,
        review.growth,
        review.inflation,
        review.rateOutlook,
        review.dollar,
        review.oil,
      ),
    ).length;
  const macroReviews = Object.values(props.workspace.macroReviews).sort(
    (a, b) => b.week.localeCompare(a.week),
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
            className="min-h-11 bg-primary text-primary-foreground hover:bg-primary/90 sm:min-h-8"
          >
            <Plus /> 새 가설
          </Button>
        }
      />

      <div className="rounded-xl border border-border p-4">
        <label
          htmlFor="journal-search"
          className="mb-2 block text-sm text-foreground"
        >
          기록 전체 검색
        </label>
        <Input
          id="journal-search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="질문, 가설, 반증 조건, 근거, 주간 판단 검색"
        />
        <p className="mt-2 text-xs text-muted-foreground">
          가설을 열어 반증 조건과 새 근거를 비교한 뒤 판단을 갱신하세요.
        </p>
      </div>
      {search.trim() && (
        <output className="block text-sm text-muted-foreground">
          {resultCount
            ? `검색 결과 ${resultCount}건`
            : '검색 결과가 없습니다. 다른 단어로 검색해 보세요.'}
        </output>
      )}
      <div className="grid gap-5 xl:grid-cols-[minmax(18rem,0.62fr)_minmax(0,1.38fr)]">
        <div className="space-y-5">
          <Card className="gap-0 border-0 bg-card py-0 ring-border">
            <CardHeader className="border-b border-border py-4">
              <CardTitle className="flex items-center gap-2 text-sm text-foreground">
                <Inbox className="size-4 text-info" /> 빠른 기록함
              </CardTitle>
              <CardDescription className="text-xs text-muted-foreground">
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
                <SelectTrigger className="w-full border-border bg-muted/60">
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
                className="min-h-24 border-border bg-muted/60 text-sm"
              />
              <Button
                type="button"
                onClick={submitQuickNote}
                disabled={!note.trim()}
                className="w-full bg-primary text-primary-foreground hover:bg-primary/90"
              >
                기록 추가
              </Button>

              <div className="space-y-2 border-t border-border pt-3">
                {props.workspace.quickNotes
                  .filter((item) => matches(item.text, item.kind))
                  .map((item) => (
                    <div
                      key={item.id}
                      id={`note-${item.id}`}
                      className="group flex items-start gap-2 rounded-lg border border-border bg-muted/60 p-3"
                    >
                      <MessageSquareText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 font-mono text-[9px] text-muted-foreground">
                          <span>{item.kind}</span>
                          <span>{formatKstDateTime(item.createdAt)}</span>
                        </div>
                        <p className="mt-1.5 text-xs leading-5 text-foreground">
                          {item.text}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        onClick={() => props.onDeleteQuickNote(item.id)}
                        aria-label="빠른 기록 삭제"
                        className="text-muted-foreground opacity-100 hover:text-destructive sm:opacity-0 sm:group-hover:opacity-100"
                      >
                        <Trash2 />
                      </Button>
                    </div>
                  ))}
                {!props.workspace.quickNotes.length ? (
                  <p className="py-5 text-center text-xs text-muted-foreground">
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
              <h3 className="text-sm font-medium text-foreground">나의 가설</h3>
              <p className="mt-1 text-xs text-muted-foreground">
                주장과 반증 조건을 한 쌍으로 관리합니다.
              </p>
            </div>
            <span className="font-mono text-[10px] text-muted-foreground">
              {props.workspace.userTheses.length} theses
            </span>
          </div>
          {props.workspace.userTheses.length ? (
            <div className="space-y-3">
              {props.workspace.userTheses
                .filter((thesis) =>
                  matches(thesis.title, thesis.statement, thesis.falsifier),
                )
                .map((thesis) => (
                  <div key={thesis.id}>
                    <UserThesisCard
                      thesis={thesis}
                      onEdit={() => props.onOpenThesis(thesis)}
                      onDelete={() => props.onDeleteUserThesis(thesis.id)}
                    />
                    <ObservationLinks themeId={thesis.themeId} props={props} />
                  </div>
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

      {fieldNotes.length > 0 && (
        <section>
          <h3 className="mb-3 text-sm font-medium text-foreground">
            현장에서 남긴 관찰
          </h3>
          <div className="grid gap-3 md:grid-cols-2">
            {fieldNotes
              .filter((item) => matches(item.text, item.kind, item.eventName))
              .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
              .map((item) => (
                <article
                  key={item.id}
                  className="rounded-xl border border-border p-4"
                >
                  <p className="text-xs text-info">
                    {item.kind} · {formatKstDateTime(item.createdAt)}
                  </p>
                  <p className="mt-2 whitespace-pre-wrap text-sm leading-6 text-foreground">
                    {item.text}
                  </p>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="mt-3 max-w-full"
                    onClick={() => props.onNavigate('field', item.eventId)}
                  >
                    <span className="truncate">{item.eventName}</span>
                    <ChevronRight />
                  </Button>
                </article>
              ))}
          </div>
        </section>
      )}
      {macroReviews.length ? (
        <section>
          <div className="mb-3 flex items-end justify-between gap-3">
            <div>
              <h3 className="text-sm font-medium text-foreground">
                주간 경제 판단
              </h3>
              <p className="mt-1 text-xs text-muted-foreground">
                매주 같은 다섯 축을 기록해 생각이 어떻게 바뀌는지 비교합니다.
              </p>
            </div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => props.onNavigate('market')}
              className="text-muted-foreground"
            >
              이번 주 기록 <ChevronRight />
            </Button>
          </div>
          <div className="grid gap-3 lg:grid-cols-2">
            {macroReviews
              .filter((review) =>
                matches(
                  review.week,
                  review.reason,
                  review.growth,
                  review.inflation,
                  review.rateOutlook,
                  review.dollar,
                  review.oil,
                ),
              )
              .map((review) => (
                <article
                  key={review.week}
                  className="rounded-xl border border-border bg-card p-4"
                >
                  <div className="flex items-center justify-between gap-3">
                    <h4 className="text-sm font-medium text-foreground">
                      {review.week}
                    </h4>
                    <span className="text-xs text-muted-foreground">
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
                        className="rounded-lg border border-border bg-muted/60 p-2.5"
                      >
                        <p className="text-xs text-muted-foreground">{label}</p>
                        <p className="mt-1 text-sm font-medium text-foreground">
                          {value}
                        </p>
                      </div>
                    ))}
                  </div>
                  <p className="mt-3 text-sm leading-6 text-muted-foreground">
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
            <h3 className="text-sm font-medium text-foreground">저장한 근거</h3>
            <p className="mt-1 text-xs text-muted-foreground">
              저장 당시의 제목과 출처를 보존합니다.
            </p>
          </div>
          <span className="font-mono text-[10px] text-muted-foreground">
            {savedSignals.length} saved
          </span>
        </div>
        {savedSignals.length ? (
          <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
            {savedSignals
              .filter((item) =>
                matches(item.title, item.source, item.question, item.themeName),
              )
              .map((item) => {
                const href = safeExternalUrl(item.url);
                return (
                  <article
                    key={item.id}
                    className={cn(
                      'rounded-xl border p-4',
                      evidenceTone['출처의 주장'],
                    )}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-[9px] text-muted-foreground">
                      <span className="truncate">{item.source}</span>
                      <span className="shrink-0">
                        {formatKstDateTime(item.savedAt)}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => props.onOpenSignal(item.id)}
                      className="mt-3 line-clamp-3 text-left text-sm font-medium leading-6 text-foreground hover:text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
                    >
                      {item.title}
                    </button>
                    <p className="mt-2 line-clamp-2 text-xs leading-5 text-muted-foreground">
                      {item.question}
                    </p>
                    <div className="mt-4 flex items-center justify-between gap-2 border-t border-border pt-3">
                      <span className="font-mono text-[9px] text-muted-foreground">
                        {item.themeName}
                      </span>
                      {href ? (
                        <a
                          href={href}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex h-7 items-center gap-1 rounded-md px-2 text-[0.8rem] font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/50"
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
