/* ComicPack — 小说阅读（EPUB / MOBI）
 * 书库 → 打开 → 目录侧栏 → 章节阅读；纯净模式只留侧边栏
 */

const $ = (sel) => document.querySelector(sel);

const LS_ROOT = "comicpack.novel.root";
const LS_FONT = "comicpack.novel.font";
const LS_PROGRESS = "comicpack.novel.progress";

const state = {
  root: "",
  books: [],
  folders: [],
  folder: null,          // null = 文件夹总览；"" = 根目录；其他 = 子文件夹名
  book: null,
  index: 0,
  fontSize: 18,
  pure: false,
  novelMode: "scroll",
  page: 0,
  pageCount: 1,
  tagFilter: "",
  tagSeries: "",
  shelfMode: false,
  tagFolders: [],
  tagNames: [],
  batch: false,
  selected: new Set(),
};

if (window.ComicPackSettings) {
  const s = ComicPackSettings.get();
  if (s && s.novel === "paged") state.novelMode = "paged";
}

/* 顶栏自动隐藏（只在阅读中） */
let topbarHideTimer = null;
let lastMouseY = 9999;

function topbarBlocked() {
  const selectors = ["#settings-modal", "#more-menu"];
  return selectors.some((sel) => {
    const el = document.querySelector(sel);
    return el && !el.classList.contains("hidden");
  });
}

function showTopbar() {
  if (!document.body.classList.contains("bar-hidden")) return;
  document.body.classList.remove("bar-hidden");
  window.dispatchEvent(new Event("comicpack:bar"));
}

function updateBarHeight() {
  const bar = document.querySelector(".topbar");
  if (bar) document.documentElement.style.setProperty("--bar-h", bar.offsetHeight + "px");
}

function scheduleTopbarHide(delay = 1400) {
  clearTimeout(topbarHideTimer);
  topbarHideTimer = setTimeout(() => {
    if (!document.body.classList.contains("reading-mode")) return;
    if (topbarBlocked()) { scheduleTopbarHide(1200); return; }
    const bar = document.querySelector(".topbar");
    const h = bar ? bar.getBoundingClientRect().height : 0;
    if (lastMouseY <= h + 6) { scheduleTopbarHide(1200); return; }
    document.body.classList.add("bar-hidden");
    window.dispatchEvent(new Event("comicpack:bar"));
  }, delay);
}

window.addEventListener("comicpack:bar", () => {
  if (state.book && state.novelMode === "paged") layoutPaged();
});

window.addEventListener("resize", updateBarHeight);

window.addEventListener("mousemove", (e) => {
  lastMouseY = e.clientY;
  if (!document.body.classList.contains("reading-mode")) return;
  if (e.clientY <= 8) {
    showTopbar();
    scheduleTopbarHide(1800);
    return;
  }
  if (!document.body.classList.contains("bar-hidden")) {
    scheduleTopbarHide(1400);
  }
});

document.addEventListener("mouseleave", () => {
  if (document.body.classList.contains("reading-mode")) scheduleTopbarHide(500);
});

function toast(msg, ms = 3200) {
  const el = $("#toast");
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.remove("show"), ms);
}

async function post(url, body) {
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body || {}),
  });
  if (!res.ok) {
    let msg = "HTTP " + res.status;
    try {
      const data = await res.json();
      if (data && data.error) msg = data.error;
    } catch (e) { /* 不是 JSON 就保持原文 */ }
    throw new Error(msg);
  }
  return res.json();
}

/* ---------------- 打开文件夹 ---------------- */
async function browse() {
  try {
    const r = await post("/api/browse", { initial: $("#path").value.trim() });
    if (!r.ok) throw new Error(r.error || "无法打开选择框");
    if (r.path) {
      $("#path").value = r.path;
      await scan(r.path);
    }
  } catch (e) {
    toast(e.message);
  }
}

async function scan(path) {
  path = (path || $("#path").value || "").trim();
  if (!path) { toast("请先选择小说文件夹"); return; }
  try {
    const r = await post("/api/novel/scan", { path });
    if (!r.ok) throw new Error(r.error || "扫描失败");
    state.root = r.root;
    state.books = r.items;
    state.folders = r.folders || [];
    state.folder = null;
    state.tagFolders = r.tag_folders || [];
    state.tagNames = r.tag_names || [];
    state.tagFilter = "";
    state.tagSeries = "";
    state.book = null;
    state.index = 0;
    localStorage.setItem(LS_ROOT, r.root);
    $("#path").value = r.root;
    showShelf();
  } catch (e) {
    toast(e.message);
  }
}

