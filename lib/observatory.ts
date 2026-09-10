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
  whySelected: string;
  themeId: string;
  themeName: string;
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
  state: '연결 예정' | '정상 예시' | '확인 필요';
  lastChecked: string;
};

export type DashboardSnapshot = {
  mode: 'representative';
  observationDate: string;
  generatedAt: string;
  disclaimer: string;
  sources: SourceHealth[];
  signals: Signal[];
  themes: Theme[];
  metrics: MarketMetric[];
  marketSeries: MarketPoint[];
  companies: CompanyLens[];
  events: FieldEvent[];
  theses: Thesis[];
};

const evidence: Record<string, Evidence> = {
  capex: {
    id: 'capex',
    kind: '1차 기록·공시',
    title: '대형 사업자의 설비투자 확대 항목',
    source: '공식 공시 연결 예정',
    observedAt: '대표 데이터 · 06:20',
    detail:
      '연산 장비만이 아니라 전력·냉각·부지 투자가 함께 커지는지를 확인하는 자리입니다.',
    certainty: '중간',
  },
  vendor: {
    id: 'vendor',
    kind: '출처의 주장',
    title: '냉각·전력 사업자의 수요 증가 설명',
    source: '기업 발표 연결 예정',
    observedAt: '대표 데이터 · 05:48',
    detail:
      '공급자의 낙관적 설명이므로 실제 수주와 현금흐름으로 따로 검증해야 합니다.',
    certainty: '낮음',
  },
  jobs: {
    id: 'jobs',
    kind: 'AI의 추론',
    title: '채용 수요가 범용 AI에서 현장 통합으로 이동할 가능성',
    source: '복수 신호의 연결 후보',
    observedAt: '대표 데이터 · 05:31',
    detail:
      '공정·로봇·데이터를 함께 이해하는 역할이 늘어나는지 채용 원문과 현장에서 검증합니다.',
    certainty: '낮음',
  },
  margin: {
    id: 'margin',
    kind: '나의 가설',
    title: '병목을 가진 공급자에게 가격 결정력이 생긴다',
    source: '개인 가설 v1',
    observedAt: '대표 데이터 · 어제',
    detail:
      '산업 성장과 투자 수익을 동일시하지 않고 마진이 실제 어디에 쌓이는지를 추적합니다.',
    certainty: '낮음',
  },
  repeatUse: {
    id: 'repeat-use',
    kind: '출처의 주장',
    title: '파일럿 발표 대비 반복 사용 근거 부족',
    source: '반대 근거 묶음 연결 예정',
    observedAt: '대표 데이터 · 어제',
    detail:
      '도입 발표 숫자보다 재구매, 비용 절감, 운영 인력 변화가 확인되는지를 우선합니다.',
    certainty: '중간',
  },
  field: {
    id: 'field',
    kind: '직접 관찰',
    title: '현장 미션을 통해 확인할 빈 증거',
    source: '아직 관찰 없음',
    observedAt: '방문 후 기록',
    detail:
      '구매 담당자의 질문, 실제 작동 시연, 반복적으로 등장하는 문제를 직접 기록합니다.',
    certainty: '낮음',
  },
};

