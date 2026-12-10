// tools/Code.gs 단위·통합 테스트 (Node 20+, 의존성 없음)
//   실행: node --test tools/Code.test.mjs
// Apps Script 전용 객체(UrlFetchApp, DriveApp, LockService 등)는 함수 안에서만 쓰이므로
// 파일을 읽어 vm에서 평가하고, 순수 함수는 그대로, GitHub 연동 함수는 가짜
// UrlFetchApp/DriveApp을 물려서 검사한다.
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
  'HUMOR_TITLE',
  'humorText',
  'humorAttr',
  'humorTruncate',
  'humorPad2',
  'humorSlotForHour',
  'humorKstParts',
  'humorTitleText',
  'humorBodyText',
  'humorSlotFromText',
  'humorIndexSlot',
  'humorEditionSlot',
  'humorShareTitle',
  'humorPageDescription',
  'humorShareMeta',
  'insertHumorHeadLines',
  'humorTagAttribute',
  'refreshHumorShareMeta',
  'ensureHumorHeadMeta',
  'buildHumorPage',
  'syncHumorToGitHub',
  'humorPostIdentity_',
  'humorEditionPosts_',
  'qualifyHumorEdition_',
  'rebuildArchiveIndex_',
  'upsertGitHubFile_',
  'validateHumorFeed_',
  'pullRawFeedFromGitHub',
  'humorCrawlWindow_',
  'installHumorCrawlTrigger',
  'dispatchHumorCrawl'
];

const loadApi = (env = {}) =>
  vm.runInNewContext(source + '\n;({' + exported.join(',') + '})', { console, ...env });

const api = loadApi();
const SITE = 'https://hyangdan2.github.io/humor/';
const OG_IMAGE = 'https://hyangdan2.github.io/humor/assets/og-image.png';
const BRAND = 'HD2Lab Humor — 날짜별로 모아두는 웃음 아카이브';
// 2026-12-01 09:12 UTC = 2026-12-01 18:12 KST → 18:00 석간
const FIXED_NOW = Date.UTC(2026, 11, 1, 9, 12);

// og:title / twitter:title 값 읽기
const ogTitleOf = (html) => (/<meta property="og:title" content="([^"]*)"/.exec(html) || [])[1];
const twitterTitleOf = (html) => (/<meta name="twitter:title" content="([^"]*)"/.exec(html) || [])[1];

const page = (head = '', body = '') =>
  '<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="utf-8" />\n<title>한 줄 유머 모음</title>\n' +
  head + '</head>\n<body>\n' + body + '</body>\n</html>\n';

const count = (haystack, needle) => haystack.split(needle).length - 1;
const b64 = (text) => Buffer.from(text, 'utf8').toString('base64');
const unb64 = (text) => Buffer.from(text, 'base64').toString('utf8');
const edition = (title, paragraph) =>
  '<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="utf-8" />\n<title>' + title +
  '</title>\n</head>\n<body><p>' + paragraph + '</p></body>\n</html>\n';

// ---- 가짜 Apps Script 환경 --------------------------------------------------

const PROPS = {
  GITHUB_TOKEN: 'tok',
  GITHUB_OWNER: 'owner',
  GITHUB_REPO: 'repo',
  DRIVE_FOLDER_ID: 'folder'
};

function driveFile(name, { text = '', bytes = null } = {}) {
  const data = bytes ? Buffer.from(bytes) : Buffer.from(text, 'utf8');
  return {
    name,
    trashed: false,
    getName() { return name; },
    getBlob() {
      return {
        getBytes: () => Buffer.from(data),
        getDataAsString: () => data.toString('utf8')
      };
    },
    setTrashed(value) { this.trashed = value; }
  };
}

function createWorld({ files = [], props = PROPS, lock = true, failPut = null, getFail = null, repo: seed = {} } = {}) {
  const repo = new Map(Object.entries(seed));
  const puts = [];
  const gets = [];
  const prefix = 'https://api.github.com/repos/owner/repo/contents/';
  const reply = (code, text) => ({ getResponseCode: () => code, getContentText: () => text });

  const fetch = (target, params = {}) => {
    const method = String(params.method || 'get').toUpperCase();
    const path = decodeURIComponent(String(target).slice(prefix.length));

    if (method === 'GET') {
      gets.push(path);
      const forced = getFail ? getFail(path) : 0;
      if (forced) return reply(forced, '{"message":"boom"}');
      if (path === 'editions') {
        const items = [...repo.keys()]
          .filter((p) => p.startsWith('editions/'))
          .map((p) => ({ name: p.slice('editions/'.length), path: p, type: 'file' }));
        return reply(200, JSON.stringify(items));
      }
      if (!repo.has(path)) return reply(404, '{"message":"Not Found"}');
      // GitHub은 base64를 60자마다 줄바꿈해서 돌려준다.
      const wrapped = repo.get(path).replace(/(.{60})/g, '$1\n');
      return reply(200, JSON.stringify({ sha: 'sha-' + path, encoding: 'base64', content: wrapped }));
    }

    if (method === 'PUT') {
      const body = JSON.parse(params.payload);
      puts.push({
        path,
        message: body.message,
        author: body.author,
        committer: body.committer,
        content: body.content,
        sha: body.sha
      });
      const forced = failPut ? failPut(path) : 0;
      if (forced) return reply(forced, '{"message":"boom"}');
      repo.set(path, body.content);
      return reply(200, '{"commit":{}}');
    }

    return reply(405, '{}');
  };

  let released = 0;
  const env = {
    DriveApp: {
      getFolderById: () => ({
        getFiles: () => {
          let i = 0;
          return { hasNext: () => i < files.length, next: () => files[i++] };
        }
      })
    },
    PropertiesService: { getScriptProperties: () => ({ getProperty: (key) => props[key] || null }) },
    LockService: { getScriptLock: () => ({ tryLock: () => lock, releaseLock: () => { released += 1; } }) },
    Utilities: {
      base64Encode: (bytes) => Buffer.from(bytes).toString('base64'),
      newBlob: (content, mimeType, name) => ({
        getBytes: () => Buffer.from(String(content), 'utf8'),
        getDataAsString: () => String(content),
        getName: () => name
      })
    },
    UrlFetchApp: { fetch }
  };

  return {
    env,
    repo,
    puts,
    gets,
    commit: (path) => repo.get(path),
    released: () => released
  };
}

