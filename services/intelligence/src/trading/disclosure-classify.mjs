import {
  CATEGORY_KEYS,
  DISCLOSURE_CATEGORIES,
} from './disclosure-taxonomy.mjs';

/**
 * Two classifiers over the same DART report names, so the question "does a
 * model earn its place here" has an answer instead of an opinion.
 *
 * The rule table is first because these names are a controlled vocabulary: the
 * regulator publishes under fixed report titles, and a keyword that matches the
 * title matches it the same way every time, for free, forever. The model is
 * worth its cost only on what the table cannot reach - the long tail, where a
 * title carries its meaning in free text inside parentheses.
 *
 * Neither classifier decides a trade on its own. Both return a category; what
 * the engine may do with each category lives in the taxonomy.
 */

/**
 * Ordered because the names overlap on purpose: a convertible bond bought back
 * before maturity and a convertible bond issued both say 전환사채, and only the
 * verb separates a share count going down from one going up. First match wins,
 * so the narrow patterns are above the broad ones.
 */
const RULES = Object.freeze([
  // Fund and securitisation paperwork names the vehicle, never an operating
  // company, so it is lifted out before anything else can claim it.
  [
    /집합투자증권|투자신탁|상장지수|유동화|파생결합|리츠|MMF|자산양도등의등록신청서/,
    'fund',
  ],

  [
    /불성실공시|관리종목|상장폐지|상장적격성|기업심사위원회|매매거래정지|횡령|배임|부도발생|회생절차|파산신청|감사의견\s*(거절|한정|부적정)|자본잠식|중대재해/,
    'distress',
  ],

  // Buying back or cancelling paper the company already issued. Kept above the
  // dilution block because both mention the same instruments.
  [
    /자기주식취득|자기주식\s*취득|주식소각|감자결정|자본감소결정|만기전\s*(사채)?취득|사채취득|신탁계약에의한취득상황/,
    'buyback',
  ],

  [
    /유상증자|무상증자|전환사채권?발행|신주인수권부사채|교환사채권?발행|자기주식처분|주식매수선택권|소액공모공시서류\(지분증권\)|제3자배정|발행가액확정|일반공모증자/,
    'dilution',
  ],

  [/공급계약\s*(해지|해제|중도\s*종료)|계약\s*(해지|종료)/, 'contractCancel'],
  [/단일판매|공급계약체결|수주/, 'contract'],

  [/매출액또는손익구조|영업\(잠정\)실적|결산실적/, 'earnings'],

  [
    /최대주주\s*변경|경영권|대표이사.{0,10}변경|회사합병결정|분할\s*(결정|합병)|독립이사의선임/,
    'governance',
  ],

  [
    /타법인주식및출자증권취득|유형자산취득|신규시설투자|에대한출자/,
    'investment',
  ],

  [
    /채무보증|자금\s*차입|금전대여|자금\s*대여|소송등의|벌금등의|손해배상|에대한증여/,
    'liability',
  ],

  [/풍문|조회공시|해명|시황\s*변동/, 'rumor'],

  [
    /대량보유상황보고서|소유상황보고서|소유주식변동신고서|거래계획보고서/,
    'ownership',
  ],

  [
    /주주총회|기업설명회|IR\)개최|주주명부폐쇄|사업보고서|반기보고서|분기보고서|감사보고서|증권발행실적보고서|투자설명서|일괄신고|증권신고서|의결권대리행사|배당을위한/,
    'routine',
  ],
]);

/** Strip the company name and the amendment prefix DART puts on a revision. */
export function reportNameOf(title) {
  const body = String(title ?? '').includes(' · ')
    ? String(title).split(' · ').slice(1).join(' · ')
    : String(title ?? '');
  return body.replace(/^\[[^\]]*\]/, '').trim();
}

export function classifyByRules(title) {
  const report = reportNameOf(title);
  if (!report) return 'other';
  for (const [pattern, category] of RULES)
    if (pattern.test(report)) return category;
  return 'other';
}

const SYSTEM = `한국 금융감독원 전자공시(DART) 보고서 제목을 주식 매매 관점의 범주 하나로 분류한다.

범주와 뜻:
${CATEGORY_KEYS.map((key) => `- ${key}: ${DISCLOSURE_CATEGORIES[key].description}`).join('\n')}

판단 기준:
- 서류의 형식이 아니라 상장 주식 보유자에게 갖는 의미로 고른다.
- 자산운용사의 펀드·상장지수·유동화 서류는 개별 상장사와 무관하므로 fund다.
- 주식 수가 늘어나는 결정은 dilution, 줄어드는 결정은 buyback이다. 발행과 취득을 반대로 읽지 않는다.
- 어느 범주에도 분명히 들어맞지 않으면 other를 고른다. 억지로 배정하지 않는다.
- 주가가 오를지 내릴지는 판단하지 않는다. 범주만 고른다.`;

const SCHEMA = Object.freeze({
  type: 'object',
  additionalProperties: false,
  required: ['items'],
  properties: {
    items: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['index', 'category'],
        properties: {
          index: { type: 'integer' },
          category: { type: 'string', enum: [...CATEGORY_KEYS] },
        },
      },
    },
  },
});

export const CLASSIFIER_MODEL = 'claude-opus-5';
export const CHUNK_SIZE = 25;

const promptFor = (reports) =>
  reports.map((report, index) => `${index}. ${report}`).join('\n');

/**
 * One request per chunk of titles rather than per title: the instructions are
 * the expensive part of a request this small, and repeating them for every
 * filing would cost more than the filings are worth.
 *
 * `client` is injected so the tests can run the whole path - chunking, parsing,
 * the fallback - without a key or a network call.
 */
export function createLlmClassifier({
  client,
  model = CLASSIFIER_MODEL,
  chunkSize = CHUNK_SIZE,
  onUsage = () => {},
} = {}) {
  if (!client) throw new Error('분류기에 Anthropic 클라이언트가 필요합니다.');
  return async function classify(titles) {
    const reports = titles.map(reportNameOf);
    const out = new Array(reports.length).fill(null);
    for (let start = 0; start < reports.length; start += chunkSize) {
      const chunk = reports.slice(start, start + chunkSize);
      const response = await client.messages.create({
        model,
        max_tokens: 4096,
        system: SYSTEM,
        // Classification is a high-volume routine route; the depth that helps
        // hard reasoning does not help here and is billed all the same.
        output_config: {
          effort: 'low',
          format: { type: 'json_schema', schema: SCHEMA },
        },
        messages: [{ role: 'user', content: promptFor(chunk) }],
      });
      onUsage(response.usage ?? {});
      const text = (response.content ?? [])
        .filter((block) => block.type === 'text')
        .map((block) => block.text)
        .join('');
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        throw new Error(
          `분류 응답을 JSON으로 읽지 못했습니다: ${text.slice(0, 200)}`,
        );
      }
      for (const item of parsed.items ?? []) {
        const at = start + item.index;
        if (at < start || at >= start + chunk.length) continue;
        out[at] = CATEGORY_KEYS.includes(item.category)
          ? item.category
          : 'other';
      }
    }
    // A chunk the model skipped is recorded as unanswered, not quietly counted
    // as correct or as `other`: a missing answer is a different failure from a
    // wrong one, and the scoring has to be able to tell them apart.
    return out;
  };
}

export const _test = { RULES, SYSTEM, SCHEMA, promptFor };
