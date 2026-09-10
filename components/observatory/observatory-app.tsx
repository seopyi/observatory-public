'use client';

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import {
  Activity,
  AlertTriangle,
  ArrowRight,
  ArrowUpRight,
  BarChart3,
  Bell,
  BookOpen,
  Bookmark,
  BookmarkCheck,
  CalendarDays,
  Check,
  CheckCircle2,
  ChevronRight,
  CircleDot,
  Clock3,
  Eye,
  Globe2,
  HelpCircle,
  Lightbulb,
  LineChart,
  Link2,
  MapPin,
  MapPinned,
  Menu,
  Network,
  NotebookPen,
  Plus,
  RefreshCw,
  Search,
  ServerCog,
  ShieldAlert,
  Telescope,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Progress } from '@/components/ui/progress';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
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
  SidebarRail,
  SidebarSeparator,
  SidebarTrigger,
  useSidebar,
} from '@/components/ui/sidebar';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Textarea } from '@/components/ui/textarea';
import type {
  CompanyLens,
  DashboardSnapshot,
  EvidenceKind,
  Theme,
  ThesisRevision,
} from '@/lib/observatory';

type SectionKey = 'today' | 'world' | 'market' | 'field' | 'journal';
type SignalMark = 'important' | 'verify' | 'irrelevant';
type NoteKind = '직접 봄' | '관계자에게 들음' | '홍보물 주장' | '나의 해석';

type FieldNote = {
  id: string;
  kind: NoteKind;
  text: string;
  createdAt: string;
};

type QuickNote = {
  id: string;
  kind: '질문' | '메모' | '현장 관찰' | '가설';
  text: string;
  createdAt: string;
};

type WorkspaceState = {
  signalMarks: Record<string, SignalMark>;
  savedIds: string[];
  trackedThemeIds: string[];
  eventStages: Record<string, number>;
  fieldNotes: Record<string, FieldNote[]>;
  thesisRevisions: Record<string, ThesisRevision[]>;
  quickNotes: QuickNote[];
  morningCompleted: boolean;
};

type ActionPayload = {
  action: string;
  entityId?: string;
  payload?: unknown;
};

type DetailTarget =
  | { type: 'signal'; id: string }
  | { type: 'company'; id: string }
  | null;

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

const STORAGE_KEY = 'world-observatory-workspace-v1';
const fieldStages = ['발견', '검토', '등록', '방문 준비', '방문', '회고'];

const initialWorkspace: WorkspaceState = {
  signalMarks: {},
  savedIds: [],
  trackedThemeIds: ['ai-infrastructure'],
  eventStages: {},
  fieldNotes: {},
  thesisRevisions: {},
  quickNotes: [],
  morningCompleted: false,
};

const navItems: Array<{
  id: SectionKey;
  label: string;
  description: string;
  icon: typeof Globe2;
}> = [
  { id: 'today', label: '오늘', description: '15분 관측', icon: Bell },
  { id: 'world', label: '세계 흐름', description: '구조와 변화', icon: Globe2 },
  { id: 'market', label: '시장', description: '기대와 현실', icon: LineChart },
  { id: 'field', label: '현장', description: '행사와 검증', icon: MapPinned },
  {
    id: 'journal',
    label: '판단 기록',
    description: '가설과 회고',
    icon: BookOpen,
  },
];

const sectionCopy: Record<SectionKey, { title: string; description: string }> =
  {
    today: {
      title: '오늘의 관측',
      description: '중요한 변화만 보고, 질문 하나를 들고 현실로 돌아갑니다.',
    },
    world: {
      title: '세계 흐름',
      description: '뉴스를 기술·정책·자본·수요가 움직이는 구조로 다시 봅니다.',
    },
    market: {
      title: '시장 연구실',
      description: '산업 성장, 기업 이익, 시장 기대와 가격을 분리합니다.',
    },
    field: {
      title: '현장 관측',
      description: '온라인 가설을 박람회와 사람, 제품 앞에서 검증합니다.',
    },
    journal: {
      title: '판단 기록',
      description: '결론을 덮어쓰지 않고 당시 근거와 수정 이유를 보존합니다.',
    },
  };

const evidenceTone: Record<EvidenceKind, string> = {
  '1차 기록·공시': 'border-teal-200 bg-teal-50 text-teal-900',
  '출처의 주장': 'border-slate-200 bg-slate-50 text-slate-800',
  '직접 관찰': 'border-emerald-200 bg-emerald-50 text-emerald-900',
  'AI의 추론': 'border-sky-200 bg-sky-50 text-sky-900',
  '나의 가설': 'border-amber-200 bg-amber-50 text-amber-950',
};

function toggleInList(values: string[], id: string) {
  return values.includes(id)
    ? values.filter((value) => value !== id)
    : [...values, id];
}

function formatGeneratedAt(value: string) {
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(value));
}

function stateBadgeClass(state: string) {
  if (state === '강화' || state === '등록 가능' || state === '정상 예시') {
    return 'border-teal-200 bg-teal-50 text-teal-800';
  }
  if (state === '약화' || state === '마감 임박') {
    return 'border-rose-200 bg-rose-50 text-rose-800';
  }
  if (state === '혼재' || state === '확인 필요') {
    return 'border-amber-200 bg-amber-50 text-amber-900';
  }
  return 'border-sky-200 bg-sky-50 text-sky-800';
}

export function ObservatoryApp({
  initialData,
}: {
  initialData: DashboardSnapshot;
}) {
  return (
    <SidebarProvider>
      <ObservatoryShell initialData={initialData} />
    </SidebarProvider>
  );
}

