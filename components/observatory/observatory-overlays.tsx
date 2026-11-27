'use client';

import { useId, useMemo, useState } from 'react';
import {
  ArrowUpRight,
  Bookmark,
  BookmarkCheck,
  CalendarDays,
  CheckCircle2,
  CircleAlert,
  CircleDot,
  Database,
  FileText,
  Gauge,
  Lightbulb,
  MessageSquareText,
  Orbit,
  Search,
  ServerCog,
  ShieldCheck,
  Tag,
  X,
} from 'lucide-react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
} from '@/components/ui/command';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { ScrollArea } from '@/components/ui/scroll-area';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import { Textarea } from '@/components/ui/textarea';
import {
  evidenceTone,
  formatKstDateTime,
  safeExternalUrl,
  stateTone,
  type QuickNote,
  type SectionKey,
  type SignalMark,
  type UserThesis,
  type WorkspaceState,
} from '@/components/observatory/observatory-model';
import type {
  DashboardSnapshot,
  EvidenceKind,
  Signal,
} from '@/lib/observatory';
import { cn } from '@/lib/utils';

type NavigateHandler = (section: SectionKey, detail?: string) => void;

const evidenceLabels: Record<EvidenceKind, string> = {
  '1차 기록·공시': '1차 자료',
  '출처의 주장': '출처 주장',
  '직접 관찰': '직접 관찰',
  'AI의 추론': 'AI 추론',
  '나의 가설': '나의 가설',
};

const markOptions: Array<{
  value: SignalMark;
  label: string;
  activeClass: string;
}> = [
  {
    value: 'important',
    label: '중요',
    activeClass: 'border-primary/45 bg-primary/12 text-primary',
  },
  {
    value: 'verify',
    label: '검증',
    activeClass: 'border-info/45 bg-info/12 text-info',
  },
  {
    value: 'irrelevant',
    label: '제외',
    activeClass: 'border-border bg-muted text-foreground',
  },
];

export type SignalDetailSheetProps = {
  open: boolean;
  signal: Signal | null;
  mark?: SignalMark;
  saved: boolean;
  onOpenChange: (open: boolean) => void;
  onMark: (mark: SignalMark) => void;
  onToggleSaved: () => void;
  onNavigate: NavigateHandler;
};