const signals: Signal[] = [
  {
    id: 'energy-bottleneck',
    role: '핵심 변화',
    state: '강화',
    title: 'AI 경쟁의 병목이 연산 성능에서 전력과 운영 효율로 이동하는가',
    change:
      '제품 발표보다 데이터센터 전력·냉각·부지에 관한 언급이 여러 영역에서 함께 늘어났습니다.',
    summary:
      'AI 성장 자체보다 성장을 가능하게 하는 희소 자원에서 가치가 생기는지 추적합니다.',
    whySelected:
      '기술, 자본 지출, 에너지 정책을 동시에 연결하는 변화이기 때문입니다.',
    themeId: 'ai-infrastructure',
    themeName: 'AI 인프라 병목',
    confidence: 72,
    updatedAt: '대표 데이터 · 06:42',
    evidence: [evidence.capex, evidence.vendor, evidence.margin],
    counterpoint:
      '공급 확대와 효율 개선이 예상보다 빨라 병목의 초과이익이 짧게 끝날 수 있습니다.',
    question: '전력과 냉각 병목이 실제 가격 결정력과 이익 증가로 이어지는가?',
    marketLink: '전력·냉각 가치사슬',
    fieldLink: 'SEDEX / KES',
  },
  {
    id: 'expectation-gap',
    role: '시장 반응',
    state: '혼재',
    title: 'AI 인프라 기대는 커지지만 실적 확인 속도와의 간격도 벌어지는가',
    change:
      '관련 기업의 기대 온도가 실적 근거보다 빠르게 올라가는 구간을 대표 데이터로 재현했습니다.',
    summary:
      '좋은 산업과 좋은 가격을 분리해 보기 위해 기대와 실적 증거를 같은 축에 둡니다.',
    whySelected:
      '투자 판단에서 가장 자주 섞이는 산업 성장과 가격 문제를 떼어내기 위해서입니다.',
    themeId: 'ai-infrastructure',
    themeName: 'AI 인프라 병목',
    confidence: 58,
    updatedAt: '대표 데이터 · 장 마감 후',
    evidence: [evidence.capex, evidence.margin],
    counterpoint:
      '선반영처럼 보여도 장기 실적 상향이 더 클 가능성은 남아 있습니다.',
    question: '현재 가격은 몇 년치 낙관을 이미 포함하고 있는가?',
    marketLink: '관찰 기업 3곳',
  },
  {
    id: 'adoption-counter',
    role: '반대 증거',
    state: '혼재',
    title: 'AI 도입 발표가 실제 반복 사용과 비용 절감보다 앞서 있을 수 있다',
    change:
      '성공 사례의 수는 늘지만 비교 가능한 운영 지표는 상대적으로 적습니다.',
    summary:
      '낙관적인 흐름과 같은 비중으로 실패 가능성과 측정되지 않은 비용을 저장합니다.',
    whySelected:
      '확신이 빨라지는 시기에 의도적으로 반대 증거를 확보하기 위해서입니다.',
    themeId: 'manufacturing-ai',
    themeName: '제조 AI의 현실 침투',
    confidence: 64,
    updatedAt: '대표 데이터 · 어제 23:18',
    evidence: [evidence.repeatUse, evidence.jobs],
    counterpoint:
      '초기 단계라 공개 가능한 반복 사용 데이터가 아직 쌓이지 않았을 수 있습니다.',
    question: '발표 이후 6개월 동안 실제로 남는 운영 변화는 무엇인가?',
    fieldLink: '로보월드',
  },
  {
    id: 'water-permit',
    role: '낯선 발견',
    state: '등장',
    title: '데이터센터의 물 사용과 지역 인허가가 새로운 제약이 될 수 있다',
    change:
      '전력만 보던 관찰 범위에 용수와 지역 수용성이라는 변수가 들어왔습니다.',
    summary:
      '현재 관심사와 직접 일치하지 않아도 구조적으로 이어지는 변화를 노출합니다.',
    whySelected:
      '관심사 안에서만 결론이 강화되는 반향실을 깨기 위한 20%의 낯선 신호입니다.',
    themeId: 'ai-infrastructure',
    themeName: 'AI 인프라 병목',
    confidence: 45,
    updatedAt: '대표 데이터 · 04:57',
    evidence: [evidence.vendor],
    counterpoint:
      '지역과 냉각 방식에 따라 물 사용의 중요도가 크게 다를 수 있습니다.',
    question: '신규 시설의 실제 허가 지연 원인에서 물은 몇 번째 변수인가?',
  },
  {
    id: 'field-opportunity',
    role: '현장 기회',
    state: '등장',
    title: '제조·반도체 박람회에서 온라인 가설을 직접 확인할 수 있다',
    change: '행사를 달력 일정이 아니라 가설 검증 미션으로 연결했습니다.',
    summary:
      '참관 조건을 확인한 뒤 구매자 질문과 실제 시연의 마찰을 관찰합니다.',
    whySelected:
      '인터넷 정보가 현실에서 어디까지 작동하는지 확인하기 위해서입니다.',
    themeId: 'manufacturing-ai',
    themeName: '제조 AI의 현실 침투',
    confidence: 51,
    updatedAt: '공식 일정 연결 전',
    evidence: [evidence.field, evidence.jobs],
    counterpoint:
      '전시 부스는 판매 목적이므로 실제 운영 현장보다 낙관적으로 보일 수 있습니다.',
    question: '부스 설명보다 참관객이 반복해서 묻는 문제는 무엇인가?',
    fieldLink: '후보 행사 4개',
  },
  {
    id: 'one-person-test',
    role: '열린 질문',
    state: '등장',
    title: 'AI가 낮춘 제작 비용이 1인 사업의 실제 실험 횟수를 늘리는가',
    change:
      '도구의 가능성을 보는 데서 고객의 지불과 반복 사용을 측정하는 단계로 질문이 바뀌었습니다.',
    summary:
      '빠르게 이해한 느낌과 현실에서 결과를 만드는 능력의 차이를 직접 시험합니다.',
    whySelected:
      '세상 관찰을 자신의 실행과 수입 가능성으로 연결하기 위해서입니다.',
    themeId: 'one-person-leverage',
    themeName: '1인의 생산 레버리지',
    confidence: 49,
    updatedAt: '대표 데이터 · 05:51',
    evidence: [evidence.margin, evidence.repeatUse],
    counterpoint: '제작 비용 하락은 경쟁 진입 비용도 동시에 낮춥니다.',
    question:
      '30일 안에 타인의 실제 지불 의사를 확인할 가장 작은 실험은 무엇인가?',
  },
];