/* 书库视图：主区域显示封面墙，目录侧栏收起 */
function showShelf() {
  if (state.shelfMode) closeShelfMode();
  state.book = null;
  state.batch = false;
  state.selected.clear();
  document.body.classList.remove("reading-mode");
  clearTimeout(topbarHideTimer);
  showTopbar();
  ["#btn-view-mode", "#btn-title-toggle", "#btn-tag-toggle"].forEach((id) => {
    const el = $(id);
    if (el) el.classList.remove("hidden");
  });
  const stage = document.querySelector(".novel-stage");
  stage.classList.remove("paged");
  $("#novel-article").classList.remove("paged");
  $("#book-title").textContent = "书库";
  $("#book-meta").classList.add("hidden");
  $("#novel-article").classList.add("hidden");
  showToc(false);
  $("#btn-shelf").classList.add("hidden");
  document.title = "ComicPack · 小说";
  renderShelf();
  updateFooter();
  hideDocError();
}

/* 目录侧栏：收起后左边缘留一个「目录」把手，点它再展开 */
function showToc(open) {
  $("#novel-toc").classList.toggle("hidden", !open);
  $("#toc-handle").classList.toggle("hidden", open || !state.book);
  if (state.novelMode === "paged" && state.book) {
    setTimeout(layoutPaged, 60);
  }
}

function renderShelf() {
  if (state.shelfMode) return;
  const shelf = $("#novel-shelf");
  const empty = $("#novel-empty");
  const stage = document.querySelector(".novel-stage");
  const folderBox = $("#novel-folders");
  const grid = $("#novel-grid");
  const back = $("#btn-folder-back");
  const hasFolders = (state.folders || []).length > 0;
  const overview = hasFolders && state.folder === null;

  if (!state.books.length) {
    shelf.classList.add("hidden");
    empty.classList.remove("hidden");
    shelf.classList.remove("folders-mode");
    stage.classList.remove("folders-mode");
    renderTagBar();
    return;
  }

  shelf.classList.remove("hidden");
  empty.classList.add("hidden");
  shelf.classList.toggle("folders-mode", overview);
  stage.classList.toggle("folders-mode", overview);
  folderBox.classList.toggle("hidden", !overview);
  grid.classList.toggle("hidden", overview);
  back.classList.toggle("hidden", !hasFolders || overview);

  if (overview) {
    state.batch = false;
    state.selected.clear();
    $("#btn-batch").classList.add("hidden");
    $("#shelf-title").textContent = "书库";
    $("#shelf-count").textContent = `${state.books.length} 本`;
    renderTagBar();
    renderFolders();
    updateBatchBar();
    return;
  }

  $("#btn-batch").classList.remove("hidden");
  const inFolder = hasFolders && state.folder !== null;
  const baseBooks = inFolder
    ? state.books.filter((b) => b.folder === state.folder)
    : state.books;
  $("#shelf-title").textContent = (inFolder ? (state.folder || "（根目录）") : "书库")
    + (state.tagSeries ? ` · ${state.tagSeries.replace(/\//g, " / ")}` : "");
  $("#shelf-count").textContent = `${baseBooks.length} 本`;
  renderTagBar();
  renderBookGrid(baseBooks);
  updateBatchBar();
}

/* 子文件夹总览：从上到下排，一列排满再往右；只横向滚动，不纵向滚动 */
function renderFolders() {
  const box = $("#novel-folders");
  box.innerHTML = "";
  (state.folders || []).forEach((f) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "novel-folder-card";
    card.title = f.name;

    const icon = document.createElement("span");
    icon.className = "novel-folder-icon";
    icon.textContent = "📁";

    const name = document.createElement("span");
    name.className = "novel-folder-name";
    name.textContent = f.name;

    const count = document.createElement("span");
    count.className = "novel-folder-count";
    count.textContent = `${f.count} 本`;

    card.append(icon, name, count);
    card.addEventListener("click", () => {
      state.folder = f.key;
      state.tagFilter = "";
      state.tagSeries = "";
      renderShelf();
    });
    box.appendChild(card);
  });
}

