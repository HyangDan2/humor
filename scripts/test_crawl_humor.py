import tempfile
import unittest
from unittest.mock import patch
import requests
from pathlib import Path
from datetime import datetime
from crawl_humor import (build_feed, post_key, published_keys, write_feed, KST, crawl_ruliweb,
                         ruliweb_candidates, ruliweb_preview, RULIWEB_LABEL)


def fixture():
    return {
        "dcbest": [{"source": "디시인사이드 실베", "url": f"https://gall.dcinside.com/board/view/?id=dcbest&no={i}", "title": f"DC {i}", "body": "valid content " * 3, "top_comments": []} for i in range(1, 11)],
        "arcalive": [{"source": "아카라이브 베스트", "url": f"https://arca.live/b/live/{i}", "title": f"ARCA {i}", "body": "valid content " * 3, "top_comments": []} for i in range(1, 5)],
        "dogdrip": [],
    }


class FeedTests(unittest.TestCase):
    def test_canonical_links(self):
        self.assertEqual(post_key("https://gall.dcinside.com/board/view/?no=1&id=dcbest&page=2"), "dc:dcbest:1")
        self.assertEqual(post_key("https://arca.live/b/live/20?x=1"), "arca:20")
        self.assertEqual(post_key("https://www.dogdrip.net/123"), "dog:123")
        self.assertFalse(post_key("https://www.dogdrip.net/dogdrip"))
        self.assertFalse(post_key("javascript:alert(1)"))

    def test_dedup_and_quality(self):
        g = fixture()
        g["dcbest"].append(dict(g["dcbest"][0], url=g["dcbest"][0]["url"] + "&page=2"))
        g["dcbest"].append(dict(g["dcbest"][1], url="https://gall.dcinside.com/board/view/?id=dcbest&no=900"))
        g["arcalive"][0]["body"] = ""
        f = build_feed(g, {"dc:dcbest:3"}, datetime(2026, 12, 3, 7, tzinfo=KST))
        self.assertEqual(f["total_count"], 12)
        self.assertEqual(f["counts"], {"dcbest": 9, "arcalive": 3, "dogdrip": 0, "ruliweb": 0})
        self.assertEqual(f["quality"]["status"], "PASS")

    def test_reject_empty_or_single_source(self):
        with self.assertRaises(ValueError):
            build_feed({"dcbest": [], "arcalive": [], "dogdrip": []}, set())
        g = fixture()
        g["dcbest"] *= 2
        g["arcalive"] = []
        with self.assertRaises(ValueError):
            build_feed(g, set())

    def test_previous_edition_and_both_outputs(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / "2026-12-02-18.html").write_text('<a href="https://arca.live/b/live/1?x=2">used</a>', encoding="utf-8")
            self.assertEqual(published_keys(root), {"arca:1"})
            g = fixture()
            g["dcbest"][0]["title"] = "<script>alert(1)</script>"
            f = build_feed(g, published_keys(root))
            write_feed(f, root)
            self.assertTrue((root / "latest.json").exists())
            h = (root / "latest.html").read_text(encoding="utf-8")
            self.assertIn("&lt;script&gt;", h)
            self.assertNotIn("<script>", h)

class RuliwebTests(unittest.TestCase):
    def listing(self):
        return """
        <a class=subject_link href=/community/board/300143/read/999>Outside list</a>
        <table class=board_list_table>
          <tr class="table_body notice"><td><a class=subject_link href=/community/board/300143/read/10>Notice</a></td></tr>
          <tr class=table_body><td><a class=subject_link href=/community/board/300143/read/11?track=x>Story A</a></td></tr>
          <tr class=table_body><td><a class=subject_link href=/community/board/300143/read/11#comments>Duplicate</a></td></tr>
          <tr class=table_body><td><a class=subject_link href=/community/board/300143/read/12>Story B</a></td></tr>
          <tr class=table_body><td><a class=subject_link href=https://other.example/community/board/300143/read/13>Other host</a></td></tr>
        </table>"""

    def test_parse_canonical_only_and_preview_contract(self):
        urls = list(ruliweb_candidates(self.listing()))
        self.assertEqual([x[0] for x in urls], ["Story A", "Story B"])
        self.assertEqual(post_key(urls[0][1]), post_key("https://m.ruliweb.com/best/board/300143/read/11?p=2#comments"))
        self.assertFalse(post_key("https://bbs.ruliweb.com.invalid/board/300143/read/11"))
        self.assertEqual(len(ruliweb_preview('<meta property="og:description" content="' + "a"*120 + '">')), 100)
        self.assertEqual(ruliweb_preview('<div class=view_content>Full article</div>'), "")

    @patch("crawl_humor.time.sleep")
    @patch("crawl_humor.get_response")
    def test_respects_robots_and_stops_on_first_forbidden(self, get, sleep):
        def res(text, status=200):
            obj = requests.Response()
            obj.status_code = status
            obj._content = text.encode()
            return obj
        get.return_value = res("User-agent: *\nDisallow: /community/board/300143")
        self.assertEqual(crawl_ruliweb(), [])
        self.assertEqual(get.call_count, 1)
        get.reset_mock()
        get.side_effect = [res("User-agent: *\nDisallow: /search"), res(self.listing()),
                           requests.HTTPError(response=res("", 403))]
        self.assertEqual(crawl_ruliweb(), [])
        self.assertEqual(get.call_count, 3)
        self.assertFalse(get.call_args.kwargs["allow_redirects"])

    def test_live_alternative_shape_passes_but_history_is_excluded(self):
        g = fixture()
        g["arcalive"] = []
        g["ruliweb"] = [
            {"source": RULIWEB_LABEL, "url": f"https://bbs.ruliweb.com/community/board/300143/read/{n}",
             "title": f"Ruli original {n}", "body": "sufficient public preview metadata", "top_comments": []}
            for n in (11, 12)
        ]
        f = build_feed(g, {"ruliweb:300143:11"})
        self.assertEqual(f["total_count"], 11)
        self.assertEqual(f["counts"]["ruliweb"], 1)
        with self.assertRaises(ValueError):
            build_feed(g, {"ruliweb:300143:11", "ruliweb:300143:12"})


if __name__ == "__main__":
    unittest.main()
