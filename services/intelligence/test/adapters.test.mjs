import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCisaKev } from '../src/adapters/cisa-kev.mjs';
import { parseCoexEvents } from '../src/adapters/coex-events.mjs';
import {
  parseBeaSchedule,
  parseBojSchedule,
  parseBokSchedule,
  parseEcbSchedule,
  parseFedSchedule,
  parseKostatSchedule,
  parseNbsSchedule,
} from '../src/adapters/economic-calendar.mjs';
import { parseFredSeries } from '../src/adapters/fred-series.mjs';
import { parseKcmiSeminars } from '../src/adapters/kcmi-seminars.mjs';
import { parseRss } from '../src/adapters/rss.mjs';
import { parseSetecEvents } from '../src/adapters/setec-events.mjs';
import { parseTreasuryYields } from '../src/adapters/treasury-yields.mjs';

test('RSS parser keeps metadata and strips unsafe markup', () => {
  const result = parseRss(
    `<?xml version="1.0"?><rss><channel><item>
      <title><![CDATA[Official <b>update</b>]]></title>
      <link>https://example.com/story?utm_source=test</link>
      <guid>story-1</guid><pubDate>Wed, 09 Sep 2026 00:00:00 GMT</pubDate>
      <description><![CDATA[<script>bad()</script><p>Useful summary</p>]]></description>
    </item></channel></rss>`,
    {
      sourceId: 'official',
      url: 'https://example.com/feed',
      kind: 'technology-release',
    },
  );
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].title, 'Official update');
  assert.equal(result.items[0].summary, 'Useful summary');
  assert.equal(result.items[0].url, 'https://example.com/story');
  assert.equal(result.items[0].kind, 'technology-release');
});

test('RSS parser permits a DOCTYPE string inside an encoded article body', () => {
  const result = parseRss(
    `<?xml version="1.0"?><rss><channel><item><title>Release</title>
      <link>https://example.com/release</link>
      <description><![CDATA[Example code: <!DOCTYPE html>]]></description>
    </item></channel></rss>`,
    { sourceId: 'official', url: 'https://example.com/feed', kind: 'release' },
  );
  assert.equal(result.items.length, 1);
});

test('RSS parser reads CDATA-only links and dates used by Korean public feeds', () => {
  const result = parseRss(
    `<rss version="2.0"><channel><item>
      <title><![CDATA[ PostgreSQL 제품 보안 업데이트 권고 ]]></title>
      <link><![CDATA[ https://example.go.kr/notice?id=72184 ]]></link>
      <pubDate><![CDATA[ 2026-09-10 ]]></pubDate>
    </item></channel></rss>`,
    {
      sourceId: 'public-security-feed',
      url: 'https://example.go.kr/rss',
      kind: 'security-advisory',
    },
  );
  assert.equal(result.items[0].url, 'https://example.go.kr/notice?id=72184');
  assert.equal(result.items[0].publishedAt, '2026-09-10T00:00:00.000Z');
});

test('CISA parser normalizes only valid CVE rows', () => {
  const result = parseCisaKev(
    JSON.stringify({
      dateReleased: '2026-09-10T00:00:00Z',
      catalogVersion: '2026.09.10',
      count: 2,
      vulnerabilities: [
        {
          cveID: 'CVE-2026-12345',
          vulnerabilityName: 'Example exploited flaw',
          dateAdded: '2026-09-10',
          shortDescription: 'Observed exploitation.',
          requiredAction: 'Update.',
          knownRansomwareCampaignUse: 'Known',
        },
        { cveID: 'invalid', vulnerabilityName: 'Ignored' },
      ],
    }),
    { sourceId: 'cisa-kev' },
  );
  assert.equal(result.items.length, 1);
  assert.match(result.items[0].title, /^CVE-2026-12345:/);
  assert.equal(result.metrics.length, 2);
});

test('COEX parser extracts event metadata', () => {
  const result = parseCoexEvents(
    `<article class="BlogEventItem"><a class="BlogEventItem-link" href="/exhibitions/demo/">
      <span class="BlogEventItemCont-cate">테크</span>
      <strong class="BlogEventItemCont-tit">산업 전시회</strong>
      <span class="BlogEventItemCont-date">2026.09.17 - 2026.09.19</span>
      <span class="BlogEventItemCont-hall">A홀</span></a></article>`,
    { sourceId: 'coex-events', url: 'https://www.coex.co.kr/event/' },
  );
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].title, '산업 전시회');
  assert.equal(result.events[0].venue, 'A홀');
  assert.equal(
    result.events[0].url,
    'https://www.coex.co.kr/exhibitions/demo/',
  );
});

test('SETEC parser extracts id, date, venue, and official detail URL', () => {
  const result = parseSetecEvents(
    `<div class="exhibit_list"><ul><li><a href="#" onclick="fn_view('2253'); return false;">
      <div class="txt"><strong>코리아 이커머스 페어</strong><ul>
      <li>기간 : 2026-09-17 ~ 2026-09-19</li><li>장소 : 제1전시실</li>
      </ul></div></a></li></ul></div>`,
    {
      sourceId: 'setec-events',
      url: 'https://www.setec.or.kr/front/schedule/list.do',
    },
  );
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].externalId, '2253');
  assert.equal(result.events[0].venue, 'SETEC · 제1전시실');
  assert.match(result.events[0].url, /sIdx=2253$/);
});

