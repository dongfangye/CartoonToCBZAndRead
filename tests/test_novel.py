# -*- coding: utf-8 -*-
"""tests/test_novel.py — EPUB / MOBI 解析与接口"""

from __future__ import annotations

import contextlib
import json
import os
import shutil
import struct
import sys
import tempfile
import unittest
import uuid
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if ROOT not in sys.path:
    sys.path.insert(0, ROOT)

import novel  # noqa: E402

PNG = (b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01"
       b"\x08\x02\x00\x00\x00\x90wS\xde\x00\x00\x00\x0cIDATx\x9cc\xf8\xcf\xc0"
       b"\x00\x00\x00\x03\x00\x01\x00\x00\x00\x00IEND\xaeB`\x82")


@contextlib.contextmanager
def workdir():
    base = os.path.join(tempfile.gettempdir(), "comicpack-tests")
    path = os.path.join(base, uuid.uuid4().hex[:8])
    os.makedirs(path, exist_ok=True)
    try:
        yield path
    finally:
        shutil.rmtree(path, ignore_errors=True)


def make_epub(folder: str, name: str = "测试.epub") -> str:
    path = os.path.join(folder, name)
    container = """<?xml version="1.0"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
  <rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>"""
    opf = """<?xml version="1.0" encoding="utf-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="id">
  <metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
    <dc:title>测试小说</dc:title>
    <dc:creator>测试作者</dc:creator>
  </metadata>
  <manifest>
    <item id="c1" href="text/ch1.xhtml" media-type="application/xhtml+xml"/>
    <item id="c2" href="text/ch2.xhtml" media-type="application/xhtml+xml"/>
    <item id="img" href="images/pic.png" media-type="image/png"/>
  </manifest>
  <spine>
    <itemref idref="c1"/>
    <itemref idref="c2"/>
  </spine>
</package>"""
    ch1 = """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第一章 开始</title></head>
<body><h1>第一章</h1><p>第一段文字。</p><p>第二段 <b>加粗</b>。</p>
<img src="../images/pic.png" alt="图"/>
<script>alert(1)</script><p onclick="x()">不安全</p></body></html>"""
    ch2 = """<?xml version="1.0" encoding="utf-8"?>
<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章 继续</title></head>
<body><p>第二章内容。</p></body></html>"""
    with zipfile.ZipFile(path, "w") as zf:
        zf.writestr("mimetype", "application/epub+zip")
        zf.writestr("META-INF/container.xml", container)
        zf.writestr("OEBPS/content.opf", opf)
        zf.writestr("OEBPS/text/ch1.xhtml", ch1)
        zf.writestr("OEBPS/text/ch2.xhtml", ch2)
        zf.writestr("OEBPS/images/pic.png", PNG)
    return path


def make_mobi(folder: str, name: str = "测试.mobi") -> str:
    """最小可用的未压缩 MOBI（PalmDOC 不压缩）。"""
    path = os.path.join(folder, name)
    body = "<html><body><p>你好，MOBI。</p></body></html>".encode("utf-8")
    rec0 = struct.pack(">HHIHHHH", 1, 0, len(body), 1, 4096, 0, 0)
    records = [rec0, body]

    start = 78 + 8 * len(records) + 2
    offsets = []
    pos = start
    blobs = []
    for rec in records:
        offsets.append(pos)
        blobs.append(rec)
        pos += len(rec)

    head = bytearray(78)
    head[0:4] = b"BOOK"
    struct.pack_into(">H", head, 76, len(records))
    entries = bytearray()
    for i, off in enumerate(offsets):
        entries += struct.pack(">I", off) + bytes([0]) + i.to_bytes(3, "big")
    with open(path, "wb") as fh:
        fh.write(head + entries + b"\x00\x00" + b"".join(blobs))
    return path


