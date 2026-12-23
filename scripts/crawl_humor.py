import argparse
import json, os, re, time
from html import escape
from pathlib import Path
from urllib.parse import urljoin, urlsplit, parse_qsl
from urllib.robotparser import RobotFileParser
from datetime import datetime, timezone, timedelta
import requests
from bs4 import BeautifulSoup

KST = timezone(timedelta(hours=9))
HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept-Language": "ko-KR,ko;q=0.9,en-US;q=0.8",
}

EXCLUDE_KW = ["대통령", "민주당", "국힘", "국민의힘", "이재명", "윤석열", "탄핵", "계엄", "살인", "칼부림", "성폭행", "별세", "사망", "속보", "단독"]

def is_clean(title: str) -> bool:
    return not any(k in title for k in EXCLUDE_KW)

def get_response(url, retries=2, backoff=2.0, **kwargs):
    last_exc = None
    for attempt in range(retries + 1):
        try:
            response = requests.get(url, **kwargs)
            if 500 <= response.status_code < 600 and attempt < retries:
                time.sleep(backoff * (2 ** attempt))
                continue
            response.raise_for_status()
            return response
        except (requests.exceptions.Timeout, requests.exceptions.ConnectionError) as exc:
            last_exc = exc
            if attempt < retries:
                time.sleep(backoff * (2 ** attempt))
                continue
            raise
    if last_exc:
        raise last_exc
    raise RuntimeError(f"Unexpected fetch failure: {url}")


def post_key(url):
    """Stable source identity, ignoring tracking/query parameters."""
    try:
        p = urlsplit(url)
        host = (p.hostname or "").lower()
        q = dict(parse_qsl(p.query))
        if p.scheme not in ("http", "https"):
            return ""
        if host in ("gall.dcinside.com", "m.dcinside.com"):
            if q.get("id") and q.get("no", "").isdigit():
                return "dc:" + q["id"] + ":" + q["no"]
            m = re.fullmatch(r"/board/([^/]+)/(\d+)/?", p.path)
            return "dc:" + m[1] + ":" + m[2] if m else ""
        if host == "arca.live":
            m = re.fullmatch(r"/b/[^/]+/(\d+)/?", p.path)
            return "arca:" + m[1] if m else ""
        if host in ("ruliweb.com", "bbs.ruliweb.com", "m.ruliweb.com", "www.ruliweb.com"):
            m = re.fullmatch(r"/(?:[a-zA-Z0-9_-]+/)*board/(\d+)/read/(\d+)/?", p.path)
            return "ruliweb:" + m[1] + ":" + m[2] if m else ""
        if host in ("www.dogdrip.net", "dogdrip.net"):
            m = re.search(r"/(\d+)/?$", p.path)
            number = q.get("document_srl", "") or (m[1] if m else "")
            return "dog:" + number if number.isdigit() else ""
    except ValueError:
        return ""
    return ""


def crawl_dcbest(pages=3, limit=35):
    posts = []
    seen = set()
    for page in range(1, pages + 1):
        url = f"https://gall.dcinside.com/board/lists/?id=dcbest&page={page}&_dcbest=1"
        try:
            r = get_response(url, headers=HEADERS, timeout=12)
            soup = BeautifulSoup(r.text, "html.parser")
            for tr in soup.select("tr.ub-content.us-post"):
                a = tr.select_one("td.gall_tit a")
                if not a:
                    continue
                title = a.get_text(strip=True)
                if not title or not is_clean(title):
                    continue
                href = urljoin(url, a.get("href", ""))
                if not post_key(href):
                    continue
                if post_key(href) in seen:
                    continue
                seen.add(post_key(href))
                # 본문 + 댓글 일부 수집
                body, comments = "", []
                try:
                    pr = get_response(href, headers=HEADERS, timeout=10)
                    ps = BeautifulSoup(pr.text, "html.parser")
                    b_el = ps.select_one("div.write_div")
                    if b_el:
                        body = re.sub(r"\s+", " ", b_el.get_text(" ", strip=True))[:900]
                    for c in ps.select("p.usertxt.ub-word")[:8]:
                        ct = c.get_text(" ", strip=True)
                        if ct and len(ct) > 2:
                            comments.append(ct[:180])
                except requests.RequestException as e:
                    print("detail error:", href, e)
                posts.append({
                    "source": "디시인사이드 실베",
                    "title": title,
                    "url": href,
                    "body": body,
                    "top_comments": comments,
                })
                if sum(1 for p in posts if len(p["body"]) >= 20) >= limit:
                    return posts
                time.sleep(0.25)
        except requests.RequestException as e:
            print("dcbest err:", e)
    return posts

