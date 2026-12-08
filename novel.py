# -*- coding: utf-8 -*-
"""
novel.py — 小说阅读：EPUB / MOBI
================================
纯标准库实现：

- EPUB：解析 container.xml → OPF → spine，逐章取出 XHTML，清理成安全 HTML
- MOBI：解析 PalmDB / MOBI 头，PalmDOC 解压正文，按分页符拆章（HUFF/CDIC 不支持）

图片统一改写成 /api/novel/image?book=…&src=…，由服务端从原文件里取。
"""

from __future__ import annotations

import html
import os
import posixpath
import re
import struct
import zipfile
from html.parser import HTMLParser

import packer
import tagstore

BOOK_EXTS = {".epub", ".mobi"}

_ALLOWED = {
    "p", "div", "span", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6",
    "em", "strong", "b", "i", "u", "s", "sub", "sup", "blockquote",
    "pre", "code", "ul", "ol", "li", "table", "thead", "tbody", "tr",
    "th", "td", "img", "a", "figure", "figcaption", "small", "big",
    "center", "font", "dl", "dt", "dd",
}
_VOID = {"br", "hr", "img"}
_SKIP = {"script", "style", "head", "title", "iframe", "object", "embed",
         "link", "meta", "svg", "math", "noscript", "video", "audio", "canvas"}

_CJK = re.compile(r"[\u4e00-\u9fff]")


def is_book(name: str) -> bool:
    return os.path.splitext(name)[1].lower() in BOOK_EXTS


# 小说属性（标签）保存在书库根目录的 JSON 里，键是书的相对路径
NOVEL_TAGS_FILE = ".comicpack-novel-tags.json"


def load_tags(root: str) -> dict:
    return tagstore.load(root, NOVEL_TAGS_FILE)


def load_defs(root: str) -> list:
    return tagstore.load_defs(root, NOVEL_TAGS_FILE)


def set_tags(root: str, rel: str, tags: list) -> dict:
    return tagstore.set_tags(root, NOVEL_TAGS_FILE, rel, tags)


def batch_add(root: str, rels: list, tags: list) -> dict:
    return tagstore.batch_add(root, NOVEL_TAGS_FILE, rels, tags)


def add_def(root: str, name: str, parent: str) -> dict:
    return tagstore.add_def(root, NOVEL_TAGS_FILE, name, parent)


def scan(root: str) -> dict:
    """递归列出目录里的 epub / mobi。"""
    root = packer.normalize_path(root)
    if not root:
        return {"ok": False, "error": "请先选择文件夹"}
    if not os.path.isdir(root):
        return {"ok": False, "error": f"文件夹不存在：{root}"}

    base = os.path.abspath(root)
    items = []
    try:
        for dirpath, dirnames, filenames in os.walk(base):
            dirnames[:] = sorted(
                [d for d in dirnames if not d.startswith(".")],
                key=packer.natural_key)
            for name in sorted(filenames, key=packer.natural_key):
                if not is_book(name):
                    continue
                full = os.path.join(dirpath, name)
                try:
                    st = os.stat(full)
                except OSError:
                    continue
                items.append({
                    "name": name,
                    "rel": os.path.relpath(full, base),
                    "path": full,
                    "size": st.st_size,
                    "size_text": packer.human_size(st.st_size),
                    "ext": os.path.splitext(name)[1].lower(),
                    "cover": bool(sibling_cover(full)),
                })
    except OSError as exc:
        return {"ok": False, "error": f"无法读取文件夹：{exc}"}

    total = sum(i["size"] for i in items)
    tag_map = load_tags(base)
    groups = {}
    for item in items:
        item["tags"] = tag_map.get(item["rel"], [])
        parts = item["rel"].split(os.sep)
        key = parts[0] if len(parts) > 1 else ""
        item["folder"] = key
        groups[key] = groups.get(key, 0) + 1

    # 只有存在子文件夹时才返回文件夹列表；否则保持原来的扁平封面墙。
    folders = []
    if any(key for key in groups):
        for key in sorted(groups, key=lambda k: (0 if k == "" else 1,
                                                 packer.natural_key(k))):
            folders.append({
                "key": key,
                "name": key if key else "（根目录）",
                "count": groups[key],
            })

    tag_folders = tagstore.summarize(tag_map, load_defs(base))
    return {
        "ok": True,
        "root": base,
        "items": items,
        "folders": folders,
        "totals": {"books": len(items), "bytes": total,
                   "size_text": packer.human_size(total)},
        "tag_folders": tag_folders,
        "tag_names": [f["name"] for f in tag_folders],
    }