function ObservatoryShell({ initialData }: { initialData: DashboardSnapshot }) {
  const { setOpenMobile, toggleSidebar } = useSidebar();
  const [data, setData] = useState(initialData);
  const [section, setSection] = useState<SectionKey>('today');
  const [workspace, setWorkspace] = useState<WorkspaceState>(initialWorkspace);
  const [hydrated, setHydrated] = useState(false);
  const [notice, setNotice] = useState(
    '전체 경험 프로토타입이 연결되었습니다.',
  );
  const [detail, setDetail] = useState<DetailTarget>(null);
  const [selectedThemeId, setSelectedThemeId] = useState(
    data.themes[0]?.id ?? '',
  );
  const [selectedEventId, setSelectedEventId] = useState(
    data.events[0]?.id ?? '',
  );
  const [selectedThesisId, setSelectedThesisId] = useState(
    data.theses[0]?.id ?? '',
  );
  const [searchOpen, setSearchOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const hydrationTask = window.setTimeout(() => {
      const stored = window.localStorage.getItem(STORAGE_KEY);
      if (stored) {
        try {
          setWorkspace({
            ...initialWorkspace,
            ...(JSON.parse(stored) as WorkspaceState),
          });
        } catch {
          window.localStorage.removeItem(STORAGE_KEY);
        }
      }

      const fromHash = window.location.hash.replace('#', '') as SectionKey;
      if (navItems.some((item) => item.id === fromHash)) {
        setSection(fromHash);
      }
      setHydrated(true);
    }, 0);
    return () => window.clearTimeout(hydrationTask);
  }, []);

  useEffect(() => {
    if (hydrated) {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
    }
  }, [hydrated, workspace]);

  const postAction = useCallback(async (payload: ActionPayload) => {
    try {
      await fetch('/api/actions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch {
      // The visible state remains available locally if the prototype API is offline.
    }
  }, []);

  const commit = useCallback(
    (
      updater: (current: WorkspaceState) => WorkspaceState,
      message: string,
      payload: ActionPayload,
    ) => {
      setWorkspace(updater);
      setNotice(message);
      void postAction(payload);
    },
    [postAction],
  );

  const navigate = useCallback(
    (next: SectionKey, focusId?: string) => {
      setSection(next);
      window.history.replaceState(null, '', `#${next}`);
      setOpenMobile(false);
      if (next === 'world' && focusId) setSelectedThemeId(focusId);
      if (next === 'field' && focusId) setSelectedEventId(focusId);
      if (next === 'journal' && focusId) setSelectedThesisId(focusId);
      window.scrollTo({ top: 0, behavior: 'smooth' });
    },
    [setOpenMobile],
  );

  const completeMorning = useCallback(() => {
    commit(
      (current) => ({ ...current, morningCompleted: true }),
      '오늘의 관측을 종료했습니다. 남긴 판단은 그대로 보존됩니다.',
      { action: 'morning_completed', entityId: data.observationDate },
    );
  }, [commit, data.observationDate]);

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
        `${kind}을 판단 기록함에 보관했습니다.`,
        { action: 'observation_captured', entityId: note.id, payload: note },
      );
      return true;
    },
    [commit],
  );

  useEffect(() => {
    const context = (document as Document & { modelContext?: ModelContextLike })
      .modelContext;
    if (!context?.registerTool) return;

    const lifecycle = new AbortController();
    const registrations = [
      context.registerTool(
        {
          name: 'complete_morning_observation',
          title: '오늘의 관측 종료',
          description:
            '현재 Morning Brief를 완료 처리하고 화면의 완료 상태를 갱신합니다.',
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
            '질문, 메모, 현장 관찰 또는 가설을 판단 기록함에 추가합니다.',
          inputSchema: {
            type: 'object',
            properties: {
              kind: {
                type: 'string',
                enum: ['질문', '메모', '현장 관찰', '가설'],
              },
              text: { type: 'string', minLength: 1, maxLength: 1200 },
            },
            required: ['kind', 'text'],
            additionalProperties: false,
          },
          annotations: { readOnlyHint: false, untrustedContentHint: false },
          execute: async (input) => {
            if (!input || typeof input !== 'object')
              throw new Error('입력이 필요합니다.');
            const value = input as { kind?: unknown; text?: unknown };
            const kinds: QuickNote['kind'][] = [
              '질문',
              '메모',
              '현장 관찰',
              '가설',
            ];
            if (
              typeof value.kind !== 'string' ||
              !kinds.includes(value.kind as QuickNote['kind']) ||
              typeof value.text !== 'string' ||
              !value.text.trim() ||
              value.text.length > 1200
            ) {
              throw new Error('기록 종류와 1~1200자의 내용을 확인해 주세요.');
            }
            const saved = addQuickNote(
              value.kind as QuickNote['kind'],
              value.text,
            );
            return { saved, kind: value.kind };
          },
        },
        { signal: lifecycle.signal },
      ),
    ];
    for (const registration of registrations) {
      void Promise.resolve(registration).catch(() => undefined);
    }
    return () => lifecycle.abort();
  }, [addQuickNote, completeMorning, data.observationDate]);

  async function refreshSnapshot() {
    setRefreshing(true);
    try {
      const response = await fetch('/api/dashboard', { cache: 'no-store' });
      if (!response.ok) throw new Error('refresh failed');
      setData((await response.json()) as DashboardSnapshot);
      setNotice('서버에서 대표 데이터 스냅샷을 다시 불러왔습니다.');
    } catch {
      setNotice('새로고침에 실패해 마지막 정상 화면을 유지합니다.');
    } finally {
      setRefreshing(false);
    }
  }

  function markSignal(id: string, mark: SignalMark) {
    commit(
      (current) => ({
        ...current,
        signalMarks: { ...current.signalMarks, [id]: mark },
      }),
      mark === 'important'
        ? '중요 신호로 표시했습니다.'
        : mark === 'verify'
          ? '추가 확인이 필요한 신호로 표시했습니다.'
          : '관련 낮음으로 표시했습니다.',
      { action: 'signal_marked', entityId: id, payload: { mark } },
    );
  }

  function toggleSaved(id: string) {
    const willSave = !workspace.savedIds.includes(id);
    commit(
      (current) => ({
        ...current,
        savedIds: toggleInList(current.savedIds, id),
      }),
      willSave
        ? '나중에 다시 볼 항목으로 저장했습니다.'
        : '저장을 해제했습니다.',
      { action: 'signal_saved', entityId: id, payload: { saved: willSave } },
    );
  }

  function toggleThemeTracking(id: string) {
    const tracked = !workspace.trackedThemeIds.includes(id);
    commit(
      (current) => ({
        ...current,
        trackedThemeIds: toggleInList(current.trackedThemeIds, id),
      }),
      tracked ? '이 흐름을 계속 추적합니다.' : '추적 목록에서 뺐습니다.',
      { action: 'theme_tracking_changed', entityId: id, payload: { tracked } },
    );
  }

  function advanceEvent(eventId: string) {
    const current = workspace.eventStages[eventId] ?? 0;
    const next = Math.min(current + 1, fieldStages.length - 1);
    commit(
      (state) => ({
        ...state,
        eventStages: { ...state.eventStages, [eventId]: next },
      }),
      `현장 미션을 ‘${fieldStages[next]}’ 단계로 옮겼습니다.`,
      {
        action: 'event_stage_changed',
        entityId: eventId,
        payload: { stage: next },
      },
    );
  }

  function addFieldNote(eventId: string, kind: NoteKind, text: string) {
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
      '현장 메모를 시간과 성격을 구분해 저장했습니다.',
      { action: 'field_note_added', entityId: eventId, payload: note },
    );
    return true;
  }

  function addThesisRevision(
    thesisId: string,
    statement: string,
    confidence: number,
  ) {
    const clean = statement.trim();
    if (!clean) return false;
    const base = data.theses.find((item) => item.id === thesisId);
    const previous = [
      ...(base?.revisions ?? []),
      ...(workspace.thesisRevisions[thesisId] ?? []),
    ];
    const revision: ThesisRevision = {
      version: previous.length + 1,
      date: new Intl.DateTimeFormat('ko-KR', {
        timeZone: 'Asia/Seoul',
        dateStyle: 'medium',
      }).format(new Date()),
      confidence,
      statement: clean,
      reason: '새 증거 또는 직접 관찰을 반영한 사용자 수정',
    };
    commit(
      (current) => ({
        ...current,
        thesisRevisions: {
          ...current.thesisRevisions,
          [thesisId]: [...(current.thesisRevisions[thesisId] ?? []), revision],
        },
      }),
      `가설 v${revision.version}을 추가했습니다. 이전 버전은 보존됩니다.`,
      {
        action: 'thesis_revision_added',
        entityId: thesisId,
        payload: revision,
      },
    );
    return true;
  }

  const counts: Record<SectionKey, number> = {
    today: data.signals.length - Object.keys(workspace.signalMarks).length,
    world: data.themes.length,
    market: data.companies.length,
    field: data.events.length,
    journal: data.theses.length + workspace.quickNotes.length,
  };

  return (
    <>
      <a
        href="#main-content"
        className="fixed left-3 top-3 z-[100] -translate-y-20 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground transition-transform focus:translate-y-0"
      >
        본문으로 건너뛰기
      </a>

      <Sidebar collapsible="icon" className="border-sidebar-border">
        <SidebarHeader className="px-3 pb-4 pt-5">
          <div className="flex items-center gap-3">
            <div className="grid size-9 shrink-0 place-items-center rounded-xl bg-sidebar-primary text-sidebar-primary-foreground shadow-sm">
              <Telescope className="size-5" aria-hidden="true" />
            </div>
            <div className="min-w-0 group-data-[collapsible=icon]:hidden">
              <p className="truncate text-sm font-semibold tracking-tight">
                세계 관측소
              </p>
              <p className="truncate text-xs text-sidebar-foreground/55">
                개인 연구실 · 전체 MVP
              </p>
            </div>
          </div>
        </SidebarHeader>
        <SidebarSeparator />
        <SidebarContent>
          <SidebarGroup className="px-2 pt-4">
            <SidebarGroupLabel>관측 순환</SidebarGroupLabel>
            <SidebarGroupContent>
              <SidebarMenu>
                {navItems.map((item) => (
                  <SidebarMenuItem key={item.id}>
                    <SidebarMenuButton
                      isActive={section === item.id}
                      aria-label={`${item.label} — ${item.description}`}
                      onClick={() => navigate(item.id)}
                      className="h-11 px-3"
                    >
                      <item.icon aria-hidden="true" />
                      <span className="flex min-w-0 flex-col leading-tight">
                        <span>{item.label}</span>
                        <span className="truncate text-[11px] font-normal opacity-55">
                          {item.description}
                        </span>
                      </span>
                    </SidebarMenuButton>
                    <SidebarMenuBadge>
                      {Math.max(0, counts[item.id])}
                    </SidebarMenuBadge>
                  </SidebarMenuItem>
                ))}
              </SidebarMenu>
            </SidebarGroupContent>
          </SidebarGroup>

          <SidebarGroup className="mt-3 px-2">
            <SidebarGroupLabel>추적 중인 흐름</SidebarGroupLabel>
            <SidebarGroupContent>
              <div className="space-y-2 px-2 group-data-[collapsible=icon]:hidden">
                {data.themes
                  .filter((theme) =>
                    workspace.trackedThemeIds.includes(theme.id),
                  )
                  .map((theme) => (
                    <button
                      type="button"
                      key={theme.id}
                      aria-label={`${theme.name} 흐름 열기`}
                      onClick={() => navigate('world', theme.id)}
                      className="w-full rounded-lg border border-sidebar-border bg-sidebar-accent/60 p-3 text-left transition-colors hover:bg-sidebar-accent"
                    >
                      <div className="mb-2 flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium">
                          {theme.name}
                        </span>
                        <span className="text-xs text-sidebar-primary">
                          {theme.state}
                        </span>
                      </div>
                      <div className="h-1.5 overflow-hidden rounded-full bg-sidebar-border">
                        <div
                          className="h-full rounded-full bg-sidebar-primary"
                          style={{ width: `${theme.velocity}%` }}
                        />
                      </div>
                    </button>
                  ))}
                {workspace.trackedThemeIds.length === 0 ? (
                  <p className="rounded-lg border border-dashed border-sidebar-border p-3 text-xs leading-5 text-sidebar-foreground/60">
                    World에서 흐름을 추적하면 여기에 고정됩니다.
                  </p>
                ) : null}
              </div>
            </SidebarGroupContent>
          </SidebarGroup>
        </SidebarContent>

        <SidebarFooter className="p-3">
          <button
            type="button"
            onClick={() => setCaptureOpen(true)}
            className="flex w-full items-center gap-3 rounded-lg border border-sidebar-border bg-sidebar-accent/55 p-3 text-left transition hover:bg-sidebar-accent group-data-[collapsible=icon]:justify-center group-data-[collapsible=icon]:px-2"
          >
            <NotebookPen className="size-4 shrink-0 text-sidebar-primary" />
            <span className="group-data-[collapsible=icon]:hidden">
              <span className="block text-xs font-medium">빠른 기록</span>
              <span className="mt-0.5 block text-[11px] text-sidebar-foreground/55">
                생각이 사라지기 전에
              </span>
            </span>
          </button>
        </SidebarFooter>
        <SidebarRail aria-label="사이드바 접기" title="사이드바 접기" />
      </Sidebar>

      <SidebarInset>
        <header className="sticky top-0 z-30 border-b bg-background/90 backdrop-blur-xl">
          <div className="flex h-16 items-center gap-3 px-4 sm:px-6 lg:px-8">
            <SidebarTrigger aria-label="메뉴 열기" className="md:hidden" />
            <Button
              variant="ghost"
              size="icon-sm"
              className="hidden md:inline-flex"
              aria-label="사이드바 접기"
              onClick={toggleSidebar}
            >
              <Menu />
            </Button>
            <div className="min-w-0 flex-1">
              <h1 className="truncate text-base font-semibold sm:text-lg">
                {sectionCopy[section].title}
              </h1>
              <p className="hidden truncate text-xs text-muted-foreground sm:block">
                {sectionCopy[section].description}
              </p>
            </div>
            <Badge
              variant="outline"
              className="hidden border-amber-300 bg-amber-50 text-amber-900 sm:inline-flex"
            >
              대표 데이터
            </Badge>
            <span className="hidden text-xs text-muted-foreground lg:inline">
              {formatGeneratedAt(data.generatedAt)} KST 생성
            </span>
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label="전체 검색"
              onClick={() => setSearchOpen(true)}
            >
              <Search />
            </Button>
            <Button
              variant="outline"
              size="sm"
              className="hidden gap-2 sm:inline-flex"
              onClick={() => void refreshSnapshot()}
              disabled={refreshing}
            >
              <RefreshCw className={refreshing ? 'animate-spin' : ''} />
              새로고침
            </Button>
          </div>
          <div className="border-t border-amber-200/80 bg-amber-50 px-4 py-2 text-center text-xs leading-5 text-amber-950 sm:hidden">
            대표 데이터 · 가격과 일정은 실사용 금지
          </div>
        </header>

        <main
          id="main-content"
          className="min-h-[calc(100svh-4rem)] px-4 py-6 sm:px-6 lg:px-8 lg:py-8"
        >
          <div className="mx-auto w-full max-w-[1540px]">
            {section === 'today' ? (
              <TodayView
                data={data}
                workspace={workspace}
                onOpenSignal={(id) => setDetail({ type: 'signal', id })}
                onMark={markSignal}
                onToggleSaved={toggleSaved}
                onComplete={completeMorning}
                onReopen={() =>
                  commit(
                    (current) => ({ ...current, morningCompleted: false }),
                    '오늘의 관측을 다시 열었습니다.',
                    {
                      action: 'morning_completed',
                      entityId: data.observationDate,
                      payload: { completed: false },
                    },
                  )
                }
                onNavigate={navigate}
              />
            ) : null}

            {section === 'world' ? (
              <WorldView
                data={data}
                selectedId={selectedThemeId}
                trackedIds={workspace.trackedThemeIds}
                onSelect={setSelectedThemeId}
                onToggleTracking={toggleThemeTracking}
                onNavigate={navigate}
              />
            ) : null}

            {section === 'market' ? (
              <MarketView
                data={data}
                selectedThemeId={selectedThemeId}
                savedIds={workspace.savedIds}
                onSelectTheme={setSelectedThemeId}
                onOpenCompany={(id) => setDetail({ type: 'company', id })}
                onToggleSaved={toggleSaved}
                onNavigate={navigate}
              />
            ) : null}

            {section === 'field' ? (
              <FieldView
                data={data}
                selectedId={selectedEventId}
                workspace={workspace}
                onSelect={setSelectedEventId}
                onAdvance={advanceEvent}
                onAddNote={addFieldNote}
                onNavigate={navigate}
              />
            ) : null}

            {section === 'journal' ? (
              <JournalView
                data={data}
                selectedId={selectedThesisId}
                workspace={workspace}
                onSelect={setSelectedThesisId}
                onAddRevision={addThesisRevision}
                onCapture={() => setCaptureOpen(true)}
                onNavigate={navigate}
              />
            ) : null}
          </div>
        </main>
      </SidebarInset>

      <div
        aria-live="polite"
        className="fixed bottom-4 left-1/2 z-50 max-w-[calc(100%-2rem)] -translate-x-1/2 rounded-full border bg-slate-950 px-4 py-2 text-center text-xs font-medium text-white shadow-xl md:left-auto md:right-5 md:translate-x-0"
      >
        {notice}
      </div>

      <DetailSheet
        detail={detail}
        data={data}
        workspace={workspace}
        onClose={() => setDetail(null)}
        onMark={markSignal}
        onToggleSaved={toggleSaved}
        onNavigate={(next, id) => {
          setDetail(null);
          navigate(next, id);
        }}
      />

      <SearchDialog
        open={searchOpen}
        onOpenChange={setSearchOpen}
        data={data}
        onNavigate={navigate}
        onSelectThesis={setSelectedThesisId}
      />

      <QuickCaptureDialog
        open={captureOpen}
        onOpenChange={setCaptureOpen}
        onSave={addQuickNote}
      />
    </>
  );
}