def crawl_arcalive(limit=15):
    posts = []
    seen = set()
    try:
        r = get_response("https://arca.live/b/live", headers=HEADERS, timeout=12)
        soup = BeautifulSoup(r.text, "html.parser")
        for a in soup.select("a.vrow.column, a.vrow"):
            if "notice" in a.get("class", []):
                continue
            t_el = a.select_one("span.title")
            if not t_el:
                continue
            title = t_el.get_text(strip=True)
            if not title or not is_clean(title):
                continue
            href = urljoin("https://arca.live/b/live", a.get("href", ""))
            key = post_key(href)
            if not key or key in seen:
                continue
            seen.add(key)
            body, comments = "", []
            try:
                pr = get_response(href, headers=HEADERS, timeout=10)
                ps = BeautifulSoup(pr.text, "html.parser")
                b_el = ps.select_one("div.fr-view.article-content")
                if b_el:
                    body = re.sub(r"\s+", " ", b_el.get_text(" ", strip=True))[:900]
                for c in ps.select("div.comment-item div.message")[:8]:
                    ct = c.get_text(" ", strip=True)
                    if ct and len(ct) > 2:
                        comments.append(ct[:180])
            except requests.RequestException as e:
                print("detail error:", href, e)
            posts.append({
                "source": "아카라이브 베스트",
                "title": title,
                "url": href,
                "body": body,
                "top_comments": comments,
            })
            if len(posts) >= limit:
                break
            time.sleep(0.25)
    except requests.RequestException as e:
        print("arcalive err:", e)
    return posts

def crawl_dogdrip(limit=15):
    posts = []
    seen = set()
    try:
        r = get_response("https://www.dogdrip.net/dogdrip", headers=HEADERS, timeout=12)
        soup = BeautifulSoup(r.text, "html.parser")
        for a in soup.select("td.title a.ed.link-reset, td.title a.title, a.ed.link-reset"):
            title = a.get_text(strip=True)
            if not title or not is_clean(title):
                continue
            href = urljoin("https://www.dogdrip.net/dogdrip", a.get("href", ""))
            key = post_key(href)
            if not key or key in seen:
                continue
            seen.add(key)
            body, comments = "", []
            try:
                pr = get_response(href, headers=HEADERS, timeout=10)
                ps = BeautifulSoup(pr.text, "html.parser")
                b_el = ps.select_one("div.document_content, div.rhymix_content")
                if b_el:
                    body = re.sub(r"\s+", " ", b_el.get_text(" ", strip=True))[:900]
                for c in ps.select("div.comment-content")[:8]:
                    ct = c.get_text(" ", strip=True)
                    if ct and len(ct) > 2:
                        comments.append(ct[:180])
            except requests.RequestException as e:
                print("detail error:", href, e)
            posts.append({
                "source": "개드립 인기글",
                "title": title,
                "url": href,
                "body": body,
                "top_comments": comments,
            })
            if len(posts) >= limit:
                break
            time.sleep(0.25)
    except requests.RequestException as e:
        print("dogdrip err:", e)
    return posts

RULIWEB_HOME = "https://bbs.ruliweb.com"
RULIWEB_LIST = RULIWEB_HOME + "/community/board/300143"
RULIWEB_LABEL = "루리웹 유머 게시판"
RULIWEB_BOT = "HD2Lab-Humor"
RULIWEB_HEADERS = {"User-Agent": RULIWEB_BOT + "/1.0 (+https://github.com/HyangDan2/humor)",
                   "Accept-Language": "ko-KR,ko;q=0.9"}


