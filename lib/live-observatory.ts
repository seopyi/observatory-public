import {
  type CompanyLens,
  type DashboardSnapshot,
  type EconomicEvent,
  type EvidenceKind,
  type FieldEvent,
  type MacroIndicator,
  type MarketAsset,
  type MarketMetric,
  type Signal,
  type SignalRole,
  type SourceHealth,
  type Theme,
} from '@/lib/observatory';

export type CollectorItem = {
  id?: string;
  sourceId?: string;
  sourceName?: string;
  sourceType?: string;
  title?: string;
  url?: string;
  summary?: string;
  category?: string;
  publishedAt?: string;
  fetchedAt?: string;
  importance?: number;
  metadata?: Record<string, unknown>;
};

export type CollectorEvent = {
  id?: string;
  sourceId?: string;
  sourceName?: string;
  name?: string;
  title?: string;
  url?: string;
  officialUrl?: string;
  registrationUrl?: string;
  category?: string;
  startDate?: string;
  endDate?: string;
  dateLabel?: string;
  place?: string;
  region?: string;
  attendance?: string;
  price?: string;
  registration?: string;
  verifiedAt?: string;
  fetchedAt?: string;
  metadata?: Record<string, unknown>;
};

export type CollectorMetric = {
  id?: string;
  label?: string;
  value?: string;
  day?: string;
  month?: string;
  reading?: string;
  asOf?: string;
  tone?: string;
  url?: string;
};

export type CollectorMarketAsset = Partial<MarketAsset>;
export type CollectorMacroIndicator = Partial<MacroIndicator>;
export type CollectorEconomicEvent = Partial<EconomicEvent>;

export type CollectorSource = {
  id?: string;
  name?: string;
  method?: string;
  status?: string;
  lastSuccessAt?: string;
  lastAttemptAt?: string;
  lastError?: string;
  itemCount?: number;
  enabled?: boolean;
};

export type CollectorSnapshot = {
  generatedAt?: string;
  items?: CollectorItem[];
  events?: CollectorEvent[];
  metrics?: CollectorMetric[];
  marketAssets?: CollectorMarketAsset[];
  macroIndicators?: CollectorMacroIndicator[];
  economicEvents?: CollectorEconomicEvent[];
  sources?: CollectorSource[];
  stats?: Record<string, unknown>;
};

const themeAliases: Record<string, string[]> = {
  'security-resilience': [
    'security',
    'cyber',
    'vulnerability',
    'cve-',
    'exploit',
    'ransomware',
    '보안',
    '취약점',
    '해킹',
  ],
  'ai-infrastructure': [
    'ai',
    'artificial intelligence',
    'cloud',
    'aws',
    'openai',
    'github',
    'semiconductor',
    'chip',
    'data center',
    '인공지능',
    '클라우드',
    '반도체',
    '데이터센터',
  ],
  'manufacturing-ai': [
    'robot',
    'factory',
    'manufactur',
    'battery',
    'mobility',
    'automation',
    '로봇',
    '공장',
    '제조',
    '배터리',
    '자동화',
  ],
  'one-person-leverage': [
    'startup',
    'commerce',
    'creator',
    'developer',
    'small business',
    '스타트업',
    '창업',
    '이커머스',
    '개발자',
  ],
};