function renderBookGrid(books) {
  const grid = $("#novel-grid");
  grid.innerHTML = "";
  let list = books;
  if (state.tagSeries) {
    list = books.filter((b) =>
      (b.tags || []).some((t) => isUnderTag(t, state.tagSeries)));
  }

  if (!list.length) {
    const msg = document.createElement("div");
    msg.className = "novel-tag-empty";
    msg.textContent = state.tagSeries
      ? `「${state.tagSeries.replace(/\//g, " / ")}」下还没有小说。`
      : "这个文件夹里没有 epub / mobi。";
    grid.appendChild(msg);
    return;
  }

  list.forEach((book) => {
    const visible = visibleTags(book.tags || []);
    const card = document.createElement("div");
    card.className = "novel-card";
    card.title = book.path
      + (visible.length ? "　" + visible.map((t) => `【${t}】`).join("") : "");

    const wrap = document.createElement("div");
    wrap.className = "novel-cover-wrap";

    const img = document.createElement("img");
    img.loading = "lazy";
    img.alt = book.name;
    img.src = "/api/novel/cover?path=" + encodeURIComponent(book.path);
    img.addEventListener("error", () => {
      img.src = "/static/cover-default.svg";
      img.classList.add("fallback");
    });

    const badge = document.createElement("span");
    badge.className = "novel-badge";
    badge.textContent = (book.ext || "").replace(".", "").toUpperCase();
    wrap.append(img, badge);

    const edit = document.createElement("span");
    edit.className = "shelf-tag-btn";
    edit.textContent = "🏷";
    edit.title = "编辑属性（左键）";
    edit.addEventListener("click", (e) => {
      e.stopPropagation();
      openTagEditor(book);
    });
    if (!state.batch) wrap.appendChild(edit);

    const title = document.createElement("div");
    title.className = "novel-card-title";
    title.textContent = book.name.replace(/\.(epub|mobi)$/i, "");

    const meta = document.createElement("div");
    meta.className = "novel-card-meta";
    meta.textContent = book.size_text;

    card.append(wrap, title);
    const tags = visibleTags(book.tags || []);
    if (tags.length) {
      const line = document.createElement("div");
      line.className = "shelf-tag-line";
      tags.forEach((t) => {
        const chip = document.createElement("span");
        chip.className = "shelf-tag";
        chip.textContent = `【${t}】`;
        line.appendChild(chip);
      });
      card.appendChild(line);
    }
    card.appendChild(meta);

    if (state.batch) {
      const check = document.createElement("span");
      check.className = "batch-check";
      check.textContent = state.selected.has(book.rel) ? "✓" : "";
      card.insertBefore(check, card.firstChild);
      card.classList.toggle("selected", state.selected.has(book.rel));
      card.addEventListener("click", (e) => {
        e.preventDefault();
        toggleBatchItem(book.rel, card);
      });
      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        if (!state.selected.size) { toast("请先选择要批量添加的小说"); return; }
        openBatchEditor();
      });
    } else {
      card.addEventListener("click", () => openBook(book));
      card.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        openTagEditor(book);
      });
    }
    grid.appendChild(card);
  });
}

function toggleBatchItem(rel, card) {
  if (state.selected.has(rel)) {
    state.selected.delete(rel);
    card.classList.remove("selected");
    const check = card.querySelector(".batch-check");
    if (check) check.textContent = "";
  } else {
    state.selected.add(rel);
    card.classList.add("selected");
    const check = card.querySelector(".batch-check");
    if (check) check.textContent = "✓";
  }
  updateBatchBar();
}

function updateBatchBar() {
  const bar = $("#batch-bar");
  if (!bar) return;
  bar.classList.toggle("hidden", !state.batch);
  $("#batch-count").textContent = String(state.selected.size);
  const btn = $("#btn-batch");
  btn.classList.toggle("btn-primary", state.batch);
  btn.textContent = state.batch ? "完成" : "批量";
}

async function applyBatchTags() {
  openBatchEditor();
}

function openBatchEditor() {
  if (!state.selected.size) { toast("请先选择小说"); return; }
  batchEditing = true;
  editingBook = null;
  editingSeries = state.tagSeries || "";
  editingScope = new Set();
  const count = state.selected.size;
  $("#novel-tag-title").textContent = `批量添加属性 · 已选 ${count} 本`
    + (editingSeries ? ` · ${editingSeries.replace(/\//g, " / ")}` : "");

  const list = $("#novel-tag-list");
  list.innerHTML = "";
  let names = state.tagNames || [];
  if (editingSeries) {
    appendMainTagGroup(list, new Set());
    names = names.filter((name) => name.startsWith(editingSeries + "/"));
  }
  names.forEach((name) => {
    editingScope.add(name);
    addTagOption(name, false);
  });
  $("#novel-tag-new").value = "";
  $("#novel-tag-modal").classList.remove("hidden");
  setTimeout(() => $("#novel-tag-new").focus(), 30);
}
/* ---------------- 属性筛选条 / 编辑弹窗 ---------------- */
function renderTagBar() {
  const bar = $("#novel-tag-bar");
  bar.innerHTML = "";
  if ((state.folders || []).length && state.folder === null) {
    bar.classList.add("hidden");      // 文件夹总览不显示书籍属性筛选
    return;
  }
  const tags = state.tagFolders || [];
  if (!tags.length) {
    bar.classList.add("hidden");
    return;
  }
  bar.classList.remove("hidden");

  const chip = (text, active, onClick) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "shelf-tag-chip" + (active ? " active" : "");
    btn.textContent = text;
    btn.addEventListener("click", onClick);
    return btn;
  };

  if (state.tagSeries) {
    const parent = parentTagPath(state.tagSeries);
    bar.appendChild(chip(parent ? "‹ 上一级" : "‹ 全部属性", false,
      () => setTagSeries(parent)));

    const children = tags.filter((f) => f.parent === state.tagSeries);
    if (!children.length) {
      const empty = document.createElement("span");
      empty.className = "shelf-tag-empty";
      empty.textContent = "还没有子属性";
      bar.appendChild(empty);
    }
    children.forEach((f) => {
      const btn = chip("↳ " + f.name.split("/").pop(), false,
        () => setTagSeries(f.name));
      const n = document.createElement("span");
      n.className = "n";
      n.textContent = String(tagPathCount(f.name));
      btn.appendChild(n);
      bar.appendChild(btn);
    });

    const add = document.createElement("button");
    add.type = "button";
    add.className = "shelf-tag-chip shelf-tag-add";
    add.textContent = "＋ 子属性";
    add.title = `在「${state.tagSeries}」下新建子属性`;
    add.addEventListener("click", () => createChildAttribute(state.tagSeries));
    bar.appendChild(add);

    const shelfBtn = chip("📚 书架模式", false, openShelfMode);
    shelfBtn.title = "把这个属性文件夹布置成木质书架";
    bar.appendChild(shelfBtn);
    return;
  }

  bar.appendChild(chip("全部", !state.tagSeries, () => {
    state.tagSeries = "";
    renderShelf();
  }));
  tags.filter((f) => !f.parent).forEach((f) => {
    const btn = chip("📁 " + f.name, false, () => setTagSeries(f.name));
    const n = document.createElement("span");
    n.className = "n";
    n.textContent = String(tagPathCount(f.name));
    btn.appendChild(n);
    bar.appendChild(btn);
  });
}

