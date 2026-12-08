/* ComicPack — 自定义木质书架视图（漫画 / 小说共用）
 *
 * 每个属性文件夹一份布局：第一层是真实层，初始包含该文件夹全部书；
 * 拖到其它层后从第一层移走。每层固定显示 7 个槽位，超出横向滚动。
 */
(function () {
  const state = {
    container: null,
    opts: null,
    layout: null,
    dragRel: null,
    dragAt: 0,
    saveTimer: null,
    saving: false,
    pendingSave: false,
  };

  function uid(prefix) {
    return prefix + Math.random().toString(36).slice(2, 10);
  }

  function toast(msg) {
    if (state.opts && state.opts.toast) state.opts.toast(msg);
  }

  async function post(url, body) {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return resp.json();
  }

  function firstLayer(layout) {
    if (!layout.layers.length) {
      layout.layers.push({ id: uid("l"), name: "第一层", slots: [] });
    }
    return layout.layers[0];
  }

  function defaultLayout(books) {
    return {
      layers: [{
        id: uid("l"),
        name: "第一层",
        slots: books.map((b) => ({ kind: "book", rel: b.rel, label: "" })),
      }],
    };
  }

  /* 保留已有布局，删掉已经不在这个属性文件夹里的书，把新书补进第一层 */
  function mergeBooks(layout, books) {
    const eligible = new Map(books.map((b) => [b.rel, b]));
    const seen = new Set();
    let changed = false;

    layout.layers.forEach((layer) => {
      layer.slots = layer.slots.filter((slot) => {
        if (slot.kind !== "book") return true;
        if (!eligible.has(slot.rel) || seen.has(slot.rel)) {
          changed = true;
          return false;
        }
        seen.add(slot.rel);
        return true;
      });
    });

    const missing = books.filter((b) => !seen.has(b.rel));
    if (missing.length) {
      firstLayer(layout).slots.push(...missing.map((b) => ({
        kind: "book", rel: b.rel, label: "",
      })));
      changed = true;
    }
    return changed;
  }

  function bookMap() {
    return new Map((state.opts.books || []).map((b) => [b.rel, b]));
  }

  function scheduleSave() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(save, 400);
  }

  async function save() {
    if (!state.layout || !state.opts) return;
    if (state.saving) { state.pendingSave = true; return; }
    state.saving = true;
    state.pendingSave = false;
    const payload = JSON.parse(JSON.stringify(state.layout));
    try {
      const res = await post(state.opts.saveUrl, {
        path: state.opts.root,
        tag: state.opts.tag,
        layout: payload,
      });
      if (!res.ok) toast(res.error || "书架布局保存失败");
    } catch (e) {
      toast("书架布局保存失败：" + e.message);
    } finally {
      state.saving = false;
      if (state.pendingSave) save();
    }
  }

  function close() {
    clearTimeout(state.saveTimer);
    if (state.layout) save();
    const cb = state.opts && state.opts.onExit;
    if (state.container) {
      state.container.classList.add("hidden");
      state.container.innerHTML = "";
    }
    state.container = null;
    state.opts = null;
    state.layout = null;
    state.dragRel = null;
    if (cb) cb();
  }

  function apiGet() {
    return post(state.opts.getUrl, { path: state.opts.root, tag: state.opts.tag });
  }

  async function open(container, opts) {
    state.container = container;
    state.opts = opts;
    state.layout = null;
    container.classList.remove("hidden");
    container.innerHTML = '<div class="shelfview-loading">正在读取书架…</div>';

    let res = null;
    try { res = await apiGet(); } catch (e) { /* ignore */ }
    let layout = res && res.ok ? res.layout : null;
    let created = false;
    if (!layout) {
      layout = defaultLayout(opts.books || []);
      created = true;
    }
    const changed = mergeBooks(layout, opts.books || []);
    state.layout = layout;
    render();
    if (created || changed) scheduleSave();
  }

  /* ---------------- 渲染 ---------------- */
  function render() {
    const box = state.container;
    if (!box) return;
    const opts = state.opts;
    const layout = state.layout;
    const books = bookMap();
    box.innerHTML = "";

    const head = document.createElement("div");
    head.className = "shelfview-head";

    const back = document.createElement("button");
    back.type = "button";
    back.className = "btn btn-sm";
    back.textContent = "‹ 退出书架";
    back.addEventListener("click", close);
    head.appendChild(back);

    const title = document.createElement("span");
    title.className = "shelfview-title";
    title.textContent = "📚 " + (opts.tag || "").replace(/\//g, " / ");
    head.appendChild(title);

    const count = document.createElement("span");
    count.className = "shelfview-count";
    count.textContent = `${(opts.books || []).length} 本`;
    head.appendChild(count);

    const add = document.createElement("button");
    add.type = "button";
    add.className = "btn btn-sm btn-primary";
    add.textContent = "＋ 新增层";
    add.addEventListener("click", () => {
      state.layout.layers.push({
        id: uid("l"),
        name: `第 ${state.layout.layers.length + 1} 层`,
        slots: [],
      });
      render();
      scheduleSave();
    });
    head.appendChild(add);

    const hint = document.createElement("span");
    hint.className = "shelfview-hint";
    hint.textContent = "滚轮横移 · 拖封面换层 · Esc 退出";
    head.appendChild(hint);

    box.appendChild(head);

    const layersBox = document.createElement("div");
    layersBox.className = "shelfview-layers";
    box.appendChild(layersBox);

    layout.layers.forEach((layer, layerIndex) => {
      layersBox.appendChild(renderLayer(layer, layerIndex, books, layout));
    });
  }

  function renderLayer(layer, layerIndex, books, layout) {
    const section = document.createElement("section");
    section.className = "wood-layer";
    section.dataset.layer = layer.id;

    const head = document.createElement("div");
    head.className = "wood-layer-head";

    const name = document.createElement("span");
    name.className = "wood-layer-name";
    name.contentEditable = "true";
    name.spellcheck = false;
    name.textContent = layer.name;
    name.title = "点击修改层名";
    name.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); name.blur(); }
    });
    name.addEventListener("blur", () => {
      const text = name.textContent.trim().slice(0, 40);
      layer.name = text || `第 ${layerIndex + 1} 层`;
      name.textContent = layer.name;
      scheduleSave();
    });
    head.appendChild(name);

    const count = document.createElement("span");
    count.className = "wood-layer-count";
    const bookCount = layer.slots.filter((s) => s.kind === "book").length;
    count.textContent = `${bookCount} 本`;
    head.appendChild(count);

    const addBlank = document.createElement("button");
    addBlank.type = "button";
    addBlank.className = "wood-layer-btn";
    addBlank.textContent = "＋ 空白";
    addBlank.title = "在这里插入一个空白槽，表示缺少的内容";
    addBlank.addEventListener("click", () => {
      layer.slots.push({ kind: "blank", id: uid("b"), label: "" });
      render();
      scheduleSave();
    });
    head.appendChild(addBlank);

    if (layout.layers.length > 1 && layerIndex > 0) {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "wood-layer-btn wood-layer-del";
      del.textContent = "删除层";
      del.addEventListener("click", () => {
        if (!confirm(`删除「${layer.name}」？层里的书会回到第一层。`)) return;
        const first = firstLayer(layout);
        if (first !== layer) {
          layer.slots.forEach((slot) => {
            if (slot.kind === "book") first.slots.push(slot);
          });
          layout.layers = layout.layers.filter((l) => l !== layer);
        }
        render();
        scheduleSave();
      });
      head.appendChild(del);
    }
    section.appendChild(head);

    const row = document.createElement("div");
    row.className = "wood-row";
    row.dataset.layer = layer.id;
    attachRowEvents(row, layer, books);
    layer.slots.forEach((slot, index) => {
      row.appendChild(slot.kind === "book"
        ? renderBookSlot(slot, books, layer, index)
        : renderBlankSlot(slot, layer, index));
    });
    section.appendChild(row);

    const plank = document.createElement("div");
    plank.className = "wood-plank";
    section.appendChild(plank);
    return section;
  }

  function renderBookSlot(slot, books, layer, index) {
    const book = books.get(slot.rel);
    if (!book) return document.createElement("span");

    const el = document.createElement("div");
    el.className = "shelf-slot";
    el.dataset.rel = slot.rel;
    el.title = [book.title, book.meta].filter(Boolean).join("\n");

    const cover = document.createElement("div");
    cover.className = "shelf-slot-cover";
    cover.draggable = true;
    cover.title = "拖到其它层；点标题可改显示名";
    const img = document.createElement("img");
    img.loading = "lazy";
    img.alt = book.title || "";
    img.src = state.opts.coverFor(book);
    img.addEventListener("error", () => { img.style.visibility = "hidden"; });
    cover.appendChild(img);
    cover.addEventListener("dragstart", (e) => {
      state.dragRel = slot.rel;
      state.dragAt = Date.now();
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", slot.rel);
    });
    cover.addEventListener("dragend", () => {
      state.dragRel = null;
      document.querySelectorAll(".wood-row.drop-target")
        .forEach((row) => row.classList.remove("drop-target"));
    });
    cover.addEventListener("click", () => {
      if (Date.now() - state.dragAt < 300) return;
      if (state.opts && state.opts.onOpen) state.opts.onOpen(book);
    });
    el.appendChild(cover);

    const label = document.createElement("span");
    label.className = "shelf-slot-label";
    label.contentEditable = "true";
    label.spellcheck = false;
    label.textContent = slot.label || book.title || "";
    label.title = "点击修改书架上显示的名字（不改真实标题）";
    label.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); label.blur(); }
    });
    label.addEventListener("blur", () => {
      const text = label.textContent.trim().slice(0, 80);
      slot.label = text === (book.title || "") ? "" : text;
      label.textContent = text || book.title || "";
      scheduleSave();
    });
    el.appendChild(label);

    if (book.sub) {
      const sub = document.createElement("span");
      sub.className = "shelf-slot-sub";
      sub.textContent = book.sub;
      el.appendChild(sub);
    }
    if (book.meta) {
      const meta = document.createElement("span");
      meta.className = "shelf-slot-meta";
      meta.textContent = book.meta;
      el.appendChild(meta);
    }
    return el;
  }

  function renderBlankSlot(slot, layer) {
    const el = document.createElement("div");
    el.className = "shelf-slot blank";
    el.dataset.blank = slot.id;

    const box = document.createElement("div");
    box.className = "shelf-slot-cover blank-box";
    box.textContent = "缺";
    el.appendChild(box);

    const label = document.createElement("span");
    label.className = "shelf-slot-label blank-label";
    label.contentEditable = "true";
    label.spellcheck = false;
    label.textContent = slot.label || "";
    label.dataset.placeholder = "缺第几卷？";
    label.addEventListener("keydown", (e) => {
      if (e.key === "Enter") { e.preventDefault(); label.blur(); }
    });
    label.addEventListener("blur", () => {
      slot.label = label.textContent.trim().slice(0, 80);
      label.textContent = slot.label;
      scheduleSave();
    });
    el.appendChild(label);

    const del = document.createElement("button");
    del.type = "button";
    del.className = "blank-del";
    del.textContent = "×";
    del.title = "删除这个空白";
    del.addEventListener("click", () => {
      layer.slots = layer.slots.filter((s) => s !== slot);
      render();
      scheduleSave();
    });
    el.appendChild(del);
    return el;
  }

  function attachRowEvents(row, layer, books) {
    row.addEventListener("dragover", (e) => {
      if (!state.dragRel) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      row.classList.add("drop-target");
      const rect = row.getBoundingClientRect();
      if (e.clientX < rect.left + 48) row.scrollLeft -= 12;
      else if (e.clientX > rect.right - 48) row.scrollLeft += 12;
    });
    row.addEventListener("dragleave", (e) => {
      if (!row.contains(e.relatedTarget)) row.classList.remove("drop-target");
    });
    row.addEventListener("drop", (e) => {
      e.preventDefault();
      row.classList.remove("drop-target");
      const rel = state.dragRel || e.dataTransfer.getData("text/plain");
      if (!rel) return;
      const slots = [...row.querySelectorAll(".shelf-slot")];
      let index = slots.length;
      for (let i = 0; i < slots.length; i++) {
        const r = slots[i].getBoundingClientRect();
        if (e.clientX < r.left + r.width / 2) { index = i; break; }
      }
      moveBook(rel, layer.id, index);
    });
    row.addEventListener("wheel", (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
      if (row.scrollWidth <= row.clientWidth) return;
      e.preventDefault();
      row.scrollLeft += e.deltaY;
    }, { passive: false });
  }

  function moveBook(rel, targetLayerId, targetIndex) {
    const layout = state.layout;
    let sourceLayer = null;
    let sourceIndex = -1;
    for (const layer of layout.layers) {
      const idx = layer.slots.findIndex((s) => s.kind === "book" && s.rel === rel);
      if (idx >= 0) { sourceLayer = layer; sourceIndex = idx; break; }
    }
    if (!sourceLayer) return;
    const target = layout.layers.find((l) => l.id === targetLayerId);
    if (!target) return;

    const [slot] = sourceLayer.slots.splice(sourceIndex, 1);
    let index = targetIndex;
    if (target === sourceLayer && sourceIndex < targetIndex) index -= 1;
    index = Math.max(0, Math.min(index, target.slots.length));
    target.slots.splice(index, 0, slot);
    render();
    scheduleSave();
  }

  document.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !state.container) return;
    e.preventDefault();
    close();
  });

  window.ComicPackShelfView = { open, close };
})();
