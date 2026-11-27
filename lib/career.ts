export const careerStages = [
  '관심',
  '지원 준비',
  '제출',
  '전형 진행',
  '합격',
  '불합격',
  '보류',
] as const;
export type CareerStage = (typeof careerStages)[number];
export type CareerProfile = {
  role: string;
  skills: string;
  projects: string;
  region: string;
  experience: string;
};
export type CareerJob = {
  id: string;
  company: string;
  title: string;
  url: string;
  deadline: string;
  region: string;
  skills: string;
  minYears: string;
  stage: CareerStage;
  notes: string;
  document: string;
  nextAction: string;
  updatedAt: string;
};
export const emptyCareerProfile: CareerProfile = {
  role: '',
  skills: '',
  projects: '',
  region: '',
  experience: '',
};
export function safeJobUrl(value: string) {
  try {
    const url = new URL(value);
    return ['https:', 'http:'].includes(url.protocol) &&
      !url.username &&
      !url.password
      ? url.href
      : '';
  } catch {
    return '';
  }
}
export function keywords(value: string) {
  return [
    ...new Set(
      value
        .split(/[,，\n]/)
        .map((item) => item.trim().toLowerCase())
        .filter(Boolean),
    ),
  ];
}
export function careerDate(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}
export function jobMatch(
  job: CareerJob,
  profile: CareerProfile,
  today: string,
) {
  const matched = keywords(job.skills).filter((skill) =>
    keywords(profile.skills).includes(skill),
  );
  const missing = keywords(job.skills).filter(
    (skill) => !keywords(profile.skills).includes(skill),
  );
  const reasons: string[] = [];
  const checks: string[] = [];
  let score = 0;
  if (job.deadline && job.deadline < today)
    return {
      score: -1,
      label: '마감',
      reasons: ['등록된 마감일이 지났습니다.'],
      checks: [],
      matched,
      missing,
    };
  if (
    !profile.role.trim() ||
    !profile.skills.trim() ||
    profile.experience === ''
  )
    return {
      score: 0,
      label: '프로필 필요',
      reasons: [],
      checks: ['희망 직무·기술·경력을 입력하면 비교합니다.'],
      matched: [],
      missing: [],
    };
  if (profile.projects.includes('재학'))
    checks.push('재학생: 학위·졸업예정·풀타임 근무 조건 확인 필요');
  const roleMatches = keywords(profile.role).some((role) =>
    job.title.toLowerCase().includes(role),
  );
  if (roleMatches) {
    score += 4;
    reasons.push('희망 직무 키워드 일치');
  } else checks.push('희망 직무와 실제 담당 업무 비교 필요');
  if (matched.length) {
    score += matched.length;
    reasons.push(`공통 기술: ${matched.join(', ')}`);
  }
  if (!job.skills) checks.push('세부 필수 기술 원문 확인 필요');
  if (missing.length)
    checks.push(
      `프로필에 없는 기술: ${missing.join(', ')} (미경험을 뜻하지 않음)`,
    );
  if (job.minYears === '') checks.push('경력 조건 원문 확인 필요');
  else if (Number(profile.experience) < Number(job.minYears))
    checks.push(`최소 경력 ${job.minYears}년 조건과 차이`);
  else {
    score += 2;
    reasons.push('입력한 최소 경력 조건 충족');
  }
  if (
    ['무관', '전국', '지역 무관', '상관없음'].includes(profile.region.trim())
  ) {
    reasons.push('지역 제한 없음');
  } else if (profile.region && job.region) {
    if (
      keywords(profile.region).some((region) => job.region.includes(region))
    ) {
      score++;
      reasons.push('희망 지역 일치');
    } else checks.push(`근무 지역 확인: ${job.region}`);
  } else checks.push('근무 지역 확인 필요');
  if (!job.deadline) checks.push('마감일 확인 필요');
  return {
    score,
    label:
      roleMatches &&
      matched.length &&
      !missing.length &&
      job.minYears !== '' &&
      Number(profile.experience) >= Number(job.minYears)
        ? '우선 검토'
        : '조건 확인',
    reasons,
    checks,
    matched,
    missing,
  };
}
