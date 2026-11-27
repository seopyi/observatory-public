import type { LucideIcon } from 'lucide-react';
import {
  BookOpenText,
  CalendarRange,
  ChartNoAxesCombined,
  Crosshair,
  House,
  Orbit,
} from 'lucide-react';

import type {
  DashboardSnapshot,
  EvidenceKind,
  Signal,
  ThesisRevision,
} from '@/lib/observatory';

export type SectionKey =
  | 'today'
  | 'observations'
  | 'world'
  | 'market'
  | 'field'
  | 'journal';
export type SignalMark = 'important' | 'verify' | 'irrelevant';
export type NoteKind =
  | '직접 봄'
  | '관계자에게 들음'
  | '홍보물 주장'
  | '나의 해석';

export type FieldNote = {
  id: string;
  kind: NoteKind;
  text: string;
  createdAt: string;
};

export type QuickNote = {
  id: string;
  kind: '질문' | '메모' | '현장 관찰' | '가설';
  text: string;
  createdAt: string;
};

export type SavedSignal = {
  id: string;
  title: string;
  source: string;
  themeName: string;
  question: string;
  url?: string;
  savedAt: string;
};

export type UserThesis = {
  id: string;
  title: string;
  statement: string;
  falsifier: string;
  themeId: string;
  confidence: number;
  createdAt: string;
  updatedAt: string;
};

export type MacroDirection = '상승' | '보합' | '하락' | '판단 보류';

export type MacroReview = {
  week: string;
  growth: MacroDirection;
  inflation: MacroDirection;
  rateOutlook: MacroDirection;
  dollar: MacroDirection;
  oil: MacroDirection;
  reason: string;
  savedAt: string;
};

export type ActionPayload = {
  action: string;
  entityId?: string;
  payload?: unknown;
};

export type QueuedAction = ActionPayload & {
  queueId: string;
  createdAt: string;
};

export type WorkspaceState = {
  version: 2;
  signalMarks: Record<string, SignalMark>;
  savedIds: string[];
  savedSignals: Record<string, SavedSignal>;
  trackedThemeIds: string[];
  eventStages: Record<string, number>;
  fieldNotes: Record<string, FieldNote[]>;
  thesisRevisions: Record<string, ThesisRevision[]>;
  quickNotes: QuickNote[];
  userTheses: UserThesis[];
  economicConsensus: Record<string, string>;
  macroReviews: Record<string, MacroReview>;
  morningCompletedDates: string[];
  pendingActions: QueuedAction[];
};

export type DetailTarget =
  | { type: 'signal'; id: string }
  | { type: 'company'; id: string }
  | null;

export type NavItem = {
  id: SectionKey;
  label: string;
  shortLabel: string;
  description: string;
  index: string;
  icon: LucideIcon;
};

export const STORAGE_KEY = 'world-observatory-workspace-v2';
export const LEGACY_STORAGE_KEY = 'world-observatory-workspace-v1';
export const fieldStages = ['발견', '검토', '등록', '준비', '방문', '회고'];

export const navItems: NavItem[] = [
  {
    id: 'today',
    label: '마이페이지',
    shortLabel: '오늘',
    description: '아리아 브리핑과 일정',
    index: '00',
    icon: House,
  },
  {
    id: 'observations',
    label: '오늘의 관측',
    shortLabel: '관측',
    description: '15분 브리핑',
    index: '01',
    icon: Crosshair,
  },
  {
    id: 'world',
    label: '세계 구조',
    shortLabel: '세계',
    description: '흐름과 연결',
    index: '02',
    icon: Orbit,
  },
  {
    id: 'market',
    label: '경제 흐름',
    shortLabel: '경제',
    description: '일정·숫자·시장 반응',
    index: '03',
    icon: ChartNoAxesCombined,
  },
  {
    id: 'field',
    label: '현장 레이더',
    shortLabel: '현장',
    description: '행사와 직접 관찰',
    index: '04',
    icon: CalendarRange,
  },
  {
    id: 'journal',
    label: '판단 기록',
    shortLabel: '기록',
    description: '질문과 가설',
    index: '05',
    icon: BookOpenText,
  },
];