const themeFrames: Theme[] = [
  {
    id: 'global-capital',
    name: '정책과 자본',
    state: '혼재',
    velocity: 0,
    confidence: 0,
    horizon: '상시 관찰',
    interpretation: '관련 신호를 수집하는 중입니다.',
    changed: '수집된 근거 없음',
    lastSignal: '새 신호 없음',
    tags: ['정책', '자본', '금리', '무역', '산업'],
    evidenceFor: 0,
    evidenceAgainst: 0,
    structure: [
      { label: '사건', value: '무슨 정책·경제 변화가 발생했는가' },
      { label: '전달', value: '금리·통화·무역을 통해 어디로 번지는가' },
      { label: '자본', value: '정부와 기업은 실제 돈을 어디에 쓰는가' },
      { label: '현실', value: '가격·고용·소비에 무엇이 남는가' },
    ],
    timeline: [],
    winners: [],
    pressure: [],
    unknowns: ['정책 발표가 실제 지출과 수요로 전달되는가'],
    eventIds: [],
    companyIds: [],
    thesisIds: [],
  },
  {
    id: 'ai-infrastructure',
    name: 'AI와 컴퓨팅',
    state: '혼재',
    velocity: 0,
    confidence: 0,
    horizon: '1~3년 관찰',
    interpretation: '관련 신호를 수집하는 중입니다.',
    changed: '수집된 근거 없음',
    lastSignal: '새 신호 없음',
    tags: ['AI', '클라우드', '반도체', '데이터센터'],
    evidenceFor: 0,
    evidenceAgainst: 0,
    structure: [
      { label: '수요', value: '어떤 사용량과 업무가 실제로 늘어나는가' },
      { label: '병목', value: '연산·전력·데이터·인력 중 무엇이 부족한가' },
      { label: '투자', value: '누가 설비와 제품에 현금을 집행하는가' },
      { label: '수익', value: '반복 매출과 가격 결정력은 어디에 생기는가' },
    ],
    timeline: [],
    winners: [],
    pressure: [],
    unknowns: ['발표가 실제 사용량과 지불로 이어지는가'],
    eventIds: [],
    companyIds: [],
    thesisIds: [],
  },
  {
    id: 'security-resilience',
    name: '보안과 회복력',
    state: '혼재',
    velocity: 0,
    confidence: 0,
    horizon: '즉시~12개월',
    interpretation: '관련 신호를 수집하는 중입니다.',
    changed: '수집된 근거 없음',
    lastSignal: '새 신호 없음',
    tags: ['보안', '취약점', '공급망', '인프라'],
    evidenceFor: 0,
    evidenceAgainst: 0,
    structure: [
      { label: '노출', value: '실제로 악용되는 제품과 경로는 무엇인가' },
      { label: '영향', value: '어떤 조직과 공급망까지 멈출 수 있는가' },
      { label: '대응', value: '패치·교체·운영 변경에 얼마가 드는가' },
      {
        label: '구조',
        value: '반복되는 취약점이 보여주는 약한 고리는 무엇인가',
      },
    ],
    timeline: [],
    winners: [],
    pressure: [],
    unknowns: ['공개된 취약점이 내 사용 환경에도 직접 해당하는가'],
    eventIds: [],
    companyIds: [],
    thesisIds: [],
  },
  {
    id: 'manufacturing-ai',
    name: '제조와 로봇',
    state: '혼재',
    velocity: 0,
    confidence: 0,
    horizon: '2~5년 관찰',
    interpretation: '관련 신호를 수집하는 중입니다.',
    changed: '수집된 근거 없음',
    lastSignal: '새 신호 없음',
    tags: ['제조', '로봇', '배터리', '자동화'],
    evidenceFor: 0,
    evidenceAgainst: 0,
    structure: [
      {
        label: '문제',
        value: '현장이 실제로 돈을 내고 해결하려는 문제는 무엇인가',
      },
      { label: '통합', value: '기존 설비·데이터·사람과 어떻게 연결되는가' },
      { label: '구매', value: '파일럿이 반복 계약으로 넘어가는가' },
      {
        label: '현장',
        value: '박람회와 운영 현장에서 무엇을 직접 확인할 것인가',
      },
    ],
    timeline: [],
    winners: [],
    pressure: [],
    unknowns: ['전시 데모가 실제 공정의 반복 사용으로 이어지는가'],
    eventIds: [],
    companyIds: [],
    thesisIds: [],
  },
  {
    id: 'one-person-leverage',
    name: '1인의 생산성',
    state: '혼재',
    velocity: 0,
    confidence: 0,
    horizon: '6~18개월 관찰',
    interpretation: '관련 신호를 수집하는 중입니다.',
    changed: '수집된 근거 없음',
    lastSignal: '새 신호 없음',
    tags: ['개발자', '도구', '창업', '이커머스'],
    evidenceFor: 0,
    evidenceAgainst: 0,
    structure: [
      { label: '도구', value: '혼자 할 수 있게 된 일은 무엇인가' },
      {
        label: '병목',
        value: '제작 이후 유통·신뢰·고객 접근에서 무엇이 막히는가',
      },
      { label: '실험', value: '더 적은 비용으로 어떤 검증을 반복할 수 있는가' },
      { label: '지불', value: '누가 왜 실제 비용을 내는가' },
    ],
    timeline: [],
    winners: [],
    pressure: [],
    unknowns: ['제작 속도 향상이 실제 고객 지불로 이어지는가'],
    eventIds: [],
    companyIds: [],
    thesisIds: [],
  },
];

function text(value: unknown, fallback = '') {
  return typeof value === 'string' && value.trim() ? value.trim() : fallback;
}

function validDate(value: unknown) {
  if (typeof value !== 'string') return undefined;
  const date = new Date(value);
  return Number.isNaN(date.valueOf()) ? undefined : date;
}

