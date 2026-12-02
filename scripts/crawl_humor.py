import json, os, re, time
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

def crawl_dcbest(pages=3, limit=35):
    posts = []
    seen = set()
    for page in range(1, pages + 1):
        url = f"https://gall.dcinside.com/board/lists/?id=dcbest&page={page}&_dcbest=1"
        try:
            r = requests.get(url, headers=HEADERS, timeout=12)
            soup = BeautifulSoup(r.text, "html.parser")
            for tr in soup.select("tr.ub-content.us-post"):
                a = tr.select_one("td.gall_tit a")
                if not a:
                    continue
                title = a.get_text(strip=True)
                if not title or not is_clean(title):
                    continue
                href = a.get("href", "")
                if not href.startswith("http"):
                    href = "https://gall.dcinside.com" + href
                if href in seen:
                    continue
                seen.add(href)
                # 본문 + 댓글 일부 수집
                body, comments = "", []
                try:
                    pr = requests.get(href, headers=HEADERS, timeout=10)
                    ps = BeautifulSoup(pr.text, "html.parser")
                    b_el = ps.select_one("div.write_div")
                    if b_el:
                        body = re.sub(r"\s+", " ", b_el.get_text(" ", strip=True))[:900]
                    for c in ps.select("p.usertxt.ub-word")[:8]:
                        ct = c.get_text(" ", strip=True)
                        if ct and len(ct) > 2:
                            comments.append(ct[:180])
                except Exception:
                    pass
                posts.append({
                    "source": "디시인사이드 실베",
                    "title": title,
                    "url": href,
                    "body": body,
                    "top_comments": comments,
                })
                if len(posts) >= limit:
                    return posts
                time.sleep(0.25)
        except Exception as e:
            print("dcbest err:", e)
    return posts

def crawl_arcalive(limit=15):
    posts = []
    try:
        r = requests.get("https://arca.live/b/live", headers=HEADERS, timeout=12)
        soup = BeautifulSoup(r.text, "html.parser")
        for a in soup.select("a.vrow.column"):
            if "notice" in a.get("class", []):
                continue
            t_el = a.select_one("span.title")
            if not t_el:
                continue
            title = t_el.get_text(strip=True)
            if not title or not is_clean(title):
                continue
            href = "https://arca.live" + a.get("href", "").split("?")[0]
            body, comments = "", []
            try:
                pr = requests.get(href, headers=HEADERS, timeout=10)
                ps = BeautifulSoup(pr.text, "html.parser")
                b_el = ps.select_one("div.fr-view.article-content")
                if b_el:
                    body = re.sub(r"\s+", " ", b_el.get_text(" ", strip=True))[:900]
                for c in ps.select("div.comment-item div.message")[:8]:
                    ct = c.get_text(" ", strip=True)
                    if ct and len(ct) > 2:
                        comments.append(ct[:180])
            except Exception:
                pass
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
    except Exception as e:
        print("arcalive err:", e)
    return posts

def crawl_dogdrip(limit=15):
    posts = []
    try:
        r = requests.get("https://www.dogdrip.net/dogdrip", headers=HEADERS, timeout=12)
        soup = BeautifulSoup(r.text, "html.parser")
        for a in soup.select("td.title a.ed.link-reset"):
            title = a.get_text(strip=True)
            if not title or not is_clean(title):
                continue
            href = a.get("href", "")
            if not href.startswith("http"):
                href = "https://www.dogdrip.net" + href
            body, comments = "", []
            try:
                pr = requests.get(href, headers=HEADERS, timeout=10)
                ps = BeautifulSoup(pr.text, "html.parser")
                b_el = ps.select_one("div.document_content, div.rhymix_content")
                if b_el:
                    body = re.sub(r"\s+", " ", b_el.get_text(" ", strip=True))[:900]
                for c in ps.select("div.comment-content")[:8]:
                    ct = c.get_text(" ", strip=True)
                    if ct and len(ct) > 2:
                        comments.append(ct[:180])
            except Exception:
                pass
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
    except Exception as e:
        print("dogdrip err:", e)
    return posts

if __name__ == "__main__":
    dc = crawl_dcbest(pages=3, limit=35)
    arca = crawl_arcalive(limit=15)
    dog = crawl_dogdrip(limit=15)
    all_posts = dc + arca + dog

    out = {
        "updated_kst": datetime.now(KST).strftime("%Y-%m-%d %H:%M:%S KST"),
        "total_count": len(all_posts),
        "counts": {"dcbest": len(dc), "arcalive": len(arca), "dogdrip": len(dog)},
        "posts": all_posts,
    }
    os.makedirs("raw", exist_ok=True)
    with open("raw/latest.json", "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=2)
    print("DONE:", out["updated_kst"], out["counts"])