# ---------------------------------------------------------------- 清理 HTML
class _Sanitizer(HTMLParser):
    """只保留阅读需要的标签，去掉脚本 / 样式 / 事件 / 外链图片。"""

    def __init__(self, map_img):
        super().__init__(convert_charrefs=True)
        self.map_img = map_img
        self.out = []
        self.skip = 0
        self.skip_name = ""
        self.depth = {}

    def handle_starttag(self, tag, attrs):
        tag = tag.lower()
        if tag in _SKIP:
            self.skip += 1
            self.skip_name = tag
            return
        if self.skip:
            return
        if tag not in _ALLOWED:
            return
        clean = []
        for k, v in attrs:
            k = k.lower()
            if k.startswith("on") or k in {"style", "lang", "dir"}:
                continue
            if k not in {"href", "src", "alt", "title", "class", "id",
                         "colspan", "rowspan", "align", "width", "height"}:
                continue
            clean.append((k, v or ""))
        if tag == "img":
            src = dict(clean).get("src", "")
            mapped = self.map_img(src) if src else None
            if not mapped:
                return
            clean = [("src", mapped), ("alt", dict(clean).get("alt", ""))]
        if tag == "a":
            href = dict(clean).get("href", "")
            if href.lower().startswith(("javascript:", "data:")):
                clean = [(k, v) for k, v in clean if k != "href"]
        attrs_txt = "".join(
            f' {k}="{html.escape(v, quote=True)}"' for k, v in clean)
        if tag in _VOID:
            self.out.append(f"<{tag}{attrs_txt}>")
        else:
            self.out.append(f"<{tag}{attrs_txt}>")

    def handle_startendtag(self, tag, attrs):
        self.handle_starttag(tag, attrs)

    def handle_endtag(self, tag):
        tag = tag.lower()
        if tag in _SKIP:
            if self.skip:
                self.skip -= 1
            return
        if self.skip:
            return
        if tag in _ALLOWED and tag not in _VOID:
            self.out.append(f"</{tag}>")

    def handle_data(self, data):
        if self.skip:
            return
        self.out.append(html.escape(data))

    def result(self) -> str:
        return "".join(self.out)


def _title_of(xhtml: str) -> str:
    m = re.search(r"(?is)<title[^>]*>(.*?)</title>", xhtml)
    if m:
        text = re.sub(r"(?s)<[^>]+>", "", m.group(1)).strip()
        if text:
            return html.unescape(text)
    m = re.search(r"(?is)<h[1-3][^>]*>(.*?)</h[1-3]>", xhtml)
    if m:
        text = re.sub(r"(?s)<[^>]+>", "", m.group(1)).strip()
        if text:
            return html.unescape(text)
    return ""


def _body_of(xhtml: str) -> str:
    m = re.search(r"(?is)<body[^>]*>(.*)</body>", xhtml)
    return m.group(1) if m else xhtml


# ---------------------------------------------------------------- EPUB
def _local(tag: str) -> str:
    return tag.rsplit("}", 1)[-1].lower()


def _find(elem, name: str):
    for child in elem.iter():
        if _local(child.tag) == name:
            return child
    return None


def _find_all(elem, name: str):
    return [c for c in elem.iter() if _local(c.tag) == name]


_COVER_STEMS = ("cover", "folder", "poster", "front", "封面", "封面图", "封面页")
_COVER_EXTS = (".jpg", ".jpeg", ".png", ".webp", ".gif", ".bmp")


def sibling_cover(book_path: str) -> str:
    """同名图片 / cover.jpg 这类同目录封面。"""
    folder = os.path.dirname(book_path)
    stem = os.path.splitext(os.path.basename(book_path))[0]
    for ext in _COVER_EXTS:
        cand = os.path.join(folder, stem + ext)
        if os.path.isfile(cand):
            return cand
    for name in _COVER_STEMS:
        for ext in _COVER_EXTS:
            cand = os.path.join(folder, name + ext)
            if os.path.isfile(cand):
                return cand
    return ""


def _epub_opf(zf):
    import xml.etree.ElementTree as ET

    container = ET.fromstring(zf.read("META-INF/container.xml"))
    rootfile = _find(container, "rootfile")
    if rootfile is None:
        raise ValueError("EPUB 里找不到 OPF")
    opf_path = rootfile.attrib.get("full-path", "")
    opf = ET.fromstring(zf.read(opf_path))
    return opf, posixpath.dirname(opf_path)


def _epub_cover_member(zf) -> str:
    opf, opf_dir = _epub_opf(zf)
    manifest = _find(opf, "manifest")
    items = _find_all(manifest, "item") if manifest is not None else []
    cover_id = ""
    for el in _find_all(opf, "meta"):
        if (el.attrib.get("name") or "").lower() == "cover":
            cover_id = el.attrib.get("content", "")
    if cover_id:
        for it in items:
            if it.attrib.get("id") == cover_id and it.attrib.get("href"):
                return posixpath.normpath(posixpath.join(opf_dir, it.attrib["href"]))
    for it in items:
        if "cover-image" in (it.attrib.get("properties") or ""):
            href = it.attrib.get("href")
            if href:
                return posixpath.normpath(posixpath.join(opf_dir, href))
    return ""