const themes: Theme[] = [
  {
    id: 'ai-infrastructure',
    name: 'AI 인프라 병목',
    state: '강화',
    velocity: 82,
    confidence: 72,
    horizon: '1~3년',
    interpretation:
      'AI의 다음 가치 축이 모델 성능만이 아니라 전력, 냉각, 네트워크와 운영 능력으로 넓어지고 있다.',
    changed:
      '이번 주에는 연산 장비 자체보다 설비투자와 전력 확보를 설명하는 신호가 더 많이 연결됐습니다.',
    lastSignal: '오늘 06:42',
    tags: ['AI', '에너지', '데이터센터', '정책', '설비투자'],
    evidenceFor: 8,
    evidenceAgainst: 3,
    structure: [
      { label: '원인', value: 'AI 추론 수요와 사용량 증가' },
      { label: '병목', value: '전력 계통, 냉각, 부지, 인허가' },
      { label: '기업 행동', value: '장기 전력 계약과 설비투자 확대' },
      {
        label: '실제 지불자',
        value: '클라우드 사업자와 AI 서비스를 쓰는 기업',
      },
      { label: '이익 후보', value: '병목을 해소하고 반복 매출을 얻는 공급자' },
      { label: '사회 영향', value: '지역 전력·용수 배분과 인프라 인력 수요' },
    ],
    timeline: [
      { date: '6주 전', title: '설비투자 확대 신호 묶음', direction: '강화' },
      { date: '3주 전', title: '전력 확보 언급 증가', direction: '강화' },
      {
        date: '이번 주',
        title: '용수·인허가 변수를 새로 연결',
        direction: '중립',
      },
    ],
    winners: [
      '전력 효율을 실제로 개선하는 공급자',
      '교체 비용이 높은 운영 소프트웨어',
    ],
    pressure: ['전력 비용을 전가하기 어려운 사업자', '차별화 없는 장비 공급자'],
    unknowns: [
      '공급 증설 속도가 수요 증가를 언제 따라잡는가',
      '가격 결정력이 현금흐름으로 이어지는 기업은 어디인가',
    ],
    eventIds: ['sedex', 'kes'],
    companyIds: ['power-grid-a', 'cooling-b', 'cloud-c'],
    thesisIds: ['thesis-infra'],
  },
  {
    id: 'manufacturing-ai',
    name: '제조 AI의 현실 침투',
    state: '혼재',
    velocity: 64,
    confidence: 61,
    horizon: '2~5년',
    interpretation:
      '제조 AI는 범용 모델보다 공정 지식, 통합 비용, 현장 신뢰성에서 성패가 갈릴 가능성이 높다.',
    changed:
      '도입 발표와 실제 반복 사용의 간극을 반대 증거로 새로 추가했습니다.',
    lastSignal: '어제 23:18',
    tags: ['로봇', '제조', '노동', 'B2B', '현장'],
    evidenceFor: 6,
    evidenceAgainst: 5,
    structure: [
      { label: '원인', value: '인력 부족과 품질·생산성 압력' },
      { label: '병목', value: '기존 설비 통합, 데이터 품질, 책임 소재' },
      { label: '기업 행동', value: '좁은 공정부터 파일럿 도입' },
      { label: '실제 지불자', value: '공장 운영자와 제조 대기업' },
      {
        label: '이익 후보',
        value: '현장 통합과 유지보수를 반복 수행하는 사업자',
      },
      { label: '사회 영향', value: '업무 재설계와 공정 이해 인력의 가치 상승' },
    ],
    timeline: [
      { date: '8주 전', title: '파일럿 발표 증가', direction: '강화' },
      { date: '4주 전', title: '현장 통합 채용 신호', direction: '강화' },
      { date: '이번 주', title: '반복 사용 근거 부족', direction: '약화' },
    ],
    winners: [
      '공정 데이터에 접근 가능한 통합 사업자',
      '고장 책임을 감당할 운영 파트너',
    ],
    pressure: [
      '데모만 제공하는 범용 솔루션',
      '업무 변화 없이 도구만 추가하는 조직',
    ],
    unknowns: [
      '파일럿에서 본계약으로 넘어가는 비율',
      '비용 절감분을 누가 가져가는가',
    ],
    eventIds: ['robotworld', 'sedex'],
    companyIds: ['factory-ai-d'],
    thesisIds: ['thesis-manufacturing'],
  },
  {
    id: 'one-person-leverage',
    name: '1인의 생산 레버리지',
    state: '등장',
    velocity: 57,
    confidence: 49,
    horizon: '6~18개월',
    interpretation:
      'AI는 제작 비용을 낮추지만 부의 차이는 문제 선택, 유통, 신뢰, 반복 실험에서 벌어질 수 있다.',
    changed: '학습 속도가 아니라 유료 실험 횟수를 핵심 측정값으로 바꿨습니다.',
    lastSignal: '오늘 05:51',
    tags: ['AI', '1인 사업', '유통', '실험', '소프트웨어'],
    evidenceFor: 4,
    evidenceAgainst: 3,
    structure: [
      { label: '원인', value: '제작·조사·자동화 비용 하락' },
      { label: '병목', value: '문제 선택, 고객 접근, 신뢰, 지속성' },
      { label: '행동 변화', value: '작은 제품을 더 자주 출시' },
      { label: '실제 지불자', value: '구체적 비용을 줄이려는 좁은 고객군' },
      { label: '이익 후보', value: '유통과 고객 피드백 루프를 가진 개인' },
      { label: '사회 영향', value: '직업과 사업의 경계가 흐려짐' },
    ],
    timeline: [
      { date: '5주 전', title: '아이디어 탐색 시작', direction: '중립' },
      { date: '2주 전', title: '제작 시간 단축 체감', direction: '강화' },
      { date: '이번 주', title: '지불 검증 기준 추가', direction: '강화' },
    ],
    winners: ['좁은 문제를 깊게 아는 개인', '반복 고객 접점을 보유한 운영자'],
    pressure: ['제작 속도만 차별점인 제품', '유통 없는 범용 서비스'],
    unknowns: [
      '첫 지불까지 필요한 실험 횟수',
      'AI 사용량과 고객 가치의 실제 상관',
    ],
    eventIds: ['ecommerce-fair', 'comeup'],
    companyIds: [],
    thesisIds: ['thesis-one-person'],
  },
];

