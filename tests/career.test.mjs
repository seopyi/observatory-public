import test from 'node:test';
import assert from 'node:assert/strict';
import { jobMatch, safeJobUrl, careerDate } from '../lib/career.ts';
const profile = { role: '프론트엔드', skills: 'React, TypeScript', projects: '', experience: '0', region: '서울' };
const job = { title: '프론트엔드 개발자', skills: 'react, TypeScript', minYears: '0', region: '서울 강남', deadline: '2026-11-01' };
test('matching conditions earn priority; unknown and higher experience stay explicit', () => {
 assert.equal(jobMatch(job, profile, '2026-10-22').label, '우선 검토');
 assert.equal(jobMatch({...job, minYears: '2'}, profile, '2026-10-22').label, '조건 확인');
 assert.equal(jobMatch({...job, skills: ''}, profile, '2026-10-22').label, '조건 확인');
 assert.equal(jobMatch(job, {...profile, role: ''}, '2026-10-22').label, '프로필 필요');
});
test('expired listings cannot outrank active listings and deadlines use Korean day', () => {
 assert.equal(jobMatch(job, profile, '2026-11-02').score, -1);
 assert.notEqual(jobMatch(job, profile, '2026-11-01').score, -1);
 assert.equal(careerDate(new Date('2026-10-22T16:00:00Z')), '2026-10-23');
});
test('missing profile skills are not described as proven lack of ability', () => {
 const match = jobMatch({...job, skills: 'React, SQL'}, profile, '2026-10-22');
 assert.deepEqual(match.matched, ['react']); assert.deepEqual(match.missing, ['sql']);
 assert.equal(match.label, '조건 확인');
});
test('job links reject executable URLs and embedded credentials', () => {
 assert.equal(safeJobUrl('javascript:alert(1)'), '');
 assert.equal(safeJobUrl('https://user:pass@example.com'), '');
 assert.equal(safeJobUrl('https://linkareer.com/activity/356625'), 'https://linkareer.com/activity/356625');
});
test('location unrestricted does not create a false regional mismatch; student eligibility stays visible', () => {
 const match = jobMatch(job, {...profile, region:'무관', projects:'대학교 재학 중'}, '2026-10-23');
 assert.ok(match.reasons.includes('지역 제한 없음'));
 assert.ok(match.checks.some((check) => check.includes('재학생')));
 assert.ok(!match.checks.some((check) => check.startsWith('근무 지역 확인')));
});