function setTagSeries(name) {
  state.tagSeries = name;
  state.tagFilter = "";
  renderShelf();
}

function openShelfMode() {
  if (!state.tagSeries || !state.root) return;
  const inFolder = (state.folders || []).length && state.folder !== null;
  const baseBooks = inFolder
    ? state.books.filter((b) => b.folder === state.folder)
    : state.books;
  const books = baseBooks
    .filter((b) => (b.tags || []).some((t) => isUnderTag(t, state.tagSeries)))
    .map((b) => ({
      rel: b.rel,
      title: b.name.replace(/\.(epub|mobi)$/i, ""),
      sub: "小说",
      meta: b.size_text || "",
      path: b.path,
    }));
  if (!books.length) { toast("这个属性文件夹下还没有小说"); return; }

  state.shelfMode = true;
  state.batch = false;
  state.selected.clear();
  $("#batch-bar").classList.add("hidden");
  $("#novel-tag-bar").classList.add("hidden");
  $("#novel-grid").classList.add("hidden");
  $("#novel-folders").classList.add("hidden");
  $("#btn-batch").classList.add("hidden");
  document.querySelector(".novel-shelf-head").classList.add("hidden");
  document.querySelector(".novel-shelf").classList.add("shelf-mode");
  document.querySelector(".novel-stage").classList.add("shelf-mode");

  ComicPackShelfView.open($("#shelf-view"), {
    kind: "novel",
    root: state.root,
    tag: state.tagSeries,
    books,
    getUrl: "/api/novel/shelf/get",
    saveUrl: "/api/novel/shelf/save",
    coverFor: (book) => "/api/novel/cover?path=" + encodeURIComponent(book.path),
    toast,
    onOpen: (book) => {
      const item = state.books.find((b) => b.rel === book.rel);
      closeShelfMode();
      if (item) openBook(item);
    },
    onExit: closeShelfMode,
  });
}

function closeShelfMode() {
  state.shelfMode = false;
  $("#shelf-view").classList.add("hidden");
  $("#shelf-view").innerHTML = "";
  document.querySelector(".novel-shelf").classList.remove("shelf-mode");
  document.querySelector(".novel-stage").classList.remove("shelf-mode");
  document.querySelector(".novel-shelf-head").classList.remove("hidden");
  $("#novel-tag-bar").classList.remove("hidden");
  $("#novel-grid").classList.remove("hidden");
  $("#btn-batch").classList.remove("hidden");
  renderShelf();
}

function isUnderTag(tag, path) {
  return !!path && (tag === path || tag.startsWith(path + "/"));
}

function visibleTags(tags) {
  const path = state.tagSeries;
  if (!path) return tags || [];
  return (tags || []).filter((t) => !isUnderTag(t, path));
}

function parentTagPath(path) {
  if (!path) return "";
  const idx = path.lastIndexOf("/");
  return idx < 0 ? "" : path.slice(0, idx);
}

function tagPathCount(path) {
  return (state.books || [])
    .filter((b) => (b.tags || []).some((t) => isUnderTag(t, path))).length;
}

async function createChildAttribute(parent) {
  const name = prompt(`在「${parent}」下新建子属性：`);
  if (!name || !name.trim()) return;
  try {
    const r = await post("/api/novel/tags/def", {
      path: state.root,
      name: name.trim(),
      parent,
    });
    if (!r.ok) throw new Error(r.error || "创建失败");
    state.tagFolders = r.tag_folders;
    state.tagNames = r.tag_names;
    renderShelf();
    toast(`已创建子属性：${r.name}`);
  } catch (e) {
    toast(e.message);
  }
}

let editingBook = null;
let editingSeries = "";
let editingScope = new Set();
let batchEditing = false;