function PageLead({
  eyebrow,
  title,
  children,
  actions,
}: {
  eyebrow: string;
  title: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="mb-6 flex flex-col justify-between gap-4 border-b pb-5 lg:flex-row lg:items-end">
      <div className="max-w-3xl">
        <p className="mb-2 text-xs font-semibold uppercase tracking-[0.16em] text-primary">
          {eyebrow}
        </p>
        <h2 className="text-2xl font-semibold tracking-[-0.025em] sm:text-3xl">
          {title}
        </h2>
        <div className="mt-2 text-sm leading-6 text-muted-foreground sm:text-base">
          {children}
        </div>
      </div>
      {actions ? (
        <div className="flex shrink-0 flex-wrap gap-2">{actions}</div>
      ) : null}
    </div>
  );
}

function SampleNotice({ data }: { data: DashboardSnapshot }) {
  return (
    <div className="mb-5 flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50/85 p-4 text-sm leading-6 text-amber-950">
      <ShieldAlert
        className="mt-0.5 size-5 shrink-0 text-amber-700"
        aria-hidden="true"
      />
      <div>
        <p className="font-semibold">
          현재 화면은 전체 흐름을 시험하는 대표 데이터입니다.
        </p>
        <p className="text-amber-900/80">{data.disclaimer}</p>
      </div>
    </div>
  );
}

