import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  classifyByRules,
  createLlmClassifier,
  reportNameOf,
  CHUNK_SIZE,
  _test,
} from '../src/trading/disclosure-classify.mjs';
import {
  CATEGORY_KEYS,
  ACTIONABLE,
  isActionable,
  DISCLOSURE_CATEGORIES,
} from '../src/trading/disclosure-taxonomy.mjs';

test('the company name and an amendment prefix are stripped before matching', () => {
  assert.equal(
    reportNameOf('서진시스템 · [기재정정]타인에대한채무보증결정'),
    '타인에대한채무보증결정',
  );
  assert.equal(reportNameOf('동방 · 감자결정'), '감자결정');
  assert.equal(reportNameOf(''), '');
  assert.equal(reportNameOf(undefined), '');
  // A report name that itself contains the separator keeps its own tail.
  assert.equal(reportNameOf('가 · 나 · 다'), '나 · 다');
});

test('issuing and buying back the same instrument land on opposite sides', () => {
  assert.equal(
    classifyByRules('갑 · 주요사항보고서(전환사채권발행결정)'),
    'dilution',
  );
  assert.equal(
    classifyByRules('갑 · 주요사항보고서(자기전환사채만기전취득결정)'),
    'buyback',
  );
  assert.equal(
    classifyByRules('갑 · 주요사항보고서(자기주식처분결정)'),
    'dilution',
  );
  assert.equal(
    classifyByRules('갑 · 주요사항보고서(자기주식취득결정)'),
    'buyback',
  );
});

test('fund paperwork never reaches the categories meant for operating companies', () => {
  // A fund prospectus and a company prospectus share a report name; only the
  // vehicle in the parentheses separates them, and the fund rule runs first.
  assert.equal(
    classifyByRules(
      '한화자산운용 · 투자설명서(집합투자증권)(한화PLUS고배당저변동50증권상장지수투자신탁(주식))',
    ),
    'fund',
  );
  assert.equal(classifyByRules('갑 · 투자설명서(일괄신고)'), 'routine');
  assert.equal(
    classifyByRules(
      '을 · 증권발행실적보고서(집합투자증권)(교보악사Tomorrow장기우량증권투자신탁K-1호(채권))',
    ),
    'fund',
  );
  assert.equal(classifyByRules('을 · 증권발행실적보고서'), 'routine');
});

test('an unknown report name is left as other rather than forced into a category', () => {
  assert.equal(classifyByRules('갑 · 듣도보도못한신규공시서식'), 'other');
  assert.equal(classifyByRules('갑 · '), 'other');
});

test('every label in the frozen answer key is a category the taxonomy defines', () => {
  const file = new URL('../data/disclosure-labels.json', import.meta.url);
  const { labels } = JSON.parse(readFileSync(file, 'utf8'));
  const used = new Set(Object.values(labels));
  for (const category of used)
    assert.ok(
      CATEGORY_KEYS.includes(category),
      `분류 체계에 없는 정답 범주: ${category}`,
    );
  assert.ok(Object.keys(labels).length > 100);
});

test('only the categories a rule may act on are marked actionable', () => {
  for (const category of ACTIONABLE)
    assert.ok(CATEGORY_KEYS.includes(category), category);
  // The three high-volume noise buckets must never authorise a trade.
  for (const quiet of ['ownership', 'routine', 'fund', 'other'])
    assert.equal(isActionable(quiet), false, quiet);
  assert.equal(isActionable('dilution'), true);
  // Direction records a mechanical effect, so every category declares one.
  for (const key of CATEGORY_KEYS)
    assert.ok(
      ['positive', 'negative', 'neutral', 'unknown'].includes(
        DISCLOSURE_CATEGORIES[key].direction,
      ),
      key,
    );
});

function fakeClient(handler) {
  const calls = [];
  return {
    calls,
    messages: {
      create: async (params) => {
        calls.push(params);
        return handler(params, calls.length - 1);
      },
    },
  };
}

const answer = (items) => ({
  content: [{ type: 'text', text: JSON.stringify({ items }) }],
  usage: { input_tokens: 10, output_tokens: 5 },
});

test('the model classifier chunks its input and keeps answers in the caller order', async () => {
  const titles = Array.from({ length: 7 }, (_, i) => `갑 · 공시${i}`);
  const client = fakeClient((params) => {
    const lines = params.messages[0].content.split('\n');
    return answer(
      lines.map((_, index) => ({
        index,
        category: index % 2 === 0 ? 'dilution' : 'buyback',
      })),
    );
  });
  const classify = createLlmClassifier({ client, chunkSize: 3 });
  const result = await classify(titles);

  assert.equal(client.calls.length, 3); // 3 + 3 + 1
  assert.deepEqual(result, [
    'dilution',
    'buyback',
    'dilution',
    'dilution',
    'buyback',
    'dilution',
    'dilution',
  ]);
  // Each chunk is numbered from zero, so an index is only ever local to it.
  assert.equal(client.calls[1].messages[0].content.split('\n')[0], '0. 공시3');
  assert.equal(client.calls[0].output_config.format.type, 'json_schema');
  assert.equal(client.calls[0].output_config.effort, 'low');
});

test('a category outside the taxonomy is recorded as other, and a skipped row stays unanswered', async () => {
  const client = fakeClient(() =>
    answer([
      { index: 0, category: '유상증자' }, // not a taxonomy key
      { index: 2, category: 'distress' }, // index 1 never answered
      { index: 99, category: 'dilution' }, // outside the chunk entirely
    ]),
  );
  const classify = createLlmClassifier({ client, chunkSize: CHUNK_SIZE });
  const result = await classify(['갑 · 하나', '갑 · 둘', '갑 · 셋']);
  assert.deepEqual(result, ['other', null, 'distress']);
});

test('an unparseable response fails loudly instead of scoring as a wrong guess', async () => {
  const client = fakeClient(() => ({
    content: [{ type: 'text', text: '분류 결과를 알려드리겠습니다' }],
    usage: {},
  }));
  const classify = createLlmClassifier({ client });
  await assert.rejects(
    () => classify(['갑 · 하나']),
    /JSON으로 읽지 못했습니다/,
  );
});

test('the classifier refuses to run without a client rather than inventing one', () => {
  assert.throws(() => createLlmClassifier(), /클라이언트가 필요합니다/);
  assert.throws(() => createLlmClassifier({}), /클라이언트가 필요합니다/);
});

test('the prompt lists every category so the model cannot be asked for an unknown one', () => {
  for (const key of CATEGORY_KEYS) assert.ok(_test.SYSTEM.includes(key), key);
  assert.deepEqual(
    _test.SCHEMA.properties.items.items.properties.category.enum,
    [...CATEGORY_KEYS],
  );
  assert.equal(_test.promptFor(['가', '나']), '0. 가\n1. 나');
});
