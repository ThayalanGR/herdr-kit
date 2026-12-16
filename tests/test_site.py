"""Validate static docs and links at the project Pages subpath."""
from html.parser import HTMLParser
from pathlib import Path
import unittest
from urllib.parse import unquote, urlsplit


SITE = Path(__file__).resolve().parents[1] / "site"


class Page(HTMLParser):
    def __init__(self, file):
        super().__init__()
        self.ids = []
        self.links = []
        self.images = []
        self.feed(file.read_text())
        self.close()

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if "id" in attrs:
            self.ids.append(attrs["id"])
        if tag == "img":
            self.images.append(attrs)
        for key in ("src", "href"):
            if key in attrs:
                self.links.append(attrs[key])


class SiteTest(unittest.TestCase):
    def test_project_links(self):
        pages = {p: Page(p) for p in SITE.rglob("*.html")}
        self.assertIn(SITE / "index.html", pages)
        for path, page in pages.items():
            with self.subTest(page=path.name):
                self.assertEqual(len(page.ids), len(set(page.ids)))
                for image in page.images:
                    self.assertIn("alt", image)
                for raw in page.links:
                    parsed = urlsplit(raw)
                    if parsed.scheme:
                        self.assertIn(parsed.scheme, ("https", "mailto", "data"))
                        continue
                    self.assertFalse(raw.startswith("/"), raw)
                    target = (path.parent / unquote(parsed.path)).resolve() if parsed.path else path
                    if target.is_dir():
                        target = target / "index.html"
                    self.assertTrue(target.is_relative_to(SITE) and target.is_file(), raw)
                    if parsed.fragment and target in pages:
                        self.assertIn(unquote(parsed.fragment), pages[target].ids, raw)