test('KCMI parser extracts official seminar date, host, venue, and detail URL', () => {
  const result = parseKcmiSeminars(
    JSON.stringify([
      {
        event_no: 318,
        sdate: '2026. 10. 21',
        syear: '2026',
        event_title: '자본시장 전망과 투자자 보호',
        event_type_name: '세미나',
        place: '여의도 금투센터 3층 불스홀',
        host: '자본시장연구원, 한국거래소',
      },
    ]),
    {
      sourceId: 'kcmi-seminars',
      url: 'https://www.kcmi.re.kr/seminar/json_seminar_list?syear=2026',
    },
  );
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].externalId, '318');
  assert.equal(result.events[0].startsAt, '2026-10-20T15:00:00.000Z');
  assert.equal(result.events[0].venue, '여의도 금투센터 3층 불스홀');
  assert.equal(result.events[0].metadata.host, '자본시장연구원, 한국거래소');
  assert.match(result.events[0].url, /eno=318/);
});

test('FRED parser retains dated numeric observations and metadata', () => {
  const result = parseFredSeries(
    'observation_date,SP500\n2026-09-08,7673.52\n2026-09-09,7636.36\n2026-09-10,.',
    {
      seriesId: 'SP500',
      metricKey: 'market_sp500',
      label: 'S&P 500',
      unit: 'index points',
      group: 'market',
    },
  );
  assert.equal(result.metrics.length, 2);
  assert.equal(result.metrics[1].numericValue, '7636.36');
  assert.equal(result.metrics[1].metadata.seriesId, 'SP500');
});

test('Treasury parser extracts official 10-year yield observations', () => {
  const result = parseTreasuryYields(`
    <feed><entry><content><m:properties>
      <d:NEW_DATE m:type="Edm.DateTime">2026-09-09T00:00:00</d:NEW_DATE>
      <d:BC_10YEAR m:type="Edm.Double">4.83</d:BC_10YEAR>
    </m:properties></content></entry></feed>`);
  assert.equal(result.metrics[0].key, 'market_us_10y_yield');
  assert.equal(result.metrics[0].numericValue, '4.83');
});

test('BEA schedule keeps only tracked national macro releases', () => {
  const result = parseBeaSchedule(
    `<table><thead><tr><th aria-sort="ascending">Year 2026</th></tr></thead><tbody>
      <tr><td><div class="release-date">September 30</div><small>8:30 AM</small></td><td class="release-title">GDP (Third Estimate), 2nd Quarter 2026</td></tr>
      <tr><td><div class="release-date">October 1</div><small>10:00 AM</small></td><td class="release-title">GDP by County and Personal Income by County, 2025</td></tr>
    </tbody></table>`,
    { sourceId: 'bea', url: 'https://www.bea.gov/news/schedule' },
  );
  assert.equal(result.events.length, 1);
  assert.equal(result.events[0].metadata.indicatorKey, 'macro_us_real_gdp_qoq');
});

test('central-bank calendars normalize policy dates as economic events', () => {
  const fed = parseFedSchedule(
    `<div class="panel"><div class="panel-heading"><a id="x">2026 FOMC Meetings</a></div>
      <div class="row fomc-meeting"><div class="fomc-meeting__month">September</div><div class="fomc-meeting__date">15-16*</div></div></div>`,
    { sourceId: 'fed', url: 'https://example.com/fed' },
  );
  const bok = parseBokSchedule(
    `<h3>2026</h3><div class="table"><table><tbody><tr><td>Oct.22 (Thu)</td></tr></tbody></table></div>`,
    { sourceId: 'bok', url: 'https://example.com/bok' },
  );
  const ecb = parseEcbSchedule(
    `<dl><dt>29/10/2026</dt><dd>Governing Council of the ECB: monetary policy meeting (Day 2), followed by press conference</dd></dl>`,
    { sourceId: 'ecb', url: 'https://example.com/ecb' },
  );
  assert.equal(fed.events[0].metadata.eventType, 'economic');
  assert.equal(bok.events[0].metadata.countryCode, 'KR');
  assert.equal(ecb.events[0].metadata.countryCode, 'EU');
});

test('Korean, Chinese, and Japanese official schedules normalize tracked events', () => {
  const kostat = parseKostatSchedule(
    `<table><tbody><tr><td>09.02.(수)</td><td>08:00</td><td>2026년 8월 소비자물가동향</td><td>물가동향과</td></tr></tbody></table>`,
    { sourceId: 'kostat', url: 'https://example.com/kostat' },
  );
  const months = Array.from(
    { length: 12 },
    (_, index) => `<td>${index === 8 ? '9/Wed' : '……'}</td>`,
  ).join('');
  const nbs = parseNbsSchedule(
    `<table><tr><th>No.</th><th>Content</th>${Array.from({ length: 12 }, () => '<th>M</th>').join('')}</tr><tr><td>5</td><td>Monthly Report on Consumer Price Index (CPI)</td>${months}</tr></table>`,
    { sourceId: 'nbs', url: 'https://example.com/nbs', year: 2026 },
  );
  const boj = parseBojSchedule(
    `<h2>2026</h2><div><table><tr><th>Date of MPM</th></tr><tr><th>Release Schedule</th></tr><tr><td>Sept. 17 (Thurs.), 18 (Fri.)</td></tr></table></div>`,
    { sourceId: 'boj', url: 'https://example.com/boj' },
  );
  assert.equal(kostat.events[0].metadata.countryCode, 'KR');
  assert.equal(nbs.events[0].metadata.countryCode, 'CN');
  assert.equal(boj.events[0].metadata.countryCode, 'JP');
});
