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
//   한 호를 공유하면 그 호 링크로 펼쳐진다. 설명은 그 페이지의 meta description(없으면
//   본문 첫 문단)에서 뽑는다.
//
// 제목 맨 앞의 날짜·시간·슬롯:
//   공유 카드만 봐도 신간인지 알 수 있게 og:title/twitter:title을
//   '[YYYY-MM-DD HH:MM 조간|점심호|석간] HD2Lab Humor — …' 꼴로 만든다.
//     - editions/YYYY-MM-DD-HH.html: 파일 이름의 날짜와 시각을 그대로 쓴다.
//       (08시 '조간', 13시 '점심호', 그 밖의 시각은 '<HH>:00 석간')
//     - index.html: 페이지에 적힌 날짜·슬롯(<title>이나 본문의 '2026년 12월 1일 석간 (18:00)' 등)을
//       먼저 읽고, 없으면 올리는 순간의 한국 시각으로 정한다.
//       (05~11시 '08:00 조간', 12~16시 '13:00 점심호', 그 밖은 '18:00 석간')
//   같은 페이지를 다시 올려도 블록이 겹치지 않고(idempotent), 이미 og:image가 있는
//   페이지는 블록을 다시 넣지 않되 og:title·twitter:title·og:url을 위 규칙의 최신 값으로
//   갈아 끼운다. 내용이 그대로인 파일은 빈 커밋을 만들지 않도록 건너뛴다.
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

// ---- 제목 열의 날짜·시간·슬롯 ----------------------------------------------

function humorPad2(value) {
  var n = Number(value);
  return (n < 10 ? '0' : '') + n;
}

// 시각(0~23)을 슬롯으로 묶는다: 05~11시 조간(08:00), 12~16시 점심호(13:00), 그 밖은 석간(18:00).
function humorSlotForHour(hour) {
  var h = Number(hour);
  if (h >= 5 && h <= 11) return { hour: 8, label: '조간' };
  if (h >= 12 && h <= 16) return { hour: 13, label: '점심호' };
  return { hour: 18, label: '석간' };
}

// 스크립트 배포 시간대와 상관없이 한국 시각으로 읽는다.
function humorKstParts(nowMs) {
  var ms = (typeof nowMs === 'number' && isFinite(nowMs)) ? nowMs : new Date().getTime();
  var kst = new Date(ms + 9 * 60 * 60 * 1000);
  return {
    date: kst.getUTCFullYear() + '-' + humorPad2(kst.getUTCMonth() + 1) + '-' + humorPad2(kst.getUTCDate()),
    hour: kst.getUTCHours()
  };
}

// <title> 안의 글자. 머리말이 아닌 본문 글자는 humorBodyText로 본다.
function humorTitleText(html) {
  var m = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(String(html || ''));
  return m ? humorText(m[1]) : '';
}

function humorBodyText(html) {
  var rest = String(html || '').replace(/[\s\S]*?<body\b[^>]*>/i, ' ');
  return humorText(rest).slice(0, 4000);
}

// 글자에서 날짜·시각을 찾는다. 아무것도 없으면 null.
function humorSlotFromText(text) {
  var t = String(text || '');
  var date = /(\d{4})\s*년\s*(\d{1,2})\s*월\s*(\d{1,2})\s*일/.exec(t) ||
             /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(t) ||
             /(\d{4})\.\s*(\d{1,2})\.\s*(\d{1,2})\./.exec(t);
  var hour = null;
  var time = /(\d{1,2})\s*:\s*(\d{2})/.exec(t);
  if (time) hour = Number(time[1]);
  var word = /조간|점심호|석간|아침호|오후호/.exec(t);
  if (hour === null && word) {
    if (word[0] === '석간') hour = 18;
    else if (word[0] === '아침호' || word[0] === '조간') hour = 8;
    else hour = 13;
  }
  if (!date && hour === null) return null;
  return {
    date: date ? date[1] + '-' + humorPad2(date[2]) + '-' + humorPad2(date[3]) : '',
    hour: hour
  };
}

