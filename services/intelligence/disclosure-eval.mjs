/**
 * Score the disclosure classifiers against the hand-labelled sample.
 *
 *   node disclosure-eval.mjs --rules          rule table only, no API key needed
 *   node disclosure-eval.mjs --llm            model as well (needs credentials)
 *   node disclosure-eval.mjs --llm --split test
 *   node disclosure-eval.mjs --corpus       rule coverage over every disclosure
 *
 * The labels were written before either classifier existed and are not edited
 * after a run. The test half is the headline; the train half is reported only
 * to show how much of the gap is memorisation.
 */
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createPool, withTransaction } from './src/db.mjs';
import { loadConfig } from './src/config.mjs';
import {
  classifyByRules,
  createLlmClassifier,
  reportNameOf,
  CLASSIFIER_MODEL,
} from './src/trading/disclosure-classify.mjs';
import { CATEGORY_KEYS } from './src/trading/disclosure-taxonomy.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const has = (flag) => args.includes(flag);
const value = (flag, fallback) => {
  const at = args.indexOf(flag);
  return at >= 0 && args[at + 1] ? args[at + 1] : fallback;
};
const out = (line = '') => process.stdout.write(`${line}\n`);

const SAMPLE_SEED = '20260924';
const SAMPLE_SIZE = 200;

function labels() {
  const file = path.join(here, 'data', 'disclosure-labels.json');
  return JSON.parse(readFileSync(file, 'utf8')).labels;
}

/** The same rows every run: ordered by a hash of the fingerprint, not by time. */
async function sample(pool) {
  return withTransaction(pool, async (client) => {
    const result = await client.query(
      `SELECT fingerprint, title FROM intelligence_items
       WHERE source_id = 'opendart-disclosures'
       ORDER BY md5(fingerprint || $1) LIMIT $2`,
      [SAMPLE_SEED, SAMPLE_SIZE],
    );
    return result.rows.map((row) => ({
      fingerprint: row.fingerprint,
      report: reportNameOf(row.title),
    }));
  });
}

const splitOf = (rows) => {
  const ordered = [...rows].sort((a, b) =>
    createHash('sha256')
      .update(`${a.fingerprint}split`)
      .digest('hex')
      .localeCompare(
        createHash('sha256').update(`${b.fingerprint}split`).digest('hex'),
      ),
  );
  return { train: ordered.slice(0, 100), test: ordered.slice(100) };
};

function score(rows, truth, predicted) {
  const perCategory = new Map();
  let right = 0;
  let unanswered = 0;
  const wrong = [];
  rows.forEach((row, i) => {
    const gold = truth[i];
    const guess = predicted[i];
    const stat = perCategory.get(gold) ?? { total: 0, right: 0 };
    stat.total += 1;
    if (guess === null || guess === undefined) unanswered += 1;
    else if (guess === gold) {
      right += 1;
      stat.right += 1;
    } else wrong.push({ report: row.report, gold, guess });
    perCategory.set(gold, stat);
  });
  return {
    total: rows.length,
    right,
    unanswered,
    accuracy: rows.length ? (right / rows.length) * 100 : 0,
    perCategory,
    wrong,
  };
}

function report(name, result) {
  out(
    `${name}: ${result.right}/${result.total} = ${result.accuracy.toFixed(1)}%` +
      (result.unanswered ? ` · 미응답 ${result.unanswered}` : ''),
  );
  const rows = CATEGORY_KEYS.filter((key) => result.perCategory.has(key)).map(
    (key) => {
      const stat = result.perCategory.get(key);
      return `    ${key.padEnd(15)} ${String(stat.right).padStart(3)}/${String(stat.total).padEnd(3)} ${((stat.right / stat.total) * 100).toFixed(0)}%`;
    },
  );
  for (const line of rows) out(line);
  if (result.wrong.length) {
    out('  틀린 것:');
    for (const miss of result.wrong.slice(0, 12))
      out(`    ${miss.gold} → ${miss.guess}  ${miss.report.slice(0, 60)}`);
    if (result.wrong.length > 12) out(`    … 외 ${result.wrong.length - 12}건`);
  }
}