class ScanTest(unittest.TestCase):
    def test_scan_finds_books(self):
        with workdir() as tmp:
            os.makedirs(os.path.join(tmp, "子目录"))
            make_epub(tmp)
            make_mobi(os.path.join(tmp, "子目录"))
            with open(os.path.join(tmp, "note.txt"), "w") as fh:
                fh.write("x")

            res = novel.scan(tmp)
            self.assertTrue(res["ok"], res)
            names = sorted(i["name"] for i in res["items"])
            self.assertEqual(names, ["测试.epub", "测试.mobi"])

    def test_scan_missing(self):
        self.assertFalse(novel.scan(r"C:\does\not\exist")["ok"])

    def test_scan_subfolders(self):
        with workdir() as tmp:
            make_epub(tmp)                                  # 根目录的书
            for name in ("子目录A", "子目录B"):
                folder = os.path.join(tmp, name)
                os.makedirs(folder)
                make_epub(folder)
                make_mobi(folder)

            res = novel.scan(tmp)
            self.assertTrue(res["ok"], res)
            folders = {f["name"]: f["count"] for f in res["folders"]}
            self.assertEqual(folders, {"（根目录）": 1, "子目录A": 2, "子目录B": 2})
            by_folder = {}
            for item in res["items"]:
                by_folder.setdefault(item["folder"], []).append(item["name"])
            self.assertEqual(sorted(by_folder), ["", "子目录A", "子目录B"])

    def test_scan_without_subfolders_has_no_folders(self):
        with workdir() as tmp:
            make_epub(tmp)
            res = novel.scan(tmp)
            self.assertEqual(res["folders"], [])

    def test_tags_roundtrip(self):
        with workdir() as tmp:
            make_epub(tmp)
            make_mobi(tmp)

            res = novel.set_tags(tmp, "测试.epub", ["连载", "珍藏"])
            self.assertTrue(res["ok"], res)
            self.assertEqual(sorted(res["tag_names"]), sorted(["连载", "珍藏"]))

            scan = novel.scan(tmp)
            by_name = {i["name"]: i for i in scan["items"]}
            self.assertEqual(by_name["测试.epub"]["tags"], ["连载", "珍藏"])
            self.assertEqual(by_name["测试.mobi"]["tags"], [])
            self.assertTrue(os.path.isfile(os.path.join(tmp, novel.NOVEL_TAGS_FILE)))
            # 小说书库保持原顺序，不因为有属性就挪位置
            self.assertEqual([i["name"] for i in scan["items"]], ["测试.epub", "测试.mobi"])

            res = novel.set_tags(tmp, "测试.epub", [])
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["tags"], [])
            self.assertEqual(novel.scan(tmp)["items"][0]["tags"], [])

    def test_series_defs_and_batch(self):
        with workdir() as tmp:
            make_epub(tmp)
            make_mobi(tmp)

            res = novel.add_def(tmp, "书系", "")
            self.assertTrue(res["ok"], res)
            res = novel.add_def(tmp, "子类", "书系")
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["name"], "书系/子类")

            folders = {f["name"]: f for f in novel.scan(tmp)["tag_folders"]}
            self.assertEqual(folders["书系"]["parent"], "")
            self.assertEqual(folders["书系/子类"]["parent"], "书系")
            self.assertEqual(folders["书系/子类"]["count"], 0)

            res = novel.batch_add(tmp, ["测试.epub", "测试.mobi"], ["书系"])
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["changed"], 2)
            by_name = {i["name"]: i for i in novel.scan(tmp)["items"]}
            self.assertEqual(by_name["测试.epub"]["tags"], ["书系"])
            self.assertEqual(by_name["测试.mobi"]["tags"], ["书系"])

    def test_tag_validation(self):
        with workdir() as tmp:
            self.assertFalse(novel.set_tags(tmp, "../etc", ["x"])["ok"])
            self.assertFalse(novel.set_tags(tmp, "", ["x"])["ok"])


class EpubTest(unittest.TestCase):
    def test_open_epub(self):
        with workdir() as tmp:
            path = make_epub(tmp)
            res = novel.open_book(path)
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["title"], "测试小说")
            self.assertEqual(res["author"], "测试作者")
            self.assertEqual(res["count"], 2)
            self.assertEqual(res["chapters"][0]["title"], "第一章 开始")
            html = res["chapters"][0]["html"]
            self.assertIn("第一段文字", html)
            self.assertNotIn("<script", html)
            self.assertNotIn("onclick", html)
            self.assertIn("/api/novel/image?", html)
            self.assertTrue(res["chapters"][1]["html"].find("第二章内容") >= 0)

    def test_sibling_cover(self):
        with workdir() as tmp:
            path = make_epub(tmp)
            cover = os.path.join(tmp, "测试.jpg")
            with open(cover, "wb") as fh:
                fh.write(b"cover-bytes")
            data = novel.cover_bytes(path)
            self.assertIsNotNone(data)
            self.assertEqual(data[0], b"cover-bytes")
            self.assertEqual(data[1], "image/jpeg")
            self.assertTrue(novel.scan(tmp)["items"][0]["cover"])

    def test_internal_cover(self):
        with workdir() as tmp:
            path = os.path.join(tmp, "内部封面.epub")
            with zipfile.ZipFile(path, "w") as zf:
                zf.writestr("META-INF/container.xml",
                            '<container><rootfiles><rootfile full-path="c.opf"/></rootfiles></container>')
                zf.writestr("c.opf",
                            '<package xmlns="http://www.idpf.org/2007/opf">'
                            '<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">'
                            '<dc:title>带封面</dc:title></metadata>'
                            '<meta name="cover" content="img"/>'
                            '<manifest><item id="c1" href="a.xhtml" media-type="application/xhtml+xml"/>'
                            '<item id="img" href="cover.png" media-type="image/png"/></manifest>'
                            '<spine><itemref idref="c1"/></spine></package>')
                zf.writestr("a.xhtml", "<html><body><p>x</p></body></html>")
                zf.writestr("cover.png", PNG)

            data = novel.cover_bytes(path)
            self.assertIsNotNone(data)
            self.assertEqual(data[0], PNG)
            self.assertEqual(data[1], "image/png")

    def test_image_bytes(self):
        with workdir() as tmp:
            path = make_epub(tmp)
            data = novel.image_bytes(path, "OEBPS/images/pic.png")
            self.assertIsNotNone(data)
            body, ctype = data
            self.assertEqual(ctype, "image/png")
            self.assertEqual(body, PNG)
            self.assertIsNone(novel.image_bytes(path, "OEBPS/nope.png"))

    def test_bad_epub(self):
        with workdir() as tmp:
            path = os.path.join(tmp, "坏.epub")
            with open(path, "wb") as fh:
                fh.write(b"not a zip")
            res = novel.open_book(path)
            self.assertFalse(res["ok"])
            self.assertIn("打开失败", res["error"])


class MobiTest(unittest.TestCase):
    def test_open_mobi(self):
        with workdir() as tmp:
            path = make_mobi(tmp)
            res = novel.open_book(path)
            self.assertTrue(res["ok"], res)
            self.assertEqual(res["format"], "mobi")
            self.assertGreaterEqual(res["count"], 1)
            self.assertIn("你好，MOBI", res["chapters"][0]["html"])


if __name__ == "__main__":
    unittest.main(verbosity=2)
