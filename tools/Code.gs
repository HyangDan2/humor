// HD2Lab Humor | Google Apps Script (V8)
// Humor_Outbox (Google Drive) -> GitHub Pages (humor repo) 자동 커밋 스크립트
// 1) script.google.com에서 새 프로젝트 생성 후 붙여넣기
// 2) 프로젝트 설정 > GCP 프로젝트 변경 > 기존 프로젝트 번호(683100181297) 연결
// 3) 프로젝트 설정 > 스크립트 속성에 아래 4개 입력:
//    - GITHUB_TOKEN    : GitHub 토큰 (humor 레포 Contents: Read and write 권한)
//    - GITHUB_OWNER    : 본인 GitHub 아이디
//    - GITHUB_REPO     : humor
//    - DRIVE_FOLDER_ID : 1f93zFLCdoyHiHwJ94GiYFjL-ygifQw_O
// 4) 트리거 메뉴에서 syncHumorToGitHub 함수를 '시간 기반(10분 또는 15분마다)'으로 등록
//    (installHumorTrigger()를 한 번 실행해도 같은 트리거가 걸린다.)
//
// 파일 이름 규칙 (기존 구조 유지):
//   index.html -> index.html, archive.json -> archive.json,
//   YYYY-MM-DD-<slot>.html (예: 2026-12-01-18.html) -> editions/<파일명>,
//   .jpg/.jpeg/.png -> assets/<파일명>
//   (.webp 등 위 목록 밖 확장자는 손대지 않고 아웃박스에 그대로 둔다.)
//
// 머리(meta) 자동 주입:
//   index.html과 editions/*.html을 올릴 때 <head>에 파비콘 3종과 OG/Twitter 카드를 넣는다.
//   og:url은 index.html이 사이트 루트, 각 호는 그 호 자신의 주소(editions/<파일명>)라서
//   한 호를 공유하면 그 호 링크로 펼쳐진다. 제목/설명은 그 페이지의 <title>과 meta
//   description(없으면 본문 첫 부분)에서 뽑고, 없으면 파일 이름 날짜로 대신한다.
//   같은 페이지를 다시 올려도 블록이 겹치지 않고(idempotent), 이미 og:image가 있는
//   페이지는 다시 넣지 않고 og:url만 실제 주소로 맞춘다. 내용이 그대로인 파일은
//   빈 커밋을 만들지 않도록 건너뛴다.
//
// archive.json 자동 누적:
//   이번 주기에 파일이 하나라도 올라가면 rebuildArchiveIndex_가 editions/ 목록을 GitHub에서
//   다시 읽어 archive.json을 새로 만든다. 첫 항목은 늘 index.html(최신호 바로가기)이고,
//   각 호는 최신 파일명 순으로 path/label이 붙는다. 슬롯 라벨은 08시 '08:00 조간',
//   13시 '13:00 점심호', 그 밖의 시각은 '<시>:00 석간'이다.
//
// 안전장치:
//   - LockService.getScriptLock()으로 트리거가 겹쳐도 한 번에 하나만 돈다.
//   - upsertGitHubFile_는 내용이 같으면 PUT을 보내지 않고, 2xx 응답을 받은 파일만
//     Drive에서 휴지통으로 보낸다. 실패하면 다음 주기에 다시 시도한다.
//   - 커밋 작성자: 모든 커밋은 HD2 <chunxiang2022@gmail.com> 명의로 남는다.

var HUMOR_SITE_URL = 'https://hyangdan2.github.io/humor/';
var HUMOR_TITLE = 'HD2Lab Humor — 날짜별로 모아두는 웃음 아카이브';
var HUMOR_DESCRIPTION = '오늘의 웃음거리를 날짜별로 모아두는 HD2Lab Humor 아카이브. 읽고, 웃고, 필요할 때 꺼내 씁니다.';

var HUMOR_FAVICON_LINKS = [
  '  <link rel="icon" type="image/svg+xml" href="/humor/assets/favicon.svg" />',
  '  <link rel="icon" type="image/png" sizes="32x32" href="/humor/assets/favicon-32x32.png" />',
  '  <link rel="apple-touch-icon" sizes="180x180" href="/humor/assets/apple-touch-icon.png" />'
];