// ---- <head> 주입 ------------------------------------------------------------

test('index.html: 파비콘 3종과 OG/Twitter 카드가 <head>에 들어간다', () => {
  const out = api.buildHumorPage(page(), 'index.html', FIXED_NOW);
  assert.match(out, /<link rel="icon" type="image\/svg\+xml" href="\/humor\/assets\/favicon\.svg" \/>/);
  assert.match(out, /<link rel="icon" type="image\/png" sizes="32x32" href="\/humor\/assets\/favicon-32x32\.png" \/>/);
  assert.match(out, /<link rel="apple-touch-icon" sizes="180x180" href="\/humor\/assets\/apple-touch-icon\.png" \/>/);
  assert.match(out, new RegExp(`<meta property="og:url" content="${SITE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" />`));
  assert.match(out, new RegExp(`<meta property="og:image" content="${OG_IMAGE.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}" />`));
  assert.match(out, /<meta property="og:type" content="website" \/>/);
  // 제목은 [날짜 시각 슬롯] + 브랜드
  assert.equal(ogTitleOf(out), `[2026-12-01 18:00 석간] ${BRAND}`);
  assert.equal(twitterTitleOf(out), `[2026-12-01 18:00 석간] ${BRAND}`);
  assert.match(out, /<meta name="twitter:card" content="summary_large_image" \/>/);
  assert.match(out, /<meta name="twitter:image" content="https:\/\/hyangdan2\.github\.io\/humor\/assets\/og-image\.png" \/>/);
  // 헤드 안, </head> 앞
  assert.ok(out.indexOf('og:image') < out.indexOf('</head>'));
  assert.ok(out.indexOf('og:image') > out.indexOf('<title>'));
});

test('index.html: 두 번 적용해도 결과가 같다 (중복 없음)', () => {
  const once = api.buildHumorPage(page(), 'index.html', FIXED_NOW);
  const twice = api.buildHumorPage(once, 'index.html', FIXED_NOW);
  assert.equal(twice, once);
  assert.equal(count(once, 'property="og:image"'), 1);
  assert.equal(count(once, 'property="og:title"'), 1);
  assert.equal(count(once, 'name="twitter:title"'), 1);
  assert.equal(count(once, 'assets/favicon.svg'), 1);
});

test('index.html: 페이지에 적힌 날짜·슬롯을 먼저 읽는다', () => {
  const html =
    '<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8" />\n' +
    '<title>THE HUMOR BRIEF — 2026년 12월 1일 점심호 (13:00 · 10선)</title>\n</head>\n' +
    '<body><p>본문</p></body></html>\n';
  // 지금 시각(FIXED_NOW=석간)과 상관없이 페이지에 적힌 점심호를 쓴다.
  const out = api.buildHumorPage(html, 'index.html', FIXED_NOW);
  assert.equal(ogTitleOf(out), `[2026-12-01 13:00 점심호] ${BRAND}`);
});

test('index.html: <title>에 날짜가 없으면 본문 글자에서 읽는다', () => {
  const html =
    '<!DOCTYPE html>\n<html lang="ko"><head><meta charset="utf-8" />\n<title>THE HUMOR BRIEF</title>\n</head>\n' +
    '<body><header>2026년 11월 30일 (월) · 08:00 KST</header><p>본문</p></body></html>\n';
  const out = api.buildHumorPage(html, 'index.html', FIXED_NOW);
  assert.equal(ogTitleOf(out), `[2026-11-30 08:00 조간] ${BRAND}`);
});