export const sectionMeta: Record<
  SectionKey,
  { eyebrow: string; title: string; description: string }
> = {
  today: {
    eyebrow: 'ARIA BRIEFING',
    title: '마이페이지',
    description: '오늘의 일정과 할 일, 내게 필요한 변화를 모아 봅니다.',
  },
  observations: {
    eyebrow: 'DAILY INTELLIGENCE',
    title: '오늘의 관측',
    description: '중요한 변화만 판별하고 현실로 돌아갑니다.',
  },
  world: {
    eyebrow: 'STRUCTURAL MAP',
    title: '세계 구조',
    description: '사건을 원인·병목·돈·현실의 연결로 봅니다.',
  },
  market: {
    eyebrow: 'ECONOMIC FLOW',
    title: '경제 흐름',
    description: '발표 일정과 숫자, 시장 반응을 한 흐름으로 확인합니다.',
  },
  field: {
    eyebrow: 'FIELD RADAR',
    title: '현장 레이더',
    description: '온라인 가설을 행사와 사람 앞에서 검증합니다.',
  },
  journal: {
    eyebrow: 'DECISION MEMORY',
    title: '판단 기록',
    description: '결론보다 근거와 생각이 바뀐 과정을 남깁니다.',
  },
};

export const initialWorkspace: WorkspaceState = {
  version: 2,
  signalMarks: {},
  savedIds: [],
  savedSignals: {},
  trackedThemeIds: [],
  eventStages: {},
  fieldNotes: {},
  thesisRevisions: {},
  quickNotes: [],
  userTheses: [],
  economicConsensus: {},
  macroReviews: {},
  morningCompletedDates: [],
  pendingActions: [],
};

function recordOrEmpty<T>(value: unknown): Record<string, T> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, T>)
    : {};
}

export function restoreWorkspace(value: unknown): WorkspaceState {
  if (!value || typeof value !== 'object') return initialWorkspace;
  const raw = value as Partial<WorkspaceState> & { morningCompleted?: boolean };
  return {
    ...initialWorkspace,
    ...raw,
    version: 2,
    signalMarks: recordOrEmpty<SignalMark>(raw.signalMarks),
    savedIds: Array.isArray(raw.savedIds) ? raw.savedIds : [],
    savedSignals: recordOrEmpty<SavedSignal>(raw.savedSignals),
    trackedThemeIds: Array.isArray(raw.trackedThemeIds)
      ? raw.trackedThemeIds
      : [],
    eventStages: recordOrEmpty<number>(raw.eventStages),
    fieldNotes: recordOrEmpty<FieldNote[]>(raw.fieldNotes),
    thesisRevisions: recordOrEmpty<ThesisRevision[]>(raw.thesisRevisions),
    quickNotes: Array.isArray(raw.quickNotes) ? raw.quickNotes : [],
    userTheses: Array.isArray(raw.userTheses) ? raw.userTheses : [],
    economicConsensus: recordOrEmpty<string>(raw.economicConsensus),
    macroReviews: recordOrEmpty<MacroReview>(raw.macroReviews),
    morningCompletedDates: Array.isArray(raw.morningCompletedDates)
      ? raw.morningCompletedDates
      : [],
    pendingActions: Array.isArray(raw.pendingActions) ? raw.pendingActions : [],
  };
}

export function signalSnapshot(signal: Signal): SavedSignal {
  const evidence = signal.evidence[0];
  return {
    id: signal.id,
    title: signal.title,
    source: evidence?.source ?? '출처 미상',
    themeName: signal.themeName,
    question: signal.question,
    url: safeExternalUrl(evidence?.url),
    savedAt: new Date().toISOString(),
  };
}

export function toggleInList(values: string[], id: string) {
  return values.includes(id)
    ? values.filter((value) => value !== id)
    : [...values, id];
}

export function isSectionKey(value: string): value is SectionKey {
  return navItems.some((item) => item.id === value);
}