// 값이 들어가는 자리는 humorShareMeta()에서 채운다.
var HUMOR_SHARE_TEMPLATE = [
  '  <meta property="og:type" content="website" />',
  '  <meta property="og:site_name" content="HD2Lab" />',
  '  <meta property="og:locale" content="ko_KR" />',
  '  <meta property="og:title" content="{title}" />',
  '  <meta property="og:description" content="{description}" />',
  '  <meta property="og:url" content="{url}" />',
  '  <meta property="og:image" content="https://hyangdan2.github.io/humor/assets/og-image.png" />',
  '  <meta property="og:image:secure_url" content="https://hyangdan2.github.io/humor/assets/og-image.png" />',
  '  <meta property="og:image:type" content="image/png" />',
  '  <meta property="og:image:width" content="1200" />',
  '  <meta property="og:image:height" content="630" />',
  '  <meta property="og:image:alt" content="HD2Lab Humor — Every laugh, filed by date. 날짜별로 모아두는 웃음 아카이브." />',
  '  <meta name="twitter:card" content="summary_large_image" />',
  '  <meta name="twitter:title" content="{title}" />',
  '  <meta name="twitter:description" content="{description}" />',
  '  <meta name="twitter:image" content="https://hyangdan2.github.io/humor/assets/og-image.png" />'
];

// ---- 텍스트 뽑기 ------------------------------------------------------------