test('index.html: 날짜·슬롯이 없으면 한국 시각으로 슬롯을 정한다 (05~11 조간, 12~16 점심호, 그 밖은 석간)', () => {
  const html = page();
  const atKst = (hour, minute = 0) => Date.UTC(2026, 10, 30, hour - 9, minute); // 11-30 KST
  assert.equal(ogTitleOf(api.buildHumorPage(html, 'index.html', atKst(5))), `[2026-11-30 08:00 조간] ${BRAND}`);
  assert.equal(ogTitleOf(api.buildHumorPage(html, 'index.html', atKst(11, 59))), `[2026-11-30 08:00 조간] ${BRAND}`);
  assert.equal(ogTitleOf(api.buildHumorPage(html, 'index.html', atKst(12))), `[2026-11-30 13:00 점심호] ${BRAND}`);
  assert.equal(ogTitleOf(api.buildHumorPage(html, 'index.html', atKst(16, 59))), `[2026-11-30 13:00 점심호] ${BRAND}`);
  assert.equal(ogTitleOf(api.buildHumorPage(html, 'index.html', atKst(17))), `[2026-11-30 18:00 석간] ${BRAND}`);
  // 한국 시각 기준 날짜 (UTC로는 아직 11-30 15:30 = KST 12-01 00:30)
  assert.equal(ogTitleOf(api.buildHumorPage(html, 'index.html', Date.UTC(2026, 10, 30, 15, 30))), `[2026-12-01 18:00 석간] ${BRAND}`);
});

test('editions: 파일 이름의 날짜·시각으로 제목을 만들고 og:url은 그 호 자신의 주소', () => {
  const body = '<main><h1>오늘의 웃음</h1><p>어제 회사에서 있었던 일이다. 아무도 웃지 않았지만 나는 웃었다.</p></main>';
  const out = api.buildHumorPage(page('', body), 'editions/2026-12-01-18.html');
  assert.match(out, /<meta property="og:url" content="https:\/\/hyangdan2\.github\.io\/humor\/editions\/2026-12-01-18\.html" \/>/);
  assert.equal(ogTitleOf(out), `[2026-12-01 18:00 석간] ${BRAND}`);
  assert.equal(twitterTitleOf(out), `[2026-12-01 18:00 석간] ${BRAND}`);
  assert.match(out, /<meta property="og:description" content="[^"]*어제 회사에서 있었던 일이다/);
  assert.match(out, /<meta name="description" content="[^"]*어제 회사에서 있었던 일이다/);
  assert.match(out, /assets\/apple-touch-icon\.png/);
});

test('editions: 08시는 조간, 13시는 점심호, 그 밖의 시각은 <HH>:00 석간', () => {
  const slot = (name) => ogTitleOf(api.buildHumorPage(page(), name));
  assert.equal(slot('editions/2026-12-01-08.html'), `[2026-12-01 08:00 조간] ${BRAND}`);
  assert.equal(slot('editions/2026-12-01-13.html'), `[2026-12-01 13:00 점심호] ${BRAND}`);
  assert.equal(slot('editions/2026-12-01-09.html'), `[2026-12-01 09:00 석간] ${BRAND}`);
  assert.equal(slot('editions/2026-11-30-21.html'), `[2026-11-30 21:00 석간] ${BRAND}`);
});

test('editions: 날짜만 있는 이름은 날짜를 쓰고, 슬롯은 지금 시각으로 정한다', () => {
  const out = api.buildHumorPage(page(), 'editions/2026-11-29.html', FIXED_NOW);
  assert.equal(ogTitleOf(out), `[2026-11-29 18:00 석간] ${BRAND}`);
  // 날짜가 없는 이름은 페이지에 적힌 날짜, 없으면 올리는 순간
  const named = api.buildHumorPage(page('', '<p>memo</p>'), 'editions/memo.html', FIXED_NOW);
  assert.equal(ogTitleOf(named), `[2026-12-01 18:00 석간] ${BRAND}`);
});

