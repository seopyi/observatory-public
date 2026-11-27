import { randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const archive = fileURLToPath(
  new URL('../public/github-weekly/reports.json', import.meta.url),
);
const repoName = /^[A-Za-z0-9-]+\/[A-Za-z0-9_.-]+$/;

function validateReport(report) {
  const { date, repositories } = report ?? {};
  const parsed = new Date(date);
  if (
    typeof date !== 'string' ||
    !Number.isFinite(parsed.valueOf()) ||
    parsed.toISOString().slice(0, 10) !== date
  ) {
    throw new Error('Expected the Korean publication date as YYYY-MM-DD.');
  }
  if (
    !Array.isArray(repositories) ||
    repositories.length < 1 ||
    repositories.length > 10
  ) {
    throw new Error('Expected between 1 and 10 repositories.');
  }

  const names = new Set();
  const ranked = repositories.map((repo) => {
    const { name, stars, metric, summary, source } = repo ?? {};
    if (
      typeof name !== 'string' ||
      !repoName.test(name) ||
      /\/(?:\.|\.\.)$/.test(name) ||
      names.has(name.toLowerCase()) ||
      !Number.isSafeInteger(stars) ||
      !['net', 'trending'].includes(metric) ||
      (metric === 'trending' && stars < 0) ||
      typeof summary !== 'string' ||
      !summary.trim() ||
      summary.length > 480 ||
      !['readme', 'description'].includes(source)
    ) {
      throw new Error('Invalid or repeated repository entry.');
    }
    names.add(name.toLowerCase());
    return { name, stars, metric, summary: summary.trim(), source };
  });

  return {
    date,
    repositories: ranked.sort((left, right) => right.stars - left.stars),
  };
}

function readArchive() {
  try {
    return JSON.parse(readFileSync(archive, 'utf8')).map(validateReport);
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
}

const input = process.argv[2];
if (!input) {
  throw new Error('Usage: node scripts/publish-github-weekly.mjs report.json');
}

const report = validateReport(JSON.parse(readFileSync(input, 'utf8')));
const lock = fileURLToPath(
  new URL('../.github-weekly-report-lock', import.meta.url),
);
const temporary = fileURLToPath(
  new URL(`../.github-weekly-report-${randomUUID()}.tmp`, import.meta.url),
);
writeFileSync(lock, String(process.pid), { flag: 'wx' });
try {
  const issues = readArchive().filter((issue) => issue.date !== report.date);
  issues.push(report);
  issues.sort((left, right) => right.date.localeCompare(left.date));
  writeFileSync(temporary, JSON.stringify(issues, null, 2) + '\n', {
    flag: 'wx',
  });
  renameSync(temporary, archive);
  console.log(
    `Published ${report.date} with ${report.repositories.length} repositories.`,
  );
} finally {
  rmSync(temporary, { force: true });
  rmSync(lock, { force: true });
}