const metrics: MarketMetric[] = [
  {
    id: 'rate',
    label: '기준금리 관찰축',
    value: '예시 3.4%',
    day: '변화 없음',
    month: '-0.1%p',
    reading: '자금조달 비용이 완화되는지 확인',
    asOf: '대표 데이터',
    tone: 'neutral',
  },
  {
    id: 'fx',
    label: '원/달러 관찰축',
    value: '예시 1,370',
    day: '+0.4%',
    month: '+1.8%',
    reading: '수입 원가와 외국인 자금 흐름에 부담 후보',
    asOf: '대표 데이터',
    tone: 'up',
  },
  {
    id: 'copper',
    label: '구리 관찰축',
    value: '예시 4.18',
    day: '-0.3%',
    month: '+3.1%',
    reading: '전력망 투자 기대와 실수요를 분리해 확인',
    asOf: '대표 데이터',
    tone: 'up',
  },
  {
    id: 'semis',
    label: '반도체 기대 온도',
    value: '78 / 100',
    day: '+2',
    month: '+11',
    reading: '실적 증거보다 기대가 빠른 구간 후보',
    asOf: '내부 예시 점수',
    tone: 'up',
  },
  {
    id: 'power',
    label: '전력 인프라 기대',
    value: '71 / 100',
    day: '-1',
    month: '+8',
    reading: '수주와 마진으로 이어지는지 확인',
    asOf: '내부 예시 점수',
    tone: 'neutral',
  },
];

