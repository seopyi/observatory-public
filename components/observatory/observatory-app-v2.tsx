'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  Command,
  DatabaseZap,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  PieChart,
  Plus,
  RefreshCw,
  Search,
  WalletCards,
  WifiOff,
  X,
} from 'lucide-react';

import {
  FieldView,
  JournalView,
  MarketView,
  TodayView,
  WorldView,
} from '@/components/observatory/observatory-views';
import { MorningView } from '@/components/observatory/morning-view';
import {
  GlobalSearchDialog,
  QuickCaptureDialog,
  SignalDetailSheet,
  SourceStatusSheet,
  ThesisEditorDialog,
} from '@/components/observatory/observatory-overlays';
import {
  countCurrentMarks,
  fieldStages,
  formatKstTime,
  isSectionKey,
  navItems,
  sectionMeta,
  selectObservationSignals,
  signalSnapshot,
  toggleInList,
  type DetailTarget,
  type FieldNote,
  type MacroReview,
  type NoteKind,
  type QuickNote,
  type SectionKey,
  type SignalMark,
  type UserThesis,
} from '@/components/observatory/observatory-model';
import { useObservatoryWorkspace } from '@/components/observatory/use-observatory-workspace';
import { Button } from '@/components/ui/button';
import { Separator } from '@/components/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  useSidebar,
} from '@/components/ui/sidebar';
import { cn } from '@/lib/utils';
import type { DashboardSnapshot, Signal } from '@/lib/observatory';

type ModelContextLike = {
  registerTool: (
    tool: {
      name: string;
      title: string;
      description: string;
      inputSchema: Record<string, unknown>;
      annotations: { readOnlyHint: boolean; untrustedContentHint: boolean };
      execute: (input: unknown) => Promise<Record<string, unknown>>;
    },
    options?: { signal?: AbortSignal },
  ) => void | Promise<void>;
};

export function ObservatoryApp({
  initialData,
}: {
  initialData: DashboardSnapshot;
}) {
  return (
    <SidebarProvider
      defaultOpen
      style={{ '--sidebar-width': '17.5rem' } as React.CSSProperties}
    >
      <ObservatoryShell initialData={initialData} />
    </SidebarProvider>
  );
}

