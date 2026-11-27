import type { CareerJob, CareerProfile } from './career';

// User-supplied preferences; project claims from the public portfolio, not a skills exam.
export const researchedProfile: CareerProfile = {
  role: '풀스택, 백엔드, 프론트엔드, 개발, AI',
  experience: '0',
  region: '무관',
  skills:
    'Python, FastAPI, React, TypeScript, NestJS, PostgreSQL, SQL, Docker, WebSocket, Supabase, Yjs, Electron',
  projects:
    '대학교 재학 중 · 신입 · 지역 제한 없음.\n공개 포트폴리오에는 2027년 2월 졸업 예정으로 기재됨(입사 가능일은 별도 확인).\nARIA Home AI: Python/FastAPI 기반 개인 AI 비서, STT/TTS, 일정·알람, DB·캐시·서버 운영. 로컬 코드에서 FastAPI 서버·음성 처리·TF-IDF 캐시 구현 확인.\nFlow-Work: 공개 포트폴리오 설명 기준 React/TypeScript, NestJS, Supabase/PostgreSQL, Yjs/WebSocket 협업 편집, Electron, 임베딩 검색. 비공개 원본 코드와 개인 기여 범위는 미검증.\n포트폴리오: https://seopyi.github.io/portfolio/\n공개 소스: https://github.com/seopyi/portfolio\n검토 기준일: 2026-10-23. 기술 나열은 숙련도·상용 실무 경력을 뜻하지 않음.',
};
const base = {
  stage: '관심' as const,
  document: '',
  updatedAt: '2026-10-23T02:50:00+09:00',
  minYears: '0',
};
export const researchedJobs: CareerJob[] = [
  {
    ...base,
    id: 'research-krafton-2027',
    company: '크래프톤',
    title: '2027 채용연계형 인턴십 · Tech/개발 검토',
    url: 'https://linkareer.com/activity/356625',
    deadline: '2026-10-23',
    region: '서울 강남구',
    skills: '',
    notes:
      '마감 우선 확인 후보. 대학 채용 안내상 10/23 11:59 KST 마감, 2027년 2월 졸업예정/기졸업 및 2027년 2월 풀타임 근무 조건. 전문학사 지원 여부·세부 Tech 직무 조건은 채용 원문 확인 필요. ARIA의 AI 활용·운영 경험, Flow-Work의 협업 UI 경험을 지원 직무에 맞춰 제시.\n출처: https://linkareer.com/activity/356625\n대학 안내: https://www.gist.ac.kr/site/kr/html/sub06/060104.html?GotoPage=1&mode=V&no=224055\n확인일 2026-10-23; 등록된 날짜 외 마감 시각은 메모 기준이며 자동 판단하지 않음.',
    nextAction:
      '오늘 11:59 이전인지 확인 → 학위·졸업·풀타임 조건 확인 → Tech 세부 공고 선택',
  },
  {
    ...base,
    id: 'research-kbank-2026',
    company: '케이뱅크',
    title: '채용연계형 인턴십 · IT/개발 포함',
    url: 'https://linkareer.com/activity/356637',
    deadline: '2026-10-26',
    region: '서울 중구',
    skills: '',
    notes:
      '링커리어에서 IT/개발 모집·채용연계 인턴·10/26 마감 확인. 세부 기술, 학력·졸업 조건, 인턴 근무 기간과 재학 병행 가능 여부는 미확인. API·DB·운영 경험을 보여줄 후보이며 기술 적합성을 확정한 추천은 아님.\n출처: https://linkareer.com/activity/356637\n확인일 2026-10-23.',
    nextAction: 'IT 세부 직무·재학생 지원 및 풀타임 근무 가능 조건부터 확인',
  },
  {
    ...base,
    id: 'research-cocoon-20261016',
    company: '코쿤',
    title: 'AI Platform & Applied AI Engineer 신입/경력',
    url: 'https://zighang.com/recruitment/6d05ac03-bf14-4b80-b5e0-f6fe5527b718',
    deadline: '2026-10-30',
    region: '충북 청주 오송',
    skills: 'Python, FastAPI',
    notes:
      '도전 후보. ARIA의 FastAPI·분류·캐시·운영, Flow-Work의 임베딩 검색 설명과 연결 가능. 채용 사이트 요약에서 경력무관·고졸·정규직·10/30 23:59 확인. API 설계/문서화, 정량 평가, Git 협업, 로깅 역량도 필수라 추가 확인 필요. 비전/GNN·의료 데이터 등 업무 폭이 넓어 신입 담당 범위와 지도 체계를 확인할 것. 재학생 입사 가능 여부 미확인.\n출처는 잡코리아 공고를 옮긴 직행 페이지이며, 최신 잡코리아 원문 대조 필요. 과거 동일 제목의 마감 공고와 구분(10/16 게시본).\n확인일 2026-10-23.',
    nextAction:
      '최신 잡코리아 원문 확인 → 재학생 입사·업무 범위 확인 → ARIA 중심으로 이력서 조정',
  },
];