test('editions: 설명은 내비를 건너뛰고 첫 문단에서 뽑는다', () => {
  const body = '<nav>홈 · 지난 호 · 소개</nav><h1>제목</h1><p>실제로는 이 문단이 설명이 되어야 한다. 길이도 충분히 길게 쓴다.</p><p>두 번째 문단.</p>';
  const out = api.buildHumorPage(page('', body), 'editions/2026-12-01-18.html');
  assert.match(out, /<meta property="og:description" content="실제로는 이 문단이 설명이 되어야 한다/);
});

test('editions: 다시 올린 페이지도 og:title·twitter:title·og:url이 최신 규칙으로 갈린다', () => {
  const old =
    '<!DOCTYPE html>\n<html lang="ko">\n<head>\n<meta charset="utf-8" />\n<title>THE HUMOR BRIEF — 2026년 12월 1일 오후호 (10선)</title>\n' +
    '<meta property="og:title" content="THE HUMOR BRIEF — 2026년 12월 1일 오후호 (10선)" />\n' +
    '<meta property="og:description" content="예전 설명" />\n' +
    '<meta property="og:url" content="' + SITE + '" />\n' +
    '<meta property="og:image" content="' + OG_IMAGE + '" />\n' +
    '<meta name="twitter:title" content="THE HUMOR BRIEF — 2026년 12월 1일 오후호 (10선)" />\n' +
    '</head>\n<body><p>본문</p></body>\n</html>\n';
  const out = api.buildHumorPage(old, 'editions/2026-12-01-13.html');
  assert.equal(ogTitleOf(out), `[2026-12-01 13:00 점심호] ${BRAND}`);
  assert.equal(twitterTitleOf(out), `[2026-12-01 13:00 점심호] ${BRAND}`);
  assert.match(out, /<meta property="og:url" content="https:\/\/hyangdan2\.github\.io\/humor\/editions\/2026-12-01-13\.html" \/>/);
  // 블록은 늘리지 않고, 설명은 그대로 둔다
  assert.equal(count(out, 'property="og:image"'), 1);
  assert.equal(count(out, 'property="og:title"'), 1);
  assert.match(out, /<meta property="og:description" content="예전 설명" \/>/);
  // 두 번 돌려도 같은 바이트
  assert.equal(api.buildHumorPage(out, 'editions/2026-12-01-13.html'), out);
});

test('index: 예전 고정 제목(og:title·twitter:title)도 최신 날짜·슬롯 제목으로 갈린다', () => {
  const old =
    '<!DOCTYPE html>\n<html lang="ko">\n<head>\n<title>THE HUMOR BRIEF — 2026년 12월 1일 석간 (18:00 · 10선)</title>\n' +
    '<meta property="og:title" content="' + BRAND + '" />\n' +
    '<meta property="og:url" content="' + SITE + '" />\n' +
    '<meta property="og:image" content="' + OG_IMAGE + '" />\n' +
    '<meta name="twitter:title" content="' + BRAND + '" />\n' +
    '</head>\n<body><p>본문</p></body>\n</html>\n';
  const out = api.buildHumorPage(old, 'index.html', FIXED_NOW);
  assert.equal(ogTitleOf(out), `[2026-12-01 18:00 석간] ${BRAND}`);
  assert.equal(twitterTitleOf(out), `[2026-12-01 18:00 석간] ${BRAND}`);
  assert.equal(api.buildHumorPage(out, 'index.html', FIXED_NOW), out);
});

test('메타 블록에 제목 태그만 없으면 제목을 채워 넣는다', () => {
  const head = '<meta property="og:image" content="' + OG_IMAGE + '" />\n';
  const out = api.buildHumorPage(page(head), 'editions/2026-12-01-18.html');
  assert.equal(ogTitleOf(out), `[2026-12-01 18:00 석간] ${BRAND}`);
  assert.equal(twitterTitleOf(out), `[2026-12-01 18:00 석간] ${BRAND}`);
  assert.equal(count(out, 'property="og:image"'), 1);
  assert.equal(count(out, 'assets/favicon.svg'), 1);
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

test('humorSlotForHour/humorSlotFromText: 시각·낱말을 슬롯으로 묶는다', () => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(api.humorSlotForHour(8)), { hour: 8, label: '조간' });
  assert.deepEqual(plain(api.humorSlotForHour(13)), { hour: 13, label: '점심호' });
  assert.deepEqual(plain(api.humorSlotForHour(18)), { hour: 18, label: '석간' });
  assert.deepEqual(plain(api.humorSlotFromText('2026년 12월 1일 석간 (18:00 · 10선)')), { date: '2026-12-01', hour: 18 });
  assert.deepEqual(plain(api.humorSlotFromText('2026-12-01 오후호')), { date: '2026-12-01', hour: 13 });
  assert.deepEqual(plain(api.humorSlotFromText('2026.11.3. 점심호')), { date: '2026-11-03', hour: 13 });
  assert.equal(api.humorSlotFromText('그냥 글'), null);
});

test('humorShareTitle: [날짜 시각 슬롯] 브랜드 형식', () => {
  assert.equal(api.humorShareTitle({ date: '2026-12-01', time: '08:00', label: '조간' }), `[2026-12-01 08:00 조간] ${BRAND}`);
  assert.equal(api.humorShareTitle(null), BRAND);
});

test('humorKstParts: 배포 시간대와 상관없이 한국 날짜·시각으로 읽는다', () => {
  const plain = (value) => JSON.parse(JSON.stringify(value));
  assert.deepEqual(plain(api.humorKstParts(Date.UTC(2026, 11, 1, 14, 59))), { date: '2026-12-01', hour: 23 });
  assert.deepEqual(plain(api.humorKstParts(Date.UTC(2026, 11, 1, 15, 0))), { date: '2026-12-02', hour: 0 });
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

// ---- archive.json 재구성 ----------------------------------------------------

test('rebuildArchiveIndex_: 최신호 바로가기 + editions 최신순, 슬롯 라벨 고정', () => {
  const world = createWorld({
    repo: {
      'editions/2026-12-01-13.html': b64('<html></html>'),
      'editions/2026-12-01-08.html': b64('<html></html>'),
      'editions/2026-12-01-18.html': b64('<html></html>'),
      'editions/2026-11-30-13.html': b64('<html></html>'),
      'editions/2026-11-30-09.html': b64('<html></html>'),
      'editions/memo.html': b64('<html></html>'),
      'editions/2026-12-01-13.jpg': b64('not html')
    }
  });
  const run = loadApi(world.env);
  run.rebuildArchiveIndex_('owner', 'repo', 'tok');

  const archive = JSON.parse(unb64(world.commit('archive.json')));
  assert.deepEqual(archive[0], { path: 'index.html', label: '최신호 바로가기 (LIVE)' });
  assert.deepEqual(archive.slice(1), [
    { path: 'editions/memo.html', label: 'memo.html' },
    { path: 'editions/2026-12-01-18.html', label: '2026-12-01 · 18:00 석간' },
    { path: 'editions/2026-12-01-13.html', label: '2026-12-01 · 13:00 점심호' },
    { path: 'editions/2026-12-01-08.html', label: '2026-12-01 · 08:00 조간' },
    { path: 'editions/2026-11-30-13.html', label: '2026-11-30 · 13:00 점심호' },
    { path: 'editions/2026-11-30-09.html', label: '2026-11-30 · 09:00 석간' }
  ]);
  assert.equal(world.puts.length, 1);
  assert.equal(world.puts[0].message, 'Update archive.json');
  assert.deepEqual(world.puts[0].author, { name: 'HD2', email: 'chunxiang2022@gmail.com' });
});

test('rebuildArchiveIndex_: editions가 없으면(404) 최신호 바로가기만 남는다', () => {
  const world = createWorld();
  const run = loadApi(world.env);
  run.rebuildArchiveIndex_('owner', 'repo', 'tok');
  const archive = JSON.parse(unb64(world.commit('archive.json')));
  assert.deepEqual(archive, [{ path: 'index.html', label: '최신호 바로가기 (LIVE)' }]);
});

test('rebuildArchiveIndex_: 목록이 배열이 아니어도 죽지 않고, 같으면 다시 커밋하지 않는다', () => {
  const world = createWorld({ repo: { 'editions/2026-12-01-13.html': b64('<html></html>') } });
  const strict = loadApi({
    ...world.env,
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => '{"message":"Not a file"}' }) }
  });
  strict.rebuildArchiveIndex_('owner', 'repo', 'tok');

  loadApi(world.env).rebuildArchiveIndex_('owner', 'repo', 'tok');
  const before = world.puts.length;
  loadApi(world.env).rebuildArchiveIndex_('owner', 'repo', 'tok');
  assert.equal(world.puts.length, before, '같은 archive.json은 다시 올리지 않는다');
});