const marketSeries: MarketPoint[] = [
  { period: '4월', expectation: 42, evidence: 38 },
  { period: '5월', expectation: 50, evidence: 43 },
  { period: '6월', expectation: 58, evidence: 47 },
  { period: '7월', expectation: 64, evidence: 52 },
  { period: '8월', expectation: 73, evidence: 58 },
  { period: '9월', expectation: 78, evidence: 61 },
];

const companies: CompanyLens[] = [
  {
    id: 'power-grid-a',
    name: '전력장비 A',
    role: '송배전 병목 해소',
    themeId: 'ai-infrastructure',
    expectation: '기대 선반영',
    change: '수주 기대가 실적 확인보다 빠르게 상승한 예시 상태',
    fundamentals: '수주잔고, 증설 속도, 원가 전가 능력을 확인해야 함',
    priceQuestion: '현재 가격이 3년 뒤 마진 개선을 얼마나 포함하는가?',
    payer: '전력회사·데이터센터 운영자',
    marginPool: '인증과 납기 능력이 필요한 핵심 장비',
    risk: '증설 경쟁과 원재료 가격, 프로젝트 지연',
  },
  {
    id: 'cooling-b',
    name: '냉각 솔루션 B',
    role: '고밀도 설비 냉각',
    themeId: 'ai-infrastructure',
    expectation: '검증 중',
    change: '기술 관심은 높지만 반복 매출 구조는 확인 중',
    fundamentals: '설치 후 유지보수 매출과 고객 전환 비용',
    priceQuestion: '하드웨어 일회성 매출을 반복 매출로 오해하고 있지 않은가?',
    payer: '클라우드·코로케이션 사업자',
    marginPool: '운영 중단 위험을 줄이는 통합 능력',
    risk: '냉각 방식 표준화와 대형 고객의 내재화',
  },
  {
    id: 'cloud-c',
    name: '클라우드 C',
    role: 'AI 인프라 최종 운영',
    themeId: 'ai-infrastructure',
    expectation: '과열 후보',
    change: '설비투자 확대가 자유현금흐름에 주는 압력을 분리 관찰',
    fundamentals: 'AI 매출 증가 속도와 감가상각, 가동률',
    priceQuestion: '사용량 증가가 투자 비용을 웃도는 시점은 언제인가?',
    payer: 'AI 서비스를 도입하는 기업과 개발자',
    marginPool: '고객 락인과 플랫폼 사용량',
    risk: '과잉 투자와 가격 경쟁',
  },
  {
    id: 'factory-ai-d',
    name: '현장통합 D',
    role: '제조 AI 구축·운영',
    themeId: 'manufacturing-ai',
    expectation: '관심 밖',
    change: '시장 관심은 낮지만 반복 계약 가능성을 탐색',
    fundamentals: '파일럿 전환율, 고객 집중도, 유지보수 매출',
    priceQuestion: '낮은 관심이 정보 부족인지 구조적 저마진 때문인지?',
    payer: '공장 운영자',
    marginPool: '공정 데이터와 기존 설비를 연결하는 실행력',
    risk: '프로젝트성 매출과 인력 의존',
  },
];

