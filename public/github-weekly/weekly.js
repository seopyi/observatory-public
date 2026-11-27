const statusMessage = document.querySelector('#status');
const report = document.querySelector('#report');
const archive = document.querySelector('#archive-control');
const dates = document.querySelector('#issue-date');
const dateHeading = document.querySelector('#report-date');
const repositories = document.querySelector('#repositories');
const numberFormat = new Intl.NumberFormat('ko-KR', {
  signDisplay: 'exceptZero',
});
const dateFormat = new Intl.DateTimeFormat('ko-KR', {
  year: 'numeric',
  month: 'long',
  day: 'numeric',
  timeZone: 'Asia/Seoul',
});

function element(tag, text, className) {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  if (className) result.className = className;
  return result;
}

function formatDate(date) {
  return dateFormat.format(new Date(date));
}

function showReport(issue) {
  const date = element('time', formatDate(issue.date));
  date.dateTime = issue.date;
  dateHeading.replaceChildren(date);
  repositories.replaceChildren(
    ...issue.repositories.map((repo) => {
      const item = element('li');
      const heading = element('div', '', 'repo-heading');
      const title = element('h3');
      const link = element('a', repo.name);
      link.href =
        'https://github.com/' +
        repo.name.split('/').map(encodeURIComponent).join('/');
      title.append(link);

      const metric = element('p', '', 'metric');
      const label = repo.metric === 'net' ? '7일 순증' : 'Trending 주간 스타';
      metric.append(
        element('span', label),
        element('strong', numberFormat.format(repo.stars)),
      );
      heading.append(title, metric);

      item.append(
        heading,
        element('p', repo.summary, 'repo-summary'),
        element(
          'p',
          repo.source === 'readme' ? '출처 README' : '출처 저장소 설명',
          'repo-source',
        ),
      );
      return item;
    }),
  );
  statusMessage.hidden = true;
  report.hidden = false;
}

async function loadReports() {
  for (const delay of [0, 450, 1200]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const response = await fetch('./reports.json', { cache: 'no-store' });
    if (response.status === 404) return [];
    if (response.ok) return response.json();
  }
  throw new Error('Unable to load reports');
}

try {
  const issues = await loadReports();
  if (issues.length === 0) {
    statusMessage.textContent = '아직 발행된 리포트가 없습니다.';
  } else {
    for (const issue of issues) {
      dates.add(new Option(formatDate(issue.date), issue.date));
    }
    archive.hidden = issues.length === 1;
    dates.addEventListener('change', () => {
      const issue = issues.find((entry) => entry.date === dates.value);
      if (issue) showReport(issue);
    });
    showReport(issues[0]);
  }
} catch {
  statusMessage.textContent =
    '리포트를 불러오지 못했습니다. 잠시 뒤 새로고침해 주세요.';
}
