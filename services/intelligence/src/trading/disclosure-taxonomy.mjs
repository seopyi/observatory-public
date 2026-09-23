/**
 * What a disclosure means for a position, not what form it was filed on.
 *
 * DART publishes under 600 distinct report names, and most of them never reach
 * a trading decision. The categories below are the ones a swing account could
 * act on, plus the two buckets that absorb everything else. They are frozen
 * before any classifier was written and before the labelled sample was scored,
 * so a disappointing result cannot be fixed by redrawing the boundaries.
 *
 * `direction` records the mechanical effect only - more shares outstanding is
 * dilution whichever way the price goes. It is not a prediction, and nothing in
 * the engine reads it as one.
 */
export const DISCLOSURE_CATEGORIES = Object.freeze({
  dilution: {
    label: '지분 희석',
    direction: 'negative',
    description:
      '유상증자, 전환사채·신주인수권부사채·교환사채 발행, 제3자 배정 등 주식 수가 늘어나는 결정',
  },
  buyback: {
    label: '주식 수 감소',
    direction: 'positive',
    description:
      '자기주식 취득, 주식 소각, 감자 등 유통 주식 수가 줄어드는 결정',
  },
  contract: {
    label: '수주·계약',
    direction: 'positive',
    description: '단일판매·공급계약 체결. 해지는 반대 방향이므로 따로 본다.',
  },
  contractCancel: {
    label: '계약 해지',
    direction: 'negative',
    description: '이미 공시한 공급계약의 해지·축소',
  },
  earnings: {
    label: '실적',
    direction: 'unknown',
    description:
      '매출액·손익구조 변동, 잠정 영업실적. 방향은 내용을 봐야 안다.',
  },
  distress: {
    label: '존속 위험',
    direction: 'negative',
    description:
      '횡령·배임, 감사의견 거절, 부도, 회생·파산, 관리종목 지정, 상장폐지 관련',
  },
  governance: {
    label: '지배구조 변동',
    direction: 'unknown',
    description: '최대주주 변경, 경영권 양수도, 합병·분할, 대표이사 변경',
  },
  investment: {
    label: '투자·자산 거래',
    direction: 'unknown',
    description: '타법인 주식 취득·양도, 유형자산 취득, 신규 시설투자',
  },
  liability: {
    label: '채무·보증·소송',
    direction: 'negative',
    description:
      '타인에 대한 채무보증, 자금 차입·대여, 일정 금액 이상의 소송, 벌금',
  },
  rumor: {
    label: '조회공시·해명',
    direction: 'unknown',
    description: '풍문·보도 해명, 시황 변동 조회공시 답변',
  },
  ownership: {
    label: '지분 보고',
    direction: 'neutral',
    description:
      '대량보유상황보고서, 임원·주요주주 소유상황보고서. 사후 보고라 정보량이 낮다.',
  },
  routine: {
    label: '정기·절차 공시',
    direction: 'neutral',
    description:
      '주주총회 소집·결과, IR 개최, 주주명부 폐쇄, 사업·감사보고서 제출, 증권발행실적보고서',
  },
  fund: {
    label: '펀드·유동화',
    direction: 'neutral',
    description:
      '자산운용사의 집합투자증권, 파생결합증권, 유동화전문회사 서류. 상장 주식과 무관하다.',
  },
  other: {
    label: '기타',
    direction: 'neutral',
    description: '위 어디에도 들어가지 않는 공시',
  },
});

export const CATEGORY_KEYS = Object.freeze(Object.keys(DISCLOSURE_CATEGORIES));

/**
 * The categories a trading rule is allowed to react to. Everything else is
 * recorded and ignored, so a classifier that mislabels routine paperwork as
 * routine paperwork cannot move money.
 */
export const ACTIONABLE = Object.freeze([
  'dilution',
  'buyback',
  'contract',
  'contractCancel',
  'earnings',
  'distress',
  'governance',
]);

export const isActionable = (category) => ACTIONABLE.includes(category);