function formatKst(value: unknown, fallback = '확인 기록 없음') {
  const date = validDate(value);
  if (!date) return fallback;
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

function formatKstDate(value: unknown, fallback = '일정 원문 확인') {
  const date = validDate(value);
  if (!date) return fallback;
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(date)
    .replace(/\. /g, '.')
    .replace(/\.$/, '');
}

function observationDate(now: Date) {
  return new Intl.DateTimeFormat('ko-KR', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(now)
    .replace(/\. /g, '.')
    .replace(/\.$/, '');
}

function themeIdFor(item: CollectorItem) {
  const haystack =
    `${text(item.category)} ${text(item.title)} ${text(item.summary)}`.toLowerCase();
  const sourceId = text(item.sourceId).toLowerCase();
  if (sourceId.includes('kisa') || sourceId.includes('cisa')) {
    return 'security-resilience';
  }
  if (sourceId.includes('aws') || sourceId.includes('openai')) {
    return 'ai-infrastructure';
  }
  if (sourceId.includes('github')) return 'one-person-leverage';
  if (sourceId.includes('bbc')) return 'global-capital';
  for (const [themeId, keywords] of Object.entries(themeAliases)) {
    if (
      keywords.some((keyword) =>
        keyword === 'ai' ? /\bai\b/.test(haystack) : haystack.includes(keyword),
      )
    ) {
      return themeId;
    }
  }
  return 'global-capital';
}

function roleFor(category: string): SignalRole {
  const value = category.toLowerCase();
  if (value.includes('security') || value.includes('보안')) return '핵심 변화';
  if (value.includes('market') || value.includes('disclosure'))
    return '시장 반응';
  if (value.includes('event')) return '현장 기회';
  if (value.includes('research')) return '낯선 발견';
  return '핵심 변화';
}

function evidenceKindFor(item: CollectorItem): EvidenceKind {
  const source = text(item.sourceId).toLowerCase();
  const category = text(item.category).toLowerCase();
  if (
    source.includes('cisa') ||
    source.includes('kisa') ||
    source.includes('dart') ||
    source.includes('sec') ||
    source.includes('treasury') ||
    category.includes('disclosure')
  ) {
    return '1차 기록·공시';
  }
  return '출처의 주장';
}

function whySelected(category: string) {
  const value = category.toLowerCase();
  if (value.includes('security'))
    return '실제로 악용되거나 조치가 필요한 보안 변화라서 우선 확인합니다.';
  if (value.includes('release') || value.includes('technology'))
    return '기술의 가능 범위와 개발 방식이 실제로 바뀐 공식 업데이트입니다.';
  if (value.includes('disclosure'))
    return '기업의 말이 아니라 공시된 숫자와 행동을 확인할 수 있는 자료입니다.';
  if (value.includes('market') || value.includes('macro'))
    return '자본 비용과 시장 기대가 움직이는 방향을 보여주는 관측값입니다.';
  return '지금의 변화가 기술·자본·산업 구조와 연결될 가능성이 있어 수집했습니다.';
}

function nextQuestion(category: string) {
  const value = category.toLowerCase();
  if (value.includes('security'))
    return '내가 사용하는 제품과 실제 공격 범위에도 해당하는가?';
  if (value.includes('release'))
    return '발표가 실제 사용량과 비용 구조까지 바꾸는가?';
  if (value.includes('disclosure'))
    return '이 공시가 일회성 숫자인가, 구조적 변화의 시작인가?';
  return '이 변화가 실제 매출·투자·고용 또는 소비 행동으로 이어지는가?';
}

function itemTimestamp(item: CollectorItem) {
  return validDate(item.publishedAt ?? item.fetchedAt)?.valueOf() ?? 0;
}

function hasEconomicLink(item: CollectorItem) {
  const value = `${text(item.category)} ${text(item.title)} ${text(item.summary)}`.toLowerCase();
  return /market|business|econom|inflation|interest rate|central bank|fed\b|fomc|tariff|trade|oil|energy|currency|bond|yield|stock|gdp|jobs|employment|retail|disclosure|시장|경제|물가|금리|중앙은행|환율|채권|주식|유가|고용|공시/.test(
    value,
  );
}

function itemSelectionScore(item: CollectorItem, now = Date.now()) {
  const importance = typeof item.importance === 'number' ? item.importance : 70;
  const timestamp = itemTimestamp(item);
  const ageHours = timestamp ? Math.max(0, (now - timestamp) / 3_600_000) : 168;
  const recency = Math.max(0, 36 - Math.min(36, ageHours));
  const haystack = `${text(item.title)} ${text(item.summary)}`.toLowerCase();
  const structuralKeywords = [
    'ai',
    'econom',
    'market',
    'trade',
    'tariff',
    'policy',
    'government',
    'rate',
    'inflation',
    'energy',
    'oil',
    'chip',
    'cloud',
    'security',
    'cyber',
    'war',
    'election',
    'regulat',
    'invest',
    'jobs',
    'manufactur',
    'capital',
    '기업',
    '경제',
    '정책',
    '금리',
    '투자',
    '산업',
    '보안',
    '취약점',
  ];
  const structural = Math.min(
    24,
    structuralKeywords.filter((keyword) => haystack.includes(keyword)).length *
      6,
  );
  const lowSignal =
    /celebrity|royal family|football|sport|wedding|lottery/.test(haystack)
      ? 18
      : 0;
  return importance + recency + structural - lowSignal;
}

function normalizeSignals(
  items: CollectorItem[],
  themeNames: Map<string, string>,
) {
  const now = Date.now();
  const bySource = new Map<string, CollectorItem[]>();
  for (const item of items) {
    if (!text(item.title) || !text(item.url)) continue;
    const sourceId = text(item.sourceId, 'unknown');
    const group = bySource.get(sourceId) ?? [];
    group.push(item);
    bySource.set(sourceId, group);
  }
  for (const group of bySource.values()) {
    group.sort(
      (a, b) =>
        itemSelectionScore(b, now) - itemSelectionScore(a, now) ||
        itemTimestamp(b) - itemTimestamp(a),
    );
  }

  const selected: CollectorItem[] = [];
  for (let round = 0; round < 2 && selected.length < 12; round += 1) {
    const candidates = [...bySource.values()]
      .map((group) => group[round])
      .filter((item): item is CollectorItem => Boolean(item))
      .sort(
        (a, b) =>
          itemSelectionScore(b, now) - itemSelectionScore(a, now) ||
          itemTimestamp(b) - itemTimestamp(a),
      );
    selected.push(...candidates.slice(0, 12 - selected.length));
  }

  return selected.map<Signal>((item, index) => {
    const category = text(item.category, 'news');
    const themeId = themeIdFor(item);
    const sourceSummary = text(item.summary);
    const summary =
      sourceSummary ||
      `${text(item.sourceName, '공식 출처')}에 새 항목이 게시되었습니다.`;
    const published = item.publishedAt ?? item.fetchedAt;
    const primary = evidenceKindFor(item) === '1차 기록·공시';
    const importance =
      typeof item.importance === 'number'
        ? Math.max(40, Math.min(98, Math.round(item.importance)))
        : primary
          ? 88
          : 74;

    return {
      id: text(item.id, `live-${index}`),
      role: roleFor(category),
      state: '등장',
      title: text(item.title, '제목 없음'),
      change: summary,
      summary,
      hasSourceSummary: Boolean(sourceSummary),
      whySelected: whySelected(category),
      themeId,
      themeName: themeNames.get(themeId) ?? '정책과 자본',
      confidence: importance,
      updatedAt: formatKst(published),
      evidence: [
        {
          id: `${text(item.id, `live-${index}`)}-evidence`,
          kind: evidenceKindFor(item),
          title: text(item.title, '제목 없음'),
          source: text(item.sourceName, text(item.sourceId, '출처 미상')),
          url: text(item.url) || undefined,
          publishedAt: text(item.publishedAt) || undefined,
          retrievedAt: text(item.fetchedAt) || undefined,
          observedAt: formatKst(published),
          detail: summary,
          certainty: primary ? '높음' : '중간',
        },
      ],
      counterpoint:
        '현재는 이 출처에서 확인된 한 건의 기록입니다. 같은 방향의 독립 근거가 쌓이기 전에는 추세로 단정하지 않습니다.',
      question: nextQuestion(category),
      marketLink: hasEconomicLink(item)
        ? '경제 일정과 시장 반응을 함께 확인'
        : undefined,
    };
  });
}

function decorateThemes(
  signals: Signal[],
  events: FieldEvent[],
  companies: CompanyLens[],
) {
  return themeFrames.map<Theme>((theme) => {
    const related = signals.filter((signal) => signal.themeId === theme.id);
    const sourceCount = new Set(
      related.flatMap((signal) => signal.evidence.map((item) => item.source)),
    ).size;
    const newest = related[0];
    return {
      ...theme,
      state: related.length ? '등장' : '혼재',
      velocity: related.length ? Math.min(96, 35 + related.length * 11) : 0,
      confidence: related.length
        ? Math.min(94, 45 + related.length * 5 + sourceCount * 4)
        : 0,
      interpretation: related.length
        ? `${sourceCount}개 출처에서 관련 신호 ${related.length}건을 확인했습니다. 방향과 인과관계는 아직 판정하지 않았습니다.`
        : '현재 수집 범위에서 연결된 새 신호가 없습니다.',
      changed: related.length
        ? `최근 수집에서 관련 신호 ${related.length}건·출처 ${sourceCount}곳을 확인`
        : '현재 수집 범위에서 새 근거 없음',
      lastSignal: newest?.title ?? '새 신호 없음',
      evidenceFor: related.length,
      evidenceAgainst: 0,
      timeline: related.slice(0, 5).map((signal) => ({
        date: signal.updatedAt,
        title: signal.title,
        direction: '강화' as const,
      })),
      eventIds: events
        .filter((event) => event.themeId === theme.id)
        .map((event) => event.id),
      companyIds: companies
        .filter((company) => company.themeId === theme.id)
        .map((company) => company.id),
      thesisIds: [],
    };
  });
}

function eventRegion(place: string, region: string) {
  if (region) return region;
  if (/서울|코엑스|COEX|SETEC/i.test(place)) return '서울';
  if (/경기|고양|킨텍스|KINTEX|수원/i.test(place)) return '경기';
  if (/부산|BEXCO|벡스코/i.test(place)) return '부산';
  if (/대구|EXCO|엑스코/i.test(place)) return '대구';
  return '기타';
}

function eventUrgency(startDate?: string, registration?: string) {
  if (/마감|종료/.test(registration ?? '')) return '마감 임박' as const;
  const start = validDate(startDate);
  if (!start) return '검토 중' as const;
  const days = Math.ceil((start.valueOf() - Date.now()) / 86_400_000);
  if (days >= 0 && days <= 10) return '마감 임박' as const;
  return '등록 가능' as const;
}

function eventRelevance(event: CollectorEvent) {
  const haystack =
    `${text(event.name, text(event.title))} ${text(event.category)} ${text(event.place)}`.toLowerCase();
  const highValue = [
    '자본시장',
    '금융',
    '주식',
    '증권',
    '자산운용',
    '거시경제',
    '기업가치',
    '밸류업',
    '재테크',
    'etf',
    '채권',
    '세미나',
    '심포지엄',
    '컨퍼런스',
    '포럼',
    '인공지능',
    '양자',
    '로봇',
    '반도체',
    '배터리',
    '전자',
    '자동화',
    '이커머스',
    '창업',
    '투자',
    '보안',
    '테크',
    'technology',
    '산업',
  ];
  const lowValue = ['베이비', '유학', '이민', '웨딩', '아트 프로젝트'];
  const subjectScore =
    highValue.filter((keyword) => haystack.includes(keyword)).length * 12 -
    lowValue.filter((keyword) => haystack.includes(keyword)).length * 20 +
    (/\bai\b/i.test(haystack) ? 12 : 0) +
    (text(event.sourceId) === 'kcmi-seminars' ? 36 : 0);
  const start = validDate(event.startDate);
  if (!start) return subjectScore;
  const end = validDate(event.endDate);
  if (start.valueOf() <= Date.now() && (end?.valueOf() ?? 0) >= Date.now()) {
    return subjectScore + 24;
  }
  const days = Math.ceil((start.valueOf() - Date.now()) / 86_400_000);
  const timingScore = days >= 0 && days <= 45 ? Math.max(0, 18 - days / 3) : 0;
  return subjectScore + timingScore;
}

function eventIsActiveOrUpcoming(event: CollectorEvent) {
  const end = validDate(event.endDate);
  return !end || end.valueOf() >= Date.now();
}

function eventTheme(name: string, category: string) {
  const value = `${name} ${category}`;
  if (/보안|security|cyber/i.test(value)) {
    return { id: 'security-resilience', name: '보안과 회복력' };
  }
  if (/\bAI\b|인공지능|양자|클라우드|데이터센터|컴퓨팅/i.test(value)) {
    return { id: 'ai-infrastructure', name: 'AI와 컴퓨팅' };
  }
  if (/로봇|제조|반도체|배터리|자동화|전자/i.test(value)) {
    return { id: 'manufacturing-ai', name: '제조와 로봇' };
  }
  if (/자본시장|주식|증권|투자|경제|금융|정책|무역|자산운용|기업가치|밸류업|재테크|ETF|채권/i.test(value)) {
    return { id: 'global-capital', name: '정책과 자본' };
  }
  return { id: 'one-person-leverage', name: '1인의 생산성' };
}

function normalizeEvents(events: CollectorEvent[]): FieldEvent[] {
  return events
    .filter(
      (event) =>
        text(event.name, text(event.title)) &&
        text(event.url, text(event.officialUrl)) &&
        eventIsActiveOrUpcoming(event),
    )
    .sort((a, b) => {
      const relevance = eventRelevance(b) - eventRelevance(a);
      if (relevance) return relevance;
      return (
        (validDate(a.startDate)?.valueOf() ?? Number.MAX_SAFE_INTEGER) -
        (validDate(b.startDate)?.valueOf() ?? Number.MAX_SAFE_INTEGER)
      );
    })
    .slice(0, 40)
    .map((event, index) => {
      const name = text(event.name, text(event.title, '행사명 확인 필요'));
      const financeSeminar =
        text(event.sourceId) === 'kcmi-seminars' ||
        /자본시장|주식|증권|투자|금융|자산운용|거시경제|기업가치|밸류업|재테크|ETF|채권/i.test(
          `${name} ${text(event.category)}`,
        );
      const place = text(event.place, '공식 페이지에서 장소 확인');
      const registration = text(event.registration, '공식 등록 페이지 확인');
      const start = validDate(event.startDate);
      const end = validDate(event.endDate);
      const dateLabel = text(
        event.dateLabel,
        start
          ? end
            ? `${formatKstDate(start.toISOString())} ~ ${formatKstDate(end.toISOString())}`
            : formatKstDate(start.toISOString())
          : '일정 원문 확인',
      );
      const officialUrl = text(event.officialUrl, text(event.url)) || undefined;
      const theme = eventTheme(name, text(event.category));
      return {
        id: text(event.id, `event-${index}`),
        name,
        source: text(event.sourceName, text(event.sourceId, '공식 행사 목록')),
        category: text(event.category, '산업·전시'),
        dateLabel,
        place,
        region: eventRegion(place, text(event.region)),
        attendance: text(
          event.attendance,
          '일반·학생 참관 조건은 원문에서 확인',
        ),
        price: text(event.price, '입장료·사전등록 비용은 원문에서 확인'),
        registration,
        verification: '일부 확인',
        verifiedAt: formatKst(event.verifiedAt ?? event.fetchedAt),
        urgency: eventUrgency(event.startDate, registration),
        themeId: theme.id,
        themeName: theme.name,
        purpose: financeSeminar
          ? '모의매매 화면의 신호와 분리해 시장 제도·거시 환경·투자 논리를 직접 듣고, 내 판단 규칙에 빠진 변수를 찾기'
          : '온라인에서 본 산업 변화가 실제 제품·구매자·현장 문제로 이어지는지 확인',
        questions: financeSeminar
          ? [
              '발표자가 전망의 근거로 삼는 공식 데이터와 핵심 가정은 무엇인가?',
              '반대 시나리오가 현실이 되는 조건은 무엇인가?',
              '내 모의매매 기록에서 별도로 검증할 수 있는 관측값은 무엇인가?',
            ]
          : [
              '올해 현장에서 가장 많이 달라진 제품과 고객 요구는 무엇인가?',
              '데모가 실제 구매나 계약으로 이어질 때 가장 큰 장애물은 무엇인가?',
              '누가 어떤 이유로 실제 비용을 지불하는가?',
            ],
        uncertainty:
          '목록 페이지에서 자동 수집한 정보입니다. 방문·결제 전 공식 상세 페이지에서 최종 확인하세요.',
        officialUrl,
        registrationUrl: text(event.registrationUrl) || undefined,
      };
    });
}

function normalizeMetrics(metrics: CollectorMetric[]): MarketMetric[] {
  return metrics
    .filter((metric) => text(metric.label) && text(metric.value))
    .slice(0, 10)
    .map((metric, index) => ({
      id: text(metric.id, `metric-${index}`),
      label: text(metric.label),
      value: text(metric.value),
      day: text(metric.day, '—'),
      month: text(metric.month, '—'),
      reading: text(metric.reading, '공식 원문에서 갱신된 실제 관측값'),
      asOf: text(metric.asOf, '기준 시각 확인'),
      tone:
        metric.tone === 'up' || metric.tone === 'down'
          ? metric.tone
          : 'neutral',
      url: text(metric.url) || undefined,
    }));
}

function normalizeMarketAssets(assets: CollectorMarketAsset[]): MarketAsset[] {
  return assets
    .filter((asset) => text(asset.key) && text(asset.label))
    .map((asset, index) => ({
      id: text(asset.id, `market-asset-${index}`),
      key: text(asset.key),
      label: text(asset.label),
      shortLabel: text(asset.shortLabel, text(asset.label)),
      value: text(asset.value, '—'),
      numericValue:
        typeof asset.numericValue === 'number' &&
        Number.isFinite(asset.numericValue)
          ? asset.numericValue
          : undefined,
      unit: text(asset.unit),
      dayChange:
        typeof asset.dayChange === 'number' && Number.isFinite(asset.dayChange)
          ? asset.dayChange
          : undefined,
      monthChange:
        typeof asset.monthChange === 'number' &&
        Number.isFinite(asset.monthChange)
          ? asset.monthChange
          : undefined,
      dayLabel: text(asset.dayLabel, '—'),
      monthLabel: text(asset.monthLabel, '—'),
      tone:
        asset.tone === 'up' ||
        asset.tone === 'down' ||
        asset.tone === 'unavailable'
          ? asset.tone
          : 'neutral',
      asOf: text(asset.asOf, '기준 시각 확인'),
      source: text(asset.source, '출처 확인'),
      url: text(asset.url) || undefined,
      caveat: text(asset.caveat) || undefined,
      series: Array.isArray(asset.series)
        ? asset.series
            .filter(
              (point) =>
                Boolean(validDate(point?.at)) &&
                typeof point?.value === 'number' &&
                Number.isFinite(point.value),
            )
            .map((point) => ({ at: point.at, value: point.value }))
        : [],
    }));
}

function normalizeMacroIndicators(
  indicators: CollectorMacroIndicator[],
): MacroIndicator[] {
  return indicators
    .filter((indicator) => text(indicator.key) && text(indicator.label))
    .map((indicator, index) => ({
      id: text(indicator.id, `macro-indicator-${index}`),
      key: text(indicator.key),
      label: text(indicator.label),
      value: text(indicator.value, '—'),
      previous: text(indicator.previous, '—'),
      unit: text(indicator.unit),
      direction:
        indicator.direction === 'up' ||
        indicator.direction === 'down' ||
        indicator.direction === 'flat'
          ? indicator.direction
          : 'unknown',
      asOf: text(indicator.asOf, '기준 시각 확인'),
      source: text(indicator.source, '출처 확인'),
      url: text(indicator.url) || undefined,
      reading: text(indicator.reading, '공식 시계열의 최근 값입니다.'),
    }));
}

function normalizeEconomicEvents(
  events: CollectorEconomicEvent[],
): EconomicEvent[] {
  const countries = new Set(['US', 'KR', 'CN', 'EU', 'JP', 'OTHER']);
  return events
    .filter(
      (event) =>
        text(event.id) && text(event.title) && Boolean(validDate(event.releaseAt)),
    )
    .map<EconomicEvent>((event) => ({
      id: text(event.id),
      countryCode: countries.has(text(event.countryCode))
        ? (event.countryCode as EconomicEvent['countryCode'])
        : 'OTHER',
      countryLabel: text(event.countryLabel, '기타'),
      category: text(event.category, '경제지표'),
      title: text(event.title),
      releaseAt: text(event.releaseAt),
      timeLabel: text(event.timeLabel, '공식 페이지에서 시각 확인'),
      timeCertainty:
        event.timeCertainty === 'official' ||
        event.timeCertainty === 'typical'
          ? event.timeCertainty
          : 'date-only',
      importance:
        event.importance === 1 || event.importance === 3
          ? event.importance
          : 2,
      referencePeriod: text(event.referencePeriod) || undefined,
      previous: text(event.previous) || undefined,
      consensus: text(event.consensus) || undefined,
      actual: text(event.actual) || undefined,
      unit: text(event.unit) || undefined,
      status:
        event.status === 'released' || event.status === 'awaiting-data'
          ? event.status
          : 'upcoming',
      surprise:
        event.surprise === 'above' ||
        event.surprise === 'below' ||
        event.surprise === 'inline'
          ? event.surprise
          : 'unknown',
      source: text(event.source, '공식 일정'),
      sourceUrl: text(event.sourceUrl) || undefined,
      sourceNote: text(event.sourceNote) || undefined,
      indicatorKey: text(event.indicatorKey) || undefined,
      valueSource: text(event.valueSource) || undefined,
      valueUrl: text(event.valueUrl) || undefined,
      valueAsOf: text(event.valueAsOf) || undefined,
    }))
    .sort(
      (left, right) =>
        new Date(left.releaseAt).valueOf() - new Date(right.releaseAt).valueOf(),
    );
}

function sourceMethod(value: string): SourceHealth['method'] {
  if (value.toLowerCase().includes('rss')) return 'RSS';
  if (value.toLowerCase().includes('html')) return '공식 HTML';
  return 'API';
}

function sourceState(source: CollectorSource): SourceHealth['state'] {
  const value = text(source.status).toLowerCase();
  if (!source.enabled || value.includes('config') || value.includes('disabled'))
    return '설정 필요';
  if (value === 'ok' || value === 'healthy' || value === 'live') return '정상';
  if (value.includes('error') || value.includes('failed')) return '오류';
  if (value.includes('stale') || value.includes('delay')) return '지연';
  return '수집 중';
}

function normalizeSources(sources: CollectorSource[]): SourceHealth[] {
  if (!sources.length) {
    return [
      {
        id: 'collector',
        name: '실제 데이터 수집기',
        method: 'API',
        state: '수집 중',
        lastChecked: '첫 수집 대기',
        itemCount: 0,
      },
    ];
  }
  return sources.map((source, index) => ({
    id: text(source.id, `source-${index}`),
    name: text(source.name, text(source.id, '출처')),
    method: sourceMethod(text(source.method, 'api')),
    state: sourceState(source),
    lastChecked: formatKst(source.lastSuccessAt ?? source.lastAttemptAt),
    itemCount:
      typeof source.itemCount === 'number' ? source.itemCount : undefined,
    detail: text(source.lastError) || undefined,
  }));
}

function activitySeries(items: CollectorItem[]) {
  const days = Array.from({ length: 7 }, (_, offset) => {
    const date = new Date();
    date.setUTCDate(date.getUTCDate() - (6 - offset));
    return date.toISOString().slice(0, 10);
  });
  const rows = days.map((day) => {
    const sameDay = items.filter(
      (item) => validDate(item.publishedAt)?.toISOString().slice(0, 10) === day,
    );
    const primary = sameDay.filter(
      (item) => evidenceKindFor(item) === '1차 기록·공시',
    ).length;
    return { day, media: sameDay.length - primary, primary };
  });
  const max = Math.max(1, ...rows.flatMap((row) => [row.media, row.primary]));
  return rows.map((row) => ({
    period: row.day.slice(5).replace('-', '/'),
    expectation: Math.round((row.media / max) * 100),
    evidence: Math.round((row.primary / max) * 100),
  }));
}

function disclosureCompanies(items: CollectorItem[]): CompanyLens[] {
  return items
    .filter((item) => text(item.category).toLowerCase().includes('disclosure'))
    .filter((item) => text(item.metadata?.companyName))
    .slice(0, 8)
    .map((item, index) => ({
      id: text(item.id, `company-${index}`),
      name: text(item.metadata?.companyName),
      role: '신규 공시 확인',
      themeId: themeIdFor(item),
      expectation: '검증 중',
      change: text(item.summary, text(item.title)),
      fundamentals: '공시 원문의 숫자와 전기 대비 변화를 직접 확인해야 합니다.',
      priceQuestion: '이 변화가 현재 가격에 이미 반영됐는가?',
      payer: '공시 원문과 사업보고서에서 확인',
      marginPool: '사업 부문별 매출·마진·현금흐름에서 확인',
      risk: '단일 공시를 장기 추세로 오해할 가능성',
    }));
}

export function createLiveDashboardSnapshot(
  input: CollectorSnapshot,
  now = new Date(),
): DashboardSnapshot {
  const items = Array.isArray(input.items) ? input.items : [];
  const rawEvents = Array.isArray(input.events) ? input.events : [];
  const rawMetrics = Array.isArray(input.metrics) ? input.metrics : [];
  const rawMarketAssets = Array.isArray(input.marketAssets)
    ? input.marketAssets
    : [];
  const rawMacroIndicators = Array.isArray(input.macroIndicators)
    ? input.macroIndicators
    : [];
  const rawEconomicEvents = Array.isArray(input.economicEvents)
    ? input.economicEvents
    : [];
  const rawSources = Array.isArray(input.sources) ? input.sources : [];
  const themeNames = new Map(
    themeFrames.map((theme) => [theme.id, theme.name]),
  );
  const signals = normalizeSignals(items, themeNames);
  const sources = normalizeSources(rawSources);
  const events = normalizeEvents(rawEvents);
  const companies = disclosureCompanies(items);
  const hasData =
    signals.length > 0 ||
    rawEvents.length > 0 ||
    rawMetrics.length > 0 ||
    rawMarketAssets.length > 0 ||
    rawEconomicEvents.length > 0;
  const hasProblem = sources.some(
    (source) => source.state === '오류' || source.state === '지연',
  );

  return {
    mode: hasData && !hasProblem ? 'live' : 'partial',
    observationDate: observationDate(now),
    generatedAt: text(input.generatedAt, now.toISOString()),
    disclaimer: hasData
      ? '공식 API·RSS·공식 페이지에서 수집한 실제 메타데이터입니다. 자동 AI 해석은 사용하지 않았으며, 행동 전 원문을 확인하세요.'
      : '수집 서버는 연결됐지만 아직 첫 수집 결과가 없습니다. 잠시 뒤 새로고침하세요.',
    sources,
    signals,
    themes: decorateThemes(signals, events, companies),
    metrics: normalizeMetrics(rawMetrics),
    marketSeries: activitySeries(items),
    marketAssets: normalizeMarketAssets(rawMarketAssets),
    macroIndicators: normalizeMacroIndicators(rawMacroIndicators),
    economicEvents: normalizeEconomicEvents(rawEconomicEvents),
    companies,
    events,
    theses: [],
  };
}

export function createOfflineDashboardSnapshot(
  now = new Date(),
): DashboardSnapshot {
  return {
    mode: 'offline',
    observationDate: observationDate(now),
    generatedAt: now.toISOString(),
    disclaimer:
      '실제 데이터 수집 서버에 연결하지 못했습니다. 가짜 데이터는 대신 표시하지 않으며 마지막 연결 상태를 확인하세요.',
    sources: [
      {
        id: 'collector',
        name: '실제 데이터 수집기',
        method: 'API',
        state: '오류',
        lastChecked: formatKst(now.toISOString()),
        detail: '수집 API 연결 실패',
      },
    ],
    signals: [],
    themes: decorateThemes([], [], []),
    metrics: [],
    marketSeries: [],
    marketAssets: [],
    macroIndicators: [],
    economicEvents: [],
    companies: [],
    events: [],
    theses: [],
  };
}