def cover_bytes(book_path: str):
    """书的封面：优先同目录同名图片，其次 EPUB 内部 cover-image。"""
    book_path = packer.normalize_path(book_path)
    if not book_path or not os.path.isfile(book_path):
        return None

    sib = sibling_cover(book_path)
    if sib:
        try:
            with open(sib, "rb") as fh:
                return fh.read(), _MIME.get(os.path.splitext(sib)[1].lower(),
                                            "application/octet-stream")
        except OSError:
            return None

    if os.path.splitext(book_path)[1].lower() == ".epub":
        try:
            with zipfile.ZipFile(book_path) as zf:
                member = _epub_cover_member(zf)
                if member and member in zf.namelist():
                    ext = os.path.splitext(member)[1].lower()
                    return zf.read(member), _MIME.get(ext, "application/octet-stream")
        except (OSError, KeyError, zipfile.BadZipFile, ValueError):
            return None
    return None


def _epub_open(path: str) -> dict:
    import xml.etree.ElementTree as ET

    with zipfile.ZipFile(path) as zf:
        names = set(zf.namelist())
        try:
            container = zf.read("META-INF/container.xml")
        except KeyError:
            raise ValueError("不是有效的 EPUB：缺少 container.xml")
        root = ET.fromstring(container)
        rootfile = _find(root, "rootfile")
        if rootfile is None:
            raise ValueError("EPUB 里找不到 OPF")
        opf_path = rootfile.attrib.get("full-path", "")
        if not opf_path or opf_path not in names:
            raise ValueError("EPUB 的 OPF 文件不存在")

        opf = ET.fromstring(zf.read(opf_path))
        opf_dir = posixpath.dirname(opf_path)
        meta = _find(opf, "metadata")
        title = ""
        author = ""
        if meta is not None:
            for el in _find_all(meta, "title"):
                title = (el.text or "").strip()
                if title:
                    break
            for el in _find_all(meta, "creator"):
                author = (el.text or "").strip()
                if author:
                    break

        manifest = {}
        manifest_el = _find(opf, "manifest")
        if manifest_el is not None:
            for item in _find_all(manifest_el, "item"):
                item_id = item.attrib.get("id", "")
                href = item.attrib.get("href", "")
                if item_id and href:
                    manifest[item_id] = {
                        "href": posixpath.normpath(posixpath.join(opf_dir, href)),
                        "type": item.attrib.get("media-type", ""),
                    }

        order = []
        spine = _find(opf, "spine")
        if spine is not None:
            for ref in _find_all(spine, "itemref"):
                item_id = ref.attrib.get("idref", "")
                if item_id in manifest:
                    order.append(manifest[item_id])

        chapters = []
        for item in order:
            if item["type"] not in ("application/xhtml+xml", "text/html", "text/x-oeb1-document"):
                continue
            name = item["href"]
            if name not in names:
                continue
            try:
                raw = zf.read(name).decode("utf-8", "replace")
            except (KeyError, OSError):
                continue
            if "<body" not in raw.lower():
                continue

            base_dir = posixpath.dirname(name)

            def map_img(src, _base=base_dir):
                if not src or src.startswith(("http://", "https://", "data:")):
                    return None
                target = posixpath.normpath(posixpath.join(_base, src))
                if target not in names:
                    return None
                from urllib.parse import quote
                return ("/api/novel/image?book=" + quote(path, safe="")
                        + "&src=" + quote(target, safe=""))

            clean = _Sanitizer(map_img)
            clean.feed(_body_of(raw))
            body = clean.result()
            body = re.sub(r"(?is)<(p|div|br)[^>]*>\s*</\1>", "", body)
            body = body.strip()
            if not body:
                continue
            chap_title = _title_of(raw) or f"第 {len(chapters) + 1} 章"
            chapters.append({"index": len(chapters), "title": chap_title,
                             "html": body})

    return {"title": title or os.path.splitext(os.path.basename(path))[0],
            "author": author, "chapters": chapters}


# ---------------------------------------------------------------- MOBI
def _palmdoc(data: bytes) -> bytes:
    out = bytearray()
    i, n = 0, len(data)
    while i < n:
        c = data[i]
        i += 1
        if 1 <= c <= 8:
            out.extend(data[i:i + c])
            i += c
        elif c <= 0x7F:
            out.append(c)
        elif c >= 0xC0:
            out.append(0x20)
            out.append(c ^ 0x80)
        else:
            if i >= n:
                break
            c2 = data[i]
            i += 1
            dist = ((c << 8) | c2) & 0x3FFF
            length = (c2 & 0x07) + 3
            pos = len(out) - dist
            if pos < 0:
                continue
            for k in range(length):
                out.append(out[pos + k] if pos + k < len(out) else 0)
    return bytes(out)


