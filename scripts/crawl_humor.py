import datetime
import html
import json
import os
import re
import time
from urllib.parse import urljoin

from bs4 import BeautifulSoup
from playwright.sync_api import sync_playwright

KST = datetime.timezone(datetime.timedelta(hours=9))
NOW_KST = datetime.datetime.now(KST)

OUT_DIR = "raw"
os.makedirs(OUT_DIR, exist_ok=True)

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)

# 정치·속보·사건사고 필터 (썰툰 부적합 주제 제외)
EXCLUDE_KEYWORDS = [
    "대통령", "국회", "민주당", "국민의힘", "탄핵", "총선", "대선",
    "이재명", "윤석열", "한동훈", "유시민", "조국", "이낙연", "검찰",
    "살인", "칼부림", "성폭행", "심정지", "사망", "[속보]", "[단독]",
    "공지", "운영자", "이벤트 안내", "설문조사",
]


def is_excluded(title: str) -> bool:
    t = title.strip()
    if len(t) < 4:
        return True
    return any(kw in t for kw in EXCLUDE_KEYWORDS)


def clean_text(text: str, limit: int = 1200) -> str:
    text = re.sub(r"\s+", " ", text or "").strip()
    return text[:limit]


def parse_int(text: str) -> int:
    nums = re.findall(r"\d+", (text or "").replace(",", ""))
    return int(nums[0]) if nums else 0


