import tempfile
import unittest
from pathlib import Path
from datetime import datetime
from crawl_humor import build_feed, post_key, published_keys, write_feed, KST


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
        self.assertEqual(f["counts"], {"dcbest": 9, "arcalive": 3, "dogdrip": 0})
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


if __name__ == "__main__":
    unittest.main()
