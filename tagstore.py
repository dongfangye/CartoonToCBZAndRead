# -*- coding: utf-8 -*-
"""tagstore.py — 标签（属性）存储
================================
漫画书架和小说书库都用同一套格式：根目录下一个 JSON：

    {"version": 2,
     "tags": {"卡片相对路径": ["属性A", "系列/子属性"]},
     "defs": [{"name": "系列", "parent": ""},
              {"name": "系列/子属性", "parent": "系列"}]}

`defs` 让“只创建、还没分配给任何卡片”的系列 / 子属性也能出现在属性栏里。
两个库各用各的文件，互不干扰。
"""

from __future__ import annotations

import json
import os

import packer

TAG_LIMIT = 8
TAG_LEN = 24


def tags_path(root: str, filename: str) -> str:
    return os.path.join(root, filename)


def _clean(tags: list) -> list:
    clean = []
    for item in tags:
        text = str(item).strip()[:TAG_LEN]
        if text and text not in clean:
            clean.append(text)
    return clean[:TAG_LIMIT]


def _clean_name(name) -> str:
    return str(name or "").strip()[:TAG_LEN]


def _read(root: str, filename: str):
    try:
        with open(tags_path(root, filename), "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        data = {}
    if not isinstance(data, dict):
        data = {}

    raw_tags = data.get("tags")
    tags = {}
    if isinstance(raw_tags, dict):
        for key, value in raw_tags.items():
            if isinstance(key, str) and isinstance(value, list):
                clean = _clean(value)
                if clean:
                    tags[key] = clean

    raw_defs = data.get("defs")
    defs = []
    seen = set()
    if isinstance(raw_defs, list):
        for item in raw_defs:
            if not isinstance(item, dict):
                continue
            name = _clean_name(item.get("name"))
            if not name or name in seen:
                continue
            parent = _clean_name(item.get("parent"))
            seen.add(name)
            defs.append({"name": name, "parent": parent})
    return tags, defs


def _write(root: str, filename: str, tags: dict, defs: list):
    path = tags_path(root, filename)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump({"version": 2, "tags": tags, "defs": defs}, fh,
                  ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def load(root: str, filename: str) -> dict:
    return _read(root, filename)[0]


def load_defs(root: str, filename: str) -> list:
    return _read(root, filename)[1]


def save_tags(root: str, filename: str, mapping: dict):
    _, defs = _read(root, filename)
    _write(root, filename, mapping, defs)


def clean_rel(rel: str) -> str:
    rel = (rel or "").strip().replace("/", os.sep)
    if not rel or os.path.isabs(rel):
        return ""
    parts = [p for p in rel.split(os.sep) if p not in ("", ".")]
    if not parts or ".." in parts:
        return ""
    return os.sep.join(parts)


def _parent_of(name: str, defs: list) -> str:
    for item in defs:
        if item["name"] == name:
            return item.get("parent", "")
    if "/" in name:
        return name.rsplit("/", 1)[0]
    return ""


def summarize(mapping: dict, defs: list | None = None) -> list:
    defs = defs or []
    counts = {}
    for values in mapping.values():
        for tag in values:
            counts[tag] = counts.get(tag, 0) + 1

    names = set(counts)
    names.update(item["name"] for item in defs)
    # 只分配了「父/子」但没有父属性定义时，也把父属性补出来，避免子属性在栏里不可见
    parents = set()
    for name in list(names):
        parent = _parent_of(name, defs)
        if parent and parent not in names:
            parents.add(parent)
    names.update(parents)

    folders = []
    for name in names:
        folders.append({
            "name": name,
            "parent": _parent_of(name, defs),
            "count": counts.get(name, 0),
        })
    folders.sort(key=lambda f: (packer.natural_key(f["name"])))
    return folders


def set_tags(root: str, filename: str, rel: str, tags: list) -> dict:
    """给某张卡片设置属性，返回该属性集合与整个库的属性统计。"""
    path = packer.normalize_path(root)
    if not path or not os.path.isdir(path):
        return {"ok": False, "error": "文件夹不存在"}
    key = clean_rel(rel)
    if not key:
        return {"ok": False, "error": "卡片路径无效"}
    if not isinstance(tags, list):
        return {"ok": False, "error": "tags 参数不对"}

    clean = _clean(tags)
    mapping = load(path, filename)
    if clean:
        mapping[key] = clean
    else:
        mapping.pop(key, None)
    try:
        save_tags(path, filename, mapping)
    except OSError as exc:
        return {"ok": False, "error": f"保存属性失败：{exc}"}

    folders = summarize(mapping, load_defs(path, filename))
    return {"ok": True, "tags": clean,
            "tag_names": [f["name"] for f in folders],
            "tag_folders": folders}


def batch_add(root: str, filename: str, rels: list, tags: list) -> dict:
    """给多张卡片追加同一批属性（不覆盖原有属性）。"""
    path = packer.normalize_path(root)
    if not path or not os.path.isdir(path):
        return {"ok": False, "error": "文件夹不存在"}
    if not isinstance(rels, list) or not rels:
        return {"ok": False, "error": "请先选择要添加的卡片"}
    clean = _clean(tags)
    if not clean:
        return {"ok": False, "error": "请先选择或输入属性"}

    keys = []
    for rel in rels:
        key = clean_rel(rel)
        if key and key not in keys:
            keys.append(key)
    if not keys:
        return {"ok": False, "error": "卡片路径无效"}

    mapping = load(path, filename)
    for key in keys:
        current = mapping.get(key, [])
        merged = _clean(current + clean)
        mapping[key] = merged
    try:
        save_tags(path, filename, mapping)
    except OSError as exc:
        return {"ok": False, "error": f"保存属性失败：{exc}"}

    folders = summarize(mapping, load_defs(path, filename))
    return {"ok": True, "tags": clean, "changed": len(keys),
            "tag_names": [f["name"] for f in folders],
            "tag_folders": folders}


def add_def(root: str, filename: str, name: str, parent: str = "") -> dict:
    """创建属性 / 子属性（即使还没有分配给任何卡片）。"""
    path = packer.normalize_path(root)
    if not path or not os.path.isdir(path):
        return {"ok": False, "error": "文件夹不存在"}

    full = _clean_name(name)
    parent = _clean_name(parent)
    if "/" in full and not parent:
        parent, full = full.split("/", 1)
        parent = _clean_name(parent)
        full = _clean_name(full)
    if not full:
        return {"ok": False, "error": "属性名称不能为空"}
    if full == parent:
        return {"ok": False, "error": "子属性和父属性不能同名"}
    if parent and not full.startswith(parent + "/"):
        full = parent + "/" + full

    mapping = load(path, filename)
    defs = load_defs(path, filename)
    folders = summarize(mapping, defs)
    if any(item["name"] == full for item in defs):
        return {"ok": True, "tag_folders": folders,
                "tag_names": [f["name"] for f in folders]}
    defs.append({"name": full, "parent": parent})
    try:
        _write(path, filename, mapping, defs)
    except OSError as exc:
        return {"ok": False, "error": f"保存属性失败：{exc}"}

    folders = summarize(mapping, defs)
    return {"ok": True, "name": full, "parent": parent,
            "tag_names": [f["name"] for f in folders],
            "tag_folders": folders}