def crawl_dcbest(context, target_count: int = 12):
    """디시인사이드 실시간 베스트 갤러리(dcbest) 수집"""
    posts = []
    page = context.new_page()
    try:
        print("[DCBest] Loading list...")
        page.goto("https://gall.dcinside.com/board/lists/?id=dcbest", wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(2000)
        soup = BeautifulSoup(page.content(), "lxml")

        candidates = []
        for tr in soup.select("tr.ub-content.us-post"):
            num_el = tr.select_one("td.gall_num")
            if not num_el or not num_el.get_text(strip=True).isdigit():
                continue
            a = tr.select_one("td.gall_tit a:not(.reply_numbox)")
            if not a or not a.get("href"):
                continue
            title = a.get_text(" ", strip=True)
            if is_excluded(title):
                continue
            href = urljoin("https://gall.dcinside.com", a["href"])
            reply_el = tr.select_one("span.reply_num")
            views_el = tr.select_one("td.gall_count")
            rec_el = tr.select_one("td.gall_recommend")
            date_el = tr.select_one("td.gall_date")
            candidates.append({
                "title": title,
                "url": href,
                "comments_cnt": parse_int(reply_el.get_text(strip=True) if reply_el else "0"),
                "views": parse_int(views_el.get_text(strip=True) if views_el else "0"),
                "recommends": parse_int(rec_el.get_text(strip=True) if rec_el else "0"),
                "date": date_el.get_text(strip=True) if date_el else "",
            })

        # 댓글 + 추천 기반 상위 후보 우선 추출
        candidates.sort(key=lambda x: (x["recommends"] * 2 + x["comments_cnt"]), reverse=True)
        print(f"[DCBest] Found {len(candidates)} candidates.")

        for c in candidates[: target_count + 5]:
            if len(posts) >= target_count:
                break
            try:
                page.goto(c["url"], wait_until="domcontentloaded", timeout=25000)
                page.wait_for_timeout(1800)
                psoup = BeautifulSoup(page.content(), "lxml")
                body_el = psoup.select_one("div.write_div")
                body = clean_text(body_el.get_text(" ", strip=True) if body_el else "", 1200)

                comments = []
                for cm in psoup.select("li.ub-content p.usertxt"):
                    txt = clean_text(cm.get_text(" ", strip=True), 220)
                    if txt and txt not in comments:
                        comments.append(txt)
                    if len(comments) >= 8:
                        break

                if not body and len(comments) < 2:
                    continue

                posts.append({
                    "source": "디시인사이드 실베",
                    "title": c["title"],
                    "url": c["url"],
                    "date": c["date"],
                    "views": c["views"],
                    "recommends": c["recommends"],
                    "comment_count": c["comments_cnt"],
                    "body": body,
                    "top_comments": comments,
                })
                time.sleep(0.8)
            except Exception as e:
                print(f"[DCBest] Skip post error: {e}")
    except Exception as e:
        print(f"[DCBest] List error: {e}")
    finally:
        page.close()
    print(f"[DCBest] Collected {len(posts)} posts.")
    return posts


def crawl_fmkorea(context, target_count: int = 12):
    """에펨코리아 포텐 터짐(best) 수집"""
    posts = []
    page = context.new_page()
    try:
        print("[FMKorea] Loading best list...")
        page.goto("https://www.fmkorea.com/best", wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(2500)
        soup = BeautifulSoup(page.content(), "lxml")

        candidates = []
        for li in soup.select("div.fm_best_widget li, li.li_best2_pop0, li.li_best2_hotdeal0"):
            a = li.select_one("h3.title a, a.hotdeal_var8")
            if not a or not a.get("href"):
                continue
            title = clean_text(a.get_text(" ", strip=True), 160)
            # 말미 댓글수 [123] 제거
            title_clean = re.sub(r"\s*\[\d+\]\s*$", "", title)
            if is_excluded(title_clean):
                continue
            href = urljoin("https://www.fmkorea.com", a["href"])
            cnt_el = li.select_one("span.comment_count")
            rec_el = li.select_one("span.count")
            cat_el = li.select_one("span.category")
            candidates.append({
                "title": title_clean,
                "url": href,
                "category": cat_el.get_text(strip=True) if cat_el else "",
                "comments_cnt": parse_int(cnt_el.get_text(strip=True) if cnt_el else "0"),
                "recommends": parse_int(rec_el.get_text(strip=True) if rec_el else "0"),
            })

        # 중복 URL 제거
        seen = set()
        uniq = []
        for c in candidates:
            if c["url"] not in seen:
                seen.add(c["url"])
                uniq.append(c)

        uniq.sort(key=lambda x: (x["recommends"] + x["comments_cnt"]), reverse=True)
        print(f"[FMKorea] Found {len(uniq)} candidates.")

        for c in uniq[: target_count + 5]:
            if len(posts) >= target_count:
                break
            try:
                page.goto(c["url"], wait_until="domcontentloaded", timeout=25000)
                page.wait_for_timeout(1800)
                psoup = BeautifulSoup(page.content(), "lxml")
                body_el = psoup.select_one("article div.xe_content, div.rd_body article")
                body = clean_text(body_el.get_text(" ", strip=True) if body_el else "", 1200)

                comments = []
                # 베스트 댓글 우선
                for cm in psoup.select("div.fdb_lst_ul li.fdb_itm div.xe_content, ul.fdb_lst_ul li div.xe_content"):
                    txt = clean_text(cm.get_text(" ", strip=True), 220)
                    if txt and txt not in comments:
                        comments.append(txt)
                    if len(comments) >= 8:
                        break

                if not body and len(comments) < 2:
                    continue

                posts.append({
                    "source": f"에펨코리아 포텐{(' · ' + c['category']) if c['category'] else ''}",
                    "title": c["title"],
                    "url": c["url"],
                    "date": NOW_KST.strftime("%Y-%m-%d"),
                    "views": 0,
                    "recommends": c["recommends"],
                    "comment_count": c["comments_cnt"],
                    "body": body,
                    "top_comments": comments,
                })
                time.sleep(1.0)
            except Exception as e:
                print(f"[FMKorea] Skip post error: {e}")
    except Exception as e:
        print(f"[FMKorea] List error: {e}")
    finally:
        page.close()
    print(f"[FMKorea] Collected {len(posts)} posts.")
    return posts


def crawl_humoruniv_fallback(context, target_count: int = 8):
    """디시/펨코 일시 차단 시 웃긴대학 웃긴자료 자동 보충"""
    posts = []
    page = context.new_page()
    try:
        print("[HumorUniv Fallback] Loading list...")
        page.goto("https://m.humoruniv.com/board/list.html?table=pds", wait_until="domcontentloaded", timeout=30000)
        page.wait_for_timeout(1500)
        soup = BeautifulSoup(page.content(), "lxml")
        links = []
        for a in soup.select("a[href*='read.html?table=pds']"):
            title = clean_text(a.get_text(" ", strip=True), 140)
            if not title or is_excluded(title):
                continue
            href = urljoin("https://m.humoruniv.com/board/", a["href"])
            if href not in [x[1] for x in links]:
                links.append((title, href))
        for title, href in links[:target_count]:
            try:
                page.goto(href, wait_until="domcontentloaded", timeout=20000)
                page.wait_for_timeout(1000)
                psoup = BeautifulSoup(page.content(), "lxml")
                body_el = psoup.select_one("#wrap_body, .body_editor, #cnts")
                body = clean_text(body_el.get_text(" ", strip=True) if body_el else "", 1000)
                comments = [
                    clean_text(el.get_text(" ", strip=True), 200)
                    for el in psoup.select(".comment_txt, .cmt_txt")[:6]
                    if el.get_text(strip=True)
                ]
                posts.append({
                    "source": "웃긴대학 웃긴자료",
                    "title": title,
                    "url": href,
                    "date": NOW_KST.strftime("%Y-%m-%d"),
                    "views": 0,
                    "recommends": 0,
                    "comment_count": len(comments),
                    "body": body,
                    "top_comments": comments,
                })
                time.sleep(0.5)
            except Exception as e:
                print(f"[HumorUniv] Skip error: {e}")
    except Exception as e:
        print(f"[HumorUniv] List error: {e}")
    finally:
        page.close()
    print(f"[HumorUniv Fallback] Collected {len(posts)} posts.")
    return posts


def render_html(payload: dict) -> str:
    items_html = []
    for idx, p in enumerate(payload["posts"], start=1):
        cm_lis = "".join(f"<li>{html.escape(c)}</li>" for c in p.get("top_comments", []))
        items_html.append(f"""
        <article class="post" id="post-{idx}">
          <h2>#{idx:02d} [{html.escape(p['source'])}] {html.escape(p['title'])}</h2>
          <p class="meta">
            URL: <a href="{html.escape(p['url'])}">{html.escape(p['url'])}</a> |
            추천: {p.get('recommends', 0)} | 댓글: {p.get('comment_count', 0)} | 조회: {p.get('views', 0)} | 작성: {html.escape(p.get('date', ''))}
          </p>
          <div class="body"><strong>본문:</strong> {html.escape(p.get('body') or '(이미지/짤 중심 게시글)')}</div>
          <div class="comments"><strong>주요 댓글:</strong><ul>{cm_lis or '<li>(댓글 없음)</li>'}</ul></div>
        </article>""")

    return f"""<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="UTF-8" />
  <title>THE HUMOR BRIEF RAW FEED — {html.escape(payload['updated_kst'])}</title>
  <style>
    body {{ font-family: sans-serif; max-width: 960px; margin: 24px auto; padding: 0 16px; line-height: 1.6; }}
    .post {{ border-bottom: 1px solid #ddd; padding: 16px 0; }}
    h2 {{ margin: 0 0 6px; font-size: 1.1rem; }}
    .meta {{ font-size: 0.85rem; color: #555; margin: 0 0 8px; }}
    .body {{ margin-bottom: 8px; }}
  </style>
</head>
<body>
  <h1>THE HUMOR BRIEF — RAW FEED ({payload['total_count']}건)</h1>
  <p>Updated: {html.escape(payload['updated_kst'])} | Sources: DCBest ({payload['counts']['dcbest']}), FMKorea ({payload['counts']['fmkorea']}), Fallback ({payload['counts']['fallback']})</p>
  {"".join(items_html)}
</body>
</html>
"""


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=["--disable-blink-features=AutomationControlled", "--no-sandbox"],
        )
        context = browser.new_context(
            user_agent=USER_AGENT,
            locale="ko-KR",
            timezone_id="Asia/Seoul",
            viewport={"width": 1366, "height": 900},
        )
        context.add_init_script("Object.defineProperty(navigator, 'webdriver', {get: () => undefined})")

        dc_posts = crawl_dcbest(context, target_count=12)
        fm_posts = crawl_fmkorea(context, target_count=12)
        fb_posts = []
        if len(dc_posts) + len(fm_posts) < 14:
            fb_posts = crawl_humoruniv_fallback(context, target_count=10)

        browser.close()

    all_posts = dc_posts + fm_posts + fb_posts
    payload = {
        "updated_kst": NOW_KST.strftime("%Y-%m-%d %H:%M:%S KST"),
        "total_count": len(all_posts),
        "counts": {
            "dcbest": len(dc_posts),
            "fmkorea": len(fm_posts),
            "fallback": len(fb_posts),
        },
        "posts": all_posts,
    }

    with open(os.path.join(OUT_DIR, "latest.json"), "w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    with open(os.path.join(OUT_DIR, "latest.html"), "w", encoding="utf-8") as f:
        f.write(render_html(payload))

    print(f"Saved raw/latest.json & raw/latest.html ({len(all_posts)} posts).")


if __name__ == "__main__":
    main()
