import { load } from 'cheerio';
import { fingerprint } from '../lib/identity.mjs';

const monthNames = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  jun: 6,
  jul: 7,
  aug: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};

function clean(value) {
  return String(value ?? '').replace(/\s+/g, ' ').trim();
}

function zonedIso({ year, month, day, hour = 12, minute = 0 }, timeZone) {
  const desired = Date.UTC(year, month - 1, day, hour, minute, 0);
  let guess = desired;
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });
  for (let index = 0; index < 3; index += 1) {
    const parts = Object.fromEntries(
      formatter
        .formatToParts(new Date(guess))
        .filter((part) => part.type !== 'literal')
        .map((part) => [part.type, Number(part.value)]),
    );
    const represented = Date.UTC(
      parts.year,
      parts.month - 1,
      parts.day,
      parts.hour,
      parts.minute,
      parts.second,
    );
    guess += desired - represented;
  }
  return new Date(guess).toISOString();
}

function event(sourceId, values) {
  const externalId = `${values.countryCode}:${values.startsAt.slice(0, 7)}:${values.title}:${values.referencePeriod ?? ''}`;
  return {
    fingerprint: fingerprint(sourceId, externalId),
    externalId,
    title: values.title,
    category: values.category ?? '경제지표',
    venue: values.countryLabel,
    startsAt: values.startsAt,
    endsAt: values.endsAt ?? null,
    url: values.url,
    metadata: {
      eventType: 'economic',
      countryCode: values.countryCode,
      countryLabel: values.countryLabel,
      importance: values.importance ?? 2,
      indicatorKey: values.indicatorKey ?? null,
      referencePeriod: values.referencePeriod ?? null,
      timeLabel: values.timeLabel ?? null,
      timeCertainty: values.timeCertainty ?? 'official',
      sourceNote: values.sourceNote ?? null,
    },
  };
}