// index.html: 페이지에 적힌 날짜·슬롯을 먼저 읽고, 없으면 올리는 순간의 한국 시각으로 정한다.
function humorIndexSlot(html, nowMs) {
  var now = humorKstParts(nowMs);
  var found = humorSlotFromText(humorTitleText(html)) ||
              humorSlotFromText(humorBodyText(html)) || {};
  var hour = (typeof found.hour === 'number') ? found.hour : now.hour;
  var slot = humorSlotForHour(hour);
  return {
    date: found.date || now.date,
    time: humorPad2(slot.hour) + ':00',
    label: slot.label
  };
}

// editions/YYYY-MM-DD-HH.html: 파일 이름의 날짜·시각을 그대로 쓴다.
function humorEditionSlot(name, html, nowMs) {
  var file = String(name || '');
  var full = /^(\d{4})-(\d{2})-(\d{2})-(\d{2})\.html?$/i.exec(file);
  if (full) {
    var hour = Number(full[4]);
    return {
      date: full[1] + '-' + full[2] + '-' + full[3],
      time: humorPad2(hour) + ':00',
      label: hour === 8 ? '조간' : hour === 13 ? '점심호' : '석간'
    };
  }
  var dayOnly = /^(\d{4})-(\d{2})-(\d{2})\.html?$/i.exec(file);
  if (dayOnly) {
    var slot = humorSlotForHour(humorKstParts(nowMs).hour);
    return {
      date: dayOnly[1] + '-' + dayOnly[2] + '-' + dayOnly[3],
      time: humorPad2(slot.hour) + ':00',
      label: slot.label
    };
  }
  // 날짜가 없는 이름(memo.html 등)은 페이지에 적힌 날짜를 읽고, 그것도 없으면 지금 시각.
  return humorIndexSlot(html, nowMs);
}