function ObservatoryShell({ initialData }: { initialData: DashboardSnapshot }) {
  const { setOpenMobile, state: sidebarState, toggleSidebar } = useSidebar();
  const [data, setData] = useState(initialData);
  const [section, setSection] = useState<SectionKey>('today');
  const [detail, setDetail] = useState<DetailTarget>(null);
  const [sourceOpen, setSourceOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [thesisEditor, setThesisEditor] = useState<
    UserThesis | null | undefined
  >(undefined);
  const [refreshing, setRefreshing] = useState(false);
  const refreshingRef = useRef(false);
  const refreshController = useRef<AbortController | null>(null);
  const { workspace, hydrated, notice, setNotice, commit, flushPending } =
    useObservatoryWorkspace();

  const currentSignal = useMemo(
    () =>
      detail?.type === 'signal'
        ? (data.signals.find((signal) => signal.id === detail.id) ?? null)
        : null,
    [data.signals, detail],
  );
  const completed = workspace.morningCompletedDates.includes(
    data.observationDate,
  );
  const observationSignals = useMemo(
    () => selectObservationSignals(data),
    [data],
  );
  const reviewedCount = countCurrentMarks(
    observationSignals,
    workspace.signalMarks,
  );
  const liveSourceCount = data.sources.filter(
    (source) => source.state === '정상',
  ).length;

  const navigate = useCallback(
    (next: SectionKey, focusId?: string) => {
      setSection(next);
      setOpenMobile(false);
      const hash = `#${next}`;
      if (window.location.hash !== hash) {
        window.history.pushState(null, '', hash);
      }
      if (focusId) {
        const signal = data.signals.find((item) => item.id === focusId);
        if (signal) setDetail({ type: 'signal', id: signal.id });
        window.setTimeout(() => {
          const target = [
            'item',
            'event',
            'economic-event',
            'market-asset',
            'theme',
            'metric',
            'note',
            'thesis',
          ]
            .map((prefix) => document.getElementById(`${prefix}-${focusId}`))
            .find(Boolean);
          target?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }, 80);
      }
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [data.signals, setOpenMobile],
  );

  useEffect(() => {
    const syncFromLocation = () => {
      const fromHash = window.location.hash.slice(1);
      if (fromHash === 'career') {
        window.history.replaceState(window.history.state, '', '#today');
        setSection('today');
        return;
      }
      if (isSectionKey(fromHash)) setSection(fromHash);
    };
    syncFromLocation();
    window.addEventListener('hashchange', syncFromLocation);
    window.addEventListener('popstate', syncFromLocation);
    return () => {
      window.removeEventListener('hashchange', syncFromLocation);
      window.removeEventListener('popstate', syncFromLocation);
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        setSearchOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const refreshSnapshot = useCallback(
    async (quiet = false) => {
      if (refreshingRef.current) return;
      refreshingRef.current = true;
      setRefreshing(true);
      refreshController.current?.abort();
      const controller = new AbortController();
      refreshController.current = controller;
      const timeout = window.setTimeout(() => controller.abort(), 10_000);

      try {
        const response = await fetch('/api/dashboard', {
          cache: 'no-store',
          headers: { accept: 'application/json' },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error(`dashboard ${response.status}`);
        const snapshot = (await response.json()) as DashboardSnapshot;
        setData(snapshot);
        await flushPending();
        if (!quiet) {
          setNotice(
            snapshot.mode === 'live'
              ? '최신 수집 상태로 갱신했습니다.'
              : '갱신했지만 일부 수집기의 확인이 필요합니다.',
          );
        }
      } catch {
        if (!quiet) {
          setNotice(
            '새 데이터 연결에 실패했습니다. 현재 화면은 그대로 유지됩니다.',
          );
        }
      } finally {
        window.clearTimeout(timeout);
        if (refreshController.current === controller) {
          refreshController.current = null;
        }
        refreshingRef.current = false;
        setRefreshing(false);
      }
    },
    [flushPending, setNotice],
  );

  useEffect(() => {
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') void refreshSnapshot(true);
    }, 5 * 60_000);
    const onOnline = () => void refreshSnapshot(true);
    const onVisible = () => {
      if (document.visibilityState === 'visible') void flushPending();
    };
    window.addEventListener('online', onOnline);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener('online', onOnline);
      document.removeEventListener('visibilitychange', onVisible);
      refreshController.current?.abort();
    };
  }, [flushPending, refreshSnapshot]);

  const markSignal = useCallback(
    (id: string, mark: SignalMark) => {
      const previous = workspace.signalMarks[id];
      const nextMark = previous === mark ? undefined : mark;
      commit(
        (current) => {
          const signalMarks = { ...current.signalMarks };
          if (nextMark) signalMarks[id] = nextMark;
          else delete signalMarks[id];
          return { ...current, signalMarks };
        },
        {
          message: nextMark
            ? '이 신호에 판단을 남겼습니다.'
            : '이 신호의 판단 표시를 지웠습니다.',
          action: {
            action: 'signal_marked',
            entityId: id,
            payload: { mark: nextMark ?? null },
          },
        },
      );
    },
    [commit, workspace.signalMarks],
  );

  const toggleSaved = useCallback(
    (signal: Signal) => {
      const willSave = !workspace.savedIds.includes(signal.id);
      commit(
        (current) => {
          const savedIds = toggleInList(current.savedIds, signal.id);
          const savedSignals = { ...current.savedSignals };
          if (willSave) savedSignals[signal.id] = signalSnapshot(signal);
          else delete savedSignals[signal.id];
          return { ...current, savedIds, savedSignals };
        },
        {
          message: willSave
            ? '원문과 질문을 판단 기록에 저장했습니다.'
            : '저장한 근거에서 제외했습니다.',
          action: {
            action: 'signal_saved',
            entityId: signal.id,
            payload: { saved: willSave },
          },
        },
      );
    },
    [commit, workspace.savedIds],
  );

  const toggleTheme = useCallback(
    (id: string) => {
      const tracking = !workspace.trackedThemeIds.includes(id);
      commit(
        (current) => ({
          ...current,
          trackedThemeIds: toggleInList(current.trackedThemeIds, id),
        }),
        {
          message: tracking
            ? '이 관측 프레임을 추적합니다.'
            : '이 관측 프레임의 추적을 멈췄습니다.',
          action: {
            action: 'theme_tracking_changed',
            entityId: id,
            payload: { tracking },
          },
        },
      );
    },
    [commit, workspace.trackedThemeIds],
  );

  const setEventStage = useCallback(
    (id: string, stage: number) => {
      const bounded = Math.max(0, Math.min(fieldStages.length - 1, stage));
      commit(
        (current) => ({
          ...current,
          eventStages: { ...current.eventStages, [id]: bounded },
        }),
        {
          message: `행사 상태를 ‘${fieldStages[bounded]}’로 바꿨습니다.`,
          action: {
            action: 'event_stage_changed',
            entityId: id,
            payload: { stage: bounded, label: fieldStages[bounded] },
          },
        },
      );
    },
    [commit],
  );

  const addFieldNote = useCallback(
    (eventId: string, kind: NoteKind, text: string) => {
      const clean = text.trim();
      if (!clean) return false;
      const note: FieldNote = {
        id: crypto.randomUUID(),
        kind,
        text: clean,
        createdAt: new Date().toISOString(),
      };
      commit(
        (current) => ({
          ...current,
          fieldNotes: {
            ...current.fieldNotes,
            [eventId]: [note, ...(current.fieldNotes[eventId] ?? [])],
          },
        }),
        {
          message: '현장 기록을 저장했습니다.',
          action: {
            action: 'field_note_added',
            entityId: eventId,
            payload: note,
          },
        },
      );
      return true;
    },
    [commit],
  );

  const addQuickNote = useCallback(
    (kind: QuickNote['kind'], text: string) => {
      const clean = text.trim();
      if (!clean) return false;
      const note: QuickNote = {
        id: crypto.randomUUID(),
        kind,
        text: clean,
        createdAt: new Date().toISOString(),
      };
      commit(
        (current) => ({
          ...current,
          quickNotes: [note, ...current.quickNotes],
        }),
        {
          message: `${kind}을 판단 기록에 보관했습니다.`,
          action: {
            action: 'observation_captured',
            entityId: note.id,
            payload: note,
          },
        },
      );
      return true;
    },
    [commit],
  );

  const saveEconomicConsensus = useCallback(
    (id: string, value: string) => {
      const clean = value.trim();
      commit(
        (current) => {
          const economicConsensus = { ...current.economicConsensus };
          if (clean) economicConsensus[id] = clean;
          else delete economicConsensus[id];
          return { ...current, economicConsensus };
        },
        {
          message: clean
            ? '시장 예상치를 내 기록으로 저장했습니다.'
            : '저장한 시장 예상치를 지웠습니다.',
          action: {
            action: 'economic_consensus_saved',
            entityId: id,
            payload: { consensus: clean || null },
          },
        },
      );
    },
    [commit],
  );

  const saveMacroReview = useCallback(
    (review: MacroReview) => {
      commit(
        (current) => ({
          ...current,
          macroReviews: { ...current.macroReviews, [review.week]: review },
        }),
        {
          message: `${review.week} 경제 판단을 저장했습니다.`,
          action: {
            action: 'weekly_macro_review_saved',
            entityId: review.week,
            payload: review,
          },
        },
      );
    },
    [commit],
  );

  const deleteQuickNote = useCallback(
    (id: string) => {
      if (!window.confirm('이 기록을 삭제할까요?')) return;
      commit(
        (current) => ({
          ...current,
          quickNotes: current.quickNotes.filter((note) => note.id !== id),
        }),
        {
          message: '기록을 삭제했습니다.',
          action: {
            action: 'observation_captured',
            entityId: id,
            payload: { deleted: true },
          },
        },
      );
    },
    [commit],
  );

  const saveUserThesis = useCallback(
    (draft: Omit<UserThesis, 'id' | 'createdAt' | 'updatedAt'>) => {
      const now = new Date().toISOString();
      const existing = thesisEditor ?? null;
      const thesis: UserThesis = existing
        ? { ...existing, ...draft, updatedAt: now }
        : {
            ...draft,
            id: crypto.randomUUID(),
            createdAt: now,
            updatedAt: now,
          };
      commit(
        (current) => ({
          ...current,
          userTheses: existing
            ? current.userTheses.map((item) =>
                item.id === thesis.id ? thesis : item,
              )
            : [thesis, ...current.userTheses],
        }),
        {
          message: existing
            ? '가설을 수정했습니다.'
            : '새 가설을 만들었습니다.',
          action: {
            action: 'thesis_revision_added',
            entityId: thesis.id,
            payload: thesis,
          },
        },
      );
      setThesisEditor(undefined);
    },
    [commit, thesisEditor],
  );

  const deleteUserThesis = useCallback(
    (id: string) => {
      if (!window.confirm('이 가설을 삭제할까요? 저장한 근거는 남습니다.'))
        return;
      commit(
        (current) => ({
          ...current,
          userTheses: current.userTheses.filter((item) => item.id !== id),
        }),
        {
          message: '가설을 삭제했습니다.',
          action: {
            action: 'thesis_revision_added',
            entityId: id,
            payload: { deleted: true },
          },
        },
      );
      setThesisEditor(undefined);
    },
    [commit],
  );

  const completeMorning = useCallback(() => {
    if (completed) return;
    commit(
      (current) => ({
        ...current,
        morningCompletedDates: [
          ...new Set([data.observationDate, ...current.morningCompletedDates]),
        ],
      }),
      {
        message: '오늘의 관측을 마쳤습니다. 판단 기록은 계속 남습니다.',
        action: {
          action: 'morning_completed',
          entityId: data.observationDate,
          payload: { reviewedCount },
        },
      },
    );
  }, [commit, completed, data.observationDate, reviewedCount]);

  useEffect(() => {
    const context = (document as Document & { modelContext?: ModelContextLike })
      .modelContext;
    if (!context?.registerTool) return;
    const lifecycle = new AbortController();
    const kinds: QuickNote['kind'][] = ['질문', '메모', '현장 관찰', '가설'];

    void Promise.allSettled([
      context.registerTool(
        {
          name: 'complete_morning_observation',
          title: '오늘의 관측 종료',
          description: '현재 날짜의 아침 관측을 완료 상태로 기록합니다.',
          inputSchema: {
            type: 'object',
            properties: {},
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false, untrustedContentHint: false },
          execute: async () => {
            completeMorning();
            return { completed: true, date: data.observationDate };
          },
        },
        { signal: lifecycle.signal },
      ),
      context.registerTool(
        {
          name: 'capture_observation',
          title: '관찰 기록',
          description:
            '질문, 메모, 현장 관찰 또는 가설을 판단 기록에 추가합니다.',
          inputSchema: {
            type: 'object',
            properties: {
              kind: { type: 'string', enum: kinds },
              text: { type: 'string', minLength: 1, maxLength: 1200 },
            },
            required: ['kind', 'text'],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false, untrustedContentHint: false },
          execute: async (input) => {
            if (!input || typeof input !== 'object') {
              throw new Error('입력이 필요합니다.');
            }
            const value = input as { kind?: unknown; text?: unknown };
            if (
              typeof value.kind !== 'string' ||
              !kinds.includes(value.kind as QuickNote['kind']) ||
              typeof value.text !== 'string' ||
              !addQuickNote(value.kind as QuickNote['kind'], value.text)
            ) {
              throw new Error('기록 유형과 내용을 확인하세요.');
            }
            return { saved: true, kind: value.kind };
          },
        },
        { signal: lifecycle.signal },
      ),
    ]);
    return () => lifecycle.abort();
  }, [addQuickNote, completeMorning, data.observationDate]);

  const meta = sectionMeta[section];
  const openSignal = (id: string) => {
    if (data.signals.some((signal) => signal.id === id)) {
      setDetail({ type: 'signal', id });
      return;
    }
    setNotice('이 항목은 과거에 저장된 기록입니다. 보존된 원문을 확인하세요.');
  };
  const sharedViewProps = {
    data,
    workspace,
    currentDate: data.observationDate,
    completed,
    onOpenSignal: openSignal,
    onNavigate: navigate,
    onMarkSignal: markSignal,
    onToggleSave: toggleSaved,
    onToggleTheme: toggleTheme,
    onEventStage: setEventStage,
    onAddFieldNote: addFieldNote,
    onAddQuickNote: addQuickNote,
    onDeleteQuickNote: deleteQuickNote,
    onOpenThesis: (thesis: UserThesis | null) => setThesisEditor(thesis),
    onDeleteUserThesis: deleteUserThesis,
    onSaveEconomicConsensus: saveEconomicConsensus,
    onSaveMacroReview: saveMacroReview,
    onCompleteMorning: completeMorning,
    onOpenSource: () => setSourceOpen(true),
  };

  return (
    <>
      <Sidebar
        collapsible="icon"
        className="border-sidebar-border/80 bg-sidebar/95"
      >
        <SidebarHeader
          className={cn(
            'relative px-3 pb-2 pt-4',
            sidebarState === 'collapsed' && 'pt-14',
          )}
        >
          <button
            type="button"
            onClick={() => navigate('today')}
            className="flex min-h-12 items-center gap-3 rounded-lg px-2 text-left outline-none ring-ring/50 transition hover:bg-sidebar-accent focus-visible:ring-2 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-0"
          >
            <span className="relative grid size-9 shrink-0 place-items-center rounded-md border border-primary/25 bg-primary/10 font-mono text-xs font-bold text-primary">
              WL
              <span className="absolute -right-0.5 -top-0.5 size-2 rounded-full bg-success ring-2 ring-sidebar" />
            </span>
            <span className="min-w-0 group-data-[collapsible=icon]:hidden">
              <span className="block truncate text-[13px] font-semibold tracking-[0.08em] text-sidebar-foreground">
                WORLD LENS
              </span>
              <span className="block truncate font-mono text-[10px] text-muted-foreground">
                PERSONAL INTELLIGENCE
              </span>
            </span>
          </button>
          <Button
            type="button"
            variant="outline"
            size="icon-sm"
            aria-label={
              sidebarState === 'expanded' ? '사이드바 접기' : '사이드바 펼치기'
            }
            aria-expanded={sidebarState === 'expanded'}
            aria-controls="world-lens-sidebar-navigation"
            title={
              sidebarState === 'expanded'
                ? '사이드바 접기 (Ctrl+B)'
                : '사이드바 펼치기 (Ctrl+B)'
            }
            onClick={toggleSidebar}
            className={cn(
              'absolute z-30 hidden size-11 rounded-full border-sidebar-border bg-popover text-muted-foreground shadow-lg shadow-foreground/5 transition hover:scale-105 hover:border-primary/35 hover:bg-popover hover:text-primary md:inline-flex',
              sidebarState === 'expanded'
                ? '-right-[1.35rem] top-5'
                : 'left-1/2 top-2 -translate-x-1/2',
            )}
          >
            {sidebarState === 'expanded' ? (
              <PanelLeftClose className="size-3.5" />
            ) : (
              <PanelLeftOpen className="size-3.5" />
            )}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-lg"
            aria-label="메뉴 닫기"
            onClick={() => setOpenMobile(false)}
            className="absolute right-2 top-4 size-11 text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground md:hidden"
          >
            <X className="size-5" />
          </Button>
        </SidebarHeader>

        <SidebarContent id="world-lens-sidebar-navigation" className="px-2">
          <SidebarGroup className="px-0">
            <SidebarGroupContent>
              <SidebarMenu className="gap-1">
                {navItems.map((item) => {
                  const Icon = item.icon;
                  const active = section === item.id;
                  return (
                    <SidebarMenuItem key={item.id}>
                      <SidebarMenuButton
                        size="lg"
                        isActive={active}
                        tooltip={item.label}
                        onClick={() => navigate(item.id)}
                        className={cn(
                          'h-12 rounded-lg border border-transparent px-2.5',
                          active &&
                            'border-primary/20 bg-primary/[0.09] text-primary shadow-[inset_3px_0_0_var(--primary)]',
                        )}
                      >
                        <Icon className="size-[18px]" />
                        <span className="min-w-0 leading-tight">
                          <span className="block text-[13px] font-medium">
                            {item.label}
                          </span>
                          <span className="block truncate text-[10px] font-normal text-muted-foreground">
                            {item.description}
                          </span>
                        </span>
                      </SidebarMenuButton>
                      {item.id === 'observations' && reviewedCount > 0 ? (
                        <SidebarMenuBadge className="font-mono text-[10px] text-primary group-data-[collapsible=icon]:hidden">
                          {reviewedCount}/{observationSignals.length}
                        </SidebarMenuBadge>
                      ) : null}
                    </SidebarMenuItem>
                  );
                })}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter className="border-t border-sidebar-border/80 p-3">
          <SidebarGroupLabel className="px-2 text-xs font-medium text-muted-foreground group-data-[collapsible=icon]:hidden">
            모의매매
          </SidebarGroupLabel>
          {/* oxlint-disable-next-line next/no-html-link-for-pages */}
          <a
            href="/portfolio"
            className="flex min-h-10 items-center gap-3 rounded-lg px-2 text-sm transition hover:bg-sidebar-accent group-data-[collapsible=icon]:justify-center"
            aria-label="내 모의계좌 열기"
          >
            <WalletCards className="size-4 shrink-0" />
            <span className="group-data-[collapsible=icon]:hidden">
              내 모의계좌
            </span>
          </a>
          {/* oxlint-disable-next-line next/no-html-link-for-pages */}
          <a
            href="/allocation"
            className="flex min-h-10 items-center gap-3 rounded-lg px-2 text-sm transition hover:bg-sidebar-accent group-data-[collapsible=icon]:justify-center"
            aria-label="맡겨두는 배분 계좌 열기"
          >
            <PieChart className="size-4 shrink-0" />
            <span className="group-data-[collapsible=icon]:hidden">
              배분 계좌
            </span>
          </a>
          {/* oxlint-disable-next-line next/no-html-link-for-pages */}
          <a
            href="/trading"
            className="flex min-h-10 items-center gap-3 rounded-lg px-2 text-sm transition hover:bg-sidebar-accent group-data-[collapsible=icon]:justify-center"
            aria-label="자동매매 실험실 열기"
          >
            <Bot className="size-4 shrink-0" />
            <span className="group-data-[collapsible=icon]:hidden">
              자동매매 실험실
            </span>
          </a>
          {section !== 'today' ? (
            <button
              type="button"
              aria-label="수집원 상태 열기"
              onClick={() => setSourceOpen(true)}
              className="flex min-h-14 w-full items-center gap-3 rounded-lg border border-sidebar-border bg-sidebar-accent/35 px-3 text-left outline-none transition hover:border-sidebar-ring/40 hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring/50 group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:border-0 group-data-[collapsible=icon]:bg-transparent group-data-[collapsible=icon]:px-0"
            >
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  data.mode === 'live'
                    ? 'bg-success ring-4 ring-success/10'
                    : data.mode === 'offline'
                      ? 'bg-destructive'
                      : 'bg-warning',
                )}
              />
              <span className="min-w-0 group-data-[collapsible=icon]:hidden">
                <span className="block text-[11px] font-medium">
                  {data.mode === 'live'
                    ? '수집 시스템 정상'
                    : data.mode === 'offline'
                      ? '수집 시스템 오프라인'
                      : '일부 출처 확인 필요'}
                </span>
                <span className="block truncate font-mono text-[9px] text-muted-foreground">
                  {liveSourceCount}/{data.sources.length} SOURCES ·{' '}
                  {formatKstTime(data.generatedAt)}
                </span>
              </span>
            </button>
          ) : null}
        </SidebarFooter>
      </Sidebar>

      <SidebarInset className="intel-grid min-w-0 bg-transparent">
        <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-border/75 bg-background/88 px-3 backdrop-blur-xl sm:px-5 lg:px-7">
          <div className="flex min-w-0 items-center gap-2.5">
            <Button
              variant="ghost"
              size="icon-lg"
              className="md:hidden"
              aria-label="메뉴 열기"
              onClick={() => setOpenMobile(true)}
            >
              <Menu />
            </Button>
            <div className="hidden items-center gap-2 text-xs sm:flex">
              {section !== 'today' ? (
                <>
                  <span className="font-mono text-[10px] tracking-[0.16em] text-primary">
                    {navItems.find((item) => item.id === section)?.index}
                  </span>
                  <Separator orientation="vertical" className="h-3.5" />
                </>
              ) : null}
              <span className="text-muted-foreground">{meta.title}</span>
            </div>
            <span className="truncate text-sm font-semibold sm:hidden">
              {meta.title}
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            {workspace.pendingActions.length ? (
              <button
                type="button"
                onClick={() => void flushPending()}
                className="hidden h-8 items-center gap-1.5 rounded-md border border-primary/20 bg-primary/[0.07] px-2.5 font-mono text-[10px] text-primary sm:flex"
              >
                <WifiOff className="size-3" />
                {workspace.pendingActions.length} SYNC
              </button>
            ) : null}
            <Button
              variant="ghost"
              size="icon"
              aria-label="전체 검색"
              onClick={() => setSearchOpen(true)}
              className="sm:hidden"
            >
              <Search />
            </Button>
            <Button
              variant="outline"
              size="sm"
              onClick={() => setSearchOpen(true)}
              className="hidden min-w-40 justify-between border-border/80 bg-card/45 text-muted-foreground sm:flex"
            >
              <span className="flex items-center gap-2">
                <Search className="size-3.5" />
                전체 검색
              </span>
              <span className="flex items-center gap-0.5 rounded border border-border bg-background/60 px-1.5 font-mono text-[9px]">
                <Command className="size-2.5" />K
              </span>
            </Button>
            <Button
              variant="ghost"
              size="icon"
              aria-label="데이터 새로고침"
              disabled={refreshing}
              onClick={() => void refreshSnapshot()}
            >
              <RefreshCw className={cn(refreshing && 'animate-spin')} />
            </Button>
            <Button
              size="sm"
              onClick={() => setCaptureOpen(true)}
              className="hidden sm:flex"
            >
              <Plus /> 기록
            </Button>
          </div>
        </header>

        <main className="mx-auto w-full max-w-[1480px] flex-1 px-4 pb-28 pt-7 sm:px-6 lg:px-9 lg:pb-12 lg:pt-9">
          {section !== 'today' && section !== 'observations' ? (
            <div className="mb-5 flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3 font-mono text-[10px] text-muted-foreground">
              <span>{data.observationDate} KST</span>
              <button
                type="button"
                onClick={() => setSourceOpen(true)}
                className="flex items-center gap-1.5 transition hover:text-foreground"
              >
                <DatabaseZap className="size-3" />
                {data.signals.length} SIGNALS · {data.events.length} EVENTS ·{' '}
                {data.metrics.length} METRICS
              </button>
            </div>
          ) : null}

          {section !== 'today' &&
          section !== 'observations' &&
          data.mode !== 'live' ? (
            <div
              className={cn(
                'mb-6 flex items-start gap-3 rounded-lg border px-4 py-3 text-sm',
                data.mode === 'offline'
                  ? 'border-destructive/20 bg-destructive/[0.06] text-destructive'
                  : 'border-warning/20 bg-warning/[0.06] text-warning',
              )}
            >
              {data.mode === 'offline' ? (
                <WifiOff className="mt-0.5 size-4 shrink-0" />
              ) : (
                <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              )}
              <div>
                <p className="font-medium">
                  {data.mode === 'offline'
                    ? '실제 수집 서버에 연결되지 않았습니다.'
                    : '실제 데이터는 연결됐지만 일부 출처를 확인해야 합니다.'}
                </p>
                <p className="mt-0.5 text-xs leading-5 text-muted-foreground">
                  {data.disclaimer}
                </p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                className="ml-auto shrink-0"
                onClick={() => setSourceOpen(true)}
              >
                상태 보기
              </Button>
            </div>
          ) : null}

          {!hydrated ? (
            <div className="mb-5 h-px overflow-hidden bg-border">
              <div className="data-scanline h-px w-1/3 animate-pulse" />
            </div>
          ) : null}

          {section === 'today' ? (
            <MorningView
              data={data}
              signals={observationSignals}
              workspace={workspace}
              onOpenSignal={openSignal}
              onNavigate={navigate}
            />
          ) : null}
          {section === 'observations' ? (
            <TodayView
              {...sharedViewProps}
              signals={observationSignals}
              reviewedCount={reviewedCount}
            />
          ) : null}
          {section === 'world' ? <WorldView {...sharedViewProps} /> : null}
          {section === 'market' ? <MarketView {...sharedViewProps} /> : null}
          {section === 'field' ? <FieldView {...sharedViewProps} /> : null}
          {section === 'journal' ? <JournalView {...sharedViewProps} /> : null}
        </main>

        <nav
          aria-label="모바일 주요 메뉴"
          className="fixed inset-x-3 bottom-3 z-40 grid grid-cols-6 rounded-xl border border-border/90 bg-popover/95 p-1.5 shadow-2xl shadow-foreground/10 backdrop-blur-xl md:hidden"
        >
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = section === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => navigate(item.id)}
                className={cn(
                  'flex min-h-12 flex-col items-center justify-center gap-1 rounded-lg text-[10px] text-muted-foreground outline-none transition focus-visible:ring-2 focus-visible:ring-ring/50',
                  active && 'bg-primary/10 font-medium text-primary',
                )}
              >
                <Icon className="size-[18px]" />
                {item.shortLabel}
              </button>
            );
          })}
        </nav>

        {notice ? (
          <output className="fixed bottom-20 left-1/2 z-[70] flex max-w-[calc(100vw-2rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-popover px-3.5 py-2.5 text-xs text-popover-foreground shadow-2xl shadow-foreground/10 md:bottom-5">
            <CheckCircle2 className="size-3.5 shrink-0 text-success" />
            <span>{notice}</span>
          </output>
        ) : null}

        <SignalDetailSheet
          open={Boolean(currentSignal)}
          signal={currentSignal}
          mark={
            currentSignal ? workspace.signalMarks[currentSignal.id] : undefined
          }
          saved={
            currentSignal
              ? workspace.savedIds.includes(currentSignal.id)
              : false
          }
          onOpenChange={(open) => {
            if (!open) setDetail(null);
          }}
          onMark={(mark) => {
            if (currentSignal) markSignal(currentSignal.id, mark);
          }}
          onToggleSaved={() => {
            if (currentSignal) toggleSaved(currentSignal);
          }}
          onNavigate={(next, focusId) => {
            setDetail(null);
            navigate(next, focusId);
          }}
        />
        <SourceStatusSheet
          open={sourceOpen}
          snapshot={data}
          onOpenChange={setSourceOpen}
        />
        <GlobalSearchDialog
          open={searchOpen}
          snapshot={data}
          workspace={workspace}
          onOpenChange={setSearchOpen}
          onNavigate={navigate}
        />
        <QuickCaptureDialog
          open={captureOpen}
          onOpenChange={setCaptureOpen}
          onSave={({ kind, text }) => {
            addQuickNote(kind, text);
          }}
        />
        <ThesisEditorDialog
          open={thesisEditor !== undefined}
          themes={data.themes}
          initialThesis={thesisEditor}
          onOpenChange={(open) => {
            if (!open) setThesisEditor(undefined);
          }}
          onSave={saveUserThesis}
        />
      </SidebarInset>
    </>
  );
}