/**
 * The sample says how often the rules are right; this says how much they never
 * reach. A title the table cannot place is not a wrong answer, it is an absent
 * one, and that gap is the only part of this job a model could be paid for.
 */
async function corpus(pool) {
  const rows = await withTransaction(
    pool,
    async (client) =>
      (
        await client.query(
          `SELECT title FROM intelligence_items WHERE source_id = 'opendart-disclosures'`,
        )
      ).rows,
  );
  const counts = new Map();
  const unreached = new Map();
  for (const row of rows) {
    const category = classifyByRules(row.title);
    counts.set(category, (counts.get(category) ?? 0) + 1);
    if (category === 'other') {
      const name = reportNameOf(row.title);
      unreached.set(name, (unreached.get(name) ?? 0) + 1);
    }
  }
  out(`전체 공시 ${rows.length}건`);
  for (const [category, n] of [...counts].sort((a, b) => b[1] - a[1]))
    out(
      `    ${category.padEnd(15)} ${String(n).padStart(4)}  ${((n / rows.length) * 100).toFixed(1)}%`,
    );
  const other = counts.get('other') ?? 0;
  out('');
  out(
    `규칙이 범주를 준 비율 ${(((rows.length - other) / rows.length) * 100).toFixed(1)}% · ` +
      `other로 남은 ${other}건에 고유 유형 ${unreached.size}개`,
  );
  for (const [name, n] of [...unreached]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 20))
    out(`    ${String(n).padStart(3)}  ${name.slice(0, 66)}`);
}

async function main() {
  const table = labels();
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  let rows;
  try {
    if (has('--corpus')) {
      await corpus(pool);
      if (args.length === 1) return;
    }
    rows = await sample(pool);
  } finally {
    await pool.end().catch(() => undefined);
  }
  const unlabelled = rows.filter((row) => !table[row.report]);
  if (unlabelled.length)
    throw new Error(
      `정답이 없는 공시 ${unlabelled.length}건: ${unlabelled[0].report}`,
    );

  const { train, test } = splitOf(rows);
  const which = value('--split', 'both');
  const parts =
    which === 'both' ? { train, test } : { [which]: { train, test }[which] };

  out(`표본 ${rows.length}건 · 정답 ${Object.keys(table).length}개 유형`);
  out('');

  for (const [name, part] of Object.entries(parts)) {
    const truth = part.map((row) => table[row.report]);
    out(`── ${name} (${part.length}건) ──`);
    if (!has('--llm') || has('--rules'))
      report(
        '규칙',
        score(
          part,
          truth,
          part.map((row) => classifyByRules(row.report)),
        ),
      );
    if (has('--llm')) {
      const { default: Anthropic } = await import('@anthropic-ai/sdk');
      const usage = { input: 0, output: 0 };
      const classify = createLlmClassifier({
        client: new Anthropic(),
        model: value('--model', CLASSIFIER_MODEL),
        onUsage: (u) => {
          usage.input += u.input_tokens ?? 0;
          usage.output += u.output_tokens ?? 0;
        },
      });
      const predicted = await classify(part.map((row) => row.report));
      report(
        `모델 (${value('--model', CLASSIFIER_MODEL)})`,
        score(part, truth, predicted),
      );
      const cost = (usage.input / 1e6) * 5 + (usage.output / 1e6) * 25;
      out(
        `  토큰 입력 ${usage.input.toLocaleString()} · 출력 ${usage.output.toLocaleString()} · 약 $${cost.toFixed(4)}`,
      );
    }
    out('');
  }
}

main().catch((error) => {
  process.stderr.write(`${String(error?.message ?? error)}\n`);
  process.exitCode = 1;
});