def _mobi_records(data: bytes) -> list:
    if len(data) < 78:
        raise ValueError("不是有效的 MOBI")
    num = struct.unpack_from(">H", data, 76)[0]
    offsets = []
    for i in range(num):
        offsets.append(struct.unpack_from(">I", data, 78 + i * 8)[0])
    offsets.append(len(data))
    return [data[offsets[i]:offsets[i + 1]] for i in range(num)]


def _mobi_open(path: str) -> dict:
    with open(path, "rb") as fh:
        data = fh.read()
    recs = _mobi_records(data)
    if not recs:
        raise ValueError("MOBI 里没有记录")
    rec0 = recs[0]
    if len(rec0) < 16:
        raise ValueError("MOBI 头不完整")
    compression, _, text_len, text_records, _, encryption = struct.unpack_from(">HHIHHH", rec0, 0)
    if encryption:
        raise ValueError("MOBI 有 DRM 加密，无法读取")

    encoding = 65001
    title = ""
    if len(rec0) >= 20 and rec0[16:20] == b"MOBI":
        header_len = struct.unpack_from(">I", rec0, 20)[0]
        mobi_type = struct.unpack_from(">I", rec0, 24)[0]
        encoding = struct.unpack_from(">I", rec0, 28)[0] or 65001
        # 完整书名在 MOBI 头后的记录里，偏移是相对 rec0 的
        try:
            name_off = struct.unpack_from(">I", rec0, 84)[0]
            name_len = struct.unpack_from(">I", rec0, 88)[0]
            if 0 < name_len < 512 and name_off + name_len <= len(rec0):
                title = rec0[name_off:name_off + name_len].decode(
                    "utf-8" if encoding == 65001 else "cp1252", "replace").strip()
        except struct.error:
            pass
        _ = (header_len, mobi_type)

    text_parts = []
    count = min(text_records, len(recs) - 1)
    for i in range(1, count + 1):
        chunk = recs[i]
        if compression == 2:
            chunk = _palmdoc(chunk)
        text_parts.append(chunk)
    raw = b"".join(text_parts)[:text_len or None]
    codec = "utf-8" if encoding == 65001 else "cp1252"
    try:
        text = raw.decode(codec, "replace")
    except LookupError:
        text = raw.decode("utf-8", "replace")

    parts = re.split(r"(?i)<mbp:pagebreak\s*/?>", text)
    chapters = []
    for part in parts:
        sanitizer = _Sanitizer(lambda src: None)
        sanitizer.feed(part)
        body = sanitizer.result().strip()
        if not body:
            continue
        chapters.append({"index": len(chapters),
                         "title": _title_of(part) or f"第 {len(chapters) + 1} 章",
                         "html": body})
    if not chapters:
        chapters = [{"index": 0, "title": "正文", "html": "<p>这本书是空的</p>"}]

    return {"title": title or os.path.splitext(os.path.basename(path))[0],
            "author": "", "chapters": chapters}


# ---------------------------------------------------------------- 对外
def open_book(path: str) -> dict:
    path = packer.normalize_path(path)
    if not path or not os.path.isfile(path):
        return {"ok": False, "error": "文件不存在"}
    ext = os.path.splitext(path)[1].lower()
    try:
        if ext == ".epub":
            book = _epub_open(path)
        elif ext == ".mobi":
            book = _mobi_open(path)
        else:
            return {"ok": False, "error": "只支持 EPUB / MOBI"}
    except (ValueError, KeyError, zipfile.BadZipFile, OSError,
            struct.error) as exc:
        return {"ok": False, "error": f"打开失败：{exc}"}

    return {
        "ok": True,
        "path": path,
        "name": os.path.basename(path),
        "format": ext.lstrip("."),
        "title": book["title"],
        "author": book["author"],
        "chapters": book["chapters"],
        "count": len(book["chapters"]),
    }


_MIME = {
    ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
    ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml",
    ".bmp": "image/bmp",
}


def image_bytes(book_path: str, src: str) -> tuple[bytes, str] | None:
    """从 EPUB 包里取图片。"""
    book_path = packer.normalize_path(book_path)
    if not book_path or not os.path.isfile(book_path):
        return None
    if os.path.splitext(book_path)[1].lower() != ".epub":
        return None
    try:
        with zipfile.ZipFile(book_path) as zf:
            names = set(zf.namelist())
            if src not in names:
                return None
            data = zf.read(src)
    except (OSError, KeyError, zipfile.BadZipFile):
        return None
    ctype = _MIME.get(os.path.splitext(src)[1].lower(), "application/octet-stream")
    return data, ctype