export function SignalDetailSheet({
  open,
  signal,
  mark,
  saved,
  onOpenChange,
  onMark,
  onToggleSaved,
  onNavigate,
}: SignalDetailSheetProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        showCloseButton={false}
        className="max-h-[calc(100dvh-1rem)] w-[calc(100vw-1rem)] max-w-none grid-rows-[auto_minmax(0,1fr)_auto] gap-0 overflow-hidden border border-border bg-card p-0 text-foreground shadow-2xl shadow-foreground/15 sm:max-h-[88dvh] sm:w-[min(1120px,calc(100vw-3rem))] sm:max-w-none sm:rounded-2xl"
      >
        <DialogHeader className="relative border-b border-border px-5 py-5 pr-16 text-left sm:px-7 sm:py-6 sm:pr-20">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            {signal ? (
              <>
                <Badge
                  variant="outline"
                  className="border-primary/25 bg-primary/8 text-primary"
                >
                  {signal.role}
                </Badge>
                <Badge
                  variant="outline"
                  className={cn('border', stateTone(signal.state))}
                >
                  {signal.state}
                </Badge>
                <span className="font-mono text-[11px] tracking-[0.16em] text-muted-foreground">
                  PRIORITY {signal.confidence}
                </span>
              </>
            ) : null}
          </div>
          <DialogTitle className="max-w-4xl break-words text-xl leading-snug font-semibold text-foreground sm:text-2xl">
            {signal?.title ?? '신호 상세'}
          </DialogTitle>
          <DialogDescription className="mt-2 text-sm leading-6 text-muted-foreground">
            {signal
              ? signal.themeName + ' · 갱신 ' + signal.updatedAt
              : '선택된 신호가 없습니다.'}
          </DialogDescription>
          <DialogClose
            render={
              <Button
                type="button"
                variant="ghost"
                size="icon-lg"
                className="absolute right-3 top-3 size-11 rounded-full text-muted-foreground hover:bg-muted/60 hover:text-foreground sm:right-5 sm:top-5"
              />
            }
          >
            <X className="size-5" aria-hidden="true" />
            <span className="sr-only">상세창 닫기</span>
          </DialogClose>
        </DialogHeader>

        {signal ? (
          <>
            <ScrollArea className="min-h-0 flex-1">
              <div className="grid min-w-0 gap-6 px-5 py-6 sm:px-7 lg:grid-cols-[minmax(0,1fr)_20rem] lg:gap-7">
                <div className="min-w-0 space-y-6">
                  <DetailBlock label="관측된 변화" icon={CircleDot}>
                    <p className="break-words">{signal.change}</p>
                  </DetailBlock>

                  <section aria-labelledby="signal-evidence-heading">
                    <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
                      <div>
                        <p className="font-mono text-xs tracking-[0.16em] text-muted-foreground">
                          SOURCE TRAIL
                        </p>
                        <h3
                          id="signal-evidence-heading"
                          className="mt-1 text-base font-semibold text-foreground"
                        >
                          근거 {signal.evidence.length}건
                        </h3>
                      </div>
                      <span className="text-xs text-muted-foreground">
                        주장과 사실을 구분해 표시
                      </span>
                    </div>

                    <div className="space-y-3">
                      {signal.evidence.map((item) => {
                        const externalUrl = safeExternalUrl(item.url);
                        return (
                          <article
                            key={item.id}
                            className={cn(
                              'min-w-0 rounded-xl border p-4 sm:p-5',
                              evidenceTone[item.kind],
                            )}
                          >
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-medium text-foreground">
                                {evidenceLabels[item.kind]}
                              </span>
                              <span className="text-muted-foreground">/</span>
                              <span className="text-muted-foreground">
                                확실성 {item.certainty}
                              </span>
                              <span className="w-full font-mono text-xs text-muted-foreground sm:ml-auto sm:w-auto">
                                {item.observedAt}
                              </span>
                            </div>
                            <h4 className="mt-3 break-words text-base font-semibold leading-7 text-foreground">
                              {item.title}
                            </h4>
                            <p className="mt-1 break-words text-sm text-muted-foreground">
                              {item.source}
                            </p>
                            <p className="mt-3 break-words text-sm leading-6 text-foreground">
                              {item.detail}
                            </p>
                            {externalUrl ? (
                              <a
                                href={externalUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="mt-3 inline-flex min-h-11 items-center gap-1.5 rounded-md text-sm font-medium text-info underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-info/50 sm:min-h-9"
                              >
                                원문 열기
                                <ArrowUpRight className="size-3.5" />
                              </a>
                            ) : null}
                          </article>
                        );
                      })}
                    </div>
                  </section>
                </div>

                <aside className="min-w-0 space-y-3 border-t border-border pt-6 lg:border-l lg:border-t-0 lg:pl-7 lg:pt-0">
                  <DetailBlock label="요약" icon={FileText} compact>
                    <p className="break-words">{signal.summary}</p>
                  </DetailBlock>
                  <DetailBlock label="선정 이유" icon={Gauge} compact>
                    <p className="break-words">{signal.whySelected}</p>
                  </DetailBlock>
                  <DetailBlock
                    label="반대 근거"
                    icon={CircleAlert}
                    tone="rose"
                    compact
                  >
                    <p className="break-words">{signal.counterpoint}</p>
                  </DetailBlock>
                  <DetailBlock
                    label="다음 질문"
                    icon={Lightbulb}
                    tone="amber"
                    compact
                  >
                    <p className="break-words">{signal.question}</p>
                  </DetailBlock>

                  {signal.marketLink || signal.fieldLink ? (
                    <section className="rounded-xl border border-border bg-muted/60 p-4">
                      <p className="font-mono text-xs tracking-[0.16em] text-muted-foreground">
                        이어서 확인
                      </p>
                      <div className="mt-3 grid gap-2">
                        {signal.marketLink ? (
                          <Button
                            variant="outline"
                            className="min-h-11 justify-start border-border bg-transparent text-foreground hover:bg-muted/60"
                            onClick={() => {
                              onOpenChange(false);
                              onNavigate('market');
                            }}
                          >
                            시장에서 보기
                          </Button>
                        ) : null}
                        {signal.fieldLink ? (
                          <Button
                            variant="outline"
                            className="min-h-11 justify-start border-border bg-transparent text-foreground hover:bg-muted/60"
                            onClick={() => {
                              onOpenChange(false);
                              onNavigate('field');
                            }}
                          >
                            현장에서 보기
                          </Button>
                        ) : null}
                      </div>
                    </section>
                  ) : null}
                </aside>
              </div>
            </ScrollArea>

            <div className="border-t border-border bg-card px-5 py-4 pb-[max(1rem,env(safe-area-inset-bottom))] backdrop-blur sm:px-7">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                <div
                  className="grid grid-cols-3 gap-1 rounded-lg border border-border bg-background p-1 sm:w-auto"
                  aria-label="신호 판정"
                >
                  {markOptions.map((option) => (
                    <Button
                      key={option.value}
                      type="button"
                      variant="ghost"
                      className={cn(
                        'h-11 border border-transparent px-4 text-sm text-muted-foreground sm:h-9',
                        mark === option.value && option.activeClass,
                      )}
                      aria-pressed={mark === option.value}
                      onClick={() => onMark(option.value)}
                    >
                      {option.label}
                    </Button>
                  ))}
                </div>
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 w-full border-border bg-transparent text-foreground sm:ml-auto sm:w-auto"
                  onClick={onToggleSaved}
                >
                  {saved ? (
                    <BookmarkCheck className="size-4 text-primary" />
                  ) : (
                    <Bookmark className="size-4" />
                  )}
                  {saved ? '근거함에 저장됨' : '근거함에 저장'}
                </Button>
              </div>
            </div>
          </>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

type DetailBlockProps = {
  label: string;
  icon: typeof CircleDot;
  children: React.ReactNode;
  compact?: boolean;
  tone?: 'default' | 'amber' | 'rose';
};

function DetailBlock({
  label,
  icon: Icon,
  children,
  compact = false,
  tone = 'default',
}: DetailBlockProps) {
  return (
    <section
      className={cn(
        'rounded-xl border p-4',
        compact ? 'h-full' : '',
        tone === 'amber'
          ? 'border-primary/20 bg-primary/[0.055]'
          : tone === 'rose'
            ? 'border-destructive/20 bg-destructive/[0.045]'
            : 'border-border bg-muted/60',
      )}
    >
      <div className="mb-2 flex items-center gap-2">
        <Icon
          className={cn(
            'size-3.5',
            tone === 'amber'
              ? 'text-primary'
              : tone === 'rose'
                ? 'text-destructive'
                : 'text-info',
          )}
        />
        <h3 className="font-mono text-[10px] tracking-[0.18em] text-muted-foreground">
          {label}
        </h3>
      </div>
      <div className="text-sm leading-6 text-foreground">{children}</div>
    </section>
  );
}

export type SourceStatusSheetProps = {
  open: boolean;
  snapshot: DashboardSnapshot;
  onOpenChange: (open: boolean) => void;
};

export function SourceStatusSheet({
  open,
  snapshot,
  onOpenChange,
}: SourceStatusSheetProps) {
  const activeCount = snapshot.sources.filter(
    (source) => source.state === '정상',
  ).length;

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent
        side="right"
        className="w-full border-border bg-card p-0 text-foreground sm:max-w-lg"
      >
        <SheetHeader className="border-b border-border px-5 py-5 pr-14 sm:px-7">
          <div className="mb-3 flex items-center gap-2 text-info">
            <ServerCog className="size-4" />
            <span className="font-mono text-[10px] tracking-[0.2em]">
              SOURCE HEALTH
            </span>
          </div>
          <SheetTitle className="text-xl font-semibold text-foreground">
            수집원 상태
          </SheetTitle>
          <SheetDescription className="mt-2 leading-6 text-muted-foreground">
            {snapshot.sources.length}개 수집원 중 {activeCount}개가 정상입니다.
            마지막 스냅샷은 {formatKstDateTime(snapshot.generatedAt)}에
            만들어졌습니다.
          </SheetDescription>
        </SheetHeader>

        <ScrollArea className="min-h-0 flex-1">
          <div className="space-y-5 px-5 py-6 sm:px-7">
            <section className="grid grid-cols-3 gap-2">
              <StatusMetric
                label="모드"
                value={modeLabel(snapshot.mode)}
                icon={Database}
              />
              <StatusMetric
                label="정상"
                value={String(activeCount)}
                icon={CheckCircle2}
              />
              <StatusMetric
                label="전체"
                value={String(snapshot.sources.length)}
                icon={ShieldCheck}
              />
            </section>

            {snapshot.mode !== 'live' || snapshot.disclaimer ? (
              <div className="rounded-xl border border-primary/20 bg-primary/[0.055] p-4">
                <p className="text-xs font-medium text-primary">
                  데이터 상태 안내
                </p>
                <p className="mt-1.5 text-sm leading-6 text-foreground">
                  {snapshot.disclaimer}
                </p>
              </div>
            ) : null}

            <div className="space-y-2">
              {snapshot.sources.map((source) => (
                <article
                  key={source.id}
                  className="rounded-xl border border-border bg-muted/60 p-4"
                >
                  <div className="flex items-start gap-3">
                    <div
                      className={cn(
                        'mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border',
                        stateTone(source.state),
                      )}
                    >
                      <Database className="size-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-sm font-semibold text-foreground">
                          {source.name}
                        </h3>
                        <Badge
                          variant="outline"
                          className={cn('border', stateTone(source.state))}
                        >
                          {source.state}
                        </Badge>
                        <span className="font-mono text-[10px] text-muted-foreground">
                          {source.method}
                        </span>
                      </div>
                      <p className="mt-2 text-xs leading-5 text-muted-foreground">
                        마지막 확인 · {source.lastChecked}
                        {typeof source.itemCount === 'number'
                          ? ' · 수집 ' +
                            source.itemCount.toLocaleString('ko-KR') +
                            '건'
                          : ''}
                      </p>
                      {source.detail ? (
                        <p className="mt-2 text-sm leading-6 text-foreground">
                          {source.detail}
                        </p>
                      ) : null}
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </ScrollArea>
      </SheetContent>
    </Sheet>
  );
}

function StatusMetric({
  label,
  value,
  icon: Icon,
}: {
  label: string;
  value: string;
  icon: typeof Database;
}) {
  return (
    <div className="rounded-xl border border-border bg-muted/60 p-3">
      <Icon className="size-3.5 text-info" />
      <p className="mt-3 font-mono text-[9px] tracking-[0.16em] text-muted-foreground">
        {label}
      </p>
      <p className="mt-1 truncate text-sm font-semibold text-foreground">
        {value}
      </p>
    </div>
  );
}

function modeLabel(mode: DashboardSnapshot['mode']) {
  if (mode === 'live') return '실데이터';
  if (mode === 'partial') return '일부 연결';
  if (mode === 'offline') return '오프라인';
  return '대표 자료';
}

export type GlobalSearchDialogProps = {
  open: boolean;
  snapshot: DashboardSnapshot;
  workspace: WorkspaceState;
  onOpenChange: (open: boolean) => void;
  onNavigate: NavigateHandler;
};

export function GlobalSearchDialog({
  open,
  snapshot,
  workspace,
  onOpenChange,
  onNavigate,
}: GlobalSearchDialogProps) {
  const notes = useMemo(
    () => [
      ...workspace.quickNotes.map((note) => ({
        id: note.id,
        title: note.text,
        meta: note.kind + ' · ' + formatKstDateTime(note.createdAt),
      })),
      ...Object.entries(workspace.fieldNotes).flatMap(([eventId, items]) =>
        items.map((note) => ({
          id: note.id,
          title: note.text,
          meta:
            note.kind +
            ' · ' +
            (snapshot.events.find((event) => event.id === eventId)?.name ??
              '현장 기록'),
        })),
      ),
    ],
    [snapshot.events, workspace.fieldNotes, workspace.quickNotes],
  );

  function select(section: SectionKey, detail?: string) {
    onOpenChange(false);
    onNavigate(section, detail);
  }

  return (
    <CommandDialog
      open={open}
      onOpenChange={onOpenChange}
      title="전체 관측 기록 검색"
      description="신호, 주제, 시장 지표, 행사, 메모와 가설을 검색합니다."
      className="top-[12vh] max-h-[76vh] max-w-[calc(100%-1.5rem)] translate-y-0 border border-border bg-card text-foreground shadow-2xl shadow-foreground/10 sm:max-w-2xl"
    >
      <Command className="rounded-xl bg-transparent text-foreground">
        <div className="border-b border-border p-2">
          <CommandInput
            placeholder="세상 구조 전체에서 검색…"
            className="h-10 text-base text-foreground placeholder:text-muted-foreground"
          />
        </div>
        <CommandList className="max-h-[60vh] py-2">
          <CommandEmpty className="py-12 text-muted-foreground">
            일치하는 기록이 없습니다.
          </CommandEmpty>

          <SearchGroup heading="관측 신호">
            {snapshot.signals.map((signal) => (
              <SearchItem
                key={signal.id}
                value={[signal.title, signal.summary, signal.themeName].join(
                  ' ',
                )}
                icon={CircleDot}
                title={signal.title}
                meta={signal.themeName + ' · 우선순위 ' + signal.confidence}
                shortcut="SIGNAL"
                onSelect={() => select('today', signal.id)}
              />
            ))}
          </SearchGroup>

          <CommandSeparator className="bg-muted/60" />
          <SearchGroup heading="구조 주제">
            {snapshot.themes.map((theme) => (
              <SearchItem
                key={theme.id}
                value={[theme.name, theme.interpretation, ...theme.tags].join(
                  ' ',
                )}
                icon={Orbit}
                title={theme.name}
                meta={
                  theme.state +
                  ' · 연결 신호 ' +
                  (theme.evidenceFor + theme.evidenceAgainst) +
                  '건'
                }
                shortcut="THEME"
                onSelect={() => select('world', theme.id)}
              />
            ))}
          </SearchGroup>

          <CommandSeparator className="bg-muted/60" />
          <SearchGroup heading="경제 일정">
            {snapshot.economicEvents.map((event) => (
              <SearchItem
                key={event.id}
                value={[
                  event.countryLabel,
                  event.category,
                  event.title,
                  event.source,
                ].join(' ')}
                icon={CalendarDays}
                title={event.title}
                meta={`${event.countryLabel} · ${formatKstDateTime(event.releaseAt)}`}
                shortcut="CAL"
                onSelect={() => select('market', event.id)}
              />
            ))}
          </SearchGroup>

          <CommandSeparator className="bg-muted/60" />
          <SearchGroup heading="시장·거시 지표">
            {snapshot.marketAssets.map((asset) => (
              <SearchItem
                key={asset.id}
                value={[asset.label, asset.value, asset.source].join(' ')}
                icon={Gauge}
                title={asset.label}
                meta={`${asset.value} · 전일 ${asset.dayLabel}`}
                shortcut="MARKET"
                onSelect={() => select('market', asset.id)}
              />
            ))}
            {snapshot.macroIndicators.map((indicator) => (
              <SearchItem
                key={indicator.id}
                value={[
                  indicator.label,
                  indicator.value,
                  indicator.reading,
                ].join(' ')}
                icon={Gauge}
                title={indicator.label}
                meta={`${indicator.value} · 이전 ${indicator.previous}`}
                shortcut="MACRO"
                onSelect={() => select('market')}
              />
            ))}
          </SearchGroup>

          <CommandSeparator className="bg-muted/60" />
          <SearchGroup heading="현장 행사">
            {snapshot.events.map((event) => (
              <SearchItem
                key={event.id}
                value={[
                  event.name,
                  event.category,
                  event.place,
                  event.themeName,
                ].join(' ')}
                icon={CalendarDays}
                title={event.name}
                meta={event.dateLabel + ' · ' + event.place}
                shortcut="FIELD"
                onSelect={() => select('field', event.id)}
              />
            ))}
          </SearchGroup>

          {notes.length ? (
            <>
              <CommandSeparator className="bg-muted/60" />
              <SearchGroup heading="나의 메모">
                {notes.map((note) => (
                  <SearchItem
                    key={note.id}
                    value={note.title + ' ' + note.meta}
                    icon={MessageSquareText}
                    title={note.title}
                    meta={note.meta}
                    shortcut="NOTE"
                    onSelect={() => select('journal', note.id)}
                  />
                ))}
              </SearchGroup>
            </>
          ) : null}

          <CommandSeparator className="bg-muted/60" />
          <SearchGroup heading="가설">
            {snapshot.theses.map((thesis) => (
              <SearchItem
                key={thesis.id}
                value={[
                  thesis.title,
                  thesis.premise,
                  thesis.falsifier,
                  thesis.themeName,
                ].join(' ')}
                icon={Lightbulb}
                title={thesis.title}
                meta={thesis.status + ' · ' + thesis.themeName}
                shortcut="THESIS"
                onSelect={() => select('journal', thesis.id)}
              />
            ))}
            {workspace.userTheses.map((thesis) => (
              <SearchItem
                key={thesis.id}
                value={[thesis.title, thesis.statement, thesis.falsifier].join(
                  ' ',
                )}
                icon={Lightbulb}
                title={thesis.title}
                meta={'나의 가설 · 확신 ' + thesis.confidence + '%'}
                shortcut="THESIS"
                onSelect={() => select('journal', thesis.id)}
              />
            ))}
          </SearchGroup>
        </CommandList>
        <div className="flex items-center gap-4 border-t border-border px-4 py-2.5 font-mono text-[10px] text-muted-foreground">
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-border bg-muted/60 px-1.5 py-0.5">
              ↑↓
            </kbd>
            이동
          </span>
          <span className="inline-flex items-center gap-1.5">
            <kbd className="rounded border border-border bg-muted/60 px-1.5 py-0.5">
              ↵
            </kbd>
            열기
          </span>
          <span className="ml-auto inline-flex items-center gap-1.5">
            <Search className="size-3" />
            전체 기록
          </span>
        </div>
      </Command>
    </CommandDialog>
  );
}

function SearchGroup({
  heading,
  children,
}: {
  heading: string;
  children: React.ReactNode;
}) {
  return (
    <CommandGroup
      heading={heading}
      className="px-1 py-1 text-foreground **:[[cmdk-group-heading]]:font-mono **:[[cmdk-group-heading]]:tracking-[0.14em] **:[[cmdk-group-heading]]:text-muted-foreground"
    >
      {children}
    </CommandGroup>
  );
}

function SearchItem({
  value,
  icon: Icon,
  title,
  meta,
  shortcut,
  onSelect,
}: {
  value: string;
  icon: typeof CircleDot;
  title: string;
  meta: string;
  shortcut: string;
  onSelect: () => void;
}) {
  return (
    <CommandItem
      value={value}
      onSelect={onSelect}
      className="min-h-14 gap-3 px-3 py-2.5 text-foreground data-selected:bg-muted/60 data-selected:text-foreground"
    >
      <span className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/60 text-info">
        <Icon className="size-3.5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-medium">{title}</span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
          {meta}
        </span>
      </span>
      <CommandShortcut className="hidden text-[9px] text-muted-foreground sm:block">
        {shortcut}
      </CommandShortcut>
    </CommandItem>
  );
}

export type QuickCaptureValue = Pick<QuickNote, 'kind' | 'text'>;

export type QuickCaptureDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (value: QuickCaptureValue) => void;
};

const noteKinds: QuickNote['kind'][] = ['질문', '메모', '현장 관찰', '가설'];

export function QuickCaptureDialog({
  open,
  onOpenChange,
  onSave,
}: QuickCaptureDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <QuickCaptureForm onOpenChange={onOpenChange} onSave={onSave} />
      ) : null}
    </Dialog>
  );
}

function QuickCaptureForm({
  onOpenChange,
  onSave,
}: Omit<QuickCaptureDialogProps, 'open'>) {
  const kindId = useId();
  const textId = useId();
  const [kind, setKind] = useState<QuickNote['kind']>('질문');
  const [text, setText] = useState('');

  function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const normalized = text.trim();
    if (!normalized) return;
    onSave({ kind, text: normalized });
    onOpenChange(false);
  }

  return (
    <DialogContent className="border-border bg-card p-0 text-foreground shadow-2xl shadow-foreground/10 sm:max-w-lg">
      <form onSubmit={submit}>
        <DialogHeader className="border-b border-border px-5 py-5 pr-12 sm:px-6">
          <div className="mb-2 flex items-center gap-2 text-primary">
            <MessageSquareText className="size-4" />
            <span className="font-mono text-[10px] tracking-[0.2em]">
              QUICK CAPTURE
            </span>
          </div>
          <DialogTitle className="text-xl font-semibold text-foreground">
            생각을 잃기 전에 기록
          </DialogTitle>
          <DialogDescription className="mt-1 leading-6 text-muted-foreground">
            정답보다 질문, 관찰, 가설을 짧게 남깁니다.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-5 px-5 py-6 sm:px-6">
          <div className="space-y-2">
            <Label htmlFor={kindId} className="text-xs text-foreground">
              기록 종류
            </Label>
            <select
              id={kindId}
              value={kind}
              onChange={(event) =>
                setKind(event.target.value as QuickNote['kind'])
              }
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-info/50 focus:ring-2 focus:ring-info/15"
            >
              {noteKinds.map((item) => (
                <option key={item} value={item} className="bg-card">
                  {item}
                </option>
              ))}
            </select>
          </div>
          <div className="space-y-2">
            <Label htmlFor={textId} className="text-xs text-foreground">
              내용
            </Label>
            <Textarea
              id={textId}
              value={text}
              onChange={(event) => setText(event.target.value)}
              placeholder="무엇을 보았고, 무엇이 아직 불확실한가?"
              rows={7}
              className="min-h-36 resize-none border-border bg-background text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:border-info/50 focus-visible:ring-info/15"
            />
            <p className="text-right font-mono text-[10px] text-muted-foreground">
              {text.trim().length} CHAR
            </p>
          </div>
        </div>

        <DialogFooter className="m-0 border-border bg-muted/60 px-5 py-4 sm:px-6">
          <Button
            type="button"
            variant="ghost"
            className="text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            onClick={() => onOpenChange(false)}
          >
            취소
          </Button>
          <Button
            type="submit"
            disabled={!text.trim()}
            className="bg-primary text-primary-foreground hover:bg-primary/90"
          >
            기록 저장
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}

export type ThesisDraft = Pick<
  UserThesis,
  'title' | 'statement' | 'falsifier' | 'themeId' | 'confidence'
>;

export type ThesisEditorDialogProps = {
  open: boolean;
  themes: DashboardSnapshot['themes'];
  initialThesis?: UserThesis | null;
  onOpenChange: (open: boolean) => void;
  onSave: (value: ThesisDraft) => void;
};

const emptyThesis: ThesisDraft = {
  title: '',
  statement: '',
  falsifier: '',
  themeId: '',
  confidence: 50,
};

export function ThesisEditorDialog({
  open,
  themes,
  initialThesis,
  onOpenChange,
  onSave,
}: ThesisEditorDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      {open ? (
        <ThesisEditorForm
          themes={themes}
          initialThesis={initialThesis}
          onOpenChange={onOpenChange}
          onSave={onSave}
        />
      ) : null}
    </Dialog>
  );
}

function ThesisEditorForm({
  themes,
  initialThesis,
  onOpenChange,
  onSave,
}: Omit<ThesisEditorDialogProps, 'open'>) {
  const titleId = useId();
  const themeId = useId();
  const statementId = useId();
  const falsifierId = useId();
  const confidenceId = useId();
  const [draft, setDraft] = useState<ThesisDraft>(() =>
    initialThesis
      ? {
          title: initialThesis.title,
          statement: initialThesis.statement,
          falsifier: initialThesis.falsifier,
          themeId: initialThesis.themeId,
          confidence: initialThesis.confidence,
        }
      : {
          ...emptyThesis,
          themeId: themes[0]?.id ?? '',
        },
  );

  const valid =
    draft.title.trim().length > 0 &&
    draft.statement.trim().length > 0 &&
    draft.falsifier.trim().length > 0;

  function submit(event: React.SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid) return;
    onSave({
      ...draft,
      title: draft.title.trim(),
      statement: draft.statement.trim(),
      falsifier: draft.falsifier.trim(),
    });
    onOpenChange(false);
  }

  return (
    <DialogContent className="max-h-[90vh] overflow-y-auto border-border bg-card p-0 text-foreground shadow-2xl shadow-foreground/10 sm:max-w-2xl">
      <form onSubmit={submit}>
        <DialogHeader className="border-b border-border px-5 py-5 pr-12 sm:px-6">
          <div className="mb-2 flex items-center gap-2 text-info">
            <Lightbulb className="size-4" />
            <span className="font-mono text-[10px] tracking-[0.2em]">
              THESIS LOG
            </span>
          </div>
          <DialogTitle className="text-xl font-semibold text-foreground">
            {initialThesis ? '가설 수정' : '새 가설 만들기'}
          </DialogTitle>
          <DialogDescription className="mt-1 leading-6 text-muted-foreground">
            주장과 반증 조건을 함께 기록해야 나중에 판단을 검토할 수 있습니다.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-5 px-5 py-6 sm:grid-cols-2 sm:px-6">
          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor={titleId} className="text-xs text-foreground">
              가설 이름
            </Label>
            <Input
              id={titleId}
              value={draft.title}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  title: event.target.value,
                }))
              }
              placeholder="한 문장으로 다시 찾기 쉬운 이름"
              className="border-border bg-background text-foreground placeholder:text-muted-foreground focus-visible:border-info/50 focus-visible:ring-info/15"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor={themeId} className="text-xs text-foreground">
              연결 주제
            </Label>
            <select
              id={themeId}
              value={draft.themeId}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  themeId: event.target.value,
                }))
              }
              className="h-10 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground outline-none focus:border-info/50 focus:ring-2 focus:ring-info/15"
            >
              <option value="" className="bg-card">
                연결 주제 없음
              </option>
              {themes.map((theme) => (
                <option
                  key={theme.id}
                  value={theme.id}
                  className="bg-card"
                >
                  {theme.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor={confidenceId} className="text-xs text-foreground">
                현재 확신
              </Label>
              <span className="font-mono text-xs text-primary">
                {draft.confidence}%
              </span>
            </div>
            <input
              id={confidenceId}
              type="range"
              min={0}
              max={100}
              step={5}
              value={draft.confidence}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  confidence: Number(event.target.value),
                }))
              }
              className="h-10 w-full cursor-pointer accent-amber-300"
            />
          </div>

          <div className="space-y-2 sm:col-span-2">
            <Label htmlFor={statementId} className="text-xs text-foreground">
              현재 주장
            </Label>
            <Textarea
              id={statementId}
              value={draft.statement}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  statement: event.target.value,
                }))
              }
              placeholder="현재 무엇이 사실일 가능성이 높다고 보는가?"
              rows={4}
              className="resize-none border-border bg-background text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:border-info/50 focus-visible:ring-info/15"
            />
          </div>

          <div className="space-y-2 sm:col-span-2">
            <div className="flex items-center gap-2">
              <Label htmlFor={falsifierId} className="text-xs text-foreground">
                반증 조건
              </Label>
              <Tag className="size-3 text-destructive" aria-hidden="true" />
            </div>
            <Textarea
              id={falsifierId}
              value={draft.falsifier}
              onChange={(event) =>
                setDraft((current) => ({
                  ...current,
                  falsifier: event.target.value,
                }))
              }
              placeholder="어떤 사실이 확인되면 이 가설을 틀렸다고 볼 것인가?"
              rows={4}
              className="resize-none border-border bg-background text-sm leading-6 text-foreground placeholder:text-muted-foreground focus-visible:border-info/50 focus-visible:ring-info/15"
            />
          </div>
        </div>

        <DialogFooter className="m-0 border-border bg-muted/60 px-5 py-4 sm:px-6">
          <Button
            type="button"
            variant="ghost"
            className="text-muted-foreground hover:bg-muted/60 hover:text-foreground"
            onClick={() => onOpenChange(false)}
          >
            취소
          </Button>
          <Button
            type="submit"
            disabled={!valid}
            className="bg-info text-primary-foreground hover:bg-info/90"
          >
            {initialThesis ? '변경 저장' : '가설 저장'}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  );
}