// '[2026-12-01 18:00 석간] HD2Lab Humor — …'
function humorShareTitle(slot) {
  var s = slot || {};
  if (!s.date || !s.time || !s.label) return HUMOR_TITLE;
  return '[' + s.date + ' ' + s.time + ' ' + s.label + '] ' + HUMOR_TITLE;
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

// <meta> 태그 하나에서 속성값을 읽는다(따옴표 종류 무관).
function humorTagAttribute(tag, key) {
  var m = new RegExp('\\b' + key + '\\s*=\\s*["\']([^"\']*)["\']', 'i').exec(String(tag || ''));
  return m ? m[1] : '';
}

// 이미 들어 있는 og:title / twitter:title / og:url 을 최신 값으로 갈아 끼운다.
// 태그 순서·따움표·주변 줄바꿈은 그대로 두고 content 값만 바꾸므로,
// 값이 같으면 바이트도 그대로다(idempotent).
function refreshHumorShareMeta(html, ogUrl, title) {
  return html.replace(/<meta\b[^>]*>/gi, function (tag) {
    var key = (humorTagAttribute(tag, 'property') || humorTagAttribute(tag, 'name')).toLowerCase();
    var next = null;
    if (key === 'og:title' || key === 'twitter:title') next = title;
    else if (key === 'og:url') next = ogUrl;
    if (!next) return tag;
    return tag.replace(/(\bcontent\s*=\s*)(["'])([\s\S]*?)\2/i, function (m, head, quote, value) {
      return value === next ? m : head + quote + humorAttr(next) + quote;
    });
  });
}

// share=true: 설명 + 파비콘 + OG/Twitter 블록, share=false: 파비콘만.
// og:image가 이미 있는 페이지에는 블록을 다시 넣지 않고, 제목·주소만 최신 값으로 맞춘다.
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
  if (!hasShare) return out;

  // 제목 태그가 통으로 빠져 있는 페이지에는 넣어 주고, 나머지는 값만 바꿈다.
  var missing = [];
  if (!/property\s*=\s*["']og:title["']/i.test(out)) {
    missing.push('  <meta property="og:title" content="' + humorAttr(title || HUMOR_TITLE) + '" />');
  }
  if (!/name\s*=\s*["']twitter:title["']/i.test(out)) {
    missing.push('  <meta name="twitter:title" content="' + humorAttr(title || HUMOR_TITLE) + '" />');
  }
  if (missing.length) out = insertHumorHeadLines(out, missing);
  return refreshHumorShareMeta(out, ogUrl, title || HUMOR_TITLE);
}

// index.html / editions/<파일명>을 올릴 때 쓸, 머리말이 채워진 HTML 바이트.
// 이미 최신 블록이 있으면 원본 바이트를 그대로 돌려준다.
function buildHumorPage(html, path, nowMs) {
  var isIndex = path === 'index.html';
  var name = path.slice(path.lastIndexOf('/') + 1);
  var ogUrl = isIndex ? HUMOR_SITE_URL : HUMOR_SITE_URL + 'editions/' + name;
  var slot = isIndex ? humorIndexSlot(html, nowMs) : humorEditionSlot(name, html, nowMs);
  var title = humorShareTitle(slot);
  var description = isIndex ? HUMOR_DESCRIPTION : humorPageDescription(html, HUMOR_DESCRIPTION);
  return ensureHumorHeadMeta(html, true, ogUrl, title, description);
}

// ---- KST crawl dispatch (opt-in; publishing is still handled separately) ---
function humorCrawlWindow_(nowMs) {
  var kst = new Date(nowMs + 9 * 3600000);
  var minute = kst.getUTCHours() * 60 + kst.getUTCMinutes();
  // 07:15–07:35 / 12:15–12:35 / 17:15–17:35 KST.
  var windows = [[435, '08'], [735, '13'], [1035, '18']];
  for (var i = 0; i < windows.length; i++) {
    var start = windows[i][0];
    if (minute >= start && minute < start + 20) {
      return { hour: windows[i][1], key: humorKstParts(nowMs).date + '-' + windows[i][1] };
    }
  }
  return null;
}

function installHumorCrawlTrigger() {
  var handler = 'dispatchHumorCrawl';
  if (!ScriptApp.getProjectTriggers().some(function (t) {
    return t.getHandlerFunction() === handler;
  })) ScriptApp.newTrigger(handler).timeBased().everyMinutes(5).create();
}

function dispatchHumorCrawl() {
  var slot = humorCrawlWindow_(Date.now());
  if (!slot) return 'outside_window';
  var props = PropertiesService.getScriptProperties();
  var enabled = (props.getProperty('HUMOR_CRAWL_SLOTS') || '').split(',').map(function (s) { return s.trim(); });
  if (enabled.indexOf(slot.hour) < 0) return 'disabled';
  var token = props.getProperty('GITHUB_ACTIONS_TOKEN');
  var owner = props.getProperty('GITHUB_OWNER');
  var repo = props.getProperty('GITHUB_REPO');
  if (!token || !owner || !repo) return 'missing_configuration';

  // Do not contend with the publication and Drive pull handlers' script lock.
  // Install this trigger from one owner account. The shared slot state also
  // prevents a second dispatch after a response is lost.
  var lock = LockService.getUserLock();
  if (!lock.tryLock(0)) return 'busy';
  try {
    var current = humorCrawlWindow_(Date.now());
    if (!current || current.key !== slot.key) return 'outside_window';
    var key = 'HUMOR_CRAWL_LAST_' + slot.hour;
    if ((props.getProperty(key) || '').split(':')[0] === slot.key) return 'already_attempted';
    // Reserve before sending. A timeout can mean GitHub accepted the POST;
    // don't automatically send it again. Manual dispatch remains available.
    props.setProperty(key, slot.key + ':attempted');
    var url = 'https://api.github.com/repos/' + encodeURIComponent(owner) + '/' +
      encodeURIComponent(repo) + '/actions/workflows/crawl_humor.yml/dispatches';
    var code;
    try {
      code = UrlFetchApp.fetch(url, {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        followRedirects: false,
        headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28' },
        payload: JSON.stringify({ ref: 'main' })
      }).getResponseCode();
    } catch (_) {
      props.setProperty(key, slot.key + ':unknown');
      throw new Error('Humor crawl dispatch outcome unknown for ' + slot.key + '; check Actions before retrying.');
    }
    if (code !== 204 && code !== 200) {
      props.setProperty(key, slot.key + ':http_' + code);
      throw new Error('Humor crawl dispatch HTTP ' + code + ' for ' + slot.key);
    }
    props.setProperty(key, slot.key + ':accepted');
    return 'accepted';
  } finally {
    lock.releaseLock();
  }
}

// ---- Drive -> GitHub -------------------------------------------------------

function installHumorTrigger() {
  ScriptApp.getProjectTriggers().filter(function (t) {
    return ['syncHumorToGitHub', 'pullRawFeedFromGitHub'].indexOf(t.getHandlerFunction()) >= 0;
  }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger('syncHumorToGitHub').timeBased().everyMinutes(10).create();
  ScriptApp.newTrigger('pullRawFeedFromGitHub').timeBased().everyMinutes(10).create();
}

// ---- 수집 시작: GitHub 예약 대신 Apps Script 시계 트리거 ---------------------
// GitHub Actions의 schedule은 몇 시간씩 늦거나 빠질 수 있어서, 08/13/18시 호 직전에
// 2시간 안쪽의 피드가 없는 일이 잦았다. 그래서 07/12/17시 무렵(±15분)에 이 함수가
// 수집 워크플로를 workflow_dispatch로 직접 시작한다. GitHub schedule은 예비로 남긴다.
// GITHUB_TOKEN에 humor 저장소 Actions: Read and write 권한이 추가로 필요하다.
function triggerHumorCrawl() {
  var props = PropertiesService.getScriptProperties();
  var token = props.getProperty('GITHUB_TOKEN');
  var owner = props.getProperty('GITHUB_OWNER');
  var repo = props.getProperty('GITHUB_REPO');
  if (!token || !owner || !repo) throw new Error('Missing crawl dispatch properties');
  var url = 'https://api.github.com/repos/' + owner + '/' + repo +
    '/actions/workflows/crawl_humor.yml/dispatches';
  var params = { method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28' },
    payload: JSON.stringify({ ref: 'main' }) };
  var last = '';
  for (var attempt = 0; attempt < 3; attempt++) {
    if (attempt) Utilities.sleep(attempt * 5000);
    var code;
    try {
      code = UrlFetchApp.fetch(url, params).getResponseCode();
    } catch (e) {
      last = String(e);
      continue; // 일시적인 네트워크/서버 오류만 다시 시도
    }
    if (code === 204) return;
    last = 'Crawl dispatch HTTP ' + code;
    if (code < 500) break; // 401/403/404 등은 권한·설정 문제라 재시도해도 같다
  }
  throw new Error(last || 'Crawl dispatch failed');
}

// 한 번만 실행: triggerHumorCrawl 트리거만 지우고 07/12/17시(한국 시각) 무렵 매일 세 개를 다시 건다.
function installHumorCrawlTriggers() {
  ScriptApp.getProjectTriggers().filter(function (t) {
    return t.getHandlerFunction() === 'triggerHumorCrawl';
  }).forEach(function (t) { ScriptApp.deleteTrigger(t); });
  [7, 12, 17].forEach(function (hour) {
    ScriptApp.newTrigger('triggerHumorCrawl').timeBased().everyDays(1)
      .atHour(hour).nearMinute(0).inTimezone('Asia/Seoul').create();
  });
}

function humorPostIdentity_(value) {
  var url = String(value || '').trim().replace(/&(?:amp|#38|#x26);/gi, '&');
  var m = /^https?:\/\/([a-z0-9.-]+)(\/[^?#\s]*)?(?:\?([^#\s]*))?(?:#[^\s]*)?$/i.exec(url);
  if (!m) return null;
  var host = m[1].toLowerCase().replace(/\.$/, '');
  var path = (m[2] || '/').replace(/\/$/, '');
  var q = m[3] || '';
  var id, board;
  if (/^(?:gall|m)\.dcinside\.com$/.test(host)) {
    id = /(?:^|&)no=(\d+)(?:&|$)/.exec(q);
    board = /(?:^|&)id=([a-z0-9_-]+)(?:&|$)/i.exec(q);
    if (id && board && /(?:^|\/)view\/?$/.test(path)) return 'dcinside:' + board[1].toLowerCase() + ':' + id[1];
    m = /^\/board\/([a-z0-9_-]+)\/(\d+)$/i.exec(path);
    if (m) return 'dcinside:' + m[1].toLowerCase() + ':' + m[2];
  } else if (/^(?:www\.)?arca\.live$/.test(host)) {
    m = /^\/b\/([a-z0-9_-]+)\/(\d+)$/i.exec(path);
    if (m) return 'arcalive:' + m[1].toLowerCase() + ':' + m[2];
  } else if (/^(?:www\.|m\.)?dogdrip\.net$/.test(host)) {
    m = /^\/(?:[a-z0-9_-]+\/)?(\d+)$/i.exec(path);
    if (m) return 'dogdrip:' + m[1];
    m = /(?:^|&)document_srl=(\d+)(?:&|$)/.exec(q);
    if (m) return 'dogdrip:' + m[1];
  } else if (/^(?:www\.|m\.)?inven\.co\.kr$/.test(host)) {
    m = /^\/board\/(?:[a-z0-9_-]+\/)?(\d+)\/(\d+)$/i.exec(path);
    if (m) return 'inven:' + m[1] + ':' + m[2];
  } else if (/^(?:m\.)?cafe\.daum\.net$/.test(host)) {
    m = /^\/([a-z0-9_-]+)\/([a-z0-9_-]+)\/(\d+)(?:\/comments)?$/i.exec(path);
    if (m) return 'daum:' + m[1].toLowerCase() + ':' + m[2] + ':' + m[3];
  } else if (/^(?:www\.|m\.|bbs\.)?ruliweb\.com$/.test(host)) {
    m = /^\/(?:[a-z0-9_-]+\/)*board\/(\d+)\/read\/(\d+)$/i.exec(path);
    if (m) return 'ruliweb:' + m[1] + ':' + m[2];
  } else if (/^(?:www\.|m\.)?fmkorea\.com$/.test(host)) {
    m = /^\/(\d+)$/.exec(path) || /(?:^|&)document_srl=(\d+)(?:&|$)/.exec(q);
    if (m) return 'fmkorea:' + m[1];
  } else if (/^(?:www\.|m\.|web\.)?humoruniv\.com$/.test(host)) {
    m = /(?:^|&)number=(\d+)(?:&|$)/.exec(q);
    board = /(?:^|&)table=([a-z0-9_-]+)(?:&|$)/i.exec(q);
    if (m && /\/(?:read|read\.html)$/.test(path)) return 'humoruniv:' + (board ? board[1].toLowerCase() : 'pds') + ':' + m[1];
  }
  return null;
}

function humorEditionPosts_(html, strict) {
  var tags = String(html).replace(/<!--[\s\S]*?-->|<(script|style|template)\b[^>]*>[\s\S]*?<\/\1\s*>/gi, '')
    .match(/<a\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || [];
  var cards = [], all = [];
  tags.forEach(function (tag) {
    var hrefMatch = /\shref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    var href = hrefMatch && (hrefMatch[1] || hrefMatch[2]);
    if (!/^https?:\/\//i.test(href || '')) return;
    var id = humorPostIdentity_(href);
    var classMatch = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(tag);
    var classes = (classMatch ? classMatch[1] || classMatch[2] || '' : '').split(/\s+/);
    if (classes.indexOf('orig-link') !== -1) {
      if (strict && !id) throw new Error('Unsupported story source');
      if (id) cards.push(id);
    }
    if (id) all.push(id);
  });
  if (!strict) return Array.from(new Set(all));
  if (cards.length !== 11 || new Set(cards).size !== 11) throw new Error('Expected 11 distinct story links');
  var actual = new Set(cards);
  if (all.some(function (id) { return !actual.has(id); })) throw new Error('Source links differ between edition views');
  return cards;
}

function qualifyHumorEdition_(html, feedPosts, history) {
  var posts = humorEditionPosts_(html, true);
  var feedMatches = 0, counts = Object.create(null);
  posts.forEach(function (id) {
    if (history.has(id)) throw new Error('Story repeated from recent editions');
    if (feedPosts.has(id)) feedMatches++;
    var source = id.split(':')[0];
    counts[source] = (counts[source] || 0) + 1;
    if (counts[source] > (source === 'humoruniv' ? 2 : 4)) throw new Error('Edition source cap exceeded: ' + source);
  });
  if (feedMatches < 6 || feedMatches > 9) throw new Error('Expected 6–9 links from the current feed; got ' + feedMatches);
  return posts;
}

function humorGit_(base, token, path, method, payload, raw, allowMissing) {
  var params = { method: method, headers: {
    Authorization: 'Bearer ' + token,
    Accept: raw ? 'application/vnd.github.raw+json' : 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'Cache-Control': 'no-cache'
  }, muteHttpExceptions: true };
  if (payload != null) { params.contentType = 'application/json'; params.payload = JSON.stringify(payload); }
  var response = UrlFetchApp.fetch(base + path, params);
  var status = response.getResponseCode();
  if (allowMissing && status === 404) return null;
  if (status < 200 || status >= 300) throw new Error('GitHub ' + method.toUpperCase() + ' ' + path.split('?')[0] + ' HTTP ' + status);
  return raw ? response.getContentText('UTF-8') : JSON.parse(response.getContentText());
}

// The final non-forced ref update is the only step that changes public files.
function publishHumorBatch_(base, token, parent, baseTree, files, label) {
  var entries = Object.keys(files).map(function (path) {
    var blob = humorGit_(base, token, '/git/blobs', 'post', {
      content: Utilities.base64Encode(files[path]), encoding: 'base64'
    });
    return { path: path, mode: '100644', type: 'blob', sha: blob.sha };
  });
  var tree = humorGit_(base, token, '/git/trees', 'post', { base_tree: baseTree, tree: entries });
  var identity = { name: 'HD2', email: 'chunxiang2022@gmail.com' };
  var commit = humorGit_(base, token, '/git/commits', 'post', {
    message: 'Publish qualified Humor edition ' + label, tree: tree.sha, parents: [parent], author: identity, committer: identity
  });
  var updated = humorGit_(base, token, '/git/refs/heads/main', 'patch', { sha: commit.sha, force: false });
  if (!updated.object || updated.object.sha !== commit.sha) throw new Error('Publish ref update not confirmed');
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
    if (!token || !owner || !repo || !folderId) throw new Error('Missing publication properties');
    var folder = DriveApp.getFolderById(folderId);
    var files = folder.getFiles(), candidates = Object.create(null), assets = Object.create(null);
    while (files.hasNext()) {
      var file = files.next(), name = file.getName();
      if (/^\d{4}-\d{2}-\d{2}-(?:08|13|18)\.html$/.test(name)) {
        if (candidates[name]) throw new Error('Duplicate outbox edition name');
        candidates[name] = file;
      } else if (/^\d{4}-\d{2}-\d{2}-(?:08|13|18)[a-z0-9_.-]*\.(?:jpe?g|png)$/i.test(name)) {
        if (assets[name]) throw new Error('Duplicate outbox asset name');
        assets[name] = file;
      }
      // index.html, archive.json and raw_latest.json are never trusted outbox inputs.
    }
    var names = Object.keys(candidates).sort();
    if (!names.length) return;
    var now = Date.now();
    var locations = DriveApp.getFolderById(props.getProperty('RAW_FEED_FOLDER_ID') || folderId)
      .getFilesByName('raw_latest.json');
    if (!locations.hasNext()) throw new Error('Missing Drive raw feed');
    var raw = locations.next().getBlob().getDataAsString('UTF-8');
    if (locations.hasNext()) throw new Error('Duplicate Drive raw feed');
    var stamp = validateHumorFeed_(raw, now);
    if (stamp > now || now - stamp > 2 * 3600000) throw new Error('Stale or future Drive raw feed');

    var base = 'https://api.github.com/repos/' + owner + '/' + repo;
    var parent = humorGit_(base, token, '/git/ref/heads/main', 'get').object.sha;
    var pinned = '?ref=' + encodeURIComponent(parent);
    if (raw !== humorGit_(base, token, '/contents/raw/latest.json' + pinned, 'get', null, true))
      throw new Error('Drive feed differs from GitHub main');
    var listed = humorGit_(base, token, '/contents/editions' + pinned, 'get', null, false, true) || [];
    if (!Array.isArray(listed) || listed.length >= 1000) throw new Error('Incomplete edition history listing');
    var historyNames = listed.filter(function (f) { return f.type === 'file' && /^[a-zA-Z0-9_.-]+\.html$/.test(f.name); })
      .map(function (f) { return f.name; }).sort().reverse();
    var candidateName = names[names.length - 1];
    if (historyNames.indexOf(candidateName) !== -1) return; // immutable published edition; no overwrite
    var slot = Date.parse(candidateName.slice(0, 10) + 'T' + candidateName.slice(11, 13) + ':00:00+09:00');
    if (!isFinite(slot) || slot > now || now - slot > 2 * 3600000 || stamp < slot - 2 * 3600000 ||
        (historyNames.length && candidateName < historyNames[0])) throw new Error('Edition outside current slot');

    var html = candidates[candidateName].getBlob().getDataAsString('UTF-8');
    var declared = humorSlotFromText(humorTitleText(html));
    if (!declared || declared.date !== candidateName.slice(0, 10) || declared.hour !== Number(candidateName.slice(11, 13)))
      throw new Error('Edition title does not match filename slot');
    var feedPosts = new Set(JSON.parse(raw).posts.map(function (p) { return humorPostIdentity_(p.url); }).filter(Boolean));
    qualifyHumorEdition_(html, feedPosts, new Set());
    var history = new Set();
    historyNames.slice(0, 30).forEach(function (name) {
      var page = humorGit_(base, token, '/contents/editions/' + name + pinned, 'get', null, true);
      var ids = humorEditionPosts_(page, false);
      if (!ids.length) throw new Error('Unreadable story history: ' + name);
      ids.forEach(function (id) { history.add(id); });
    });
    qualifyHumorEdition_(html, feedPosts, history);

    var target = 'editions/' + candidateName;
    var tree = humorGit_(base, token, '/git/commits/' + parent, 'get').tree.sha;
    var archive = [{ path: 'index.html', label: '최신호 바로가기 (LIVE)' }];
    historyNames.concat(candidateName).sort().reverse().forEach(function (name) {
      var m = /^(\d{4}-\d{2}-\d{2})-(\d{2})\.html$/.exec(name);
      var slotLabel = m && (m[2] === '08' ? '08:00 조간' : m[2] === '13' ? '13:00 점심호' : m[2] + ':00 석간');
      archive.push({ path: 'editions/' + name, label: m ? m[1] + ' · ' + slotLabel : name });
    });
    var batch = {};
    batch[target] = Utilities.newBlob(buildHumorPage(html, target, slot)).getBytes();
    batch['index.html'] = Utilities.newBlob(buildHumorPage(html, 'index.html', slot)).getBytes();
    batch['archive.json'] = Utilities.newBlob(JSON.stringify(archive, null, 2)).getBytes();
    var chosenAssets = Object.keys(assets).filter(function (name) {
      return name.indexOf(candidateName.slice(0, -5)) === 0 && html.indexOf('assets/' + name) !== -1;
    });
    chosenAssets.forEach(function (name) { batch['assets/' + name] = assets[name].getBlob().getBytes(); });
    publishHumorBatch_(base, token, parent, tree, batch, candidateName);
    // A confirmed commit is required even to clean up the selected outbox files.
    candidates[candidateName].setTrashed(true);
    chosenAssets.forEach(function (name) { assets[name].setTrashed(true); });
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

// ---- GitHub -> Drive: persistent, validated input --------------------------
function humorFeedTimestamp_(value) {
  var m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) KST$/.exec(String(value || ''));
  return m ? Date.parse(m[1] + 'T' + m[2] + '+09:00') : NaN;
}

function validateHumorFeed_(raw, nowMs) {
  var feed = JSON.parse(raw);
  var stamp = humorFeedTimestamp_(feed.updated_kst);
  if (!isFinite(stamp) || stamp > nowMs + 60000) throw new Error('Invalid feed timestamp');
  if (feed.schema_version !== 2 || !feed.quality || feed.quality.status !== 'PASS' ||
      !Array.isArray(feed.posts) || feed.posts.length !== feed.total_count ||
      feed.posts.length < 11) throw new Error('Unqualified raw feed');
  var counts = { dcbest: 0, arcalive: 0, dogdrip: 0, ruliweb: 0 };
  var mapping = { '디시인사이드 실베': 'dcbest', '아카라이브 베스트': 'arcalive', '개드립 인기글': 'dogdrip', '루리웹 유머 게시판': 'ruliweb' };
  var seen = {};
  feed.posts.forEach(function (p) {
    var source = mapping[p.source];
    if (!source || typeof p.title !== 'string' || !p.title.trim() ||
        typeof p.body !== 'string' || p.body.trim().length < 20 ||
        typeof p.url !== 'string' || !/^https?:\/\//.test(p.url) ||
        seen[p.url]) throw new Error('Invalid or duplicate candidate');
    seen[p.url] = true;
    counts[source]++;
  });
  if (Object.keys(counts).filter(function (k) { return counts[k] > 0; }).length < 2 ||
      Object.keys(counts).some(function (k) { if (!feed.counts) return true;
      if (k === 'ruliweb' && counts[k] === 0 && !Object.prototype.hasOwnProperty.call(feed.counts, k)) return false;
      return counts[k] !== feed.counts[k]; }))
    throw new Error('Invalid source distribution');
  return stamp;
}

function pullRawFeedFromGitHub() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    var props = PropertiesService.getScriptProperties();
    var token = props.getProperty('GITHUB_TOKEN');
    var owner = props.getProperty('GITHUB_OWNER');
    var repo = props.getProperty('GITHUB_REPO');
    var folderId = props.getProperty('RAW_FEED_FOLDER_ID') || props.getProperty('DRIVE_FOLDER_ID');
    if (!token || !owner || !repo || !folderId) throw new Error('Missing feed sync properties');
    var res = UrlFetchApp.fetch('https://api.github.com/repos/' + owner + '/' + repo +
      '/contents/raw/latest.json?ref=main', {
        method: 'get', headers: { Authorization: 'Bearer ' + token,
          Accept: 'application/vnd.github.raw+json', 'Cache-Control': 'no-cache' },
        muteHttpExceptions: true
      });
    if (res.getResponseCode() !== 200) throw new Error('Raw feed GET HTTP ' + res.getResponseCode());
    var raw = res.getContentText('UTF-8');
    var now = Date.now();
    var stamp = validateHumorFeed_(raw, now);
    // A late/manual run must not downgrade an existing newer Drive copy.
    var folder = DriveApp.getFolderById(folderId);
    var files = folder.getFilesByName('raw_latest.json');
    if (files.hasNext()) {
      var file = files.next();
      if (files.hasNext()) throw new Error('Duplicate raw_latest.json files; resolve manually');
      var prior = file.getBlob().getDataAsString('UTF-8');
      if (prior === raw) return;
      var previousStamp = NaN;
      try { previousStamp = validateHumorFeed_(prior, now); } catch (e) { /* replace legacy or invalid data */ }
      if (isFinite(previousStamp) && previousStamp > stamp) throw new Error('Refusing older raw feed');
      file.setContent(raw);
    } else {
      folder.createFile('raw_latest.json', raw, 'application/json');
    }
    console.log('Synced raw_latest.json: ' + new Date(stamp).toISOString());
  } finally {
    lock.releaseLock();
  }
}