function openTagEditor(book) {
  batchEditing = false;
  editingBook = book;
  editingSeries = state.tagSeries || "";
  editingScope = new Set();
  $("#novel-tag-title").textContent = editingSeries
    ? `编辑属性 · ${editingSeries} · ${book.name}`
    : `编辑属性 · ${book.name}`;
  const list = $("#novel-tag-list");
  list.innerHTML = "";
  const current = new Set(book.tags || []);
  if (editingSeries) {
    appendMainTagGroup(list, current);
    const names = (state.tagNames || [])
      .filter((name) => name.startsWith(editingSeries + "/"));
    names.forEach((name) => {
      editingScope.add(name);
      addTagOption(name, current.has(name));
    });
  } else {
    (state.tagNames || []).forEach((name) => addTagOption(name, current.has(name)));
  }
  $("#novel-tag-new").value = "";
  $("#novel-tag-modal").classList.remove("hidden");
  setTimeout(() => $("#novel-tag-new").focus(), 30);
}

/* 子属性编辑时：主属性折叠在顶部，展开后可以补上遗漏的主属性 */
function appendMainTagGroup(list, current) {
  const mains = (state.tagFolders || []).filter((f) => !f.parent);
  if (!mains.length) return;
  const details = document.createElement("details");
  details.className = "tag-group";
  const summary = document.createElement("summary");
  summary.textContent = `主属性（${mains.length}）· 点击展开`;
  details.appendChild(summary);
  const box = document.createElement("div");
  box.className = "tag-main-list";
  mains.forEach((f) => {
    editingScope.add(f.name);
    addTagOption(f.name, current.has(f.name), box);
  });
  details.appendChild(box);
  list.appendChild(details);
}

function addTagOption(name, checked, container) {
  const list = container || $("#novel-tag-list");
  if ([...list.querySelectorAll("input")].some((i) => i.value === name)) return;
  const label = document.createElement("label");
  label.className = "tag-item";
  const cb = document.createElement("input");
  cb.type = "checkbox";
  cb.value = name;
  cb.checked = !!checked;
  const span = document.createElement("span");
  span.textContent = editingSeries ? name.split("/").pop() : name;
  label.append(cb, span);
  list.appendChild(label);
}

function addNewTag() {
  const input = $("#novel-tag-new");
  let name = input.value.trim();
  if (!name) return;
  if (editingSeries && !name.startsWith(editingSeries + "/")) {
    name = editingSeries + "/" + name;
  }
  editingScope.add(name);
  addTagOption(name, true);
  input.value = "";
  input.focus();
}

async function saveTags() {
  if (!state.root) return;

  if (batchEditing) {
    const tags = [...document.querySelectorAll("#novel-tag-list input:checked")]
      .map((i) => i.value);
    if (!tags.length) { toast("请选择或输入要添加的属性"); return; }
    const rels = [...state.selected];
    const series = editingSeries;
    const root = state.root;
    try {
      const r = await post("/api/novel/tags/batch", { path: root, rels, tags });
      if (!r.ok) throw new Error(r.error || "批量添加失败");
      state.batch = false;
      state.selected.clear();
      closeTagEditor();
      await scan(root);
      if (series) { state.tagSeries = series; renderShelf(); }
      toast(`已给 ${rels.length} 本小说添加属性：${tags.map((t) => `【${t}】`).join("")}`);
    } catch (e) {
      toast(e.message);
    }
    return;
  }

  if (!editingBook) return;
  const selected = [...document.querySelectorAll("#novel-tag-list input:checked")]
    .map((i) => i.value);
  let tags = selected;
  if (editingSeries) {
    const keep = (editingBook.tags || [])
      .filter((t) => !editingScope.has(t));
    tags = keep.concat(selected.filter((t) => !keep.includes(t)));
  }
  try {
    const r = await post("/api/novel/tags/set", {
      path: state.root,
      rel: editingBook.rel,
      tags,
    });
    if (!r.ok) throw new Error(r.error || "保存失败");
    editingBook.tags = r.tags;
    state.tagFolders = r.tag_folders;
    state.tagNames = r.tag_names;
    if (state.tagFilter && !r.tag_names.includes(state.tagFilter)) {
      state.tagFilter = "";
    }
    closeTagEditor();
    renderShelf();
    toast(tags.length ? `已保存属性：${tags.map((t) => `【${t}】`).join("")}` : "已清除属性");
  } catch (e) {
    toast(e.message);
  }
}

function closeTagEditor() {
  editingSeries = "";
  editingScope = new Set();
  batchEditing = false;
  $("#novel-tag-modal").classList.add("hidden");
}

function hideDocError() {
  $("#novel-error").classList.add("hidden");
}

