export type EvidenceKind =
  | '1차 기록·공시'
  | '출처의 주장'
  | '직접 관찰'
  | 'AI의 추론'
  | '나의 가설';

export type SignalRole =
  | '핵심 변화'
  | '시장 반응'
  | '반대 증거'
  | '낯선 발견'
  | '현장 기회'
  | '열린 질문';

export type Evidence = {
  id: string;
  kind: EvidenceKind;
  title: string;
  source: string;
  url?: string;
  publishedAt?: string;
  retrievedAt?: string;
  observedAt: string;
  detail: string;
  certainty: '높음' | '중간' | '낮음';
};

export type Signal = {
  id: string;
  role: SignalRole;
  state: '등장' | '강화' | '혼재' | '약화';
  title: string;
  change: string;
  summary: string;
  hasSourceSummary?: boolean;
  whySelected: string;
  themeId: string;
  themeName: string;
  /** Rule-based display priority. This is not model confidence. */
  confidence: number;
  updatedAt: string;
  evidence: Evidence[];
  counterpoint: string;
  question: string;
  marketLink?: string;
  fieldLink?: string;
};

export type Theme = {
  id: string;
  name: string;
  state: '등장' | '강화' | '혼재' | '약화';
  velocity: number;
  confidence: number;
  horizon: string;
  interpretation: string;
  changed: string;
  lastSignal: string;
  tags: string[];
  evidenceFor: number;
  evidenceAgainst: number;
  structure: Array<{ label: string; value: string }>;
  timeline: Array<{
    date: string;
    title: string;
    direction: '강화' | '중립' | '약화';
  }>;
  winners: string[];
  pressure: string[];
  unknowns: string[];
  eventIds: string[];
  companyIds: string[];
  thesisIds: string[];
};

export type MarketMetric = {
  id: string;
  label: string;
  value: string;
  day: string;
  month: string;
  reading: string;
  asOf: string;
  tone: 'up' | 'down' | 'neutral';
  url?: string;
};

export type MarketAssetPoint = {
  at: string;
  value: number;
};

export type MarketAsset = {
  id: string;
  key: string;
  label: string;
  shortLabel: string;
  value: string;
  numericValue?: number;
  unit: string;
  dayChange?: number;
  monthChange?: number;
  dayLabel: string;
  monthLabel: string;
  tone: 'up' | 'down' | 'neutral' | 'unavailable';
  asOf: string;
  source: string;
  url?: string;
  caveat?: string;
  series: MarketAssetPoint[];
};

export type MacroIndicator = {
  id: string;
  key: string;
  label: string;
  value: string;
  previous: string;
  unit: string;
  direction: 'up' | 'down' | 'flat' | 'unknown';
  asOf: string;
  source: string;
  url?: string;
  reading: string;
};

export type EconomicEvent = {
  id: string;
  countryCode: 'US' | 'KR' | 'CN' | 'EU' | 'JP' | 'OTHER';
  countryLabel: string;
  category: string;
  title: string;
  releaseAt: string;
  timeLabel: string;
  timeCertainty: 'official' | 'typical' | 'date-only';
  importance: 1 | 2 | 3;
  referencePeriod?: string;
  previous?: string;
  consensus?: string;
  actual?: string;
  unit?: string;
  status: 'upcoming' | 'released' | 'awaiting-data';
  surprise: 'above' | 'below' | 'inline' | 'unknown';
  source: string;
  sourceUrl?: string;
  sourceNote?: string;
  indicatorKey?: string;
  valueSource?: string;
  valueUrl?: string;
  valueAsOf?: string;
};

export type MarketPoint = {
  period: string;
  expectation: number;
  evidence: number;
};

export type CompanyLens = {
  id: string;
  name: string;
  role: string;
  themeId: string;
  expectation: '과열 후보' | '기대 선반영' | '검증 중' | '관심 밖';
  change: string;
  fundamentals: string;
  priceQuestion: string;
  payer: string;
  marginPool: string;
  risk: string;
};

export type FieldEvent = {
  id: string;
  name: string;
  source: string;
  category: string;
  dateLabel: string;
  place: string;
  region: string;
  attendance: string;
  price: string;
  registration: string;
  verification: '공식 확인 필요' | '일부 확인' | '예시';
  verifiedAt: string;
  urgency: '마감 임박' | '등록 가능' | '일정 미공개' | '검토 중';
  themeId: string;
  themeName: string;
  purpose: string;
  questions: string[];
  uncertainty: string;
  officialUrl?: string;
  registrationUrl?: string;
};

export type ThesisRevision = {
  version: number;
  date: string;
  confidence: number;
  statement: string;
  reason: string;
};

export type Thesis = {
  id: string;
  title: string;
  themeId: string;
  themeName: string;
  status: '초안' | '관찰 중' | '강화' | '약화' | '폐기';
  horizon: string;
  nextReview: string;
  premise: string;
  falsifier: string;
  processQuality: string;
  outcome: string;
  revisions: ThesisRevision[];
};

export type SourceHealth = {
  id: string;
  name: string;
  method: 'API' | 'RSS' | '공식 HTML' | '직접 기록';
  state:
    | '정상'
    | '지연'
    | '오류'
    | '설정 필요'
    | '수집 중'
    | '연결 예정'
    | '확인 필요';
  lastChecked: string;
  itemCount?: number;
  detail?: string;
};

export type DashboardSnapshot = {
  mode: 'live' | 'partial' | 'offline' | 'representative';
  observationDate: string;
  generatedAt: string;
  disclaimer: string;
  sources: SourceHealth[];
  signals: Signal[];
  themes: Theme[];
  metrics: MarketMetric[];
  marketSeries: MarketPoint[];
  marketAssets: MarketAsset[];
  macroIndicators: MacroIndicator[];
  economicEvents: EconomicEvent[];
  companies: CompanyLens[];
  events: FieldEvent[];
  theses: Thesis[];
};