function TodayView({
  data,
  workspace,
  onOpenSignal,
  onMark,
  onToggleSaved,
  onComplete,
  onReopen,
  onNavigate,
}: {
  data: DashboardSnapshot;
  workspace: WorkspaceState;
  onOpenSignal: (id: string) => void;
  onMark: (id: string, mark: SignalMark) => void;
  onToggleSaved: (id: string) => void;
  onComplete: () => void;
  onReopen: () => void;
  onNavigate: (section: SectionKey, focusId?: string) => void;
}) {
  const reviewed = Object.keys(workspace.signalMarks).length;
  const progress = Math.round((reviewed / data.signals.length) * 100);

  return (
    <>
      <PageLead
        eyebrow={`${data.observationDate} Morning Brief`}
        title="오늘 세상에서 구조적으로 달라진 것"
        actions={
          <div className="min-w-48 rounded-lg border bg-card px-4 py-3">
            <div className="mb-2 flex items-center justify-between text-xs">
              <span className="font-medium">판단한 카드</span>
              <span className="tabular-nums text-muted-foreground">
                {reviewed} / {data.signals.length}
              </span>
            </div>
            <Progress
              value={progress}
              aria-label={`오늘의 관측 ${progress}% 완료`}
            />
          </div>
        }
      >
        많이 읽는 대신 핵심 변화, 시장의 반응, 반대 증거, 낯선 발견과 현장
        기회를 유한하게 봅니다.
      </PageLead>
      <SampleNotice data={data} />

      {workspace.morningCompleted ? (
        <Card className="mb-5 border-teal-300 bg-teal-50">
          <CardContent className="flex flex-col gap-4 p-5 sm:flex-row sm:items-center">
            <CheckCircle2 className="size-8 shrink-0 text-teal-700" />
            <div className="flex-1">
              <h3 className="font-semibold text-teal-950">
                오늘의 관측을 마쳤습니다.
              </h3>
              <p className="mt-1 text-sm leading-6 text-teal-800">
                중요{' '}
                {
                  Object.values(workspace.signalMarks).filter(
                    (value) => value === 'important',
                  ).length
                }
                개 · 추가 확인{' '}
                {
                  Object.values(workspace.signalMarks).filter(
                    (value) => value === 'verify',
                  ).length
                }
                개 · 빠른 기록 {workspace.quickNotes.length}개
              </p>
            </div>
            <Button
              variant="outline"
              className="border-teal-300 bg-white text-teal-900"
              onClick={onReopen}
            >
              다시 열기
            </Button>
          </CardContent>
        </Card>
      ) : null}

      <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_330px]">
        <section aria-labelledby="brief-list-title" className="min-w-0">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 id="brief-list-title" className="text-lg font-semibold">
              오늘의 6가지 관측
            </h3>
            <span className="text-xs text-muted-foreground">
              무한 스크롤 없음
            </span>
          </div>
          <div className="space-y-3">
            {data.signals.map((signal, index) => {
              const mark = workspace.signalMarks[signal.id];
              const saved = workspace.savedIds.includes(signal.id);
              return (
                <Card
                  key={signal.id}
                  className={
                    mark
                      ? 'border-primary/30'
                      : 'transition hover:border-primary/25 hover:shadow-sm'
                  }
                >
                  <CardHeader className="gap-3 p-5 sm:p-6">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs text-muted-foreground">
                        0{index + 1}
                      </span>
                      <Badge variant="outline" className="bg-muted/70">
                        {signal.role}
                      </Badge>
                      <Badge
                        variant="outline"
                        className={stateBadgeClass(signal.state)}
                      >
                        {signal.state}
                      </Badge>
                      {mark ? (
                        <span className="ml-auto flex items-center gap-1 text-xs font-medium text-primary">
                          <Check className="size-3.5" />
                          {mark === 'important'
                            ? '중요'
                            : mark === 'verify'
                              ? '확인 필요'
                              : '관련 낮음'}
                        </span>
                      ) : null}
                    </div>
                    <div>
                      <CardTitle className="text-xl leading-snug tracking-[-0.02em] sm:text-2xl">
                        {signal.title}
                      </CardTitle>
                      <CardDescription className="mt-3 text-base leading-7">
                        {signal.change}
                      </CardDescription>
                    </div>
                    <div className="grid gap-3 rounded-xl bg-muted/55 p-4 sm:grid-cols-2">
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                          왜 오늘 골랐나
                        </p>
                        <p className="mt-1 text-sm leading-6">
                          {signal.whySelected}
                        </p>
                      </div>
                      <div>
                        <p className="text-xs font-semibold uppercase tracking-[0.12em] text-muted-foreground">
                          연결 흐름
                        </p>
                        <button
                          type="button"
                          onClick={() => onNavigate('world', signal.themeId)}
                          className="mt-1 inline-flex items-center gap-1 text-left text-sm font-medium text-primary hover:underline"
                        >
                          {signal.themeName}
                          <ArrowUpRight className="size-3.5" />
                        </button>
                      </div>
                    </div>
                  </CardHeader>
                  <CardFooter className="flex flex-col gap-3 border-t bg-muted/25 px-5 py-3 sm:flex-row sm:items-center sm:px-6">
                    <div className="flex flex-1 flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span className="flex items-center gap-1">
                        <Clock3 className="size-3.5" />
                        {signal.updatedAt}
                      </span>
                      <span className="flex items-center gap-1">
                        <Link2 className="size-3.5" />
                        근거 {signal.evidence.length}개
                      </span>
                      <span>확신 {signal.confidence}%</span>
                    </div>
                    <div className="flex w-full flex-wrap gap-1.5 sm:w-auto">
                      <Button
                        size="sm"
                        variant={mark === 'important' ? 'default' : 'ghost'}
                        onClick={() => onMark(signal.id, 'important')}
                      >
                        <ThumbsUp />
                        중요
                      </Button>
                      <Button
                        size="sm"
                        variant={mark === 'verify' ? 'secondary' : 'ghost'}
                        onClick={() => onMark(signal.id, 'verify')}
                      >
                        <HelpCircle />
                        확인
                      </Button>
                      <Button
                        size="sm"
                        variant={mark === 'irrelevant' ? 'secondary' : 'ghost'}
                        onClick={() => onMark(signal.id, 'irrelevant')}
                      >
                        <ThumbsDown />
                        낮음
                      </Button>
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={saved ? '저장 해제' : '저장'}
                        onClick={() => onToggleSaved(signal.id)}
                      >
                        {saved ? <BookmarkCheck /> : <Bookmark />}
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onOpenSignal(signal.id)}
                      >
                        근거 보기
                        <ChevronRight />
                      </Button>
                    </div>
                  </CardFooter>
                </Card>
              );
            })}
          </div>

          <div className="mt-5 flex flex-col justify-between gap-4 rounded-xl border border-dashed border-primary/35 bg-card p-5 sm:flex-row sm:items-center">
            <div>
              <p className="font-semibold">오늘의 열린 질문</p>
              <p className="mt-1 text-sm leading-6 text-muted-foreground">
                AI로 빠르게 이해한 느낌을 실제 능력과 구분할 가장 작은 현실
                실험은 무엇인가?
              </p>
            </div>
            <Button
              className="shrink-0 gap-2"
              onClick={onComplete}
              disabled={workspace.morningCompleted}
            >
              <CheckCircle2 />
              오늘은 여기까지
            </Button>
          </div>
        </section>

        <aside className="space-y-4 xl:sticky xl:top-24">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-base">
                <Activity className="size-4 text-primary" />
                수집 상태
              </CardTitle>
              <CardDescription>
                실제 연결과 예시 상태를 섞어 보이지 않습니다.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {data.sources.map((source) => (
                <div
                  key={source.id}
                  className="flex items-center gap-3 text-sm"
                >
                  <span
                    className={`size-2 rounded-full ${source.state === '정상 예시' ? 'bg-teal-500' : source.state === '확인 필요' ? 'bg-amber-500' : 'bg-slate-300'}`}
                  />
                  <span className="min-w-0 flex-1 truncate">{source.name}</span>
                  <span className="text-xs text-muted-foreground">
                    {source.state}
                  </span>
                </div>
              ))}
            </CardContent>
          </Card>

          <Card className="overflow-hidden bg-slate-950 text-white">
            <div className="h-1 bg-gradient-to-r from-teal-400 via-sky-400 to-amber-300" />
            <CardHeader>
              <CardTitle className="text-base text-white">
                한 바퀴 이어서 보기
              </CardTitle>
              <CardDescription className="text-slate-300">
                같은 흐름이 다음 화면에서 어떻게 달라지는지 확인합니다.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-2">
              {navItems.slice(1).map((item, index) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() =>
                    onNavigate(
                      item.id,
                      index === 0 ? 'ai-infrastructure' : undefined,
                    )
                  }
                  className="flex w-full items-center gap-3 rounded-lg border border-white/10 p-3 text-left text-sm transition hover:bg-white/5"
                >
                  <item.icon className="size-4 text-teal-200" />
                  <span className="flex-1">{item.label}</span>
                  <ChevronRight className="size-4 text-slate-500" />
                </button>
              ))}
            </CardContent>
          </Card>
        </aside>
      </div>
    </>
  );
}

function WorldView({
  data,
  selectedId,
  trackedIds,
  onSelect,
  onToggleTracking,
  onNavigate,
}: {
  data: DashboardSnapshot;
  selectedId: string;
  trackedIds: string[];
  onSelect: (id: string) => void;
  onToggleTracking: (id: string) => void;
  onNavigate: (section: SectionKey, focusId?: string) => void;
}) {
  const [filter, setFilter] = useState<'전체' | Theme['state']>('전체');
  const visible = data.themes.filter(
    (theme) => filter === '전체' || theme.state === filter,
  );
  const selected =
    data.themes.find((theme) => theme.id === selectedId) ??
    visible[0] ??
    data.themes[0];

  return (
    <>
      <PageLead
        eyebrow="WORLD MODEL"
        title="흩어진 뉴스를 살아 있는 구조로 묶기"
        actions={
          <div className="flex flex-wrap gap-2">
            {(['전체', '강화', '혼재', '등장', '약화'] as const).map(
              (state) => (
                <Button
                  key={state}
                  size="sm"
                  variant={filter === state ? 'default' : 'outline'}
                  onClick={() => setFilter(state)}
                >
                  {state}
                </Button>
              ),
            )}
          </div>
        }
      >
        각 흐름은 결론이 아니라 상태를 가진 가설입니다. 원인, 병목, 돈을 내는
        사람과 이익이 쌓이는 위치를 함께 봅니다.
      </PageLead>
      <SampleNotice data={data} />

      <div className="grid gap-5 xl:grid-cols-[360px_minmax(0,1fr)]">
        <section aria-label="세계 흐름 목록" className="space-y-3">
          {visible.map((theme) => {
            const active = selected?.id === theme.id;
            return (
              <button
                key={theme.id}
                type="button"
                onClick={() => onSelect(theme.id)}
                aria-pressed={active}
                className={`w-full rounded-xl border bg-card p-5 text-left transition ${active ? 'border-primary/50 shadow-md ring-1 ring-primary/10' : 'hover:border-primary/25 hover:shadow-sm'}`}
              >
                <div className="flex items-center gap-2">
                  <Badge
                    variant="outline"
                    className={stateBadgeClass(theme.state)}
                  >
                    {theme.state}
                  </Badge>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {theme.horizon}
                  </span>
                </div>
                <h3 className="mt-3 text-lg font-semibold">{theme.name}</h3>
                <p className="mt-2 line-clamp-3 text-sm leading-6 text-muted-foreground">
                  {theme.interpretation}
                </p>
                <div className="mt-4 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <span className="text-muted-foreground">변화 속도</span>
                    <p className="mt-1 font-semibold tabular-nums">
                      {theme.velocity} / 100
                    </p>
                  </div>
                  <div>
                    <span className="text-muted-foreground">근거 균형</span>
                    <p className="mt-1 font-semibold tabular-nums">
                      {theme.evidenceFor} : {theme.evidenceAgainst}
                    </p>
                  </div>
                </div>
              </button>
            );
          })}
        </section>

        {selected ? (
          <section
            aria-labelledby="theme-detail-title"
            className="min-w-0 space-y-4"
          >
            <Card className="overflow-hidden">
              <div className="h-1 bg-gradient-to-r from-teal-700 via-sky-500 to-amber-400" />
              <CardHeader className="gap-4 p-5 sm:p-7">
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant="outline"
                    className={stateBadgeClass(selected.state)}
                  >
                    {selected.state}
                  </Badge>
                  <span className="text-xs text-muted-foreground">
                    마지막 신호 {selected.lastSignal}
                  </span>
                  <Button
                    size="sm"
                    variant={
                      trackedIds.includes(selected.id) ? 'secondary' : 'outline'
                    }
                    className="ml-auto"
                    onClick={() => onToggleTracking(selected.id)}
                  >
                    {trackedIds.includes(selected.id) ? (
                      <BookmarkCheck />
                    ) : (
                      <Bookmark />
                    )}
                    {trackedIds.includes(selected.id) ? '추적 중' : '추적하기'}
                  </Button>
                </div>
                <div>
                  <CardTitle
                    id="theme-detail-title"
                    className="text-2xl sm:text-3xl"
                  >
                    {selected.name}
                  </CardTitle>
                  <CardDescription className="mt-3 text-base leading-7">
                    {selected.interpretation}
                  </CardDescription>
                </div>
                <div className="rounded-xl border border-sky-200 bg-sky-50 p-4">
                  <p className="text-xs font-semibold uppercase tracking-[0.12em] text-sky-800">
                    이전과 달라진 점
                  </p>
                  <p className="mt-1 text-sm leading-6 text-sky-950">
                    {selected.changed}
                  </p>
                </div>
              </CardHeader>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2 text-lg">
                  <Network className="size-5 text-primary" />
                  구조 연결
                </CardTitle>
                <CardDescription>
                  화살표는 확정 인과가 아니라 현재 검증 중인 연결입니다.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <div className="grid gap-2 sm:grid-cols-2 2xl:grid-cols-3">
                  {selected.structure.map((node, index) => (
                    <div
                      key={node.label}
                      className="relative rounded-xl border bg-muted/30 p-4"
                    >
                      <p className="text-xs font-semibold uppercase tracking-[0.12em] text-primary">
                        {String(index + 1).padStart(2, '0')} · {node.label}
                      </p>
                      <p className="mt-2 text-sm leading-6">{node.value}</p>
                      {index < selected.structure.length - 1 ? (
                        <ArrowRight className="absolute -bottom-3 left-1/2 z-10 size-5 -translate-x-1/2 rounded-full border bg-background p-1 text-muted-foreground sm:hidden" />
                      ) : null}
                    </div>
                  ))}
                </div>
              </CardContent>
            </Card>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">신호 시간축</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  {selected.timeline.map((item) => (
                    <div
                      key={item.date + item.title}
                      className="grid grid-cols-[70px_14px_1fr] items-start gap-2 text-sm"
                    >
                      <span className="text-xs text-muted-foreground">
                        {item.date}
                      </span>
                      <span
                        className={`mt-1.5 size-2.5 rounded-full ${item.direction === '강화' ? 'bg-teal-500' : item.direction === '약화' ? 'bg-rose-500' : 'bg-sky-400'}`}
                      />
                      <span>{item.title}</span>
                    </div>
                  ))}
                </CardContent>
              </Card>
              <Card>
                <CardHeader>
                  <CardTitle className="text-base">아직 모르는 것</CardTitle>
                </CardHeader>
                <CardContent className="space-y-3">
                  {selected.unknowns.map((item) => (
                    <div key={item} className="flex gap-2 text-sm leading-6">
                      <HelpCircle className="mt-1 size-4 shrink-0 text-amber-600" />
                      <span>{item}</span>
                    </div>
                  ))}
                </CardContent>
              </Card>
            </div>

            <div className="grid gap-4 lg:grid-cols-2">
              <Card className="border-teal-200 bg-teal-50/55">
                <CardHeader>
                  <CardTitle className="text-base text-teal-950">
                    가치가 쌓일 후보
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm text-teal-900">
                  {selected.winners.map((item) => (
                    <p key={item}>+ {item}</p>
                  ))}
                </CardContent>
              </Card>
              <Card className="border-rose-200 bg-rose-50/55">
                <CardHeader>
                  <CardTitle className="text-base text-rose-950">
                    압박받을 후보
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-2 text-sm text-rose-900">
                  {selected.pressure.map((item) => (
                    <p key={item}>− {item}</p>
                  ))}
                </CardContent>
              </Card>
            </div>

            <div className="flex flex-wrap gap-2 rounded-xl border bg-card p-4">
              <Button onClick={() => onNavigate('market', selected.id)}>
                <LineChart />
                시장 기대 확인
              </Button>
              <Button
                variant="outline"
                onClick={() => onNavigate('field', selected.eventIds[0])}
              >
                <MapPin />
                현장에서 확인
              </Button>
              <Button
                variant="outline"
                onClick={() => onNavigate('journal', selected.thesisIds[0])}
              >
                <BookOpen />
                가설 기록 보기
              </Button>
            </div>
          </section>
        ) : null}
      </div>
    </>
  );
}