/* ---------------- 打开一本书 ---------------- */
async function openBook(book) {
  state.batch = false;
  state.selected.clear();
  $("#batch-bar").classList.add("hidden");
  try {
    const r = await post("/api/novel/open", { path: book.path });
    if (!r.ok) throw new Error(r.error || "打不开这本书");
    state.book = r;
    state.index = savedIndex(r.path);
    $("#book-title").textContent = r.title || r.name;
    $("#book-title").title = r.path;
    $("#book-meta").textContent = (r.format || "").toUpperCase();
    $("#book-meta").classList.remove("hidden");
    $("#novel-empty").classList.add("hidden");
    $("#novel-shelf").classList.add("hidden");
    $("#novel-article").classList.remove("hidden");
    showToc(true);
    $("#btn-shelf").classList.remove("hidden");
    hideDocError();
    renderToc();
    renderChapter();
    applyNovelMode();
    document.body.classList.add("reading-mode");
    ["#btn-view-mode", "#btn-title-toggle", "#btn-tag-toggle"].forEach((id) => {
      const el = $(id);
      if (el) el.classList.add("hidden");
    });
    updateBarHeight();
    showTopbar();
    scheduleTopbarHide(1800);
    document.title = `ComicPack · ${r.title || r.name}`;
  } catch (e) {
    toast(e.message);
    $("#novel-error").textContent = e.message;
    $("#novel-error").classList.remove("hidden");
  }
}

function renderToc() {
  const list = $("#novel-list");
  list.innerHTML = "";
  const chapters = state.book.chapters || [];
  $("#toc-count").textContent = String(chapters.length);
  chapters.forEach((ch, i) => {
    const li = document.createElement("li");
    li.title = ch.title;
    if (i === state.index) li.className = "active";
    const idx = document.createElement("span");
    idx.className = "chapter-idx";
    idx.textContent = String(i + 1);
    const name = document.createElement("span");
    name.className = "chapter-name";
    name.textContent = ch.title;
    li.append(idx, name);
    li.addEventListener("click", () => goTo(i));
    list.appendChild(li);
  });
}

function renderChapter() {
  const chapters = state.book.chapters || [];
  if (!chapters.length) return;
  state.index = Math.max(0, Math.min(state.index, chapters.length - 1));
  $("#novel-article").innerHTML = chapters[state.index].html;
  $("#novel-article").style.fontSize = state.fontSize + "px";
  state.page = 0;
  const stage = document.querySelector(".novel-stage");
  stage.scrollLeft = 0;
  stage.scrollTop = 0;
  if (state.novelMode === "paged") layoutPaged();
  document.querySelectorAll("#novel-list li").forEach((li, i) => {
    li.classList.toggle("active", i === state.index);
  });
  const active = document.querySelector("#novel-list li.active");
  if (active) active.scrollIntoView({ block: "nearest" });
  saveIndex(state.book.path, state.index);
  updateFooter();
}

/* ---------------- 竖屏滚动 / 双页 ---------------- */
function settings() {
  return window.ComicPackSettings ? ComicPackSettings.get() : { gap: 6, novel: "scroll" };
}

function applyNovelMode() {
  const stage = document.querySelector(".novel-stage");
  const art = $("#novel-article");
  const paged = state.novelMode === "paged" && !!state.book;
  stage.classList.toggle("paged", paged);
  art.classList.toggle("paged", paged);
  state.page = 0;
  stage.scrollLeft = 0;
  stage.scrollTop = 0;
  if (paged) layoutPaged();
  updateFooter();
}

function layoutPaged() {
  const stage = document.querySelector(".novel-stage");
  const art = $("#novel-article");
  if (!stage || !art) return;
  const gap = Math.max(0, Math.min(64, Number(settings().gap) || 0));
  const width = stage.clientWidth;
  const height = stage.clientHeight;
  // 栏宽 = 半屏 - 间隙：两栏 + 间隙正好一屏；实际列宽会由浏览器补齐，
  // 所以翻页宽度用「一屏 + 间隙」，正好落在下一栏的起点，不会切掉文字。
  const col = Math.max(200, Math.floor(width / 2 - gap));
  art.style.setProperty("--novel-col", col + "px");
  art.style.setProperty("--reader-gap", gap + "px");
  art.style.height = Math.max(160, height) + "px";

  const oldPad = art.querySelector(".novel-pad-column");
  if (oldPad) oldPad.remove();

  requestAnimationFrame(() => {
    const colNow = Math.floor((stage.clientWidth - gap) / 2);
    const cols = Math.max(1, Math.ceil((stage.scrollWidth + gap) / Math.max(1, colNow + gap)));
    // 列数是奇数时补一个空栏，保证最后一页也是「左内容 + 右空白」，
    // 不会把上一页的最后一栏重复显示一遍。
    if (cols % 2 === 1) {
      const pad = document.createElement("div");
      pad.className = "novel-pad-column";
      art.appendChild(pad);
    }
    requestAnimationFrame(() => {
      state.pageCount = Math.max(1, Math.ceil(stage.scrollWidth / Math.max(1, stage.clientWidth + gap)));
      updateFooter();
    });
  });
}

