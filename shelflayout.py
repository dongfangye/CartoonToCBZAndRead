# -*- coding: utf-8 -*-
"""shelflayout.py — 自定义书架布局
=================================
漫画 / 小说共用同一套格式，按「属性路径」保存每个属性文件夹的书架：

    {"3D/科幻": {"layers": [
        {"id": "l1", "name": "第一层", "slots": [
            {"kind": "book", "rel": "漫画甲.cbz", "label": ""},
            {"kind": "blank", "id": "b1", "label": "缺第2卷"}
        ]}
    ]}}

第一层是真实层：初始包含该属性文件夹下所有书，拖到其它层后从第一层移走。
"""

from __future__ import annotations

import json
import os
import uuid

import packer
import tagstore

SHELF_FILE = ".comicpack-shelves.json"
MAX_LAYERS = 40
MAX_SLOTS = 400
LABEL_LEN = 80
NAME_LEN = 40


def _read(root: str) -> dict:
    try:
        with open(os.path.join(root, SHELF_FILE), "r", encoding="utf-8") as fh:
            data = json.load(fh)
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def _write(root: str, data: dict):
    path = os.path.join(root, SHELF_FILE)
    tmp = path + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def _label(value) -> str:
    return str(value or "").strip()[:LABEL_LEN]


def _normalize(layout) -> dict | None:
    if not isinstance(layout, dict):
        return None
    raw_layers = layout.get("layers")
    if not isinstance(raw_layers, list):
        return None

    layers = []
    seen_books = set()
    seen_ids = set()
    for raw_layer in raw_layers[:MAX_LAYERS]:
        if not isinstance(raw_layer, dict):
            continue
        lid = str(raw_layer.get("id") or "").strip()[:64]
        if not lid or lid in seen_ids:
            lid = "l" + uuid.uuid4().hex[:10]
        seen_ids.add(lid)
        name = str(raw_layer.get("name") or "").strip()[:NAME_LEN] or f"第 {len(layers) + 1} 层"
        raw_slots = raw_layer.get("slots")
        slots = []
        if isinstance(raw_slots, list):
            for raw_slot in raw_slots[:MAX_SLOTS]:
                if not isinstance(raw_slot, dict):
                    continue
                kind = raw_slot.get("kind")
                label = _label(raw_slot.get("label"))
                if kind == "book":
                    rel = tagstore.clean_rel(raw_slot.get("rel") or "")
                    if not rel or rel in seen_books:
                        continue
                    seen_books.add(rel)
                    slots.append({"kind": "book", "rel": rel, "label": label})
                elif kind == "blank":
                    sid = str(raw_slot.get("id") or "").strip()[:64]
                    if not sid or sid in seen_ids:
                        sid = "b" + uuid.uuid4().hex[:10]
                    seen_ids.add(sid)
                    slots.append({"kind": "blank", "id": sid, "label": label})
        layers.append({"id": lid, "name": name, "slots": slots})
    return {"layers": layers}


def load(root: str, tag: str) -> dict | None:
    path = packer.normalize_path(root)
    tag = (tag or "").strip()
    if not path or not tag:
        return None
    layout = _read(path).get(tag)
    return _normalize(layout) if layout else None


def save(root: str, tag: str, layout) -> dict:
    path = packer.normalize_path(root)
    tag = (tag or "").strip()
    if not path or not os.path.isdir(path):
        return {"ok": False, "error": "书架文件夹不存在"}
    if not tag:
        return {"ok": False, "error": "属性路径不能为空"}
    clean = _normalize(layout)
    if clean is None:
        return {"ok": False, "error": "布局格式不对"}

    data = _read(path)
    data[tag] = clean
    try:
        _write(path, data)
    except OSError as exc:
        return {"ok": False, "error": f"保存布局失败：{exc}"}
    return {"ok": True, "layout": clean}
