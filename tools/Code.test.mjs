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
  'buildHumorPage',
  'syncHumorToGitHub',
  'rebuildArchiveIndex_',
  'upsertGitHubFile_'
];

const loadApi = (env = {}) =>
  vm.runInNewContext(source + '\n;({' + exported.join(',') + '})', { console, ...env });

const api = loadApi();
const SITE = 'https://hyangdan2.github.io/humor/';
const OG_IMAGE = 'https://hyangdan2.github.io/humor/assets/og-image.png';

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

test('sync: 새 호를 파비콘·OG와 함께 editions/에 올리고, 파일을 비우고, archive.json을 만든다', () => {
  const file = driveFile('2026-12-01-18.html', {
    text: edition('2026-12-01 석간호', '지나가던 개가 짬뽕 국물을 먹고 난리가 났다는 이야기. 아무도 웃지 않았다.')
  });
  const world = createWorld({
    files: [file],
    repo: { 'editions/2026-12-01-13.html': b64(edition('2026-12-01 점심호', '점심에 있었던 일. 길게 쓰지 않으면 설명이 되지 않는다.')) }
  });

  loadApi(world.env).syncHumorToGitHub();

  const published = world.puts.filter((p) => p.path === 'editions/2026-12-01-18.html');
  assert.equal(published.length, 1);
  const html = unb64(published[0].content);
  assert.match(html, /href="\/humor\/assets\/favicon\.svg"/);
  assert.match(html, /href="\/humor\/assets\/favicon-32x32\.png"/);
  assert.match(html, /href="\/humor\/assets\/apple-touch-icon\.png"/);
  assert.match(html, /<meta property="og:url" content="https:\/\/hyangdan2\.github\.io\/humor\/editions\/2026-12-01-18\.html" \/>/);
  assert.match(html, /<meta property="og:title" content="2026-12-01 석간호" \/>/);
  assert.match(html, /property="og:image"/);
  assert.equal(published[0].message, 'Publish 2026-12-01-18.html');
  assert.deepEqual(published[0].committer, { name: 'HD2', email: 'chunxiang2022@gmail.com' });

  assert.equal(file.trashed, true, '커밋이 끝난 파일만 비운다');

  const archive = JSON.parse(unb64(world.commit('archive.json')));
  assert.deepEqual(archive, [
    { path: 'index.html', label: '최신호 바로가기 (LIVE)' },
    { path: 'editions/2026-12-01-18.html', label: '2026-12-01 · 18:00 석간' },
    { path: 'editions/2026-12-01-13.html', label: '2026-12-01 · 13:00 점심호' }
  ]);
  assert.equal(world.released(), 1, '락은 반드시 풀린다');
});

test('sync: 내용이 같은 파일은 다시 올리지 않지만 이미 반영됐으므로 비운다', () => {
  const html = edition('2026-12-01 석간호', '이미 올라간 호. 다시 올려도 커밋이 생기면 안 된다.');
  const finalized = api.buildHumorPage(html, 'editions/2026-12-01-18.html');
  const file = driveFile('2026-12-01-18.html', { text: html });
  const world = createWorld({
    files: [file],
    repo: { 'editions/2026-12-01-18.html': b64(finalized) }
  });

  loadApi(world.env).syncHumorToGitHub();

  assert.deepEqual(world.puts.map((p) => p.path), ['archive.json'], '같은 호는 빈 커밋을 만들지 않는다');
  assert.equal(file.trashed, true);
});

test('sync: 올리다 실패하면 파일을 비우지 않고 다음 주기에 다시 시도한다', () => {
  const file = driveFile('2026-12-01-18.html', { text: edition('석간', '실패하면 비우면 안 된다. 다음 주기에 다시 올라가야 한다.') });
  const world = createWorld({ files: [file], failPut: (path) => (path.startsWith('editions/') ? 500 : 0) });

  assert.throws(() => loadApi(world.env).syncHumorToGitHub(), /GitHub PUT editions\/2026-12-01-18\.html HTTP 500/);
  assert.equal(file.trashed, false);
  assert.equal(world.commit('archive.json'), undefined, '하나도 못 올렸으면 archive.json도 건드리지 않는다');
  assert.equal(world.released(), 1);
});

test('sync: GET이 200/404가 아니면 덮어쓰기를 시도하지 않고 멈춘다', () => {
  const file = driveFile('2026-12-01-18.html', { text: edition('석간', '조회가 실패하면 쓰지 않는다.') });
  const world = createWorld({ files: [file], getFail: (path) => (path === 'editions/2026-12-01-18.html' ? 502 : 0) });

  assert.throws(() => loadApi(world.env).syncHumorToGitHub(), /GitHub GET editions\/2026-12-01-18\.html HTTP 502/);
  assert.equal(world.puts.length, 0);
  assert.equal(file.trashed, false);
});

