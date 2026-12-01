// tools/Code.gs 의 HTML 머리말 주입 로직 단위 테스트 (Node 20+, 의존성 없음)
//   실행: node --test tools/Code.test.mjs
// Apps Script 전용 객체(UrlFetchApp, DriveApp 등)는 함수 안에서만 쓰이므로
// 파일을 읽어 vm에서 평가한 뒤 순수 함수만 꺼내 검사한다.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const here = dirname(fileURLToPath(import.meta.url));
const source = readFileSync(join(here, 'Code.gs'), 'utf8');
const exported = [
  'HUMOR_SITE_URL',
  'humorText',
  'humorAttr',
  'humorTruncate',
  'humorEditionLabel',
  'humorPageTitle',
  'humorPageDescription',
  'humorShareMeta',
  'insertHumorHeadLines',
  'retargetHumorOgUrl',
  'ensureHumorHeadMeta',
  'buildHumorPage'
];
const api = vm.runInNewContext(
  source + '\n;({' + exported.join(',') + '})',
  { console }
);
const SITE = 'https://hyangdan2.github.io/humor/';
const OG_IMAGE = 'https://hyangdan2.github.io/humor/assets/og-image.png';

const page = (head = '', body = '') =>
  '<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="utf-8" />\n<title>한 줄 유머 모음</title>\n' +
  head + '</head>\n<body>\n' + body + '</body>\n</html>\n';

const count = (haystack, needle) => haystack.split(needle).length - 1;

test('index.html: 파비콘 3종과 OG/Twitter 카드가 <head>에 들어간다', () => {
  const out = api.buildHumorPage(page(), 'index.html');
  assert.match(out, /<link rel="icon" type="image\/svg\+xml" href="\/humor\/assets\/favicon\.svg" \/>/);
  assert.match(out, /<link rel="icon" type="image\/png" sizes="32x32" href="\/humor\/assets\/favicon-32x32\.png" \/>/);
  assert.match(out, /<link rel="apple-touch-icon" sizes="180x180" href="\/humor\/assets\/apple-touch-icon\.png" \/>/);
  assert.match(out, new RegExp(`<meta property="og:url" content="${SITE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" />`));
  assert.match(out, new RegExp(`<meta property="og:image" content="${OG_IMAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" />`));
  assert.match(out, /<meta property="og:type" content="website" \/>/);
  assert.match(out, /<meta property="og:title" content="HD2Lab Humor/);
  assert.match(out, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.match(out, /<meta name="twitter:image" content="https:\/\/hyangdan2\.github\.io\/humor\/assets\/og-image\.png" \/>/);
  // 헤드 안, </head> 앞
  assert.ok(out.indexOf('og:image') < out.indexOf('</head>'));
  assert.ok(out.indexOf('og:image') > out.indexOf('<title>'));
});

test('index.html: 두 번 적용해도 결과가 같다 (중복 없음)', () => {
  const once = api.buildHumorPage(page(), 'index.html');
  const twice = api.buildHumorPage(once, 'index.html');
  assert.equal(twice, once);
  assert.equal(count(once, 'property="og:image"'), 1);
  assert.equal(count(once, 'assets/favicon.svg'), 1);
});

test('editions: og:url은 그 호 자신의 주소, 제목·설명은 페이지에서 뽑는다', () => {
  const body = '<main><h1>오늘의 웃음</h1><p>어제 회사에서 있었던 일이다. 아무도 웃지 않았지만 나는 웃었다.</p></main>';
  const out = api.buildHumorPage(page('', body), 'editions/2026-12-01-18.html');
  assert.match(out, /<meta property="og:url" content="https:\/\/hyangdan2\.github\.io\/humor\/editions\/2026-12-01-18\.html" \/>/);
  assert.match(out, /<meta property="og:title" content="한 줄 유머 모음" \/>/);
  assert.match(out, /<meta name="twitter:title" content="한 줄 유머 모음" \/>/);
  assert.match(out, /<meta property="og:description" content="[^"]*어제 회사에서 있었던 일이다/);
  assert.match(out, /<meta name="description" content="[^"]*어제 회사에서 있었던 일이다/);
  assert.match(out, /assets\/apple-touch-icon\.png/);
});