const events: FieldEvent[] = [
  {
    id: 'sedex',
    name: '반도체대전 SEDEX',
    category: '반도체·제조',
    dateLabel: '2026 공식 일정 재확인',
    place: 'COEX · 서울',
    region: '서울',
    attendance: '학생·개인 참관 조건 확인 필요',
    price: '사전등록 요금 공식 확인 필요',
    registration: '등록 페이지 연결 전',
    verification: '공식 확인 필요',
    verifiedAt: '실수집 전',
    urgency: '일정 미공개',
    themeId: 'ai-infrastructure',
    themeName: 'AI 인프라 병목',
    purpose:
      'AI 반도체와 전력·열 문제를 공급자와 구매자가 어떻게 설명하는지 확인',
    questions: [
      '고객이 가장 자주 묻는 운영 병목은 무엇인가?',
      '데모 이후 실제 도입까지 가장 오래 걸리는 단계는?',
      '가격보다 납기나 전력이 더 큰 제약이 되는가?',
    ],
    uncertainty:
      '정확한 일정, 현장 요금, 학생 참관 조건은 공식 원문 연결 전입니다.',
  },
  {
    id: 'kes',
    name: '한국전자전 KES',
    category: '전자·산업',
    dateLabel: '2026 공식 일정 재확인',
    place: 'COEX · 서울',
    region: '서울',
    attendance: '일반 참관 가능 여부 확인 필요',
    price: '사전등록 조건 확인 필요',
    registration: '검토 중',
    verification: '일부 확인',
    verifiedAt: '대표 데이터',
    urgency: '검토 중',
    themeId: 'ai-infrastructure',
    themeName: 'AI 인프라 병목',
    purpose: '부품·완제품 가치사슬에서 AI가 실제 제품으로 들어가는 위치 확인',
    questions: [
      'AI 기능 때문에 실제 구매 결정이 달라졌는가?',
      '부품 원가 중 새로 커진 항목은?',
    ],
    uncertainty: '2026 등록 페이지 공개 여부를 자동 감지할 예정입니다.',
  },
  {
    id: 'robotworld',
    name: '로보월드',
    category: '로봇·자동화',
    dateLabel: '2026 공식 일정 재확인',
    place: 'KINTEX · 경기',
    region: '경기',
    attendance: '일반·학생 조건 확인 필요',
    price: '사전등록 요금 확인 필요',
    registration: '페이지 감시 예정',
    verification: '공식 확인 필요',
    verifiedAt: '실수집 전',
    urgency: '일정 미공개',
    themeId: 'manufacturing-ai',
    themeName: '제조 AI의 현실 침투',
    purpose: '화려한 데모와 실제 공장 도입 사이의 통합 비용을 질문',
    questions: [
      '파일럿이 중단되는 가장 흔한 이유는?',
      '현장 엔지니어가 직접 바꿔야 하는 업무는?',
    ],
    uncertainty: '주최사 공식 페이지 연결 후 마감 변경을 추적합니다.',
  },
  {
    id: 'ecommerce-fair',
    name: '코리아 이커머스 페어',
    category: '유통·창업',
    dateLabel: '차기 일정 공식 확인',
    place: '서울 · 장소 확인 필요',
    region: '서울',
    attendance: '일반 참관 조건 확인 필요',
    price: '사전등록 정책 확인 필요',
    registration: '후보',
    verification: '예시',
    verifiedAt: '대표 데이터',
    urgency: '검토 중',
    themeId: 'one-person-leverage',
    themeName: '1인의 생산 레버리지',
    purpose: '제작이 아니라 고객 획득과 반복 구매의 실제 병목을 관찰',
    questions: [
      '판매자가 돈을 쓰는 가장 큰 문제는?',
      'AI 도구보다 유통 채널이 더 중요한가?',
    ],
    uncertainty: '정확한 차기 행사 정보는 공식 페이지 수집 후 확정합니다.',
  },
  {
    id: 'comeup',
    name: 'COMEUP',
    category: '스타트업·투자',
    dateLabel: '2026 공식 일정 재확인',
    place: '서울 · 공식 장소 확인',
    region: '서울',
    attendance: '프로그램별 참가 조건 상이',
    price: '티켓 정책 확인 필요',
    registration: '페이지 감시 예정',
    verification: '공식 확인 필요',
    verifiedAt: '실수집 전',
    urgency: '일정 미공개',
    themeId: 'one-person-leverage',
    themeName: '1인의 생산 레버리지',
    purpose: '투자자가 말하는 AI 기회와 실제 고객 문제의 간극 확인',
    questions: [
      '투자자가 보는 방어력은 기술인가 유통인가?',
      '1인 팀의 확장 한계는 어디인가?',
    ],
    uncertainty: '일반 세션과 비즈니스 프로그램을 구분해 수집해야 합니다.',
  },
];