def ruliweb_candidates(html):
    soup = BeautifulSoup(html, "html.parser")
    seen = set()
    selector = "table.board_list_table tr.table_body:not(.notice):not(.other) a.subject_link[href]"
    for link in soup.select(selector):
        parsed = urlsplit(urljoin(RULIWEB_LIST, link["href"]))
        if parsed.hostname != "bbs.ruliweb.com" or not re.fullmatch(r"/community/board/300143/read/\d+/?", parsed.path):
            continue
        title = link.get_text(" ", strip=True)
        if not title or not is_clean(title):
            continue
        url = RULIWEB_HOME + parsed.path.rstrip("/")
        key = post_key(url)
        if key not in seen:
            seen.add(key)
            yield title[:200], url


def ruliweb_preview(html):
    """Use only the site's link-preview text, not article body, comments, or images."""
    soup = BeautifulSoup(html, "html.parser")
    meta = soup.select_one('meta[property="og:description"][content], meta[name="description"][content]')
    if not meta:
        return ""
    return re.sub(r"\s+", " ", meta["content"]).strip()[:100]


def crawl_ruliweb(limit=12, max_details=24, published=frozenset()):
    posts = []
    opts = {"headers": RULIWEB_HEADERS, "timeout": 20, "allow_redirects": False}
    try:
        robots = RobotFileParser()
        rp = get_response(RULIWEB_HOME + "/robots.txt", **opts)
        if rp.status_code != 200 or not re.search(r"^User-Agent\s*:", rp.text, re.I | re.M):
            return []
        robots.parse(rp.text.splitlines())
        if not robots.can_fetch(RULIWEB_BOT, RULIWEB_LIST):
            print("ruliweb: board not permitted by robots.txt")
            return []
        listing = get_response(RULIWEB_LIST, **opts)
        if listing.status_code != 200:
            return []
        attempted = 0
        for title, url in ruliweb_candidates(listing.text):
            if post_key(url) in published or not robots.can_fetch(RULIWEB_BOT, url):
                continue
            if attempted == max_details:
                break
            attempted += 1
            time.sleep(max(0.65, robots.crawl_delay(RULIWEB_BOT) or 0))
            try:
                detail = get_response(url, retries=1, **opts)
                if detail.status_code != 200:
                    continue
            except requests.HTTPError as exc:
                if exc.response is not None and exc.response.status_code in (401, 403, 429):
                    print("ruliweb: stopping on HTTP", exc.response.status_code)
                    break
                continue
            except requests.RequestException:
                continue
            preview = ruliweb_preview(detail.text)
            if len(preview) < 20 or preview == title or not is_clean(preview):
                continue
            posts.append({"source": RULIWEB_LABEL, "title": title, "url": url,
                          "body": preview, "top_comments": []})
            if len(posts) == limit:
                break
    except requests.RequestException as exc:
        print("ruliweb:", exc)
    return posts


SOURCE_NAMES = {
    "디시인사이드 실베": "dcbest",
    "아카라이브 베스트": "arcalive",
    "개드립 인기글": "dogdrip",
    RULIWEB_LABEL: "ruliweb",
}
MIN_USABLE = 11
RETRY_SOURCES = ("dcbest", "ruliweb")
RETRY_DELAY_SECONDS = 30
MIN_SOURCES = 2


def published_keys(editions_dir=Path("editions")):
    keys = set()
    for path in sorted(editions_dir.glob("*.html"))[-30:]:
        soup = BeautifulSoup(path.read_text(encoding="utf-8"), "html.parser")
        keys.update(k for a in soup.select("a[href]") if (k := post_key(a["href"])))
    return keys