// ---- syncHumorToGitHub 통합 ------------------------------------------------

// ---- 정적 확인 -------------------------------------------------------------

test('upsertGitHubFile_는 author/committer를 HD2로 보낸다 (정적 확인)', () => {
  const fn = /function upsertGitHubFile_[\s\S]*?\n}/.exec(source)[0];
  assert.match(fn, /name: 'HD2', email: 'chunxiang2022@gmail\.com'/);
  assert.match(fn, /committer: identity/);
  assert.match(fn, /author: identity/);
});

test('rebuildArchiveIndex_는 슬롯 라벨과 경로 규칙을 그대로 쓴다 (정적 확인)', () => {
  const fn = /function rebuildArchiveIndex_[\s\S]*?\n}/.exec(source)[0];
  assert.match(fn, /'최신호 바로가기 \(LIVE\)'/);
  assert.match(fn, /'08:00 조간'/);
  assert.match(fn, /'13:00 점심호'/);
  assert.match(fn, /':00 석간'/);
  assert.match(fn, /'editions\/' \+ f\.name/);
});

test('sync: persistent raw feed is never uploaded or trashed', () => {
  const file = driveFile('raw_latest.json', { text: '{}' });
  const world = createWorld({ files: [file] });
  loadApi(world.env).syncHumorToGitHub();
  assert.equal(world.puts.length, 0);
  assert.equal(file.trashed, false);
});

function feedFixture() {
  const posts = Array.from({ length: 12 }, (_, i) => ({
    source: i < 8 ? '디시인사이드 실베' : '아카라이브 베스트',
    title: 'Story ' + i,
    url: i < 8 ? 'https://gall.dcinside.com/board/view/?id=dcbest&no=' + i : 'https://arca.live/b/live/' + i,
    body: 'Sufficient verified text content',
    top_comments: []
  }));
  return { schema_version: 2, updated_kst: '2026-12-03 07:00:00 KST',
    quality: { status: 'PASS' }, total_count: 12,
    counts: { dcbest: 8, arcalive: 4, dogdrip: 0 }, posts };
}

test('raw feed: checks timestamp, actual counts, duplicates and body', () => {
  const now = Date.parse('2026-12-03T08:00:00+09:00');
  const f = feedFixture();
  assert.equal(api.validateHumorFeed_(JSON.stringify(f), now), Date.parse('2026-12-03T07:00:00+09:00'));
  assert.throws(() => api.validateHumorFeed_(JSON.stringify(f), now - 7200000), /timestamp/);
  f.counts.dcbest = 7;
  assert.throws(() => api.validateHumorFeed_(JSON.stringify(f), now), /distribution/);
  f.counts.dcbest = 8;
  f.posts[1].url = f.posts[0].url;
  assert.throws(() => api.validateHumorFeed_(JSON.stringify(f), now), /duplicate/);
  f.posts[1].url = 'https://gall.dcinside.com/board/view/?id=dcbest&no=1';
  f.posts[1].body = '';
  assert.throws(() => api.validateHumorFeed_(JSON.stringify(f), now), /candidate/);
});