export function safeExternalUrl(value?: string) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:'
      ? url.toString()
      : undefined;
  } catch {
    return undefined;
  }
}

export function formatKstTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return '시각 미상';
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatKstDateTime(value: string) {
  const date = new Date(value);
  if (Number.isNaN(date.valueOf())) return '시각 미상';
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

const kstDateFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Seoul',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

export function kstDateKey(value?: string) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? '' : kstDateFormatter.format(date);
}

export function observationSummary(signal: Signal) {
  const summary = signal.summary.trim();
  return signal.hasSourceSummary === false || summary === signal.title.trim()
    ? ''
    : summary;
}

export function selectObservationSignals({
  observationDate,
  signals,
}: DashboardSnapshot) {
  const day = observationDate.replaceAll('.', '-');
  const publishedToday: Signal[] = [];
  const otherSignals: Signal[] = [];

  for (const signal of signals) {
    const group = signal.evidence.some(
      (evidence) => kstDateKey(evidence.publishedAt) === day,
    )
      ? publishedToday
      : otherSignals;
    group.push(signal);
  }

  const selected = [...publishedToday, ...otherSignals].slice(0, 5);
  const leadCandidates = publishedToday.length
    ? selected.slice(0, publishedToday.length)
    : selected;
  const lead = leadCandidates.find(observationSummary);
  return lead
    ? [lead, ...selected.filter((signal) => signal !== lead)]
    : selected;
}

export function relativeDay(dateLabel: string, now = new Date()) {
  const matches = [...dateLabel.matchAll(/(20\d{2})\D+(\d{1,2})\D+(\d{1,2})/g)];
  if (!matches.length || Number.isNaN(now.valueOf())) return null;
  const toDate = (matched: RegExpMatchArray) =>
    new Date(
      `${matched[1]}-${matched[2].padStart(2, '0')}-${matched[3].padStart(2, '0')}T00:00:00+09:00`,
    );
  const target = toDate(matches[0]);
  const end = matches[1] ? toDate(matches[1]) : undefined;
  const today = new Date(`${kstDateFormatter.format(now)}T00:00:00+09:00`);
  if (end && target <= today && today <= end) return '진행 중';
  const days = Math.ceil((target.valueOf() - today.valueOf()) / 86_400_000);
  if (days === 0) return '오늘';
  if (days > 0) return `D-${days}`;
  return `D+${Math.abs(days)}`;
}

export function stateTone(state: string) {
  if (['정상', '강화', '등록 가능', '일부 확인'].includes(state)) {
    return 'border-success/25 bg-success/10 text-success';
  }
  if (['오류', '약화', '마감 임박'].includes(state)) {
    return 'border-destructive/25 bg-destructive/10 text-destructive';
  }
  if (['설정 필요', '지연', '확인 필요', '검토 중'].includes(state)) {
    return 'border-warning/25 bg-warning/10 text-warning';
  }
  return 'border-info/25 bg-info/10 text-info';
}

export const evidenceTone: Record<EvidenceKind, string> = {
  '1차 기록·공시': 'border-success/25 bg-success/[0.07]',
  '출처의 주장': 'border-border bg-muted',
  '직접 관찰': 'border-primary/25 bg-primary/[0.07]',
  'AI의 추론': 'border-info/25 bg-info/[0.07]',
  '나의 가설': 'border-warning/25 bg-warning/[0.07]',
};

export function evidenceLabel(signal: Signal) {
  const kind = signal.evidence[0]?.kind;
  if (kind === '1차 기록·공시') return '공식 근거';
  if (kind === '직접 관찰') return '직접 관찰';
  if (kind === '출처의 주장') return '출처 주장';
  if (kind === 'AI의 추론') return 'AI 추론';
  if (kind === '나의 가설') return '개인 가설';
  return '근거 미분류';
}

export function countCurrentMarks(
  signals: Signal[],
  marks: Record<string, SignalMark>,
) {
  return signals.reduce(
    (count, signal) => (marks[signal.id] ? count + 1 : count),
    0,
  );
}