function MarketView({
  data,
  selectedThemeId,
  savedIds,
  onSelectTheme,
  onOpenCompany,
  onToggleSaved,
  onNavigate,
}: {
  data: DashboardSnapshot;
  selectedThemeId: string;
  savedIds: string[];
  onSelectTheme: (id: string) => void;
  onOpenCompany: (id: string) => void;
  onToggleSaved: (id: string) => void;
  onNavigate: (section: SectionKey, focusId?: string) => void;
}) {
  const selectedTheme =
    data.themes.find((theme) => theme.id === selectedThemeId) ?? data.themes[0];
  const companies = data.companies.filter(
    (company) => company.themeId === selectedTheme.id,
  );

  return (
    <>
      <PageLead
        eyebrow="MARKET LENS"
        title="좋은 산업과 좋은 가격은 같은 말이 아니다"
        actions={
          <div className="flex gap-2">
            {data.themes.map((theme) => (
              <Button
                key={theme.id}
                size="sm"
                variant={theme.id === selectedTheme.id ? 'default' : 'outline'}
                onClick={() => onSelectTheme(theme.id)}
              >
                {theme.name}
              </Button>
            ))}
          </div>
        }
      >
        값 자체보다 기간별 변화와 시장이 이미 기대하는 정도를 봅니다. 매수·매도
        추천은 하지 않습니다.
      </PageLead>
      <SampleNotice data={data} />

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-5">
        {data.metrics.map((metric) => (
          <Card key={metric.id} className="shadow-none">
            <CardHeader className="p-4 pb-2">
              <CardDescription>{metric.label}</CardDescription>
              <CardTitle className="text-xl">{metric.value}</CardTitle>
            </CardHeader>
            <CardContent className="p-4 pt-1">
              <div className="flex gap-3 text-xs">
                <span
                  className={
                    metric.tone === 'up'
                      ? 'text-rose-700'
                      : metric.tone === 'down'
                        ? 'text-sky-700'
                        : 'text-muted-foreground'
                  }
                >
                  일 {metric.day}
                </span>
                <span className="text-muted-foreground">월 {metric.month}</span>
              </div>
              <p className="mt-3 text-xs leading-5 text-muted-foreground">
                {metric.reading}
              </p>
            </CardContent>
          </Card>
        ))}
      </div>

      <div className="mt-5 grid gap-5 xl:grid-cols-[minmax(0,1.1fr)_minmax(360px,.9fr)]">
        <Card>
          <CardHeader>
            <CardTitle className="flex items-center gap-2 text-lg">
              <BarChart3 className="size-5 text-primary" />
              기대와 실적 증거의 간격
            </CardTitle>
            <CardDescription>
              {selectedTheme.name} · 내부 대표 점수, 투자 데이터 아님
            </CardDescription>
          </CardHeader>
          <CardContent className="h-[310px] pt-2">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart
                data={data.marketSeries}
                margin={{ top: 10, right: 8, left: -18, bottom: 0 }}
              >
                <defs>
                  <linearGradient
                    id="expectationFill"
                    x1="0"
                    y1="0"
                    x2="0"
                    y2="1"
                  >
                    <stop offset="5%" stopColor="#0f766e" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#0f766e" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <CartesianGrid
                  strokeDasharray="3 3"
                  vertical={false}
                  stroke="#d9e2df"
                />
                <XAxis
                  dataKey="period"
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                />
                <YAxis
                  domain={[0, 100]}
                  tickLine={false}
                  axisLine={false}
                  fontSize={12}
                />
                <Tooltip
                  contentStyle={{
                    borderRadius: 12,
                    border: '1px solid #d8e1df',
                    fontSize: 12,
                  }}
                />
                <Area
                  type="monotone"
                  dataKey="expectation"
                  name="시장 기대"
                  stroke="#0f766e"
                  fill="url(#expectationFill)"
                  strokeWidth={2.5}
                />
                <Area
                  type="monotone"
                  dataKey="evidence"
                  name="실적 증거"
                  stroke="#d29a2e"
                  fill="transparent"
                  strokeWidth={2.5}
                />
              </AreaChart>
            </ResponsiveContainer>
          </CardContent>
        </Card>

        <Card className="bg-slate-950 text-white">
          <CardHeader>
            <CardTitle className="text-lg text-white">현재 읽기</CardTitle>
            <CardDescription className="text-slate-300">
              확정 결론이 아니라 다음 확인 순서
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-4">
            {[
              ['세상의 변화', selectedTheme.interpretation],
              ['기업의 현실', '수주, 가동률, 마진과 현금흐름으로 별도 확인'],
              ['시장의 기대', '대표 점수에서 기대가 근거보다 빠른 구간'],
              ['가격 질문', '낙관이 이미 얼마만큼 반영됐는지 아직 미확정'],
            ].map(([label, value]) => (
              <div
                key={label}
                className="grid grid-cols-[100px_1fr] gap-3 border-b border-white/10 pb-3 last:border-0"
              >
                <span className="text-xs font-semibold text-teal-200">
                  {label}
                </span>
                <span className="text-sm leading-6 text-slate-200">
                  {value}
                </span>
              </div>
            ))}
          </CardContent>
        </Card>
      </div>

      <Tabs defaultValue="companies" className="mt-5">
        <TabsList
          variant="line"
          className="w-full justify-start overflow-x-auto border-b pb-1"
        >
          <TabsTrigger value="companies">기업 관찰</TabsTrigger>
          <TabsTrigger value="chain">가치사슬</TabsTrigger>
          <TabsTrigger value="thesis">투자 가설</TabsTrigger>
        </TabsList>
        <TabsContent value="companies" className="pt-4">
          {companies.length ? (
            <div className="grid gap-3 lg:grid-cols-2 2xl:grid-cols-3">
              {companies.map((company) => (
                <CompanyCard
                  key={company.id}
                  company={company}
                  saved={savedIds.includes(company.id)}
                  onOpen={() => onOpenCompany(company.id)}
                  onSave={() => onToggleSaved(company.id)}
                />
              ))}
            </div>
          ) : (
            <EmptyState
              icon={<Eye />}
              title="아직 연결한 관찰 기업이 없습니다"
              description="이 흐름의 돈이 어디에 쌓이는지 확인한 뒤 기업을 연결합니다."
            />
          )}
        </TabsContent>
        <TabsContent value="chain" className="pt-4">
          <Card>
            <CardContent className="grid gap-3 p-5 md:grid-cols-3">
              {selectedTheme.structure.slice(0, 3).map((item, index) => (
                <div
                  key={item.label}
                  className="rounded-xl border bg-muted/30 p-4"
                >
                  <p className="text-xs font-semibold text-primary">
                    0{index + 1} · {item.label}
                  </p>
                  <p className="mt-2 text-sm leading-6">{item.value}</p>
                </div>
              ))}
            </CardContent>
          </Card>
        </TabsContent>
        <TabsContent value="thesis" className="pt-4">
          <Card>
            <CardHeader>
              <CardTitle className="text-lg">시장에 연결된 가설</CardTitle>
            </CardHeader>
            <CardContent>
              {data.theses
                .filter((thesis) => thesis.themeId === selectedTheme.id)
                .map((thesis) => (
                  <button
                    type="button"
                    key={thesis.id}
                    onClick={() => onNavigate('journal', thesis.id)}
                    className="flex w-full items-center gap-3 rounded-xl border p-4 text-left hover:border-primary/30"
                  >
                    <Lightbulb className="size-5 text-amber-600" />
                    <span className="flex-1">
                      <span className="block font-medium">{thesis.title}</span>
                      <span className="mt-1 block text-xs text-muted-foreground">
                        반증 조건 · {thesis.falsifier}
                      </span>
                    </span>
                    <ChevronRight className="size-4" />
                  </button>
                ))}
            </CardContent>
          </Card>
        </TabsContent>
      </Tabs>
    </>
  );
}