test('editions: 설명은 내비를 건너뛰고 첫 문단에서 뽑는다', () => {
  const body = '<nav>홈 · 지난 호 · 소개</nav><h1>제목</h1><p>실제로는 이 문단이 설명이 되어야 한다. 길이도 충분히 길게 쓴다.</p><p>두 번째 문단.</p>';
  const out = api.buildHumorPage(page('', body), 'editions/2026-12-01-18.html');
  assert.match(out, /<meta property="og:description" content="실제로는 이 문단이 설명이 되어야 한다/);
});

test('editions: <title>이 없으면 파일 이름 날짜로 제목을 채운다', () => {
  const html = '<!DOCTYPE html>\n<html><head><meta charset="utf-8"></head><body><p>본문</p></body></html>';
  const out = api.buildHumorPage(html, 'editions/2026-12-01-18.html');
  assert.match(out, /<meta property="og:title" content="HD2Lab Humor — 2026-12-01 18시" \/>/);
  assert.match(out, /<meta property="og:url" content="https:\/\/hyangdan2\.github\.io\/humor\/editions\/2026-12-01-18\.html" \/>/);
  // <title>이 없어도 </head> 앞에 들어간다
  assert.ok(out.indexOf('og:image') < out.indexOf('</head>'));
});

test('editions: 이미 og:image가 있으면 블록을 다시 넣지 않고 og:url만 고친다', () => {
  const head =
    '<meta property="og:image" content="' + OG_IMAGE + '" />\n' +
    '<meta property="og:url" content="' + SITE + '" />\n';
  const out = api.buildHumorPage(page(head), 'editions/2026-12-01-18.html');
  assert.equal(count(out, 'property="og:image"'), 1);
  assert.match(out, /<meta property="og:url" content="https:\/\/hyangdan2\.github\.io\/humor\/editions\/2026-12-01-18\.html" \/>/);
  // 파비콘은 없었으므로 채운다
  assert.match(out, /assets\/favicon\.svg/);
  assert.equal(api.buildHumorPage(out, 'editions/2026-12-01-18.html'), out);
});

test('CRLF 파일은 CRLF를 유지한다', () => {
  const html = '<html>\r\n<head>\r\n<title>t</title>\r\n</head>\r\n<body></body>\r\n</html>\r\n';
  const out = api.buildHumorPage(html, 'editions/2026-12-01-18.html');
  assert.ok(out.includes('\r\n'));
  assert.equal(out.replace(/\r\n/g, '').includes('\n'), false);
});

test('humorText/humorTruncate: 태그·엔티티를 걷어내고 길이를 자른다', () => {
  assert.equal(api.humorText('<p>a &amp; b&nbsp;<b>c</b></p>'), 'a & b c');
  assert.equal(api.humorText('<script>var x = 1;</script>본문'), '본문');
  const long = '가나다라마바사 '.repeat(40);
  const cut = api.humorTruncate(long, 120);
  assert.ok(cut.length <= 121);
  assert.ok(cut.endsWith('…'));
  assert.equal(api.humorTruncate('짧음', 120), '짧음');
});

test('humorEditionLabel: 날짜·슬롯 이름을 사람이 읽는 라벨로', () => {
  assert.equal(api.humorEditionLabel('2026-12-01-18.html'), '2026-12-01 18시');
  assert.equal(api.humorEditionLabel('2026-12-01-am.html'), '2026-12-01 AM');
  assert.equal(api.humorEditionLabel('2026-12-01.html'), '2026-12-01');
  assert.equal(api.humorEditionLabel('memo.html'), '');
});

test('humorAttr: 속성값의 따옴표·꺾쇠를 막는다', () => {
  const out = api.buildHumorPage(
    page('', '<p>"따옴표" & <b>꺾쇠</b></p>'),
    'editions/2026-12-01-18.html'
  );
  const description = /<meta property="og:description" content="([^"]*)" \/>/.exec(out);
  assert.ok(description);
  assert.doesNotMatch(description[1], /["<>]/);
});

test('HTML이 아니거나 <head>가 없으면 그대로 둔다', () => {
  assert.equal(api.ensureHumorHeadMeta('plain text', true, SITE), 'plain text');
  assert.equal(api.ensureHumorHeadMeta('<html><body>x</body></html>', true, SITE), '<html><body>x</body></html>');
});

test('upsertGitHubFile_는 author/committer를 HD2로 보낸다 (정적 확인)', () => {
  const fn = /function upsertGitHubFile_[\s\S]*?\n}/.exec(source)[0];
  assert.match(fn, /name: 'HD2', email: 'chunxiang2022@gmail\.com'/);
  assert.match(fn, /committer: identity/);
  assert.match(fn, /author: identity/);
});