test('sync: 자산(.png)은 assets/로 바이트 그대로 올라간다 (meta 주입 없음)', () => {
  const bytes = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  const file = driveFile('2026-12-01-18.png', { bytes });
  const world = createWorld({ files: [file] });

  loadApi(world.env).syncHumorToGitHub();

  const asset = world.puts.find((p) => p.path === 'assets/2026-12-01-18.png');
  assert.ok(asset);
  assert.deepEqual([...Buffer.from(asset.content, 'base64')], bytes);
  assert.equal(asset.message, 'Publish 2026-12-01-18.png');
  assert.equal(file.trashed, true);
});

test('sync: index.html/archive.json은 루트에 그대로, .webp 등은 무시한다', () => {
  const index = driveFile('index.html', { text: page('', '<p>오늘의 모음. 인덱스도 머리말이 채워져 올라간다.</p>') });
  const archive = driveFile('archive.json', { text: JSON.stringify([{ path: 'index.html', label: 'LIVE' }]) });
  const webp = driveFile('clip.webp', { bytes: [1, 2, 3] });
  const world = createWorld({ files: [index, archive, webp] });

  loadApi(world.env).syncHumorToGitHub();

  const paths = world.puts.map((p) => p.path);
  assert.ok(paths.includes('index.html'));
  assert.ok(paths.includes('archive.json'));
  assert.ok(!paths.includes('assets/clip.webp'));
  assert.equal(unb64(world.puts.find((p) => p.path === 'index.html').content).includes('/humor/assets/favicon.svg'), true);
  assert.equal(webp.trashed, false);
});

test('sync: 트리거가 겹쳐 락을 못 잡으면 아무 것도 하지 않는다', () => {
  const file = driveFile('2026-12-01-18.html', { text: edition('석간', '락이 없으면 기다리지 않고 이번 주기는 넘긴다.') });
  const world = createWorld({ files: [file], lock: false });

  loadApi(world.env).syncHumorToGitHub();

  assert.equal(world.puts.length, 0);
  assert.equal(world.gets.length, 0);
  assert.equal(file.trashed, false);
});

test('sync: 스크립트 속성이 비면 무엇이 빠졌는지 알려준다', () => {
  const world = createWorld({ props: { ...PROPS, GITHUB_TOKEN: '' } });
  assert.throws(() => loadApi(world.env).syncHumorToGitHub(), /Missing property: GITHUB_TOKEN/);
  assert.equal(world.released(), 1);
});

// ---- 정적 확인 -------------------------------------------------------------

test('upsertGitHubFile_는 author/committer를 HD2로 보낸다 (정적 확인)', () => {
  const fn = /function upsertGitHubFile_[\s\S]*?\n}/.exec(source)[0];
  assert.match(fn, /name: 'HD2', email: 'chunxiang2022@gmail\.com'/);
  assert.match(fn, /committer: identity/);
  assert.match(fn, /author: identity/);
});

test('syncHumorToGitHub은 락을 잡고, 올린 뒤에만 archive.json을 다시 만든다 (정적 확인)', () => {
  const fn = /function syncHumorToGitHub\(\)[\s\S]*?\n}/.exec(source)[0];
  assert.match(fn, /LockService\.getScriptLock\(\)/);
  assert.match(fn, /lock\.tryLock\(/);
  assert.match(fn, /finally\s*\{[\s\S]*lock\.releaseLock\(\)/);
  assert.match(fn, /if \(publishedAny\) rebuildArchiveIndex_\(owner, repo, token\)/);
  // 업로드 루프가 끝난 다음에 재구성한다
  assert.ok(fn.indexOf('while (files.hasNext())') < fn.indexOf('rebuildArchiveIndex_('));
});

test('rebuildArchiveIndex_는 슬롯 라벨과 경로 규칙을 그대로 쓴다 (정적 확인)', () => {
  const fn = /function rebuildArchiveIndex_[\s\S]*?\n}/.exec(source)[0];
  assert.match(fn, /'최신호 바로가기 \(LIVE\)'/);
  assert.match(fn, /'08:00 조간'/);
  assert.match(fn, /'13:00 점심호'/);
  assert.match(fn, /':00 석간'/);
  assert.match(fn, /'editions\/' \+ f\.name/);
});