test('raw feed: updates in place, does not duplicate or downgrade, releases lock', () => {
  const now = Date.now();
  const kst = ms => new Date(ms + 9 * 3600000).toISOString().slice(0, 19).replace('T', ' ') + ' KST';
  const f = feedFixture();
  f.updated_kst = kst(now - 300000);
  let incoming = JSON.stringify(f), saved = '', released = 0, writes = 0;
  const file = { getBlob: () => ({ getDataAsString: () => saved }),
    setContent: raw => { saved = raw; writes++; } };
  const folder = { getFilesByName: () => { let n = saved ? 1 : 0; return {
    hasNext: () => n > 0, next: () => { n--; return file; } }; },
    createFile: (name, raw) => { assert.equal(name, 'raw_latest.json'); saved = raw; writes++; } };
  const env = { PropertiesService: { getScriptProperties: () => ({ getProperty: k => PROPS[k] }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => released++ }) },
    DriveApp: { getFolderById: () => folder },
    UrlFetchApp: { fetch: () => ({ getResponseCode: () => 200, getContentText: () => incoming }) } };
  const a = loadApi(env);
  a.pullRawFeedFromGitHub();
  assert.equal(saved, incoming);
  a.pullRawFeedFromGitHub();
  assert.equal(writes, 1);
  f.updated_kst = kst(now - 600000);
  incoming = JSON.stringify(f);
  assert.throws(() => a.pullRawFeedFromGitHub(), /older raw feed/);
  incoming = '{}';
  assert.throws(() => a.pullRawFeedFromGitHub(), /timestamp/);
  assert.equal(writes, 1);
  assert.equal(released, 4);
});

const NOW = Date.parse('2026-12-03T08:30:00+09:00');
const NAME = '2026-12-03-08.html';
const CANDIDATE_URLS = [
  ...feedFixture().posts.slice(0, 4).map(p => p.url),
  ...feedFixture().posts.slice(8, 12).map(p => p.url),
  'https://inven.co.kr/board/webzine/2097/101',
  'https://m.cafe.daum.net/rocksoccer/A/102/comments',
  'https://m.humoruniv.com/board/read.html?table=pds&number=103'
];
function storyHtml(urls = CANDIDATE_URLS) {
  return page('', urls.map(url => '<a class="orig-link" href="' + url + '">원문</a>').join(''))
    .replace('한 줄 유머 모음', 'THE HUMOR BRIEF — 2026년 12월 3일 조간 (08:00 · 11선)');
}
function batchWorld({ raw = JSON.stringify(feedFixture()), githubRaw = raw, html = storyHtml(),
  history = {}, fail = '', candidate = true, duplicate = false, lock = true } = {}) {
  const files = [
    driveFile('index.html', { text: 'must not publish' }),
    driveFile('archive.json', { text: 'must not publish' }),
    driveFile('raw_latest.json', { text: raw })
  ];
  const out = driveFile(NAME, { text: html });
  if (candidate) files.push(out);
  const reqs = [], changes = [], blobs = {};
  const iter = list => { let i = 0; return { hasNext: () => i < list.length, next: () => list[i++] }; };
  let archiveTree, released = 0;
  const env = {
    ...createWorld().env,
    Date: class extends Date { static now() { return NOW; }},
    DriveApp: { getFolderById: () => ({
      getFiles: () => iter(files),
      getFilesByName: name => iter(files.filter(f => f.getName() === name).concat(duplicate ? files.filter(f => f.getName() === name) : []))
    }) },
    LockService: { getScriptLock: () => ({ tryLock: () => lock, releaseLock: () => released++ }) },
    UrlFetchApp: { fetch: (url, opts) => {
      const suffix = String(url).split('/repos/owner/repo')[1];
      reqs.push([opts.method, suffix]);
      const reply = (status, value, text = false) => ({ getResponseCode: () => status, getContentText: () => text ? value : JSON.stringify(value) });
      if (fail && suffix.includes(fail)) return reply(409, {});
      const body = opts.payload ? JSON.parse(opts.payload) : null;
      if (suffix === '/git/ref/heads/main') return reply(200, { object: { sha: 'parent' } });
      if (suffix === '/contents/raw/latest.json?ref=parent') return reply(200, githubRaw, true);
      if (suffix === '/contents/editions?ref=parent') return reply(200, Object.keys(history).map(name => ({ name, type: 'file' })));
      if (suffix.startsWith('/contents/editions/')) return reply(200, history[suffix.split('/').at(-1).split('?')[0]], true);
      if (suffix === '/git/commits/parent') return reply(200, { tree: { sha: 'base-tree' } });
      if (suffix === '/git/blobs') { const sha = 'blob' + Object.keys(blobs).length; blobs[sha] = unb64(body.content); return reply(201, { sha }); }
      if (suffix === '/git/trees') { archiveTree = body; return reply(201, { sha: 'batch-tree' }); }
      if (suffix === '/git/commits') {
        assert.deepEqual(body.parents, ['parent']); assert.equal(body.tree, 'batch-tree');
        return reply(201, { sha: 'batch-commit' });
      }
      if (suffix === '/git/refs/heads/main') { changes.push(body); return reply(200, { object: { sha: body.sha } }); }
      throw new Error('Unmocked endpoint: ' + suffix);
    }}
  };
  return { env, reqs, changes, files, out, released: () => released,
    result: () => Object.fromEntries(archiveTree.tree.map(f => [f.path, blobs[f.sha]])) };
}