const theses: Thesis[] = [
  {
    id: 'thesis-infra',
    title: 'AI 인프라 초과이익은 장비보다 운영 병목에서 오래 남는다',
    themeId: 'ai-infrastructure',
    themeName: 'AI 인프라 병목',
    status: '관찰 중',
    horizon: '18개월',
    nextReview: '2주 뒤',
    premise:
      '전력·냉각·인허가의 공급 속도가 수요를 따라가지 못하고 전환 비용이 높다.',
    falsifier:
      '납기 정상화와 가격 하락에도 관련 기업의 공급 경쟁이 빠르게 심화된다.',
    processQuality: '근거와 시장 기대를 분리했지만 공급 증설 자료가 부족함',
    outcome: '아직 평가하기 이름',
    revisions: [
      {
        version: 1,
        date: '대표 기록 · 3주 전',
        confidence: 58,
        statement: 'AI 인프라 투자 확대가 관련 공급자 전반의 이익을 높인다.',
        reason: '설비투자 확대 신호를 처음 연결',
      },
      {
        version: 2,
        date: '대표 기록 · 오늘',
        confidence: 66,
        statement:
          '초과이익은 공급자 전반이 아니라 교체가 어렵고 병목을 가진 구간에 집중된다.',
        reason: '산업 성장과 개별 기업 이익을 분리',
      },
    ],
  },
  {
    id: 'thesis-manufacturing',
    title: '제조 AI의 승자는 모델 회사보다 현장 통합을 반복하는 사업자다',
    themeId: 'manufacturing-ai',
    themeName: '제조 AI의 현실 침투',
    status: '약화',
    horizon: '2년',
    nextReview: '행사 방문 후',
    premise: '기존 설비와 공정 데이터의 통합이 모델 성능보다 큰 비용이다.',
    falsifier:
      '표준 제품만으로도 짧은 기간에 높은 반복 사용과 본계약 전환이 확인된다.',
    processQuality: '공급자 주장 비중이 높아 현장 구매자의 반대 증거가 필요함',
    outcome: '반복 사용 데이터가 부족해 확신 하향',
    revisions: [
      {
        version: 1,
        date: '대표 기록 · 4주 전',
        confidence: 63,
        statement: '현장 통합 능력이 제조 AI의 핵심 진입장벽이다.',
        reason: '채용·도입 신호를 연결',
      },
      {
        version: 2,
        date: '대표 기록 · 어제',
        confidence: 52,
        statement:
          '통합 능력은 중요하지만 프로젝트성 저마진 구조일 가능성도 크다.',
        reason: '반복 사용과 마진 근거 부족',
      },
    ],
  },
  {
    id: 'thesis-one-person',
    title: 'AI 시대 개인의 우위는 지식량보다 현실 실험의 빈도에서 생긴다',
    themeId: 'one-person-leverage',
    themeName: '1인의 생산 레버리지',
    status: '초안',
    horizon: '12개월',
    nextReview: '첫 유료 실험 후',
    premise:
      '제작과 학습 비용이 낮아져 같은 기간 더 많은 가설을 검증할 수 있다.',
    falsifier:
      '실험 횟수가 늘어도 고객 접점과 신뢰 부족으로 학습 품질이 개선되지 않는다.',
    processQuality: '개인 체감에서 출발했으므로 실제 지불 데이터가 필요함',
    outcome: '아직 행동 전',
    revisions: [
      {
        version: 1,
        date: '대표 기록 · 오늘',
        confidence: 49,
        statement:
          'AI를 활용해 30일 단위의 유료 실험을 반복하면 문제 선택 능력이 개선된다.',
        reason: '세상 공부를 현실 행동과 연결하기 위해 생성',
      },
    ],
  },
];

const sources: SourceHealth[] = [
  {
    id: 'dart',
    name: 'OpenDART',
    method: 'API',
    state: '연결 예정',
    lastChecked: '2단계',
  },
  {
    id: 'krx',
    name: 'KRX',
    method: 'API',
    state: '연결 예정',
    lastChecked: '2단계',
  },
  {
    id: 'fred',
    name: 'FRED',
    method: 'API',
    state: '연결 예정',
    lastChecked: '2단계',
  },
  {
    id: 'official-rss',
    name: '기관·기업 공식 피드',
    method: 'RSS',
    state: '정상 예시',
    lastChecked: '대표 데이터',
  },
  {
    id: 'events',
    name: '박람회 공식 페이지',
    method: '공식 HTML',
    state: '확인 필요',
    lastChecked: '수집 전',
  },
  {
    id: 'field-notes',
    name: '나의 현장 기록',
    method: '직접 기록',
    state: '정상 예시',
    lastChecked: '로컬 저장',
  },
];

export function createDashboardSnapshot(now = new Date()): DashboardSnapshot {
  return {
    mode: 'representative',
    observationDate: '2026.09.10',
    generatedAt: now.toISOString(),
    disclaimer:
      '현재는 전체 경험을 검증하기 위한 대표 데이터입니다. 가격·일정·비용은 실제 판단에 사용하지 마세요.',
    sources,
    signals,
    themes,
    metrics,
    marketSeries,
    companies,
    events,
    theses,
  };
}
