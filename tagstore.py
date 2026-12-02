# -*- coding: utf-8 -*-
"""tagstore.py — 标签（属性）存储
================================
漫画书架和小说书库都用同一套格式：根目录下一个 JSON，键是卡片的相对路径，
值是最多 8 个属性字符串。两个库各用各的文件，互不干扰。
"""

from __future__ import annotations

import json
import os

import packer

TAG_LIMIT = 8
TAG_LEN = 24


def tags_path(root: str, filename: str) -> str:
    return os.path.join(root, filename)


def load(root: str, filename: str) -> dict:
    try:
        with open(tags_path(root, filename), "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return {}
    raw = data.get("tags") if isinstance(data, dict) else None
    if not isinstance(raw, dict):
        return {}
    out = {}
    for key, value in raw.items():
        if not isinstance(key, str) or not isinstance(value, list):
            continue
        clean = _clean(value)
        if clean:
            out[key] = clean
    return out


def save(root: str, filename: str, mapping: dict):
    path = tags_path(root, filename)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump({"version": 1, "tags": mapping}, fh,
                  ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _clean(tags: list) -> list:
    clean = []
    for item in tags:
        text = str(item).strip()[:TAG_LEN]
        if text and text not in clean:
            clean.append(text)
    return clean[:TAG_LIMIT]


def clean_rel(rel: str) -> str:
    rel = (rel or "").strip().replace("/", os.sep)
    if not rel or os.path.isabs(rel):
        return ""
    parts = [p for p in rel.split(os.sep) if p not in ("", ".")]
    if not parts or ".." in parts:
        return ""
    return os.sep.join(parts)


def summarize(mapping: dict) -> list:
    counts = {}
    for values in mapping.values():
        for tag in values:
            counts[tag] = counts.get(tag, 0) + 1
    return [{"name": t, "count": c}
            for t, c in sorted(counts.items(),
                               key=lambda kv: packer.natural_key(kv[0]))]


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
        save(path, filename, mapping)
    except OSError as exc:
        return {"ok": False, "error": f"保存属性失败：{exc}"}

    folders = summarize(mapping)
    return {"ok": True, "tags": clean,
            "tag_names": [f["name"] for f in folders],
            "tag_folders": folders}