test('gate: legacy feed or no candidate cannot change index, archive or edition', () => {
  for (const options of [{ raw: '{"updated_kst":"2026-12-03 02:51:24 KST","posts":[]}' }, { candidate: false }]) {
    const w = batchWorld(options), invoke = loadApi(w.env).syncHumorToGitHub;
    if (options.raw) assert.throws(invoke, /Unqualified raw feed/); else invoke();
    assert.deepEqual(w.reqs, []);
    assert.equal(w.files.some(f => f.trashed), false);
    assert.equal(w.released(), 1);
  }
});
test('gate: stale, future, and duplicate Drive feed blocked before any network write', () => {
  for (const [stamp, duplicate, error] of [
    ['2026-12-03 06:29:59 KST',false,/Stale/],
    ['2026-12-03 08:30:30 KST',false,/future/],
    ['2026-12-03 07:00:00 KST',true,/Duplicate Drive/]
  ]) {
    const w = batchWorld({ raw: JSON.stringify({ ...feedFixture(), updated_kst: stamp }), duplicate });
    assert.throws(loadApi(w.env).syncHumorToGitHub, error);
    assert.deepEqual(w.reqs, []);
    assert.equal(w.out.trashed, false);
  }
});
test('gate: different Drive/main bytes, wrong slot, and unsupported story source all fail closed', () => {
  for (const [options, error] of [
    [{ githubRaw: '{}' }, /differs/],
    [{ html: storyHtml().replace('조간 (08:00','석간 (18:00') }, /filename slot/],
    [{ html: storyHtml([...CANDIDATE_URLS.slice(0,10),'https://unknown.test/article/103']) }, /Unsupported/],
    [{ html: storyHtml().replace('2026년 12월 3일', '2026년 12월 4일') }, /filename slot/]
  ]) {
    const w = batchWorld(options);
    assert.throws(loadApi(w.env).syncHumorToGitHub, error);
    assert.ok(w.reqs.every(([method]) => method === 'get'));
    assert.equal(w.out.trashed, false);
  }
});
test('gate: cap, normalized duplicates, insufficient feed membership and unreadable history all fail', () => {
  const moreArca = [...CANDIDATE_URLS.slice(0,10),'https://arca.live/b/other/500'];
  const duplicate = [...CANDIDATE_URLS.slice(0,10), CANDIDATE_URLS[0] + '&track=x'];
  const tooFew = CANDIDATE_URLS.map((u,i) => i < 4 ? 'https://gall.dcinside.com/board/view/?id=dcbest&no=' + (400+i) : u);
  const history = '2026-12-02-18.html';
  for (const [options, error] of [
    [{ html: storyHtml(moreArca) }, /source cap/],
    [{ html: storyHtml(duplicate) }, /distinct/],
    [{ html: storyHtml(tooFew) }, /6–9/],
    [{ history: { [history]: '<html>cannot parse</html>' } }, /Unreadable/],
    [{ history: { [history]: '<a href="https://cafe.daum.net/rocksoccer/A/102?from=x">old</a>' } }, /repeated/]
  ]) {
    const w = batchWorld(options);
    assert.throws(loadApi(w.env).syncHumorToGitHub, error);
    assert.ok(w.reqs.every(([method]) => method === 'get'));
    assert.equal(w.out.trashed, false);
  }
});
test('gate: index, archive and edition share one non-forced ref update; outbox cannot override them', () => {
  const history = { '2026-12-02-18.html': '<a href="https://dogdrip.net/99999">old</a>' };
  const w = batchWorld({ history });
  loadApi(w.env).syncHumorToGitHub();
  assert.deepEqual(w.changes, [{ sha: 'batch-commit', force: false }]);
  const out = w.result();
  assert.equal(ogTitleOf(out['editions/' + NAME]), '[2026-12-03 08:00 조간] ' + BRAND);
  assert.match(out['index.html'], /property="og:url" content="https:\/\/hyangdan2.github.io\/humor\/"/);
  assert.match(out['index.html'], /class="orig-link"/);
  assert.deepEqual(JSON.parse(out['archive.json']).map(e => e.path), ['index.html','editions/' + NAME,'editions/2026-12-02-18.html']);
  assert.equal(w.out.trashed, true);
  assert.equal(w.files.slice(0,3).some(f => f.trashed), false);
});
test('gate: ref rejection or lock contention does not dispose the candidate', () => {
  const w = batchWorld({ fail: '/git/refs/heads/main' });
  assert.throws(loadApi(w.env).syncHumorToGitHub, /PATCH.*409/);
  assert.deepEqual(w.changes, []);
  assert.equal(w.out.trashed, false);
  const locked = batchWorld({ lock: false });
  loadApi(locked.env).syncHumorToGitHub();
  assert.deepEqual(locked.reqs, []);
  assert.equal(locked.out.trashed, false);
});
test('gate: normalized sources match mobile, tracking and comment variants', () => {
  assert.equal(api.humorPostIdentity_('https://m.dcinside.com/board/dcbest/123'),
    api.humorPostIdentity_('https://gall.dcinside.com/board/view/?id=dcbest&amp;no=123'));
  assert.equal(api.humorPostIdentity_('https://www.dogdrip.net/dogdrip/123?test=foo'), 'dogdrip:123');
  assert.equal(api.humorPostIdentity_('https://cafe.daum.net/rocksoccer/A/102'), 'daum:rocksoccer:A:102');
});