function pageMetrics() {
  const stage = document.querySelector(".novel-stage");
  const gap = Math.max(0, Math.min(64, Number(settings().gap) || 0));
  const width = Math.max(1, stage.clientWidth);
  const pageWidth = width + gap;
  return {
    stage, width, gap, pageWidth,
    maxScroll: Math.max(0, stage.scrollWidth - width),
    pages: Math.max(1, Math.ceil(stage.scrollWidth / pageWidth)),
  };
}

function pageStep(dir) {
  const m = pageMetrics();
  if (!m.stage.classList.contains("paged")) return;
  const current = Math.round(m.stage.scrollLeft / m.pageWidth);
  const next = current + dir;
  if (next < 0) { goTo(state.index - 1); return; }
  if (next >= m.pages) { goTo(state.index + 1); return; }
  state.page = next;
  m.stage.scrollTo({
    left: Math.min(next * m.pageWidth, m.maxScroll),
    behavior: "smooth",
  });
  updateFooter();
}

function goTo(i) {
  if (!state.book) return;
  const max = state.book.chapters.length - 1;
  state.index = Math.max(0, Math.min(i, max));
  renderChapter();
}

function updateFooter() {
  if (!state.book) {
    $("#novel-progress").textContent = "未打开小说";
    return;
  }
  const total = state.book.chapters.length;
  let text = `第 ${state.index + 1} / ${total} 章`;
  if (state.novelMode === "paged") {
    text += ` · 第 ${Math.max(1, state.page + 1)} / ${state.pageCount} 页`;
  }
  if (state.pure) text += " · 纯净模式";
  $("#novel-progress").textContent = text;
  recordHistorySoon();
}

/* ---------------- 历史记录 ---------------- */
let historyTimer = null;

function recordHistory() {
  if (!window.ComicPackHistory || !state.book) return;
  const book = state.book;
  const total = book.chapters.length;
  const chapter = state.index + 1;
  let progress = `第 ${chapter} / ${total} 章`;
  if (state.novelMode === "paged") {
    progress += ` · 第 ${Math.max(1, state.page + 1)} / ${state.pageCount} 页`;
  }
  const root = state.root || "";
  const href = root
    ? "/novel?path=" + encodeURIComponent(root) + "&book=" + encodeURIComponent(book.path)
    : "/novel?path=" + encodeURIComponent(book.path);
  ComicPackHistory.add({
    type: "novel",
    path: book.path,
    title: book.title || book.name,
    sub: book.author || "",
    cover: "/api/novel/cover?path=" + encodeURIComponent(book.path),
    href,
    progress,
    chapter,
    chapterTotal: total,
    page: state.novelMode === "paged" ? state.page + 1 : 0,
  });
}

function recordHistorySoon() {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(recordHistory, 400);
}

window.addEventListener("pagehide", recordHistory);
window.addEventListener("beforeunload", recordHistory);

/* ---------------- 进度记忆 ---------------- */
function progressMap() {
  try { return JSON.parse(localStorage.getItem(LS_PROGRESS) || "{}"); }
  catch (e) { return {}; }
}
function savedIndex(path) {
  const n = progressMap()[path];
  return Number.isInteger(n) ? n : 0;
}
function saveIndex(path, index) {
  const map = progressMap();
  map[path] = index;
  localStorage.setItem(LS_PROGRESS, JSON.stringify(map));
}

/* ---------------- 字号 ---------------- */
function setFont(size) {
  state.fontSize = Math.max(14, Math.min(28, size));
  localStorage.setItem(LS_FONT, String(state.fontSize));
  $("#font-label").textContent = String(state.fontSize);
  $("#novel-article").style.fontSize = state.fontSize + "px";
}

/* ---------------- 纯净模式 ---------------- */
function setPure(on) {
  state.pure = on;
  document.body.classList.toggle("pure", on);
  $("#btn-exit-pure").classList.toggle("hidden", !on);
  $("#btn-pure").classList.toggle("active", on);
  if (on) clearTimeout(topbarHideTimer);
  else {
    showTopbar();
    if (state.book) scheduleTopbarHide(1500);
  }
  updateFooter();
}

function closePopovers() {
  $("#more-menu").classList.add("hidden");
}

/* ---------------- 绑定 ---------------- */
$("#btn-open-dir").addEventListener("click", browse);
$("#btn-empty-open").addEventListener("click", browse);
$("#btn-scan").addEventListener("click", () => scan());
$("#path").addEventListener("keydown", (e) => { if (e.key === "Enter") scan(); });

$("#btn-toc-hide").addEventListener("click", () => showToc(false));
$("#toc-handle").addEventListener("click", () => showToc(true));
$("#btn-shelf").addEventListener("click", showShelf);
$("#btn-folder-back").addEventListener("click", () => {
  state.folder = null;
  state.tagFilter = "";
  renderShelf();
});

$("#btn-font-up").addEventListener("click", () => setFont(state.fontSize + 1));
$("#btn-font-down").addEventListener("click", () => setFont(state.fontSize - 1));