function CompanyCard({
  company,
  saved,
  onOpen,
  onSave,
}: {
  company: CompanyLens;
  saved: boolean;
  onOpen: () => void;
  onSave: () => void;
}) {
  return (
    <Card>
      <CardHeader>
        <div className="flex items-start gap-3">
          <div className="grid size-10 place-items-center rounded-lg bg-muted">
            <ServerCog className="size-5 text-primary" />
          </div>
          <div className="min-w-0 flex-1">
            <CardTitle className="text-lg">{company.name}</CardTitle>
            <CardDescription>{company.role}</CardDescription>
          </div>
          <Badge
            variant="outline"
            className={stateBadgeClass(company.expectation)}
          >
            {company.expectation}
          </Badge>
        </div>
      </CardHeader>
      <CardContent>
        <p className="text-sm leading-6 text-muted-foreground">
          {company.change}
        </p>
        <div className="mt-4 rounded-lg bg-muted/55 p-3 text-sm">
          <span className="font-medium">돈을 내는 곳</span>
          <p className="mt-1 text-muted-foreground">{company.payer}</p>
        </div>
      </CardContent>
      <CardFooter className="gap-2 border-t bg-muted/20 px-5 py-3">
        <Button size="sm" variant="outline" onClick={onOpen}>
          연구 카드 열기
          <ArrowUpRight />
        </Button>
        <Button
          size="sm"
          variant="ghost"
          aria-label={saved ? '관찰 목록에서 제거' : '관찰 목록에 저장'}
          onClick={onSave}
        >
          {saved ? <BookmarkCheck /> : <Bookmark />}
        </Button>
      </CardFooter>
    </Card>
  );
}