test('ruliweb: Apps Script accepts the added source and fails on a wrong source counter', () => {
  const f = feedFixture();
  for (let i = 8; i < f.posts.length; i++) {
    f.posts[i].source = '루리웹 유머 게시판';
    f.posts[i].url = 'https://bbs.ruliweb.com/community/board/300143/read/' + i;
  }
  f.counts.arcalive = 0;
  f.counts.ruliweb = 4;
  const now = Date.parse('2026-12-03T08:00:00+09:00');
  assert.equal(api.validateHumorFeed_(JSON.stringify(f), now), Date.parse('2026-12-03T07:00:00+09:00'));
  assert.equal(api.humorPostIdentity_(f.posts[8].url),
    api.humorPostIdentity_('https://m.ruliweb.com/best/board/300143/read/8?p=2'));
  f.counts.ruliweb = 3;
  assert.throws(() => api.validateHumorFeed_(JSON.stringify(f), now), /distribution/);
});

const crawlTick = (h, m, day = 7) => Date.UTC(2026, 11, day, h - 9, m);

test('crawl windows use KST and close before Gemini starts', () => {
  for (const [hour, name] of [[7, '08'], [12, '13'], [17, '18']]) {
    assert.equal(api.humorCrawlWindow_(crawlTick(hour, 14)), null);
    assert.equal(api.humorCrawlWindow_(crawlTick(hour, 15)).key, '2026-12-07-' + name);
    assert.equal(api.humorCrawlWindow_(crawlTick(hour, 34)).hour, name);
    assert.equal(api.humorCrawlWindow_(crawlTick(hour, 35)), null);
  }
});

function dispatchWorld({ enabled = '08,13,18', token = 'actions', status = 204, lock = true } = {}) {
  const state = new Map(Object.entries({ ...PROPS, HUMOR_CRAWL_SLOTS: enabled, GITHUB_ACTIONS_TOKEN: token }));
  const requests = [];
  let now = crawlTick(7, 16);
  let released = 0;
  const instance = loadApi({
    Date: class extends Date { static now() { return now; } },
    PropertiesService: { getScriptProperties: () => ({
      getProperty: (key) => state.get(key), setProperty: (key, value) => state.set(key, value)
    }) },
    LockService: { getUserLock: () => ({ tryLock: () => lock, releaseLock: () => released++ }) },
    UrlFetchApp: { fetch: (url, params) => {
      requests.push({ url, params, reserved: state.get('HUMOR_CRAWL_LAST_08') });
      if (status === 'timeout') throw new Error('secret error detail');
      return { getResponseCode: () => status };
    } }
  });
  return { run: instance.dispatchHumorCrawl, state, requests, tick: (h,m,d) => { now = crawlTick(h,m,d); }, released: () => released };
}

test('active crawl dispatches main once per KST slot, using dedicated credentials', () => {
  const w = dispatchWorld();
  assert.equal(w.run(), 'accepted');
  assert.equal(w.run(), 'already_attempted');
  assert.equal(w.requests.length, 1);
  const req = w.requests[0];
  assert.equal(req.url, 'https://api.github.com/repos/owner/repo/actions/workflows/crawl_humor.yml/dispatches');
  assert.equal(req.params.headers.Authorization, 'Bearer actions');
  assert.deepEqual(JSON.parse(req.params.payload), { ref: 'main' });
  assert.equal(req.reserved, '2026-12-07-08:attempted');
  w.tick(7, 16, 8);
  assert.equal(w.run(), 'accepted');
  w.tick(12, 19, 8);
  assert.equal(w.run(), 'accepted');
  assert.equal(w.released(), 4);
});

test('disabled slot, outside window, missing token and busy lock do not dispatch', () => {
  const disabled = dispatchWorld({ enabled: '13' });
  const missing = dispatchWorld({ token: '' });
  const busy = dispatchWorld({ lock: false });
  assert.equal(disabled.run(), 'disabled');
  assert.equal(missing.run(), 'missing_configuration');
  assert.equal(busy.run(), 'busy');
  disabled.tick(18, 0);
  assert.equal(disabled.run(), 'outside_window');
  for (const w of [disabled, missing, busy]) assert.equal(w.requests.length, 0);
});

test('failed and ambiguous POSTs never repeat or expose credential details', () => {
  for (const [status, error, stored] of [[403, /HTTP 403/, 'http_403'], ['timeout', /outcome unknown/, 'unknown']]) {
    const w = dispatchWorld({ status });
    assert.throws(w.run, error);
    assert.equal(w.run(), 'already_attempted');
    assert.equal(w.state.get('HUMOR_CRAWL_LAST_08'), '2026-12-07-08:' + stored);
    assert.equal(w.requests.length, 1);
  }
});

test('crawl trigger installation is idempotent and leaves existing handlers', () => {
  const triggers = ['syncHumorToGitHub', 'pullRawFeedFromGitHub'];
  const instance = loadApi({ ScriptApp: {
    getProjectTriggers: () => triggers.map((handler) => ({ getHandlerFunction: () => handler })),
    newTrigger: (handler) => ({ timeBased: () => ({
      everyMinutes: (minutes) => ({ create: () => { assert.equal(minutes, 5); triggers.push(handler); } })
    }) })
  } });
  instance.installHumorCrawlTrigger();
  instance.installHumorCrawlTrigger();
  assert.deepEqual(triggers, ['syncHumorToGitHub', 'pullRawFeedFromGitHub', 'dispatchHumorCrawl']);
});