export function parseBlsSchedule(body, context = {}) {
  const sourceId = context.sourceId ?? 'bls-release-calendar';
  const unfolded = String(body).replace(/\r?\n[ \t]/g, '');
  const events = [];
  for (const block of unfolded.split('BEGIN:VEVENT').slice(1)) {
    const title = block.match(/(?:^|\n)SUMMARY:(.+)/)?.[1]?.trim();
    const date = block.match(/DTSTART(?:;TZID=(?:US-Eastern|America\/New_York))?:(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?/);
    if (!title || !date || !/^(Employment Situation|Consumer Price Index|Producer Price Index|Employment Cost Index|Job Openings and Labor Turnover Survey)$/.test(title)) continue;
    const values = { year: +date[1], month: +date[2], day: +date[3], hour: +date[4], minute: +date[5] };
    const startsAt = date[7] ? new Date(Date.UTC(values.year, values.month - 1, values.day, values.hour, values.minute)).toISOString()
      : zonedIso(values, 'America/New_York');
    events.push(event(sourceId, { title, startsAt, countryCode: 'US', countryLabel: '미국',
      importance: 3, category: /Price/.test(title) ? '물가' : '고용', timeCertainty: 'official',
      indicatorKey: title === 'Employment Situation' ? 'macro_us_payroll_change' : title === 'Consumer Price Index' ? 'macro_us_cpi_yoy' : null,
      url: 'https://www.bls.gov/schedule/news_release/', timeLabel: `${date[4]}:${date[5]} ET` }));
  }
  if (!events.length) throw new Error('BLS calendar contained no supported release times');
  return { items: [], events, metrics: [] };
}

function parseEnglishMonthDate(value, year) {
  const match = clean(value).match(/^([A-Za-z]+)\s+(\d{1,2})/);
  if (!match) return null;
  const month = monthNames[match[1].toLowerCase()];
  return month ? { year, month, day: Number(match[2]) } : null;
}

function beaDefinition(title) {
  if (/Personal Income and Outlays/i.test(title)) {
    return { importance: 3, indicatorKey: 'macro_us_core_pce_yoy', category: '물가·소비' };
  }
  if (/\bGDP\b/i.test(title) && !/by County|by State/i.test(title)) {
    return { importance: 3, indicatorKey: 'macro_us_real_gdp_qoq', category: '성장' };
  }
  if (/International Trade in Goods and Services/i.test(title)) {
    return { importance: 2, indicatorKey: null, category: '무역' };
  }
  if (/Corporate Profits/i.test(title)) {
    return { importance: 2, indicatorKey: null, category: '기업이익' };
  }
  return null;
}

export function parseBeaSchedule(body, context = {}) {
  const $ = load(body);
  const heading = $('th[aria-sort], th').filter((_, node) => /Year\s+20\d{2}/i.test($(node).text())).first();
  const year = Number(clean(heading.text()).match(/20\d{2}/)?.[0] ?? new Date().getUTCFullYear());
  const events = [];
  $('table tbody tr').each((_, row) => {
    const dateText = clean($(row).find('.release-date').text());
    const timeText = clean($(row).find('small').first().text());
    const title = clean($(row).find('.release-title').text());
    const date = parseEnglishMonthDate(dateText, year);
    const definition = beaDefinition(title);
    if (!date || !title || !definition) return;
    const time = timeText.match(/(\d{1,2}):(\d{2})\s*(AM|PM)/i);
    let hour = time ? Number(time[1]) % 12 : 8;
    if (time?.[3].toUpperCase() === 'PM') hour += 12;
    const minute = time ? Number(time[2]) : 30;
    events.push(
      event(context.sourceId ?? 'bea-calendar', {
        ...definition,
        countryCode: 'US',
        countryLabel: '미국',
        title,
        startsAt: zonedIso({ ...date, hour, minute }, 'America/New_York'),
        timeLabel: timeText ? `${timeText} ET` : '발표 시각 공식 페이지 확인',
        timeCertainty: timeText ? 'official' : 'date-only',
        referencePeriod: title.match(/(?:\d(?:st|nd|rd|th) Quarter|[A-Za-z]+)\s+20\d{2}/i)?.[0] ?? null,
        url: context.url,
      }),
    );
  });
  if (!events.length) throw new Error('BEA schedule did not contain tracked releases.');
  return { items: [], events, metrics: [] };
}

export function parseFedSchedule(body, context = {}) {
  const $ = load(body);
  const currentYear = new Date().getUTCFullYear();
  const events = [];
  $('a[id]').each((_, anchor) => {
    const heading = clean($(anchor).text());
    const year = Number(heading.match(/^(20\d{2}) FOMC Meetings$/)?.[1]);
    if (!year || year < currentYear || year > currentYear + 1) return;
    $(anchor)
      .closest('.panel')
      .find('.fomc-meeting')
      .each((__, node) => {
        const monthText = clean($(node).find('.fomc-meeting__month').text());
        const dayText = clean($(node).find('.fomc-meeting__date').text());
        const dateText = clean(`${monthText} ${dayText}`);
        const match = dateText.match(/([A-Za-z]+)\s+(\d{1,2})(?:-(\d{1,2}))?/);
        const month = match ? monthNames[match[1].toLowerCase()] : null;
        if (!match || !month) return;
        const endDay = Number(match[3] ?? match[2]);
        const startsAt = zonedIso(
          { year, month, day: endDay, hour: 14, minute: 0 },
          'America/New_York',
        );
        events.push(
          event(context.sourceId ?? 'fed-fomc-calendar', {
            countryCode: 'US',
            countryLabel: '미국',
            category: '기준금리',
            importance: 3,
            indicatorKey: 'macro_us_fed_target_upper',
            title: 'FOMC 기준금리 결정',
            startsAt,
            timeLabel: '14:00 ET (결정문 통상 발표 시각)',
            timeCertainty: 'typical',
            sourceNote: /\*|Projection Materials/i.test($(node).text())
              ? '경제전망 요약 동반 회의'
              : null,
            url: context.url,
          }),
        );
      });
  });
  if (!events.length) throw new Error('Fed calendar did not contain current-year FOMC meetings.');
  return { items: [], events, metrics: [] };
}

export function parseBokSchedule(body, context = {}) {
  const $ = load(body);
  const currentYear = new Date().getUTCFullYear();
  const table = $('h3')
    .filter((_, node) => clean($(node).text()) === String(currentYear))
    .first()
    .nextAll('div.table')
    .first();
  const events = [];
  table.find('td').each((_, node) => {
    const dateText = clean($(node).text()).replace(/\u00a0/g, ' ');
    const match = dateText.match(/([A-Za-z]+)\.(?:\s*)(\d{1,2})/);
    const month = match ? monthNames[match[1].toLowerCase()] : null;
    if (!match || !month) return;
    events.push(
      event(context.sourceId ?? 'bok-mpb-calendar', {
        countryCode: 'KR',
        countryLabel: '한국',
        category: '기준금리',
        importance: 3,
        title: '한국은행 금융통화위원회 기준금리 결정',
        startsAt: zonedIso(
          { year: currentYear, month, day: Number(match[2]), hour: 9 },
          'Asia/Seoul',
        ),
        timeLabel: '발표 시각은 당일 공식 공지 확인',
        timeCertainty: 'date-only',
        url: context.url,
      }),
    );
  });
  if (!events.length) throw new Error('Bank of Korea schedule did not contain current-year meetings.');
  return { items: [], events, metrics: [] };
}

export function parseEcbSchedule(body, context = {}) {
  const $ = load(body);
  const events = [];
  $('dt').each((_, node) => {
    const dateText = clean($(node).text());
    const title = clean($(node).next('dd').text());
    const match = dateText.match(/^(\d{2})\/(\d{2})\/(20\d{2})$/);
    if (!match || !/monetary policy meeting/i.test(title) || !/Day 2|press conference/i.test(title)) return;
    const date = { year: Number(match[3]), month: Number(match[2]), day: Number(match[1]) };
    events.push(
      event(context.sourceId ?? 'ecb-policy-calendar', {
        countryCode: 'EU',
        countryLabel: '유로존',
        category: '기준금리',
        importance: 3,
        title: 'ECB 통화정책 결정·기자회견',
        startsAt: zonedIso({ ...date, hour: 14, minute: 15 }, 'Europe/Berlin'),
        timeLabel: '14:15 CET/CEST (통상 결정문 발표 시각)',
        timeCertainty: 'typical',
        sourceNote: title,
        url: context.url,
      }),
    );
  });
  if (!events.length) throw new Error('ECB calendar did not contain monetary-policy meetings.');
  return { items: [], events, metrics: [] };
}

function koreanScheduleDefinition(title) {
  if (/소비자물가동향/.test(title)) {
    return { category: '물가', importance: 3 };
  }
  if (/고용동향/.test(title)) {
    return { category: '고용', importance: 3 };
  }
  if (/산업활동동향/.test(title)) {
    return { category: '경기', importance: 3 };
  }
  if (/온라인쇼핑동향|서비스업동향/.test(title)) {
    return { category: '소비', importance: 1 };
  }
  return null;
}

export function parseKostatSchedule(body, context = {}) {
  const $ = load(body);
  const events = [];
  $('table tbody tr, table tr').each((_, row) => {
    const cells = $(row).find('td');
    if (cells.length < 3) return;
    const dateText = clean(cells.eq(0).text());
    const timeText = clean(cells.eq(1).text());
    const title = clean(cells.eq(2).text());
    const definition = koreanScheduleDefinition(title);
    const date = dateText.match(/^(\d{1,2})\.(\d{1,2})\./);
    const time = timeText.match(/^(\d{1,2}):(\d{2})/);
    const year = Number(title.match(/(20\d{2})년/)?.[1] ?? new Date().getUTCFullYear());
    if (!definition || !date || !time) return;
    events.push(
      event(context.sourceId ?? 'kostat-calendar', {
        ...definition,
        countryCode: 'KR',
        countryLabel: '한국',
        title,
        startsAt: zonedIso(
          {
            year,
            month: Number(date[1]),
            day: Number(date[2]),
            hour: Number(time[1]),
            minute: Number(time[2]),
          },
          'Asia/Seoul',
        ),
        timeLabel: `${timeText} KST`,
        timeCertainty: 'official',
        referencePeriod: title.match(/20\d{2}년\s*\d{1,2}월/)?.[0] ?? null,
        url: context.url,
      }),
    );
  });
  if (!events.length) throw new Error('KOSTAT schedule did not contain tracked releases.');
  return { items: [], events, metrics: [] };
}

function nbsDefinition(title) {
  if (/National Economic Performance/i.test(title)) {
    return { category: '성장·경기', importance: 3, hour: 10, minute: 0 };
  }
  if (/Quarterly Value Added/i.test(title)) {
    return { category: '성장', importance: 3, hour: 9, minute: 30 };
  }
  if (/Purchasing Managers.*Index|\bPMI\b/i.test(title)) {
    return { category: '경기', importance: 3, hour: 9, minute: 30 };
  }
  if (/Consumer Price Index|\bCPI\b/i.test(title)) {
    return { category: '물가', importance: 3, hour: 9, minute: 30 };
  }
  if (/Producer Price Index/i.test(title)) {
    return { category: '물가', importance: 2, hour: 9, minute: 30 };
  }
  return null;
}

export function parseNbsSchedule(body, context = {}) {
  const $ = load(body);
  const pageText = clean($('body').text());
  const year = Number(
    pageText.match(/Release Calendar[^\d]*(20\d{2})/i)?.[1] ??
      context.year ??
      new Date().getUTCFullYear(),
  );
  const events = [];
  $('table tr').each((_, row) => {
    const cells = $(row).find('th,td');
    if (cells.length < 14) return;
    const title = clean(cells.eq(1).text());
    const definition = nbsDefinition(title);
    if (!definition) return;
    for (let month = 1; month <= 12; month += 1) {
      const candidates = [...clean(cells.eq(month + 1).text()).matchAll(/(\d{1,2})\//g)];
      const day = Number(candidates.at(-1)?.[1]);
      const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
      if (!day || day > maxDay) continue;
      events.push(
        event(context.sourceId ?? 'nbs-calendar', {
          countryCode: 'CN',
          countryLabel: '중국',
          category: definition.category,
          importance: definition.importance,
          title,
          startsAt: zonedIso(
            {
              year,
              month,
              day,
              hour: definition.hour,
              minute: definition.minute,
            },
            'Asia/Shanghai',
          ),
          timeLabel: `${String(definition.hour).padStart(2, '0')}:${String(
            definition.minute,
          ).padStart(2, '0')} CST`,
          timeCertainty: 'official',
          sourceNote: 'NBS 연간 발표계획의 날짜는 변경될 수 있습니다.',
          url: context.url,
        }),
      );
    }
  });
  if (!events.length) throw new Error('NBS schedule did not contain tracked releases.');
  return { items: [], events, metrics: [] };
}

export function parseBojSchedule(body, context = {}) {
  const $ = load(body);
  const currentYear = new Date().getUTCFullYear();
  const events = [];
  $('table').each((_, table) => {
    const year = Number(
      clean($(table).parent().prevAll('h2').first().text()).match(/20\d{2}/)?.[0],
    );
    if (!year || year < currentYear || year > currentYear + 1) return;
    $(table)
      .find('tr')
      .slice(2)
      .each((__, row) => {
        const dateText = clean($(row).find('th,td').first().text());
        const monthMatch = dateText.match(/^([A-Za-z]+)\.?\s+(\d{1,2})/);
        const allDays = [...dateText.matchAll(/(?:^|,\s*)(\d{1,2})\s*\(/g)];
        const month = monthMatch
          ? monthNames[monthMatch[1].toLowerCase()]
          : null;
        const day = Number(allDays.at(-1)?.[1] ?? monthMatch?.[2]);
        if (!month || !day) return;
        events.push(
          event(context.sourceId ?? 'boj-mpm-calendar', {
            countryCode: 'JP',
            countryLabel: '일본',
            category: '기준금리',
            importance: 3,
            title: '일본은행 금융정책결정회의',
            startsAt: zonedIso({ year, month, day, hour: 12 }, 'Asia/Tokyo'),
            timeLabel: '결과 발표 시각은 회의 당일 확정',
            timeCertainty: 'date-only',
            sourceNote: dateText.replace(/\[PDF[^\]]*\]/gi, '').trim(),
            url: context.url,
          }),
        );
      });
  });
  if (!events.length) throw new Error('BOJ schedule did not contain policy meetings.');
  return { items: [], events, metrics: [] };
}