def build_feed(groups, published, now=None):
    seen_urls, seen_titles = set(published), set()
    posts = []
    counts = {source: 0 for source in SOURCE_NAMES.values()}
    collected = {source: len(items) for source, items in groups.items()}
    for source, items in groups.items():
        for p in items:
            key = post_key(p.get("url", ""))
            title = re.sub(r"[^\w]", "", p.get("title", "").casefold())
            if (not key or not title or key in seen_urls or title in seen_titles
                    or len(p.get("body", "").strip()) < 20
                    or SOURCE_NAMES.get(p.get("source")) != source):
                continue
            seen_urls.add(key)
            seen_titles.add(title)
            posts.append(p)
            counts[source] += 1
    if len(posts) < MIN_USABLE or sum(n > 0 for n in counts.values()) < MIN_SOURCES:
        raise ValueError(f"Feed quality gate failed: collected={collected}, usable={counts}")
    return {
        "schema_version": 2,
        "updated_kst": (now or datetime.now(KST)).strftime("%Y-%m-%d %H:%M:%S KST"),
        "total_count": len(posts),
        "counts": counts,
        "collected_counts": collected,
        "quality": {"status": "PASS", "min_usable": MIN_USABLE, "min_sources": MIN_SOURCES,
                    "published_exclusion_count": len(published)},
        "posts": posts,
    }


def render_html(feed):
    sections = []
    for p in feed["posts"]:
        comments = "".join("<li>" + escape(c) + "</li>" for c in p["top_comments"])
        sections.append(
            '<article><h2><a href="' + escape(p["url"], quote=True) + '">' +
            escape(p["title"]) + "</a></h2><small>" + escape(p["source"]) +
            "</small><p>" + escape(p["body"]) + "</p><ul>" + comments + "</ul></article>"
        )
    return ('<!doctype html><html lang="ko"><meta charset="utf-8"><title>Humor Raw Feed</title>'
            '<style>body{font-family:sans-serif;max-width:960px;margin:24px auto;padding:16px}'
            'article{border-bottom:1px solid #ddd;padding:16px 0}</style>'
            "<h1>THE HUMOR BRIEF — RAW FEED (" + str(feed["total_count"]) + "건)</h1><p>" +
            escape(feed["updated_kst"]) + "</p>" + "".join(sections) + "</html>")


def write_feed(feed, directory=Path("raw")):
    # No output is touched until qualification and both serializations succeed.
    json_text = json.dumps(feed, ensure_ascii=False, indent=2) + "\n"
    html_text = render_html(feed)
    directory.mkdir(parents=True, exist_ok=True)
    for filename, content in (("latest.json", json_text), ("latest.html", html_text)):
        tmp = directory / (filename + ".tmp")
        tmp.write_text(content, encoding="utf-8")
        os.replace(tmp, directory / filename)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dry-run", action="store_true", help="Qualify and print counts without writing any feed")
    parser.add_argument("--sources", nargs="+", choices=list(SOURCE_NAMES.values()),
                        help="Run selected sources only; requires --dry-run")
    args = parser.parse_args()
    if args.sources and not args.dry_run:
        parser.error("--sources is only available with --dry-run")
    published = published_keys()
    collectors = {"dcbest": crawl_dcbest, "arcalive": crawl_arcalive, "dogdrip": crawl_dogdrip,
                  "ruliweb": lambda: crawl_ruliweb(published=published)}
    groups = {}
    for source in dict.fromkeys(args.sources or collectors):
        groups[source] = collectors[source]()
        # Only DCBest and Ruliweb have yielded usable posts since 2026-12-06, so the
        # two-source gate fails whenever either one has a passing hiccup. Retry those once.
        if source in RETRY_SOURCES and not any(len(p.get("body", "").strip()) >= 20 for p in groups[source]):
            print("Retrying", source, "after an empty result", flush=True)
            time.sleep(RETRY_DELAY_SECONDS)
            groups[source] = collectors[source]()
        print("Collected", source, len(groups[source]), flush=True)
    feed = build_feed(groups, published)
    if not args.dry_run:
        write_feed(feed)
    print(("DRY RUN PASS" if args.dry_run else "DONE") + ":", feed["updated_kst"], feed["counts"],
          "total:", feed["total_count"], "excluded history identities:", len(published))


if __name__ == "__main__":
    main()
