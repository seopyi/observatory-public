'use client';

import { useEffect, useState } from 'react';
import { researchedProfile, researchedJobs } from '@/lib/career-research';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  careerDate,
  careerStages,
  jobMatch,
  safeJobUrl,
  type CareerJob,
  type CareerStage,
} from '@/lib/career';

const storageKey = 'world-observatory-career-v1';
const panel = 'rounded-xl border border-border bg-card p-4 sm:p-5';
const nativeSelect =
  'min-h-10 rounded-md border border-border bg-card px-3 text-sm text-foreground';
const discoveries = researchedJobs;
function newJob(): CareerJob {
  return {
    id: '',
    company: '',
    title: '',
    url: '',
    deadline: '',
    region: '',
    skills: '',
    minYears: '',
    stage: '관심',
    notes: '',
    document: '',
    nextAction: '',
    updatedAt: '',
  };
}

export function CareerView() {
  const profile = researchedProfile;
  const [jobs, setJobs] = useState<CareerJob[]>([]);
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState('');
  const [storageError, setStorageError] = useState(false);
  const [query, setQuery] = useState('');
  const [stage, setStage] = useState('전체');
  const [today] = useState(careerDate);
  useEffect(() => {
    let cancelled = false;
    queueMicrotask(() => {
      if (cancelled) return;
      try {
        const saved = localStorage.getItem(storageKey);
        if (saved) {
          const value = JSON.parse(saved);
          if (!value || value.version !== 1 || !Array.isArray(value.jobs))
            throw new Error('invalid');
          setJobs(
            value.jobs
              .filter(
                (job: CareerJob) =>
                  job &&
                  typeof job.id === 'string' &&
                  typeof job.title === 'string',
              )
              .map((job: CareerJob) => ({
                ...newJob(),
                ...Object.fromEntries(
                  Object.entries(job).filter(
                    ([, value]) => typeof value === 'string',
                  ),
                ),
                stage: careerStages.includes(job.stage) ? job.stage : '관심',
              })),
          );
        }
      } catch {
        setStorageError(true);
        setMessage(
          '저장된 기록을 읽지 못했습니다. 기존 데이터를 보호하기 위해 저장을 중단했습니다.',
        );
      }
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
  }, []);
  useEffect(() => {
    if (!ready || storageError) return;
    try {
      localStorage.setItem(
        storageKey,
        JSON.stringify({ version: 1, profile, jobs }),
      );
    } catch {
      queueMicrotask(() => {
        setStorageError(true);
        setMessage(
          '브라우저 저장에 실패했습니다. 백업 파일을 내려받아 기록을 보관하세요.',
        );
      });
    }
  }, [profile, jobs, ready, storageError]);
  function saveDiscovered(job: CareerJob) {
    setJobs((old) =>
      old.some((item) => safeJobUrl(item.url) === job.url)
        ? old
        : [...old, { ...job, updatedAt: new Date().toISOString() }],
    );
    setMessage(`${job.company} 공고를 보관했습니다.`);
  }
  function backup() {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify({ version: 1, profile, jobs }, null, 2)], {
        type: 'application/json',
      }),
    );
    const link = document.createElement('a');
    link.href = url;
    link.download = `career-${today}.json`;
    link.click();
    URL.revokeObjectURL(url);
  }
  const ranked = jobs
    .map((job) => ({ job, match: jobMatch(job, profile, today) }))
    .sort(
      (a, b) =>
        b.match.score - a.match.score ||
        (a.job.deadline || '9999').localeCompare(b.job.deadline || '9999'),
    );
  const visible = ranked.filter(
    ({ job }) =>
      (stage === '전체' || job.stage === stage) &&
      `${job.company} ${job.title} ${job.skills} ${job.notes}`
        .toLowerCase()
        .includes(query.toLowerCase()),
  );
  return (
    <div className="space-y-6">
      <header>
        <p className="text-xs tracking-widest text-primary">
          06 / CAREER DESK
        </p>
        <h2 className="mt-3 text-2xl font-semibold text-foreground">
          찾은 공고를 실제 지원으로 이어갑니다
        </h2>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">
          추천 공고를 살펴보고, 지원할 곳과 진행 상황을 관리하세요.
        </p>
      </header>
      <div className="flex flex-wrap gap-3 text-sm text-muted-foreground">
        <span>보관 {jobs.length}</span>
        <span>
          준비 {jobs.filter((job) => job.stage === '지원 준비').length}
        </span>
        <span>
          제출·전형{' '}
          {
            jobs.filter((job) => ['제출', '전형 진행'].includes(job.stage))
              .length
          }
        </span>
        <span>
          7일 이내 마감{' '}
          {
            jobs.filter(
              (job) =>
                job.deadline >= today &&
                job.deadline <=
                  careerDate(
                    new Date(
                      new Date(`${today}T00:00:00+09:00`).valueOf() +
                        7 * 86400000,
                    ),
                  ) &&
                ['관심', '지원 준비'].includes(job.stage),
            ).length
          }
        </span>
      </div>
      {message && (
        <output className="block rounded-lg border border-primary/20 p-3 text-sm text-primary">
          {message}
        </output>
      )}
      <fieldset
        disabled={!ready || storageError}
        className="space-y-6 disabled:opacity-60"
      >
        <section className="flex flex-col gap-2 rounded-xl border border-border bg-card px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-xs text-muted-foreground">내 지원 기준</h3>
            <p className="mt-1 text-sm text-foreground">
              개발 전반·풀스택 ·{' '}
              {profile.experience === '0'
                ? '신입'
                : `${profile.experience}년 경력`}
              {profile.projects.includes('재학') ? '·재학 중' : ''} ·{' '}
              {profile.region === '무관' ? '지역 무관' : profile.region}
            </p>
          </div>
          <p className="text-xs text-muted-foreground">
            기준을 바꾸고 싶으면 채팅으로 알려주세요.
          </p>
        </section>
        <section className={panel}>
          <h3 className="text-base font-medium text-foreground">공고 발견</h3>
          <p className="mt-2 text-xs leading-5 text-muted-foreground">
            10월 23일 확인한 추천 후보입니다. 세부 지원 자격은 원문에서
            확인하세요.
          </p>
          <div className="mt-4 grid gap-3 lg:grid-cols-3">
            {discoveries
              .filter(
                (job) =>
                  (!job.deadline || job.deadline >= today) &&
                  !jobs.some((saved) => safeJobUrl(saved.url) === job.url),
              )
              .map((job) => (
                <article
                  key={job.url}
                  className="rounded-lg border border-border p-3"
                >
                  <p className="text-xs text-primary">{job.company}</p>
                  <h4 className="my-2 text-sm text-foreground">{job.title}</h4>
                  <p className="my-2 text-xs leading-5 text-muted-foreground">
                    {job.nextAction}
                  </p>
                  <p className="mb-3 text-xs text-muted-foreground">
                    {job.deadline
                      ? `마감 ${job.deadline} · 시간 원문 확인`
                      : '마감·세부 직무 원문 확인'}
                  </p>
                  <a
                    href={job.url}
                    target="_blank"
                    rel="noreferrer"
                    className="text-sm text-info underline"
                  >
                    공고 원문
                  </a>
                  <Button
                    variant="ghost"
                    className="ml-2"
                    onClick={() => saveDiscovered(job)}
                  >
                    보관
                  </Button>
                </article>
              ))}
          </div>
          {!discoveries.some(
            (job) =>
              (!job.deadline || job.deadline >= today) &&
              !jobs.some((saved) => safeJobUrl(saved.url) === job.url),
          ) && (
            <p className="mt-3 text-sm text-muted-foreground">
              새로 보관할 추천 공고가 없습니다. 보관한 공고는 아래에서
              확인하세요.
            </p>
          )}
          <div className="mt-4 flex flex-wrap gap-3 text-sm text-info">
            <a
              href="https://www.jobkorea.co.kr/"
              target="_blank"
              rel="noreferrer"
            >
              잡코리아에서 찾기 ↗
            </a>
            <a
              href="https://www.jobplanet.co.kr/"
              target="_blank"
              rel="noreferrer"
            >
              잡플래닛에서 기업 확인 ↗
            </a>
            <a
              href="https://linkareer.com/recruit-home"
              target="_blank"
              rel="noreferrer"
            >
              링커리어에서 찾기 ↗
            </a>
          </div>
        </section>

        <section>
          <h3 className="text-lg font-medium text-foreground">지원 보관함</h3>
          <div className="my-4 flex flex-col gap-3 sm:flex-row">
            <Input
              aria-label="저장 공고 검색"
              placeholder="회사·직무·기술·메모 검색"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
            <select
              aria-label="지원 단계 필터"
              className={nativeSelect}
              value={stage}
              onChange={(event) => setStage(event.target.value)}
            >
              <option>전체</option>
              {careerStages.map((value) => (
                <option key={value}>{value}</option>
              ))}
            </select>
          </div>
          {!visible.length && (
            <p className={`${panel} text-sm text-muted-foreground`}>
              {jobs.length
                ? '조건에 맞는 공고가 없습니다.'
                : '공고를 저장하면 프로필과 비교해 검토 순서를 정리합니다.'}
            </p>
          )}
          <div className="grid gap-4 lg:grid-cols-2">
            {visible.map(({ job, match }) => (
              <article key={job.id} className={panel}>
                <div className="flex justify-between gap-3">
                  <p className="text-xs text-primary">
                    {job.company} · {job.stage}
                  </p>
                  <span className="text-xs text-info">{match.label}</span>
                </div>
                <h4 className="mt-3 text-base text-foreground">{job.title}</h4>
                <p className="mt-2 text-xs text-muted-foreground">
                  {job.region || '지역 미입력'} ·{' '}
                  {job.deadline || '마감 미확인'}
                </p>
                {job.nextAction && (
                  <p className="mt-3 text-sm leading-6 text-primary">
                    다음: {job.nextAction}
                  </p>
                )}
                <details className="mt-3 border-t border-border pt-3">
                  <summary className="cursor-pointer text-xs text-muted-foreground">
                    추천 이유·확인할 점
                  </summary>
                  <ul className="my-3 space-y-1 text-xs leading-5 text-foreground">
                    {match.reasons.map((reason) => (
                      <li key={reason}>✓ {reason}</li>
                    ))}
                    {match.checks.map((check) => (
                      <li key={check}>확인 · {check}</li>
                    ))}
                  </ul>
                  {job.document && (
                    <p className="mt-2 break-all text-xs text-muted-foreground">
                      서류: {job.document}
                    </p>
                  )}
                  {job.notes && (
                    <p className="mt-2 whitespace-pre-wrap text-xs leading-6 text-muted-foreground">
                      {job.notes}
                    </p>
                  )}
                </details>
                <div className="mt-4 flex flex-wrap items-center gap-3">
                  {safeJobUrl(job.url) && (
                    <a
                      href={safeJobUrl(job.url)}
                      target="_blank"
                      rel="noreferrer"
                      className="text-sm text-info underline"
                    >
                      원문·지원 ↗
                    </a>
                  )}

                  <select
                    className={nativeSelect}
                    aria-label={`${job.company} 지원 단계`}
                    value={job.stage}
                    onChange={(event) =>
                      setJobs((old) =>
                        old.map((item) =>
                          item.id === job.id
                            ? {
                                ...item,
                                stage: event.target.value as CareerStage,
                                updatedAt: new Date().toISOString(),
                              }
                            : item,
                        ),
                      )
                    }
                  >
                    {careerStages.map((value) => (
                      <option key={value}>{value}</option>
                    ))}
                  </select>
                </div>
              </article>
            ))}
          </div>
        </section>
      </fieldset>
      <details className="text-xs text-muted-foreground">
        <summary className="cursor-pointer">기록 관리</summary>
        <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
          <p>{ready ? '이 브라우저에 저장됩니다.' : '기록을 불러오는 중…'}</p>
          <Button variant="outline" disabled={!ready} onClick={backup}>
            기록 백업
          </Button>
        </div>
      </details>
    </div>
  );
}