// 태그/주석/엔티티를 걷어낸 평문. 제목·설명 추출에만 쓴다.
function humorText(source) {
  return String(source == null ? '' : source)
    .replace(/<(script|style)[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&#(\d+);/g, function (m, n) { return String.fromCharCode(Number(n)); })
    .replace(/&nbsp;/gi, ' ')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

// 속성값에 넣을 수 있게 & < > " 를 엔티티로 바꾼다.
function humorAttr(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function humorTruncate(text, max) {
  var t = String(text == null ? '' : text).trim();
  if (t.length <= max) return t;
  var cut = t.slice(0, max);
  var space = cut.lastIndexOf(' ');
  if (space > max * 0.6) cut = cut.slice(0, space);
  return cut.replace(/[\s,.;:·…\-–—]+$/, '') + '…';
}

// 2026-12-01-18.html -> '2026-12-01 18시', 2026-12-01-am.html -> '2026-12-01 AM'
function humorEditionLabel(name) {
  var m = /^(\d{4}-\d{2}-\d{2})(?:-([A-Za-z0-9]+))?\.html?$/i.exec(String(name || ''));
  if (!m) return '';
  var slot = m[2] ? (/^\d+$/.test(m[2]) ? m[2] + '시' : m[2].toUpperCase()) : '';
  return m[1] + (slot ? ' ' + slot : '');
}

function humorPageTitle(html, fallback) {
  var m = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html || '');
  var text = m ? humorText(m[1]) : '';
  return humorTruncate(text || fallback || HUMOR_TITLE, 110);
}

function humorMetaContent(html, key) {
  var tags = String(html || '').match(/<meta\b[^>]*>/gi) || [];
  for (var i = 0; i < tags.length; i++) {
    var tag = tags[i];
    var name = /\bname\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (!name || name[1].toLowerCase() !== key) continue;
    var content = /\bcontent\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (content && humorText(content[1])) return humorText(content[1]);
  }
  return '';
}

function humorPageDescription(html, fallback) {
  var declared = humorMetaContent(html, 'description');
  if (declared) return humorTruncate(declared, 160);
  var rest = String(html || '').replace(/[\s\S]*?<body\b[^>]*>/i, ' ');
  // 내비·머리말을 건너뛰고 첫 문단을 우선 쓴다. 문단이 없으면 본문 전체에서 뽑는다.
  var paragraphs = rest.match(/<p\b[^>]*>[\s\S]*?<\/p\s*>/gi) || [];
  for (var i = 0; i < paragraphs.length; i++) {
    var paragraph = humorText(paragraphs[i]);
    if (paragraph.length >= 20) return humorTruncate(paragraph, 160);
  }
  var text = humorText(rest);
  return humorTruncate(text || fallback || HUMOR_DESCRIPTION, 160);
}

// ---- <head> 주입 -----------------------------------------------------------

function humorShareMeta(ogUrl, title, description) {
  var values = {
    url: humorAttr(ogUrl || HUMOR_SITE_URL),
    title: humorAttr(title || HUMOR_TITLE),
    description: humorAttr(description || HUMOR_DESCRIPTION)
  };
  return HUMOR_SHARE_TEMPLATE.map(function (line) {
    return line.replace(/\{(url|title|description)\}/g, function (m, key) { return values[key]; });
  });
}

// <title>…</title> 뒤에 넣고, 없으면 </head> 앞에 넣는다. 주변 빈 줄을 정리해
// 다시 넣어도 결과가 같은 바이트가 되게 하고, 파일의 줄바꿈(LF/CRLF)은 그대로 둔다.
function insertHumorHeadLines(html, lines) {
  var nl = /\r\n/.test(html) ? '\r\n' : '\n';
  var body = lines.join(nl);
  var title = /<\/title\s*>/i.exec(html);
  if (title) {
    var at = title.index + title[0].length;
    var rest = html.slice(at).replace(/^(?:\r?\n)(?:[ \t]*\r?\n)*/, nl);
    return html.slice(0, at) + nl + nl + body + nl + rest;
  }
  var head = /<\/head\s*>/i.exec(html);
  if (!head) return html;
  var tail = html.slice(head.index).replace(/^(?:\r?\n)+/, '');
  return html.slice(0, head.index).replace(/[ \t\r\n]*$/, '') + nl + body + nl + tail;
}

// 이미 있는 og:url을 실제 주소로 맞춘다(속성 순서 무관).
function retargetHumorOgUrl(html, ogUrl) {
  if (!ogUrl) return html;
  return html.replace(/<meta\b[^>]*>/gi, function (tag) {
    if (!/\bproperty\s*=\s*["']og:url["']/i.test(tag)) return tag;
    if (!/\bcontent\s*=/i.test(tag)) return tag;
    return tag.replace(/(\bcontent\s*=\s*["'])([^"']*)(["'])/i, function (m, open, value, close) {
      return value === ogUrl ? m : open + humorAttr(ogUrl) + close;
    });
  });
}

// share=true: 설명 + 파비콘 + OG/Twitter 블록, share=false: 파비콘만.
// og:image가 이미 있는 페이지에는 블록을 다시 넣지 않고 og:url만 맞춘다.
function ensureHumorHeadMeta(html, share, ogUrl, title, description) {
  if (typeof html !== 'string' || html.indexOf('<head') < 0) return html;
  var hasFavicon = /assets\/favicon\.svg/i.test(html);
  var hasShare = /property\s*=\s*["']og:image["']/i.test(html);
  var lines = [];
  if (share && !hasShare) {
    if (description && !humorMetaContent(html, 'description')) {
      lines.push('  <meta name="description" content="' + humorAttr(description) + '" />');
    }
    if (!hasFavicon) lines = lines.concat(HUMOR_FAVICON_LINKS);
    lines = lines.concat(humorShareMeta(ogUrl, title, description));
  } else if (!hasFavicon) {
    lines = lines.concat(HUMOR_FAVICON_LINKS);
  }
  var out = lines.length ? insertHumorHeadLines(html, lines) : html;
  return hasShare ? retargetHumorOgUrl(out, ogUrl) : out;
}

// index.html / editions/<파일명>을 올릴 때 쓸, 머리말이 채워진 HTML 바이트.
// 이미 올바른 블록이 있으면 원본 바이트를 그대로 돌려준다.
function buildHumorPage(html, path) {
  var isIndex = path === 'index.html';
  var name = path.slice(path.lastIndexOf('/') + 1);
  var ogUrl = isIndex ? HUMOR_SITE_URL : HUMOR_SITE_URL + 'editions/' + name;
  var label = isIndex ? '' : humorEditionLabel(name);
  var title = isIndex ? HUMOR_TITLE : humorPageTitle(html, 'HD2Lab Humor — ' + (label || name.replace(/\.html?$/i, '')));
  var description = isIndex ? HUMOR_DESCRIPTION : humorPageDescription(html, HUMOR_DESCRIPTION);
  return ensureHumorHeadMeta(html, true, ogUrl, title, description);
}

// ---- Drive -> GitHub -------------------------------------------------------

function installHumorTrigger() {
  ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'syncHumorToGitHub';
  }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncHumorToGitHub').timeBased().everyMinutes(10).create();
}

function syncHumorToGitHub() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var props = PropertiesService.getScriptProperties();
    var token = props.getProperty('GITHUB_TOKEN');
    var owner = props.getProperty('GITHUB_OWNER');
    var repo = props.getProperty('GITHUB_REPO');
    var folderId = props.getProperty('DRIVE_FOLDER_ID');
    [['GITHUB_TOKEN', token], ['GITHUB_OWNER', owner], ['GITHUB_REPO', repo], ['DRIVE_FOLDER_ID', folderId]]
      .forEach(function (pair) {
        if (!pair[1]) throw new Error('Missing property: ' + pair[0]);
      });

    var folder = DriveApp.getFolderById(folderId);
    var files = folder.getFiles();
    var publishedAny = false;

    while (files.hasNext()) {
      var file = files.next();
      var name = file.getName(); // 예: index.html, 2026-12-01-18.html
      if (!/\.(html|json|jpe?g|png)$/i.test(name)) continue;

      var targetPath = (name === 'index.html' || name === 'archive.json')
        ? name
        : (/\.html$/i.test(name) ? 'editions/' + name : 'assets/' + name);

      var blob = file.getBlob();
      var base64Content;
      if (targetPath === 'index.html' || targetPath.indexOf('editions/') === 0) {
        // 올리는 순간 파비콘·OG가 빠진 페이지가 라이브에 나가지 않게 여기서 채운다.
        var html = blob.getDataAsString('UTF-8');
        var patched = buildHumorPage(html, targetPath);
        base64Content = patched === html
          ? Utilities.base64Encode(blob.getBytes())
          : Utilities.base64Encode(Utilities.newBlob(patched, 'text/html', name).getBytes());
      } else {
        base64Content = Utilities.base64Encode(blob.getBytes());
      }

      var uploaded = upsertGitHubFile_(owner, repo, targetPath, base64Content, 'Publish ' + name, token);
      // 커밋이 실제로 끝난 파일만 보낸다. 실패하면 다음 트리거 주기에 다시 시도한다.
      if (uploaded) {
        file.setTrashed(true);
        publishedAny = true;
      }
    }

    // 새 호가 하나라도 올라갔으면 archive.json을 editions/ 목록으로 다시 만든다.
    if (publishedAny) rebuildArchiveIndex_(owner, repo, token);
  } finally {
    lock.releaseLock();
  }
}

// editions/ 목록을 GitHub에서 다시 읽어 archive.json을 새로 만든다.
// 첫 항목은 index.html(최신호 바로가기)이고, 각 호는 파일명 내림차순(최신 먼저)이다.
function rebuildArchiveIndex_(owner, repo, token) {
  const url = 'https://api.github.com/repos/' + owner + '/' + repo + '/contents/editions';
  const headers = { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json' };
  const res = UrlFetchApp.fetch(url, { method: 'get', headers: headers, muteHttpExceptions: true });

  const archive = [{ path: 'index.html', label: '최신호 바로가기 (LIVE)' }];
  if (res.getResponseCode() === 200) {
    const listed = JSON.parse(res.getContentText());
    const items = (Array.isArray(listed) ? listed : [])
      .filter(f => f && typeof f.name === 'string' && f.name.endsWith('.html'))
      .sort((a, b) => b.name.localeCompare(a.name));
    items.forEach(f => {
      const m = f.name.match(/^(\d{4}-\d{2}-\d{2})-(\d{2})\.html$/);
      const slot = m ? (m[2] === '08' ? '08:00 조간' : m[2] === '13' ? '13:00 점심호' : m[2] + ':00 석간') : '';
      archive.push({
        path: 'editions/' + f.name,
        label: m ? `${m[1]} · ${slot}` : f.name
      });
    });
  }

  const jsonBase64 = Utilities.base64Encode(Utilities.newBlob(JSON.stringify(archive, null, 2)).getBytes());
  return upsertGitHubFile_(owner, repo, 'archive.json', jsonBase64, 'Update archive.json', token);
}

// 파일 하나를 만들거나 덮어쓴다. 내용이 같으면 아무 것도 하지 않고(빈 커밋 방지),
// 커밋은 작성자·커미터 모두 HD2 <chunxiang2022@gmail.com>으로 남는다.
function upsertGitHubFile_(owner, repo, path, base64Content, message, token) {
  var url = 'https://api.github.com/repos/' + owner + '/' + repo + '/contents/' + path;
  var headers = {
    Authorization: 'Bearer ' + token,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28'
  };

  var sha = null;
  var existing = null;
  var getRes = UrlFetchApp.fetch(url, { method: 'get', headers: headers, muteHttpExceptions: true });
  var getCode = getRes.getResponseCode();
  if (getCode === 200) {
    var current = JSON.parse(getRes.getContentText());
    sha = current.sha;
    if (typeof current.content === 'string') existing = current.content.replace(/\s/g, '');
  } else if (getCode !== 404) {
    throw new Error('GitHub GET ' + path + ' HTTP ' + getCode);
  }

  var wanted = String(base64Content).replace(/\s/g, '');
  if (sha && existing !== null && existing === wanted) return true;

  var identity = { name: 'HD2', email: 'chunxiang2022@gmail.com' };
  var payload = { message: message, content: base64Content, committer: identity, author: identity };
  if (sha) payload.sha = sha;

  var putRes = UrlFetchApp.fetch(url, {
    method: 'put',
    contentType: 'application/json',
    headers: headers,
    payload: JSON.stringify(payload),
    muteHttpExceptions: true
  });
  var putCode = putRes.getResponseCode();
  if (putCode < 200 || putCode >= 300) {
    throw new Error('GitHub PUT ' + path + ' HTTP ' + putCode + ' ' + String(putRes.getContentText()).slice(0, 200));
  }
  return true;
}