function FieldView({
  data,
  selectedId,
  workspace,
  onSelect,
  onAdvance,
  onAddNote,
  onNavigate,
}: {
  data: DashboardSnapshot;
  selectedId: string;
  workspace: WorkspaceState;
  onSelect: (id: string) => void;
  onAdvance: (id: string) => void;
  onAddNote: (eventId: string, kind: NoteKind, text: string) => boolean;
  onNavigate: (section: SectionKey, focusId?: string) => void;
}) {
  const [region, setRegion] = useState('전체');
  const [noteKind, setNoteKind] = useState<NoteKind>('직접 봄');
  const [noteText, setNoteText] = useState('');
  const selected =
    data.events.find((event) => event.id === selectedId) ?? data.events[0];
  const visible = data.events.filter(
    (event) => region === '전체' || event.region === region,
  );
  const stage = workspace.eventStages[selected.id] ?? 0;
  const notes = workspace.fieldNotes[selected.id] ?? [];

  return (
    <>
      <PageLead
        eyebrow="FIELD LOOP"
        title="인터넷의 가설을 현실 앞에 가져가기"
        actions={
          <div className="flex gap-2">
            {['전체', '서울', '경기'].map((item) => (
              <Button
                key={item}
                size="sm"
                variant={region === item ? 'default' : 'outline'}
                onClick={() => setRegion(item)}
              >
                {item}
              </Button>
            ))}
          </div>
        }
      >
        행사를 찾는 것으로 끝내지 않고 참관 조건을 확인하고, 질문을 준비하고,
        현장에서 본 것과 들은 것을 구분해 남깁니다.
      </PageLead>
      <SampleNotice data={data} />

      <div className="grid gap-5 xl:grid-cols-[380px_minmax(0,1fr)]">
        <section aria-label="행사 후보 목록" className="space-y-3">
          {visible.map((event) => {
            const active = event.id === selected.id;
            const eventStage = workspace.eventStages[event.id] ?? 0;
            return (
              <button
                key={event.id}
                type="button"
                onClick={() => onSelect(event.id)}
                aria-pressed={active}
                className={`w-full rounded-xl border bg-card p-5 text-left transition ${active ? 'border-primary/50 ring-1 ring-primary/10' : 'hover:border-primary/25'}`}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge
                    variant="outline"
                    className={stateBadgeClass(event.urgency)}
                  >
                    {event.urgency}
                  </Badge>
                  <span className="ml-auto text-xs text-muted-foreground">
                    {fieldStages[eventStage]}
                  </span>
                </div>
                <h3 className="mt-3 text-lg font-semibold">{event.name}</h3>
                <p className="mt-1 text-sm text-muted-foreground">
                  {event.category}
                </p>
                <div className="mt-4 space-y-2 text-sm">
                  <p className="flex gap-2">
                    <CalendarDays className="mt-0.5 size-4 shrink-0 text-primary" />
                    {event.dateLabel}
                  </p>
                  <p className="flex gap-2">
                    <MapPin className="mt-0.5 size-4 shrink-0 text-primary" />
                    {event.place}
                  </p>
                </div>
              </button>
            );
          })}
        </section>

        <section className="min-w-0 space-y-4">
          <Card className="overflow-hidden">
            <div className="h-1 bg-gradient-to-r from-teal-700 to-amber-400" />
            <CardHeader className="gap-4 p-5 sm:p-7">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline">{selected.category}</Badge>
                <Badge
                  variant="outline"
                  className={stateBadgeClass(selected.verification)}
                >
                  {selected.verification}
                </Badge>
                <span className="text-xs text-muted-foreground">
                  마지막 확인 · {selected.verifiedAt}
                </span>
              </div>
              <div>
                <CardTitle className="text-2xl sm:text-3xl">
                  {selected.name}
                </CardTitle>
                <CardDescription className="mt-2 text-base">
                  {selected.place} · {selected.dateLabel}
                </CardDescription>
              </div>
              <div className="grid gap-3 rounded-xl border bg-muted/35 p-4 md:grid-cols-3">
                <div>
                  <p className="text-xs font-semibold text-muted-foreground">
                    참관 가능성
                  </p>
                  <p className="mt-1 text-sm">{selected.attendance}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground">
                    비용
                  </p>
                  <p className="mt-1 text-sm">{selected.price}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-muted-foreground">
                    등록
                  </p>
                  <p className="mt-1 text-sm">{selected.registration}</p>
                </div>
              </div>
              <div className="flex gap-2 rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm leading-6 text-amber-950">
                <AlertTriangle className="mt-1 size-4 shrink-0" />
                {selected.uncertainty}
              </div>
            </CardHeader>
          </Card>

          <Card>
            <CardHeader>
              <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
                <div>
                  <CardTitle className="text-lg">현장 미션 진행</CardTitle>
                  <CardDescription>
                    발견에서 회고까지 한 줄로 보존합니다.
                  </CardDescription>
                </div>
                <Button
                  onClick={() => onAdvance(selected.id)}
                  disabled={stage >= fieldStages.length - 1}
                >
                  {stage >= fieldStages.length - 1 ? (
                    <CheckCircle2 />
                  ) : (
                    <ArrowRight />
                  )}
                  {stage >= fieldStages.length - 1
                    ? '회고 완료'
                    : `다음: ${fieldStages[stage + 1]}`}
                </Button>
              </div>
            </CardHeader>
            <CardContent>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
                {fieldStages.map((item, index) => (
                  <div
                    key={item}
                    className={`rounded-lg border px-2 py-3 text-center text-xs font-medium ${index < stage ? 'border-teal-200 bg-teal-50 text-teal-800' : index === stage ? 'border-primary bg-primary text-primary-foreground' : 'bg-muted/30 text-muted-foreground'}`}
                  >
                    {index < stage ? (
                      <Check className="mx-auto mb-1 size-3.5" />
                    ) : (
                      <CircleDot className="mx-auto mb-1 size-3.5" />
                    )}
                    {item}
                  </div>
                ))}
              </div>
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">
                  이번 방문에서 확인할 것
                </CardTitle>
                <CardDescription>{selected.purpose}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                {selected.questions.map((question, index) => (
                  <div
                    key={question}
                    className="flex gap-3 rounded-lg border p-3 text-sm leading-6"
                  >
                    <span className="font-mono text-xs text-primary">
                      0{index + 1}
                    </span>
                    <span>{question}</span>
                  </div>
                ))}
                <Button
                  variant="outline"
                  className="w-full"
                  onClick={() => onNavigate('world', selected.themeId)}
                >
                  <Globe2 />
                  연결된 흐름 보기
                </Button>
              </CardContent>
            </Card>

            <Card>
              <CardHeader>
                <CardTitle className="text-lg">모바일 현장 메모</CardTitle>
                <CardDescription>
                  무엇을 어떻게 알았는지 성격을 먼저 고릅니다.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <Select
                  value={noteKind}
                  onValueChange={(value) => setNoteKind(value as NoteKind)}
                >
                  <SelectTrigger className="w-full">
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
                  value={noteText}
                  onChange={(event) => setNoteText(event.target.value)}
                  placeholder="부스, 제품, 사람의 말과 내 해석을 섞지 않고 기록"
                  className="min-h-28"
                />
                <Button
                  className="w-full"
                  onClick={() => {
                    if (onAddNote(selected.id, noteKind, noteText))
                      setNoteText('');
                  }}
                >
                  <NotebookPen />
                  시간과 함께 저장
                </Button>
              </CardContent>
            </Card>
          </div>

          {notes.length ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-lg">저장된 현장 기록</CardTitle>
              </CardHeader>
              <CardContent className="space-y-3">
                {notes.map((note) => (
                  <div key={note.id} className="rounded-xl border p-4">
                    <div className="flex items-center gap-2">
                      <Badge variant="outline">{note.kind}</Badge>
                      <span className="text-xs text-muted-foreground">
                        {formatGeneratedAt(note.createdAt)} KST
                      </span>
                    </div>
                    <p className="mt-2 text-sm leading-6">{note.text}</p>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </section>
      </div>
    </>
  );
}

function JournalView({
  data,
  selectedId,
  workspace,
  onSelect,
  onAddRevision,
  onCapture,
  onNavigate,
}: {
  data: DashboardSnapshot;
  selectedId: string;
  workspace: WorkspaceState;
  onSelect: (id: string) => void;
  onAddRevision: (id: string, statement: string, confidence: number) => boolean;
  onCapture: () => void;
  onNavigate: (section: SectionKey, focusId?: string) => void;
}) {
  const [revisionOpen, setRevisionOpen] = useState(false);
  const [statement, setStatement] = useState('');
  const [confidence, setConfidence] = useState(55);
  const selected =
    data.theses.find((thesis) => thesis.id === selectedId) ?? data.theses[0];
  const revisions = [
    ...selected.revisions,
    ...(workspace.thesisRevisions[selected.id] ?? []),
  ];

  return (
    <>
      <PageLead
        eyebrow="DECISION JOURNAL"
        title="맞았는지가 아니라 어떻게 판단했는지 남기기"
        actions={
          <>
            <Button variant="outline" onClick={onCapture}>
              <Plus />
              빠른 기록
            </Button>
            <Button onClick={() => setRevisionOpen(true)}>
              <Lightbulb />새 가설 버전
            </Button>
          </>
        }
      >
        과거 판단을 현재 지식으로 덮어쓰지 않습니다. 결과와 과정의 품질을
        분리하고, 틀린 이유까지 다음 판단의 자산으로 만듭니다.
      </PageLead>

      <div className="grid gap-5 xl:grid-cols-[380px_minmax(0,1fr)]">
        <section aria-label="가설 목록" className="space-y-3">
          {data.theses.map((thesis) => {
            const active = thesis.id === selected.id;
            const localCount =
              workspace.thesisRevisions[thesis.id]?.length ?? 0;
            return (
              <button
                key={thesis.id}
                type="button"
                onClick={() => onSelect(thesis.id)}
                aria-pressed={active}
                className={`w-full rounded-xl border bg-card p-5 text-left transition ${active ? 'border-primary/50 ring-1 ring-primary/10' : 'hover:border-primary/25'}`}
              >
                <div className="flex items-center gap-2">
                  <Badge
                    variant="outline"
                    className={stateBadgeClass(thesis.status)}
                  >
                    {thesis.status}
                  </Badge>
                  <span className="ml-auto text-xs text-muted-foreground">
                    v{thesis.revisions.length + localCount}
                  </span>
                </div>
                <h3 className="mt-3 text-base font-semibold leading-6">
                  {thesis.title}
                </h3>
                <p className="mt-3 text-xs text-muted-foreground">
                  다음 검토 · {thesis.nextReview}
                </p>
              </button>
            );
          })}
          {workspace.quickNotes.length ? (
            <Card>
              <CardHeader>
                <CardTitle className="text-base">빠른 기록함</CardTitle>
                <CardDescription>
                  분류하기 전 생각 {workspace.quickNotes.length}개
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-2">
                {workspace.quickNotes.slice(0, 4).map((note) => (
                  <div key={note.id} className="rounded-lg border p-3">
                    <Badge variant="outline">{note.kind}</Badge>
                    <p className="mt-2 line-clamp-2 text-sm leading-5">
                      {note.text}
                    </p>
                  </div>
                ))}
              </CardContent>
            </Card>
          ) : null}
        </section>

        <section className="min-w-0 space-y-4">
          <Card className="overflow-hidden">
            <div className="h-1 bg-gradient-to-r from-amber-400 via-teal-600 to-sky-500" />
            <CardHeader className="gap-4 p-5 sm:p-7">
              <div className="flex flex-wrap items-center gap-2">
                <Badge
                  variant="outline"
                  className={stateBadgeClass(selected.status)}
                >
                  {selected.status}
                </Badge>
                <Badge variant="outline">기간 {selected.horizon}</Badge>
                <span className="text-xs text-muted-foreground">
                  다음 검토 {selected.nextReview}
                </span>
              </div>
              <CardTitle className="text-2xl leading-snug sm:text-3xl">
                {selected.title}
              </CardTitle>
              <div className="grid gap-3 md:grid-cols-2">
                <div className="rounded-xl border border-teal-200 bg-teal-50 p-4">
                  <p className="text-xs font-semibold text-teal-800">
                    성립 조건
                  </p>
                  <p className="mt-2 text-sm leading-6 text-teal-950">
                    {selected.premise}
                  </p>
                </div>
                <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
                  <p className="text-xs font-semibold text-rose-800">
                    반증 조건
                  </p>
                  <p className="mt-2 text-sm leading-6 text-rose-950">
                    {selected.falsifier}
                  </p>
                </div>
              </div>
            </CardHeader>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader>
                <CardTitle className="text-base">판단 과정 품질</CardTitle>
              </CardHeader>
              <CardContent className="text-sm leading-6 text-muted-foreground">
                {selected.processQuality}
              </CardContent>
            </Card>
            <Card>
              <CardHeader>
                <CardTitle className="text-base">현재 결과</CardTitle>
              </CardHeader>
              <CardContent className="text-sm leading-6 text-muted-foreground">
                {selected.outcome}
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardHeader>
              <div className="flex items-center justify-between gap-3">
                <div>
                  <CardTitle className="text-lg">가설 수정 이력</CardTitle>
                  <CardDescription>
                    최신 결론만 남기지 않고 바뀐 이유를 보존합니다.
                  </CardDescription>
                </div>
                <Button size="sm" onClick={() => setRevisionOpen(true)}>
                  <Plus />
                  버전 추가
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              {revisions.map((revision, index) => (
                <div
                  key={`${revision.version}-${revision.date}`}
                  className="relative grid gap-3 rounded-xl border p-4 sm:grid-cols-[110px_1fr]"
                >
                  <div>
                    <Badge variant="outline">v{revision.version}</Badge>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {revision.date}
                    </p>
                    <p className="mt-1 text-xs font-medium">
                      확신 {revision.confidence}%
                    </p>
                  </div>
                  <div>
                    <p className="text-sm font-medium leading-6">
                      {revision.statement}
                    </p>
                    <p className="mt-2 text-xs leading-5 text-muted-foreground">
                      수정 이유 · {revision.reason}
                    </p>
                  </div>
                  {index < revisions.length - 1 ? (
                    <div className="absolute -bottom-4 left-8 h-4 w-px bg-border" />
                  ) : null}
                </div>
              ))}
            </CardContent>
          </Card>

          <div className="flex flex-wrap gap-2 rounded-xl border bg-card p-4">
            <Button
              variant="outline"
              onClick={() => onNavigate('world', selected.themeId)}
            >
              <Globe2 />
              구조 다시 보기
            </Button>
            <Button
              variant="outline"
              onClick={() => onNavigate('market', selected.themeId)}
            >
              <LineChart />
              시장 기대 비교
            </Button>
          </div>
        </section>
      </div>

      <Dialog open={revisionOpen} onOpenChange={setRevisionOpen}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>새 가설 버전 추가</DialogTitle>
            <DialogDescription>
              이전 문장은 지우지 않습니다. 무엇이 바뀌었는지 현재 언어로 다시
              적어주세요.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <Textarea
              value={statement}
              onChange={(event) => setStatement(event.target.value)}
              className="min-h-32"
              placeholder="새 증거를 반영한 현재 가설"
            />
            <div>
              <div className="mb-2 flex justify-between text-sm">
                <span>현재 확신도</span>
                <strong>{confidence}%</strong>
              </div>
              <input
                type="range"
                min="0"
                max="100"
                value={confidence}
                onChange={(event) => setConfidence(Number(event.target.value))}
                className="w-full accent-teal-700"
                aria-label="현재 확신도"
              />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setRevisionOpen(false)}>
              취소
            </Button>
            <Button
              onClick={() => {
                if (onAddRevision(selected.id, statement, confidence)) {
                  setStatement('');
                  setRevisionOpen(false);
                }
              }}
            >
              버전으로 보존
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

function DetailSheet({
  detail,
  data,
  workspace,
  onClose,
  onMark,
  onToggleSaved,
  onNavigate,
}: {
  detail: DetailTarget;
  data: DashboardSnapshot;
  workspace: WorkspaceState;
  onClose: () => void;
  onMark: (id: string, mark: SignalMark) => void;
  onToggleSaved: (id: string) => void;
  onNavigate: (section: SectionKey, focusId?: string) => void;
}) {
  const signal =
    detail?.type === 'signal'
      ? data.signals.find((item) => item.id === detail.id)
      : undefined;
  const company =
    detail?.type === 'company'
      ? data.companies.find((item) => item.id === detail.id)
      : undefined;
  return (
    <Sheet
      open={detail !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <SheetContent
        side="right"
        className="w-full overflow-y-auto sm:max-w-xl lg:max-w-2xl"
      >
        <SheetHeader className="border-b p-5 pr-12">
          <SheetTitle>
            {signal?.title ?? company?.name ?? '상세 관측'}
          </SheetTitle>
        </SheetHeader>
        {signal ? (
          <div className="space-y-5 p-5">
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline">{signal.role}</Badge>
              <Badge
                variant="outline"
                className={stateBadgeClass(signal.state)}
              >
                {signal.state}
              </Badge>
              <Badge variant="outline">확신 {signal.confidence}%</Badge>
            </div>
            <div>
              <h3 className="font-semibold">무엇이 달라졌나</h3>
              <p className="mt-2 text-sm leading-7 text-muted-foreground">
                {signal.change}
              </p>
            </div>
            <div>
              <h3 className="mb-3 font-semibold">근거의 성격</h3>
              <div className="space-y-3">
                {signal.evidence.map((item) => (
                  <div
                    key={item.id}
                    className={`rounded-xl border p-4 ${evidenceTone[item.kind]}`}
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge
                        variant="outline"
                        className="border-current/20 bg-white/45"
                      >
                        {item.kind}
                      </Badge>
                      <span className="text-xs opacity-70">
                        {item.certainty} 확신 · {item.observedAt}
                      </span>
                    </div>
                    <h4 className="mt-3 font-semibold">{item.title}</h4>
                    <p className="mt-1 text-sm leading-6 opacity-85">
                      {item.detail}
                    </p>
                    <p className="mt-2 text-xs opacity-65">
                      출처 · {item.source}
                    </p>
                  </div>
                ))}
              </div>
            </div>
            <div className="rounded-xl border border-rose-200 bg-rose-50 p-4">
              <p className="text-xs font-semibold text-rose-800">
                가장 강한 반대 증거
              </p>
              <p className="mt-2 text-sm leading-6 text-rose-950">
                {signal.counterpoint}
              </p>
            </div>
            <div className="rounded-xl bg-slate-950 p-4 text-white">
              <p className="text-xs font-semibold text-teal-200">
                아직 답이 없는 질문
              </p>
              <p className="mt-2 text-sm leading-6 text-slate-200">
                {signal.question}
              </p>
            </div>
            <div className="grid gap-2 sm:grid-cols-2">
              <Button onClick={() => onMark(signal.id, 'important')}>
                <ThumbsUp />
                중요
              </Button>
              <Button
                variant="outline"
                onClick={() => onMark(signal.id, 'verify')}
              >
                <HelpCircle />
                추가 확인
              </Button>
              <Button
                variant="outline"
                onClick={() => onToggleSaved(signal.id)}
              >
                {workspace.savedIds.includes(signal.id) ? (
                  <BookmarkCheck />
                ) : (
                  <Bookmark />
                )}
                {workspace.savedIds.includes(signal.id) ? '저장됨' : '저장'}
              </Button>
              <Button
                variant="outline"
                onClick={() => onNavigate('world', signal.themeId)}
              >
                <Globe2 />
                구조 보기
              </Button>
            </div>
          </div>
        ) : null}
        {company ? (
          <div className="space-y-4 p-5">
            <div className="flex flex-wrap gap-2">
              <Badge variant="outline">{company.role}</Badge>
              <Badge
                variant="outline"
                className={stateBadgeClass(company.expectation)}
              >
                {company.expectation}
              </Badge>
            </div>
            {[
              ['기업의 현실', company.fundamentals],
              ['돈을 내는 곳', company.payer],
              ['마진이 쌓일 후보', company.marginPool],
              ['가격 질문', company.priceQuestion],
              ['내가 틀릴 위험', company.risk],
            ].map(([label, value]) => (
              <div key={label} className="rounded-xl border p-4">
                <p className="text-xs font-semibold uppercase tracking-[0.12em] text-primary">
                  {label}
                </p>
                <p className="mt-2 text-sm leading-6">{value}</p>
              </div>
            ))}
            <Button
              className="w-full"
              onClick={() =>
                onNavigate(
                  'journal',
                  data.themes.find((theme) => theme.id === company.themeId)
                    ?.thesisIds[0],
                )
              }
            >
              <BookOpen />
              연결된 가설 보기
            </Button>
          </div>
        ) : null}
      </SheetContent>
    </Sheet>
  );
}

function SearchDialog({
  open,
  onOpenChange,
  data,
  onNavigate,
  onSelectThesis,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  data: DashboardSnapshot;
  onNavigate: (section: SectionKey, focusId?: string) => void;
  onSelectThesis: (id: string) => void;
}) {
  const [query, setQuery] = useState('');
  const normalized = query.trim().toLowerCase();
  const results = normalized
    ? [
        ...data.themes
          .filter((item) =>
            `${item.name} ${item.tags.join(' ')}`
              .toLowerCase()
              .includes(normalized),
          )
          .map((item) => ({
            type: '세계 흐름',
            title: item.name,
            section: 'world' as SectionKey,
            id: item.id,
          })),
        ...data.events
          .filter((item) =>
            `${item.name} ${item.category}`.toLowerCase().includes(normalized),
          )
          .map((item) => ({
            type: '현장',
            title: item.name,
            section: 'field' as SectionKey,
            id: item.id,
          })),
        ...data.theses
          .filter((item) => item.title.toLowerCase().includes(normalized))
          .map((item) => ({
            type: '판단',
            title: item.title,
            section: 'journal' as SectionKey,
            id: item.id,
          })),
      ].slice(0, 8)
    : [];
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>전체 관측 검색</DialogTitle>
          <DialogDescription>
            흐름, 행사, 가설을 같은 언어로 찾습니다.
          </DialogDescription>
        </DialogHeader>
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="예: AI, 전력, 박람회"
        />
        <div className="max-h-80 space-y-2 overflow-y-auto">
          {normalized && results.length === 0 ? (
            <EmptyState
              icon={<Search />}
              title="검색 결과가 없습니다"
              description="실제 수집 연결 후 원문과 근거까지 검색할 예정입니다."
            />
          ) : (
            results.map((result) => (
              <button
                type="button"
                key={`${result.type}-${result.id}`}
                onClick={() => {
                  if (result.section === 'journal') onSelectThesis(result.id);
                  onNavigate(result.section, result.id);
                  onOpenChange(false);
                }}
                className="flex w-full items-center gap-3 rounded-lg border p-3 text-left hover:border-primary/30"
              >
                <Badge variant="outline">{result.type}</Badge>
                <span className="flex-1 text-sm font-medium">
                  {result.title}
                </span>
                <ChevronRight className="size-4" />
              </button>
            ))
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function QuickCaptureDialog({
  open,
  onOpenChange,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSave: (kind: QuickNote['kind'], text: string) => boolean;
}) {
  const [kind, setKind] = useState<QuickNote['kind']>('질문');
  const [text, setText] = useState('');
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>빠른 기록</DialogTitle>
          <DialogDescription>
            완성된 생각이 아니어도 됩니다. 무엇인지 구분하고 원문을 남깁니다.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <Select
            value={kind}
            onValueChange={(value) => setKind(value as QuickNote['kind'])}
          >
            <SelectTrigger className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {(
                ['질문', '메모', '현장 관찰', '가설'] as QuickNote['kind'][]
              ).map((item) => (
                <SelectItem key={item} value={item}>
                  {item}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Textarea
            value={text}
            onChange={(event) => setText(event.target.value)}
            className="min-h-36"
            placeholder="지금 놓치고 싶지 않은 생각"
          />
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            취소
          </Button>
          <Button
            onClick={() => {
              if (onSave(kind, text)) {
                setText('');
                onOpenChange(false);
              }
            }}
          >
            <NotebookPen />
            판단 기록함에 저장
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function EmptyState({
  icon,
  title,
  description,
}: {
  icon: ReactNode;
  title: string;
  description: string;
}) {
  return (
    <div className="grid min-h-48 place-items-center rounded-xl border border-dashed bg-muted/20 p-6 text-center">
      <div>
        <div className="mx-auto mb-3 grid size-10 place-items-center rounded-full bg-muted text-muted-foreground">
          {icon}
        </div>
        <h3 className="font-semibold">{title}</h3>
        <p className="mx-auto mt-2 max-w-sm text-sm leading-6 text-muted-foreground">
          {description}
        </p>
      </div>
    </div>
  );
}