/* 书库顶栏：封面/文字视图、封面文字、属性显示 */
function refreshViewButtons() {
  if (!window.ComicPackSettings) return;
  const s = ComicPackSettings.get();
  $("#btn-view-mode").classList.toggle("active", s.viewMode === "list");
  $("#btn-title-toggle").classList.toggle("active", !!s.hideTitles);
  $("#btn-tag-toggle").classList.toggle("active", !!s.hideTags);
}
$("#btn-view-mode").addEventListener("click", () => {
  const s = ComicPackSettings.get();
  ComicPackSettings.set({ viewMode: s.viewMode === "list" ? "cover" : "list" });
});
$("#btn-title-toggle").addEventListener("click", () => {
  const s = ComicPackSettings.get();
  ComicPackSettings.set({ hideTitles: !s.hideTitles });
});
$("#btn-tag-toggle").addEventListener("click", () => {
  const s = ComicPackSettings.get();
  ComicPackSettings.set({ hideTags: !s.hideTags });
});
window.addEventListener("comicpack:settings", refreshViewButtons);
refreshViewButtons();

/* 批量添加属性 */
$("#btn-batch").addEventListener("click", () => {
  state.batch = !state.batch;
  state.selected.clear();
  renderShelf();
});
$("#batch-tag").addEventListener("click", applyBatchTags);
$("#batch-cancel").addEventListener("click", () => {
  state.batch = false;
  state.selected.clear();
  renderShelf();
});

$("#btn-pure").addEventListener("click", () => setPure(true));
$("#btn-exit-pure").addEventListener("click", () => setPure(false));

/* 属性编辑弹窗 */
$("#novel-tag-close").addEventListener("click", closeTagEditor);
$("#novel-tag-cancel").addEventListener("click", closeTagEditor);
$("#novel-tag-save").addEventListener("click", saveTags);
$("#novel-tag-add").addEventListener("click", addNewTag);
$("#novel-tag-new").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); addNewTag(); }
});
$("#novel-tag-modal").addEventListener("click", (e) => {
  if (e.target === $("#novel-tag-modal")) closeTagEditor();
});

/* 顶栏「更多」菜单 */
$("#btn-more").addEventListener("click", (e) => {
  e.stopPropagation();
  const menu = $("#more-menu");
  const open = menu.classList.contains("hidden");
  closePopovers();
  if (open) menu.classList.remove("hidden");
  showTopbar();
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".more")) closePopovers();
});
$("#more-menu").addEventListener("click", closePopovers);

document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
  if (e.key === "Escape") {
    if (!$("#novel-tag-modal").classList.contains("hidden")) { closeTagEditor(); return; }
    if (!$("#more-menu").classList.contains("hidden")) { closePopovers(); return; }
    setPure(false);
    return;
  }
  if (!state.book) return;
  const paged = state.novelMode === "paged";
  if (e.key === "ArrowRight") {
    e.preventDefault();
    if (paged) pageStep(1); else goTo(state.index + 1);
  } else if (e.key === "ArrowLeft") {
    e.preventDefault();
    if (paged) pageStep(-1); else goTo(state.index - 1);
  } else if (e.key === "+" || e.key === "=") { e.preventDefault(); setFont(state.fontSize + 1); }
  else if (e.key === "-") { e.preventDefault(); setFont(state.fontSize - 1); }
});

$("#btn-quit").addEventListener("click", () => ComicPackShutdown());

/* ---------------- 双页模式的滚动 / 尺寸 ---------------- */
let wheelLock = 0;

const novelStage = document.querySelector(".novel-stage");
novelStage.addEventListener("wheel", (e) => {
  if (state.novelMode !== "paged" || !state.book) return;
  if (Math.abs(e.deltaY) < 8) return;
  e.preventDefault();
  const now = Date.now();
  if (now - wheelLock < 240) return;
  wheelLock = now;
  pageStep(e.deltaY > 0 ? 1 : -1);
}, { passive: false });

novelStage.addEventListener("scroll", () => {
  if (state.novelMode !== "paged" || !state.book) return;
  const m = pageMetrics();
  state.page = Math.min(m.pages - 1, Math.round(novelStage.scrollLeft / m.pageWidth));
  state.pageCount = m.pages;
  updateFooter();
}, { passive: true });

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.novelMode === "paged" && state.book) layoutPaged();
  }, 150);
});

window.addEventListener("comicpack:settings", (e) => {
  state.novelMode = e.detail && e.detail.novel === "paged" ? "paged" : "scroll";
  if (state.book) applyNovelMode();
  else updateFooter();
});

/* ---------------- 初始化 ---------------- */
(function init() {
  setFont(Number(localStorage.getItem(LS_FONT)) || 18);
  renderShelf();
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get("path");
  const wantedBook = params.get("book");
  const saved = localStorage.getItem(LS_ROOT);
  const start = fromUrl || saved;
  if (start) {
    $("#path").value = start;
    scan(start).then(() => {
      if (!wantedBook) return;
      const book = state.books.find((b) => b.path === wantedBook);
      if (book) openBook(book);
    });
  }
})();
