/* ComicPack — 阅读器（原生 JS，无框架）
 *
 * 三种阅读模式：
 *   single  单页翻页
 *   double  双页并排（两页之间留缝，可设置封面单独）
 *   scroll  竖屏连续滚动（条漫/长图）
 */

const $ = (sel) => document.querySelector(sel);

const state = {
  sid: null,
  path: "",
  name: "",
  folder: "",
  pages: [],
  pagesAll: [],
  offset: 0,
  skip: 0,
  index: 0,
  mode: "single",      // single | double | scroll
  coverSolo: true,     // 双页模式下第 1 页单独显示
  fit: "page",         // page | width | actual
  zoom: 1,
  libraryPath: null,
  scrollBuiltFor: null,
  chapters: [],
  chapterIndex: -1,
  sidebarOpen: true,
  shelf: null,          // {path, name, items, count, folders, tag_names, tag_folders}
  shelfPage: 1,
  tagFilter: "",
  tagSeries: "",
  shelfMode: false,
  batch: false,
  selected: new Set(),
  view: "empty",        // empty | shelf | reading
  wheelAt: 0,
  lastScroll: 0,
};

const SHELF_PER_PAGE = 25;
const DEFAULT_COVER = "/static/cover-default.svg";

/* 顶栏自动隐藏（只在阅读中） */
let topbarHideTimer = null;
let lastMouseY = 9999;

/* ---------------- 历史记录 ---------------- */
let historyTimer = null;

function recordHistory() {
  if (!window.ComicPackHistory || !state.path || !state.pages.length) return;
  const total = state.pages.length;
  const page = Math.min(total, state.index + 1);
  const chapterTotal = state.chapters.length;
  const series = chapterTotal > 1 && state.chapterIndex >= 0;
  const folder = state.folder || "";
  const seriesName = folder
    ? (folder.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || state.name)
    : state.name;

  // 同一部漫画（同一文件夹里的多话）只留一条记录，键用文件夹而不是每一话的文件路径
  const key = series && folder ? "series:" + folder : state.path;
  const sub = series ? `共 ${chapterTotal} 话` : "";
  const progress = series
    ? `第 ${state.chapterIndex + 1} / ${chapterTotal} 话 · 第 ${page} / ${total} 页`
    : `第 ${page} / ${total} 页`;

  const entry = {
    type: "comic",
    path: key,
    chapterPath: state.path,
    title: series ? seriesName : state.name,
    sub,
    cover: "/api/library/cover?path=" + encodeURIComponent(state.path),
    href: "/reader?path=" + encodeURIComponent(state.path) + "&page=" + page,
    progress,
    page,
    total,
    chapter: series ? state.chapterIndex + 1 : 0,
    chapterTotal: series ? chapterTotal : 0,
  };
  ComicPackHistory.add(entry);

  // 旧版本按每一话的文件路径记录 / 收藏，读这部漫画时顺手合并掉
  if (series && folder) {
    const chapterPaths = state.chapters.map((c) => c.path);
    const oldFavorites = chapterPaths.filter((p) => ComicPackHistory.isFavorite("comic", p));
    ComicPackHistory.removeMany("comic", chapterPaths);
    if (oldFavorites.length) {
      oldFavorites.forEach((p) => ComicPackHistory.toggleFavorite({ type: "comic", path: p }));
      if (!ComicPackHistory.isFavorite("comic", key)) ComicPackHistory.toggleFavorite(entry);
    }
  }
}

function recordHistorySoon() {
  clearTimeout(historyTimer);
  historyTimer = setTimeout(recordHistory, 400);
}

window.addEventListener("pagehide", recordHistory);
window.addEventListener("beforeunload", recordHistory);

const ZOOM_STEP = 1.25;
const ZOOM_MIN = 0.1;
const ZOOM_MAX = 8;
const PRELOAD_KEEP = 6;
let SPREAD_GAP = 6;
if (window.ComicPackSettings) {
  const s = ComicPackSettings.get();
  SPREAD_GAP = Math.max(0, Math.min(64, Number(s.gap) || 0));
  state.skip = Math.max(0, Math.min(30, Number(s.skip) || 0));
}
window.addEventListener("comicpack:settings", (e) => {
  SPREAD_GAP = Math.max(0, Math.min(64, Number(e.detail && e.detail.gap) || 0));
  document.documentElement.style.setProperty("--reader-gap", SPREAD_GAP + "px");
  if (state.pages.length) applySizing();
  const skip = Math.max(0, Math.min(30, Number(e.detail && e.detail.skip) || 0));
  if (skip !== state.skip) {
    state.skip = skip;
    if (state.pagesAll.length) applySkip(true);
  }
});

/* ---------------- 工具 ---------------- */
function humanSize(n) {
  n = Number(n) || 0;
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++; }
  return (i === 0 ? n.toFixed(0) : n.toFixed(1)) + " " + units[i];
}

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

function posKey(path) { return "comicpack.read.pos." + path; }

function pageUrl(i) { return `/api/reader/page/${state.sid}/${i + (state.offset || 0)}`; }

function parentOf(p) {
  const norm = String(p || "").replace(/[\\/]+$/, "");
  const i = Math.max(norm.lastIndexOf("\\"), norm.lastIndexOf("/"));
  if (i < 0) return "";
  const parent = norm.slice(0, i);
  return parent.length <= 2 ? (parent ? parent + "\\" : "") : parent;
}

/* ---------------- 选择弹窗（文件夹 + cbz 一起列） ---------------- */
const picker = { mode: "file", path: "", parent: "" };

function openDialog(mode) {
  picker.mode = mode === "folder" ? "folder" : "file";
  $("#picker-title").textContent = picker.mode === "folder" ? "打开文件夹" : "打开 cbz";
  $("#picker-select").classList.toggle("hidden", picker.mode !== "folder");
  $("#picker").classList.remove("hidden");

  const start = state.path ? parentOf(state.path)
    : (localStorage.getItem("comicpack.picker") || "");
  loadPicker(start);
}

function closePicker() {
  $("#picker").classList.add("hidden");
}

async function loadPicker(path) {
  try {
    const r = await post("/api/reader/list", { path: path || "" });
    if (!r.ok) { toast(r.error || "无法读取目录"); return; }
    picker.path = r.path;
    picker.parent = r.parent;
    $("#picker-input").value = r.path;
    if (r.path) localStorage.setItem("comicpack.picker", r.path);
    renderPickerRoots(r.roots || []);
    renderPickerEntries(r);
    $("#picker-up").disabled = !r.parent;
    $("#picker-select").disabled = !r.path;
    $("#picker-hint").textContent = r.path
      ? `${r.dir_count} 个文件夹 · ${r.file_count} 个 cbz`
      : "选一个磁盘开始";
  } catch (e) {
    toast(e.message);
  }
}

function renderPickerRoots(roots) {
  const box = $("#picker-roots");
  box.innerHTML = "";
  roots.forEach((root) => {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "chip";
    btn.textContent = root.name;
    btn.title = root.path;
    btn.addEventListener("click", () => loadPicker(root.path));
    box.appendChild(btn);
  });
}

function renderPickerEntries(r) {
  const list = $("#picker-list");
  list.innerHTML = "";
  if (!r.entries.length) {
    const li = document.createElement("li");
    li.className = "picker-empty";
    li.textContent = r.path ? "这里没有子文件夹，也没有 cbz / zip 文件" : "选择上面的磁盘开始";
    list.appendChild(li);
    return;
  }
  r.entries.forEach((entry) => {
    const li = document.createElement("li");
    const icon = document.createElement("span");
    icon.className = "pick-icon";
    icon.textContent = entry.kind === "dir" ? "📁" : "📦";

    const name = document.createElement("span");
    name.className = "pick-name";
    name.textContent = entry.name;
    name.title = entry.path;

    const meta = document.createElement("span");
    meta.className = "pick-meta";
    meta.textContent = entry.kind === "dir" ? "" : (entry.bytes_text || "");

    li.append(icon, name, meta);
    li.addEventListener("click", () => {
      if (entry.kind === "dir") {
        loadPicker(entry.path);
      } else {
        closePicker();
        openPath(entry.path);
      }
    });
    list.appendChild(li);
  });
}

async function openPath(path, preferImages) {
  setBusy(true, true);
  try {
    const r = await post("/api/reader/open", { path, prefer_images: !!preferImages });
    if (!r.ok) throw new Error(r.error || "打开失败");
    if (r.kind === "library") {
      await loadShelf(r.path);
      return;
    }
    await openDoc(r);
  } catch (e) {
    toast(e.message);
  } finally {
    setBusy(false, true);
  }
}

async function openDoc(r) {
  if (state.sid) post("/api/reader/close/" + state.sid, {}).catch(() => {});

  state.sid = r.id;
  state.path = r.path;
  state.name = r.name;
  state.folder = r.folder || "";
  state.pagesAll = r.pages || [];
  state.pages = state.pagesAll;
  state.offset = 0;
  state.index = 0;
  applySkip(false);
  state.scrollBuiltFor = null;
  state.chapters = r.chapters || [];
  state.chapterIndex = typeof r.chapter_index === "number" ? r.chapter_index : -1;

  const total = state.pages.length;
  $("#doc-name").textContent = r.name;
  $("#doc-name").title = r.path;
  $("#page-total").textContent = String(total);
  $("#slider").max = String(Math.max(1, total));
  $("#scroll").innerHTML = "";

  document.title = r.name + " · ComicPack";
  localStorage.setItem("comicpack.read.last", r.path);

  // 从地址栏读 page / mode（打开时就取，之后会重写 URL）
  const here = new URLSearchParams(location.search);
  const asked = parseInt(here.get("page") || "", 10);
  const keepMode = here.get("mode");
  const nextUrl = new URLSearchParams({ path: r.path });
  if (keepMode) nextUrl.set("mode", keepMode);
  history.replaceState(null, "", "/reader?" + nextUrl.toString());

  $("#empty").classList.add("hidden");
  $("#shelf").classList.add("hidden");
  renderView();
  renderChapters();
  updateDocBadge();
  setView("reading");

  const saved = parseInt(localStorage.getItem(posKey(r.path)) || "0", 10) || 0;
  const start = total
    ? (Number.isFinite(asked) && asked > 0
        ? Math.min(asked - 1, total - 1)
        : Math.min(Math.max(saved, 0), total - 1))
    : 0;
  await goTo(start, true);
  recordHistorySoon();
}

/* ---------------- 跳过前几张图 ---------------- */
function applySkip(rebuild) {
  const all = state.pagesAll || [];
  const max = Math.max(0, all.length - 1);
  const skip = Math.max(0, Math.min(max, Number(state.skip) || 0));
  state.offset = skip;
  const before = state.index;
  state.pages = all.slice(skip);
  state.index = Math.min(before, Math.max(0, state.pages.length - 1));
  if (!rebuild || !state.sid) return;
  state.scrollBuiltFor = null;
  $("#scroll").innerHTML = "";
  renderView();
  goTo(state.index, true);
}

/* ---------------- 书架（封面墙） ---------------- */
function shelfPageFor(path) {
  const saved = parseInt(localStorage.getItem("comicpack.shelf.page." + path) || "1", 10);
  return Number.isFinite(saved) && saved > 0 ? saved : 1;
}

function shelfPageCount() {
  const n = shelfVisibleItems().length;
  return Math.max(1, Math.ceil(n / SHELF_PER_PAGE));
}

/* 按属性筛选后的卡片列表；进入某个属性文件夹时包含所有下级子属性 */
function tagFolders() {
  return (state.shelf && state.shelf.tag_folders) || [];
}

function childTagNames(parent) {
  return tagFolders().filter((f) => f.parent === parent).map((f) => f.name);
}

function isUnderTag(tag, path) {
  return !!path && (tag === path || tag.startsWith(path + "/"));
}

function shelfVisibleItems() {
  const shelf = state.shelf;
  if (!shelf) return [];
  if (!state.tagSeries) return shelf.items;
  return shelf.items.filter((it) =>
    (it.tags || []).some((t) => isUnderTag(t, state.tagSeries)));
}

/* 进入属性文件夹后，卡片上不再显示与当前文件夹相关的属性 */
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
  const items = (state.shelf && state.shelf.items) || [];
  return items.filter((it) =>
    (it.tags || []).some((t) => isUnderTag(t, path))).length;
}

async function loadShelf(path) {
  closePicker();
  setBusy(true, true);
  try {
    const r = await post("/api/library/scan", { path });
    if (!r.ok) throw new Error(r.error || "扫描失败");
    if (r.kind === "book") {                 // 选中的本身就是一本
      await openPath(r.path);
      return;
    }
    state.shelf = {
      path: r.path,
      name: r.name,
      items: r.items || [],
      count: r.count || 0,
      chapters: r.chapters || 0,
      folders: r.folders || 0,
      tag_names: r.tag_names || [],
      tag_folders: r.tag_folders || [],
    };
    state.tagFilter = "";
    state.tagSeries = "";
    state.shelfPage = shelfPageFor(r.path);
    openShelfView();
  } catch (e) {
    toast(e.message);
  } finally {
    setBusy(false, true);
  }
}

function openShelfView() {
  if (state.shelfMode) closeShelfMode();
  if (state.sid) {
    post("/api/reader/close/" + state.sid, {}).catch(() => {});
    state.sid = null;
  }
  state.pages = [];
  state.pagesAll = [];
  state.offset = 0;
  state.index = 0;
  state.folder = "";
  state.chapters = [];
  state.chapterIndex = -1;
  state.scrollBuiltFor = null;

  updateSidebarVisibility();
  $("#canvas").classList.add("hidden");
  $("#scroll").classList.add("hidden");
  $("#empty").classList.add("hidden");
  $("#shelf").classList.remove("hidden");
  $("#cover-solo-wrap").classList.add("hidden");

  renderShelf();
  setView("shelf");
  history.replaceState(null, "", "/reader?path=" + encodeURIComponent(state.shelf.path));
}

function setView(view) {
  state.view = view;
  $("#btn-shelf").classList.toggle("hidden", view !== "reading" || !state.shelf);
  const shelfTools = view !== "reading" && !!state.shelf;
  ["#btn-view-mode", "#btn-title-toggle", "#btn-tag-toggle"].forEach((id) => {
    const el = $(id);
    if (el) el.classList.toggle("hidden", !shelfTools);
  });
  const reading = view === "reading";
  document.body.classList.toggle("reading-mode", reading);
  if (reading) {
    updateBarHeight();
    showTopbar();
    scheduleTopbarHide(1800);
  } else {
    clearTimeout(topbarHideTimer);
    showTopbar();
  }
}

/* ---------------- 顶栏自动隐藏（类似任务栏） ---------------- */
function topbarBlocked() {
  const selectors = ["#picker", "#tag-modal", "#settings-modal", "#more-menu", "#zoom-menu"];
  return selectors.some((sel) => {
    const el = document.querySelector(sel);
    return el && !el.classList.contains("hidden");
  });
}

function updateBarHeight() {
  const bar = document.querySelector(".topbar");
  if (bar) document.documentElement.style.setProperty("--bar-h", bar.offsetHeight + "px");
}

function showTopbar() {
  if (!document.body.classList.contains("bar-hidden")) return;
  document.body.classList.remove("bar-hidden");
  window.dispatchEvent(new Event("comicpack:bar"));
}

function scheduleTopbarHide(delay = 1400) {
  clearTimeout(topbarHideTimer);
  topbarHideTimer = setTimeout(() => {
    if (!document.body.classList.contains("reading-mode")) return;
    if (topbarBlocked()) { scheduleTopbarHide(1200); return; }
    const bar = document.querySelector(".topbar");
    const h = bar ? bar.getBoundingClientRect().height : 0;
    if (lastMouseY <= h + 6) { scheduleTopbarHide(1200); return; }   // 鼠标还停在顶栏附近
    document.body.classList.add("bar-hidden");
    window.dispatchEvent(new Event("comicpack:bar"));
  }, delay);
}

window.addEventListener("comicpack:bar", () => {
  if (state.pages.length) applySizing();
});

window.addEventListener("resize", updateBarHeight);

window.addEventListener("mousemove", (e) => {
  lastMouseY = e.clientY;
  if (!document.body.classList.contains("reading-mode")) return;
  if (e.clientY <= 8) {                 // 鼠标碰到屏幕顶端 → 滑出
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

function closePopovers() {
  $("#more-menu").classList.add("hidden");
  $("#zoom-menu").classList.add("hidden");
}

function renderShelf() {
  if (state.shelfMode) return;
  const shelf = state.shelf;
  if (!shelf) return;

  const items = shelfVisibleItems();
  const pages = shelfPageCount();
  state.shelfPage = Math.min(Math.max(1, state.shelfPage), pages);
  const start = (state.shelfPage - 1) * SHELF_PER_PAGE;
  const slice = items.slice(start, start + SHELF_PER_PAGE);

  $("#shelf-title").textContent = (shelf.name || shelf.path)
    + (state.tagSeries ? ` · ${state.tagSeries.replace(/\//g, " / ")}` : "");
  $("#shelf-title").title = shelf.path;
  $("#shelf-count").textContent = shelf.count ? `${shelf.count} 本` : "";

  $("#doc-name").textContent = "书架 · " + (shelf.name || "");
  $("#doc-name").title = shelf.path;
  setDocBadge(shelf.chapters ? `共 ${shelf.chapters} 话` : "", true);
  $("#page-meta").textContent = state.tagSeries
    ? `属性「${state.tagSeries.replace(/\//g, " / ")}」· ${items.length} 本`
    : (shelf.count ? `${shelf.count} 本 · 共 ${pages} 页`
                   : "这个文件夹（含子文件夹）里没有 cbz / zip");
  $("#page-total").textContent = "0";
  $("#page-input").value = "";

  renderTagBar();

  const grid = $("#shelf-grid");
  grid.innerHTML = "";
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "shelf-empty";
    empty.textContent = state.tagSeries
      ? `「${state.tagSeries.replace(/\//g, " / ")}」下还没有漫画。`
      : "这里没有 cbz / zip。可以换个文件夹，或先把图片打包成 cbz。";
    grid.appendChild(empty);
  } else {
    const frag = document.createDocumentFragment();
    if (!state.batch && state.shelfPage === 1 && !state.tagSeries) {
      (shelf.tag_folders || []).filter((f) => !f.parent).forEach((f) => {
        frag.appendChild(folderCard(f.name, tagPathCount(f.name), () => setTagSeries(f.name)));
      });
    }
    slice.forEach((item) => frag.appendChild(bookCard(item)));
    grid.appendChild(frag);
  }

  updateBatchBar();

  $("#shelf-page-info").textContent = `第 ${state.shelfPage} / ${pages} 页`;
  $("#btn-page-prev").disabled = state.shelfPage <= 1;
  $("#btn-page-next").disabled = state.shelfPage >= pages;

  // 记住这个文件夹看到第几页，下次回来/刷新都停在原处
  localStorage.setItem("comicpack.shelf.page." + shelf.path, String(state.shelfPage));
  $("#stage").scrollTop = 0;
}

/* ---------------- 属性（标签） ---------------- */
function renderTagBar() {
  const bar = $("#shelf-tag-bar");
  const tags = tagFolders();
  bar.innerHTML = "";
  if (!tags.length) { bar.classList.add("hidden"); return; }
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

  bar.appendChild(chip("全部", !state.tagSeries, clearTagSeries));
  tags.filter((f) => !f.parent).forEach((f) => {
    const btn = chip(f.name, false, () => setTagSeries(f.name));
    const n = document.createElement("span");
    n.className = "n";
    n.textContent = String(tagPathCount(f.name));
    btn.appendChild(n);
    bar.appendChild(btn);
  });
}

async function createChildAttribute(parent) {
  const name = prompt(`在「${parent}」下新建子属性：`);
  if (!name || !name.trim()) return;
  try {
    const r = await post("/api/library/tags/def", {
      path: state.shelf.path,
      name: name.trim(),
      parent,
    });
    if (!r.ok) throw new Error(r.error || "创建失败");
    state.shelf.tag_folders = r.tag_folders;
    state.shelf.tag_names = r.tag_names;
    renderShelf();
    toast(`已创建子属性：${r.name}`);
  } catch (e) {
    toast(e.message);
  }
}

function setTagSeries(name) {
  state.tagSeries = name;
  state.tagFilter = "";
  state.shelfPage = 1;
  renderShelf();
}

function openShelfMode() {
  if (!state.tagSeries || !state.shelf) return;
  const stripExt = (name) => String(name || "").replace(/\.(cbz|zip|epub|mobi)$/i, "");
  const books = shelfVisibleItems().map((item) => {
    const first = (item.chapters && item.chapters[0])
      ? stripExt(item.chapters[0].name) : "";
    const count = item.count || 1;
    const subBits = ["第 1 话"];
    if (count > 1) subBits.push(`共 ${count} 话`);
    const metaBits = [];
    if (item.dir) metaBits.push(item.dir);
    if (count > 1) metaBits.push(`${count} 话`);
    if (item.size_text) metaBits.push(item.size_text);
    return {
      rel: item.rel,
      title: stripExt(item.name),
      sub: subBits.join(" · "),
      meta: metaBits.join(" · "),
      chapter: first,
      path: item.path,
      coverPath: item.cover_path || item.path,
    };
  });
  if (!books.length) { toast("这个属性文件夹下还没有漫画"); return; }

  state.shelfMode = true;
  state.batch = false;
  state.selected.clear();
  $("#batch-bar").classList.add("hidden");
  $("#shelf-tag-bar").classList.add("hidden");
  $("#shelf-grid").classList.add("hidden");
  $(".shelf-pager").classList.add("hidden");
  $(".shelf-head").classList.add("hidden");
  $("#btn-batch").classList.add("hidden");

  ComicPackShelfView.open($("#shelf-view"), {
    kind: "comic",
    root: state.shelf.path,
    tag: state.tagSeries,
    books,
    getUrl: "/api/library/shelf/get",
    saveUrl: "/api/library/shelf/save",
    coverFor: (book) => "/api/library/cover?path="
      + encodeURIComponent(book.coverPath || book.path),
    toast,
    onOpen: (book) => {
      const item = state.shelf.items.find((i) => i.rel === book.rel);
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
  $("#shelf-tag-bar").classList.remove("hidden");
  $("#shelf-grid").classList.remove("hidden");
  $(".shelf-pager").classList.remove("hidden");
  $(".shelf-head").classList.remove("hidden");
  $("#btn-batch").classList.remove("hidden");
  renderShelf();
}

function clearTagSeries() {
  state.tagSeries = "";
  state.tagFilter = "";
  state.shelfPage = 1;
  renderShelf();
}

function setTagFilter(name) {
  state.tagFilter = state.tagFilter === name ? "" : name;
  state.shelfPage = 1;
  renderShelf();
}

function clearTagFilter() {
  state.tagFilter = "";
  state.tagSeries = "";
  state.shelfPage = 1;
  renderShelf();
}

function folderCard(name, count, onClick) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "shelf-card shelf-folder-card";

  const box = document.createElement("div");
  box.className = "shelf-cover shelf-folder-cover";
  box.textContent = "📁";

  const label = document.createElement("div");
  label.className = "shelf-name";
  label.textContent = name;

  const meta = document.createElement("div");
  meta.className = "shelf-meta";
  meta.textContent = `${count} 本`;

  card.append(box, label, meta);
  card.addEventListener("click", onClick);
  return card;
}

function bookCard(item) {
  const card = document.createElement("button");
  card.type = "button";
  card.className = "shelf-card";
  const tags = visibleTags(item.tags || []);
  card.title = (item.rel || item.name)
    + (tags.length ? "　" + tags.map((t) => `【${t}】`).join("") : "");

  const coverBox = document.createElement("div");
  coverBox.className = "shelf-cover";

  const img = document.createElement("img");
  img.loading = "lazy";
  img.decoding = "async";
  img.alt = item.name;
  img.onerror = () => { img.onerror = null; img.src = DEFAULT_COVER; };
  const coverPath = item.cover_path || item.path;
  img.src = item.cover
    ? "/api/library/cover?path=" + encodeURIComponent(coverPath)
    : DEFAULT_COVER;
  coverBox.appendChild(img);

  const edit = document.createElement("span");
  edit.className = "shelf-tag-btn";
  edit.textContent = "🏷";
  edit.title = "编辑属性（左键）";
  edit.addEventListener("click", (e) => {
    e.stopPropagation();
    openTagEditor(item);
  });
  if (!state.batch) coverBox.appendChild(edit);

  const name = document.createElement("div");
  name.className = "shelf-name";
  name.textContent = item.name;

  const meta = document.createElement("div");
  meta.className = "shelf-meta";
  const bits = [];
  if (item.dir) bits.push(item.dir);
  if (item.count > 1) bits.push(`${item.count} 话`);
  bits.push(item.size_text);
  meta.textContent = bits.join(" · ");

  const badge = item.count > 1 ? document.createElement("span") : null;
  if (badge) {
    badge.className = "shelf-badge";
    badge.textContent = String(item.count);
    badge.title = `共 ${item.count} 话`;
    coverBox.appendChild(badge);
  }

  card.append(coverBox, name);
  if (tags.length) {
    const tagLine = document.createElement("div");
    tagLine.className = "shelf-tag-line";
    tags.forEach((t) => {
      const chip = document.createElement("span");
      chip.className = "shelf-tag";
      chip.textContent = `【${t}】`;
      tagLine.appendChild(chip);
    });
    card.appendChild(tagLine);
  }
  card.appendChild(meta);

  if (state.batch) {
    const check = document.createElement("span");
    check.className = "batch-check";
    check.textContent = state.selected.has(item.rel) ? "✓" : "";
    card.insertBefore(check, card.firstChild);
    card.classList.toggle("selected", state.selected.has(item.rel));
    card.addEventListener("click", (e) => {
      e.preventDefault();
      toggleBatchItem(item.rel, card);
    });
    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (!state.selected.size) { toast("请先选择要批量添加的漫画"); return; }
      openBatchEditor();
    });
  } else {
    card.addEventListener("click", () => openBook(item));
    card.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      openTagEditor(item);
    });
  }
  return card;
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
  if (!state.selected.size) { toast("请先选择漫画"); return; }
  batchEditing = true;
  editingItem = null;
  editingSeries = state.tagSeries || "";
  editingScope = new Set();
  const count = state.selected.size;
  $("#tag-modal-title").textContent = `批量添加属性 · 已选 ${count} 本`
    + (editingSeries ? ` · ${editingSeries.replace(/\//g, " / ")}` : "");

  const list = $("#tag-list");
  list.innerHTML = "";
  let names = (state.shelf && state.shelf.tag_names) || [];
  if (editingSeries) {
    appendMainTagGroup(list, new Set());
    names = names.filter((name) => name.startsWith(editingSeries + "/"));
  }
  names.forEach((name) => {
    editingScope.add(name);
    addTagOption(name, false);
  });
  $("#tag-new").value = "";
  $("#tag-modal").classList.remove("hidden");
  setTimeout(() => $("#tag-new").focus(), 30);
}

/* ---------------- 属性编辑弹窗 ---------------- */
let editingItem = null;
let editingSeries = "";
let editingScope = new Set();
let batchEditing = false;

function openTagEditor(item) {
  batchEditing = false;
  editingItem = item;
  editingSeries = state.tagSeries || "";
  editingScope = new Set();
  $("#tag-modal-title").textContent = editingSeries
    ? `编辑属性 · ${editingSeries} · ${item.name}`
    : `编辑属性 · ${item.name}`;
  const list = $("#tag-list");
  list.innerHTML = "";
  const current = new Set(item.tags || []);
  if (editingSeries) {
    appendMainTagGroup(list, current);
    const names = ((state.shelf && state.shelf.tag_names) || [])
      .filter((name) => name.startsWith(editingSeries + "/"));
    names.forEach((name) => {
      editingScope.add(name);
      addTagOption(name, current.has(name));
    });
  } else {
    const names = (state.shelf && state.shelf.tag_names) || [];
    names.forEach((name) => addTagOption(name, current.has(name)));
  }
  $("#tag-new").value = "";
  $("#tag-modal").classList.remove("hidden");
  setTimeout(() => $("#tag-new").focus(), 30);
}

/* 子属性编辑时：主属性折叠在顶部，展开后可以补上遗漏的主属性 */
function appendMainTagGroup(list, current) {
  const mains = tagFolders().filter((f) => !f.parent);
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
  const list = container || $("#tag-list");
  const exists = [...list.querySelectorAll("input")].some((i) => i.value === name);
  if (exists) return;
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
  const input = $("#tag-new");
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
  if (!state.shelf) return;

  if (batchEditing) {
    const tags = [...document.querySelectorAll("#tag-list input:checked")]
      .map((i) => i.value);
    if (!tags.length) { toast("请选择或输入要添加的属性"); return; }
    const rels = [...state.selected];
    const series = editingSeries;
    const path = state.shelf.path;
    try {
      const r = await post("/api/library/tags/batch", { path, rels, tags });
      if (!r.ok) throw new Error(r.error || "批量添加失败");
      state.batch = false;
      state.selected.clear();
      closeTagEditor();
      await loadShelf(path);
      if (series) { state.tagSeries = series; renderShelf(); }
      toast(`已给 ${rels.length} 本漫画添加属性：${tags.map((t) => `【${t}】`).join("")}`);
    } catch (e) {
      toast(e.message);
    }
    return;
  }

  if (!editingItem) return;
  const selected = [...document.querySelectorAll("#tag-list input:checked")]
    .map((i) => i.value);
  // 在子属性文件夹里编辑时，只替换这个文件夹可编辑的属性（子属性 + 折叠的主属性），
  // 其它属性保持原样
  let tags = selected;
  if (editingSeries) {
    const keep = (editingItem.tags || [])
      .filter((t) => !editingScope.has(t));
    tags = keep.concat(selected.filter((t) => !keep.includes(t)));
  }
  try {
    const r = await post("/api/library/tags/set", {
      path: state.shelf.path,
      rel: editingItem.rel,
      tags,
    });
    if (!r.ok) throw new Error(r.error || "保存失败");
    editingItem.tags = r.tags;
    state.shelf.tag_names = r.tag_names;
    state.shelf.tag_folders = r.tag_folders;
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
  $("#tag-modal").classList.add("hidden");
}

async function openBook(item) {
  closePicker();
  state.batch = false;
  state.selected.clear();
  $("#batch-bar").classList.add("hidden");
  setBusy(true, true);
  try {
    const r = await post("/api/reader/open", { path: item.path });
    if (!r.ok) throw new Error(r.error || "打开失败");
    await openDoc(r);
  } catch (e) {
    toast(e.message);
  } finally {
    setBusy(false, true);
  }
}

function gotoPage(page) {
  if (!state.shelf) return;
  const pages = shelfPageCount();
  state.shelfPage = Math.min(Math.max(1, page), pages);
  renderShelf();
}

function backToShelf() {
  if (state.shelf) {
    openShelfView();
    return;
  }
  const dir = state.path ? parentOf(state.path) : "";
  if (dir) loadShelf(dir);
}

/* ---------------- 章节目录 ---------------- */
function setDocBadge(text, muted) {
  const el = $("#doc-count");
  el.textContent = text || "";
  el.classList.toggle("hidden", !text);
  el.classList.toggle("muted", !!muted);
}

/* 阅读时徽章显示“话数”（之前显示的是页数） */
function updateDocBadge() {
  const total = state.chapters.length;
  if (total > 1 && state.chapterIndex >= 0) {
    setDocBadge(`第 ${state.chapterIndex + 1}/${total} 话`, false);
  } else {
    setDocBadge(`共 ${Math.max(1, total)} 话`, false);
  }
}

function renderChapters() {
  const list = $("#chapter-list");
  const total = state.chapters.length;
  list.innerHTML = "";
  $("#chapters-count").textContent = String(total);

  if (!total) {
    updateSidebarVisibility();
    return;
  }

  state.chapters.forEach((ch, i) => {
    const li = document.createElement("li");
    if (i === state.chapterIndex) li.className = "active";
    li.title = ch.path;

    const idx = document.createElement("span");
    idx.className = "chapter-idx";
    idx.textContent = String(i + 1);

    const name = document.createElement("span");
    name.className = "chapter-name";
    name.textContent = ch.name;

    li.append(idx, name);
    li.addEventListener("click", () => {
      if (i !== state.chapterIndex) openPath(ch.path);
    });
    list.appendChild(li);
  });

  const active = list.querySelector("li.active");
  if (active) active.scrollIntoView({ block: "nearest" });

  $("#btn-prev-chapter").disabled = state.chapterIndex <= 0;
  $("#btn-next-chapter").disabled = state.chapterIndex < 0 || state.chapterIndex >= total - 1;
  updateSidebarVisibility();
}

function updateSidebarVisibility() {
  const canShow = state.chapters.length > 1;
  const show = canShow && state.sidebarOpen;
  const panel = $("#chapters");
  panel.classList.toggle("hidden", !canShow);
  panel.classList.toggle("collapsed", canShow && !show);
  $("#chapters-handle").classList.toggle("hidden", !canShow || show);
  $("#btn-chapters").disabled = !canShow;
  $("#btn-chapters").classList.toggle("active", show);
}

function setSidebar(open) {
  state.sidebarOpen = open;
  localStorage.setItem("comicpack.sidebar", open ? "1" : "0");
  updateSidebarVisibility();
}

/* 纯净模式：隐藏顶栏/底栏，只留目录侧栏 */
function setPure(on) {
  document.body.classList.toggle("pure", on);
  $("#btn-exit-pure").classList.toggle("hidden", !on);
  $("#btn-pure").classList.toggle("active", on);
  if (on) {
    clearTimeout(topbarHideTimer);
    setSidebar(true);
  } else {
    showTopbar();
    if (state.view === "reading") scheduleTopbarHide(1500);
  }
}

function nextChapter() {
  if (state.chapterIndex >= 0 && state.chapterIndex < state.chapters.length - 1) {
    return openPath(state.chapters[state.chapterIndex + 1].path);
  }
  toast("已经是最后一话了");
}

function prevChapter() {
  if (state.chapterIndex > 0) {
    return openPath(state.chapters[state.chapterIndex - 1].path);
  }
  toast("已经是第一话了");
}

/* ---------------- 视图切换 ---------------- */
function renderView() {
  const has = state.pages.length > 0;
  $("#empty").classList.toggle("hidden", has);
  if (has) $("#shelf").classList.add("hidden");

  const scrollMode = state.mode === "scroll" && has;
  $("#scroll").classList.toggle("hidden", !scrollMode);
  $("#canvas").classList.toggle("hidden", !has || scrollMode);
  $("#cover-solo-wrap").classList.toggle("hidden", state.mode !== "double" || !has);
  if (scrollMode) buildScroll();
}

/* ---------------- 翻页 ---------------- */
function spreadPair(i) {
  const n = state.pages.length;
  if (!n) return [0, null];
  i = Math.max(0, Math.min(n - 1, i));
  if (!state.coverSolo) {
    const left = i - (i % 2);
    return [left, left + 1 < n ? left + 1 : null];
  }
  if (i === 0) return [0, null];
  const left = 1 + Math.floor((i - 1) / 2) * 2;
  return [left, left + 1 < n ? left + 1 : null];
}

function normalizeIndex(i) {
  return state.mode === "double" ? spreadPair(i)[0] : i;
}

function goTo(i, force) {
  if (!state.pages.length) return;
  const clamped = Math.max(0, Math.min(state.pages.length - 1, i));
  const target = normalizeIndex(clamped);
  if (!force && target === state.index) return;
  state.index = target;
  savePos();
  updateChrome();
  recordHistorySoon();

  if (state.mode === "scroll") {
    scrollToPage(target, force);
    return;
  }
  return loadPage();
}

function step(dir) {
  if (!state.pages.length) return;
  if (state.mode === "double") {
    const [a, b] = spreadPair(state.index);
    if (dir > 0) return goTo(b == null ? a + 1 : b + 1);
    return goTo(Math.max(0, a - 2));
  }
  return goTo(state.index + dir);
}

function next() {
  if (!state.pages.length) return;
  if ($("#btn-next").disabled) {           // 本话最后一页
    const nxt = state.chapters[state.chapterIndex + 1];
    if (nxt) toast("本话最后一页，按 n 看下一话：" + nxt.name);
    return;
  }
  step(1);
}
function prev() { step(-1); }

function savePos() {
  if (state.path) localStorage.setItem(posKey(state.path), String(state.index));
}

async function loadPage() {
  const pair = state.mode === "double" ? spreadPair(state.index) : [state.index, null];
  const a = $("#img-a");
  const b = $("#img-b");
  const err = $("#page-error");

  err.classList.add("hidden");
  a.classList.remove("loaded");
  b.classList.remove("loaded");
  b.classList.add("hidden");
  setBusy(true, true);

  const jobs = [loadImage(a, pageUrl(pair[0]))];
  if (pair[1] != null) {
    b.classList.remove("hidden");
    jobs.push(loadImage(b, pageUrl(pair[1])));
  }

  try {
    await Promise.all(jobs);
    setBusy(false, true);
    applySizing();
    a.classList.add("loaded");
    if (pair[1] != null) b.classList.add("loaded");
    updateChrome();
    preload(pair[0] + 1);
    preload(pair[0] - 1);
    preload(pair[1] != null ? pair[1] + 1 : pair[0] + 2);
  } catch (e) {
    setBusy(false, true);
    b.classList.add("hidden");
    const meta = state.pages[pair[0]];
    err.textContent = `第 ${pair[0] + 1} 页读不出来${meta ? "（" + meta.name + "）" : ""}，文件可能已损坏或被占用。`;
    err.classList.remove("hidden");
  }
}

function loadImage(img, url) {
  return new Promise((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("load failed"));
    img.src = url;
  });
}

/* ---------------- 竖屏连续滚动 ---------------- */
function buildScroll() {
  const box = $("#scroll");
  if (state.scrollBuiltFor === state.sid) {
    applyScrollWidth();
    return;
  }
  box.innerHTML = "";
  const frag = document.createDocumentFragment();
  state.pages.forEach((p, i) => {
    const img = document.createElement("img");
    img.className = "scroll-page";
    img.loading = "lazy";
    img.dataset.index = String(i);
    img.alt = `第 ${i + 1} 页`;
    img.addEventListener("load", () => img.classList.add("loaded"));
    img.src = pageUrl(i);
    frag.appendChild(img);
  });
  box.appendChild(frag);
  state.scrollBuiltFor = state.sid;
  applyScrollWidth();
}

function applyScrollWidth() {
  const stage = $("#stage");
  const width = Math.max(120, stage.clientWidth - 20);
  document.querySelectorAll(".scroll-page").forEach((img) => {
    img.style.width = Math.round(width * state.zoom) + "px";
  });
}

function scrollToPage(i, instant) {
  const el = $(`#scroll img[data-index="${i}"]`);
  if (!el) return;
  const stage = $("#stage");
  const jump = () => stage.scrollTo({
    top: Math.max(0, el.offsetTop - 6),
    behavior: instant ? "auto" : "smooth",
  });
  if (el.complete && el.naturalWidth) jump();
  else el.addEventListener("load", jump, { once: true });
}

function onScroll() {
  if (state.mode !== "scroll" || !state.pages.length) return;
  const now = Date.now();
  if (now - state.lastScroll < 120) return;
  state.lastScroll = now;

  const stage = $("#stage");
  const probe = stage.scrollTop + stage.clientHeight * 0.35;
  const imgs = $("#scroll").children;
  let idx = 0;
  for (let i = 0; i < imgs.length; i++) {
    if (imgs[i].offsetTop <= probe) idx = i;
    else break;
  }
  if (idx !== state.index) {
    state.index = idx;
    savePos();
    updateChrome();
    recordHistorySoon();
  }
}

/* ---------------- 尺寸与缩放 ---------------- */
function applySizing() {
  const stage = $("#stage");
  const label = $("#zoom-label");

  if (state.mode === "scroll") {
    applyScrollWidth();
    label.textContent = Math.round(state.zoom * 100) + "%";
    return;
  }

  const a = $("#img-a");
  const b = $("#img-b");
  const nwA = a.naturalWidth || 1;
  const nhA = a.naturalHeight || 1;
  const two = !b.classList.contains("hidden") && b.naturalWidth > 0;
  const availW = Math.max(120, stage.clientWidth - 28);
  const availH = Math.max(120, stage.clientHeight - 28);

  let scale;
  if (!two) {
    if (state.fit === "actual") scale = 1;
    else if (state.fit === "width") scale = availW / nwA;
    else scale = Math.min(availW / nwA, availH / nhA);
    scale *= state.zoom;
    a.style.width = Math.max(1, Math.round(nwA * scale)) + "px";
    a.style.height = "auto";
  } else {
    const nwB = b.naturalWidth || 1;
    const nhB = b.naturalHeight || 1;
    if (state.fit === "actual") scale = 1;
    else if (state.fit === "width") scale = (availW - SPREAD_GAP) / (nwA + nwB);
    else scale = Math.min((availW - SPREAD_GAP) / (nwA + nwB), availH / Math.max(nhA, nhB));
    scale *= state.zoom;
    a.style.width = Math.max(1, Math.round(nwA * scale)) + "px";
    b.style.width = Math.max(1, Math.round(nwB * scale)) + "px";
    a.style.height = "auto";
    b.style.height = "auto";
  }

  label.textContent = Math.round(scale * 100) + "%";
  document.querySelectorAll(".fit-btn").forEach((btn) => {
    btn.classList.toggle("active",
      (btn.id === "btn-fit-page" && state.fit === "page") ||
      (btn.id === "btn-fit-w" && state.fit === "width") ||
      (btn.id === "btn-actual" && state.fit === "actual"));
  });
}

function setFit(mode) {
  state.fit = mode;
  state.zoom = 1;
  applySizing();
}

function zoomBy(mul) {
  const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, state.zoom * mul));
  if (z === state.zoom) return;
  state.zoom = z;
  applySizing();
}

/* ---------------- 预加载 ---------------- */
const preloaded = new Map();

function preload(i) {
  if (!state.sid || i < 0 || i >= state.pages.length) return;
  const url = pageUrl(i);
  if (preloaded.has(url)) return;
  const im = new Image();
  im.onload = () => { preloaded.set(url, im); trimPreload(); };
  im.src = url;
  preloaded.set(url, im);
  trimPreload();
}

function trimPreload() {
  if (preloaded.size <= PRELOAD_KEEP) return;
  for (const key of preloaded.keys()) {
    if (preloaded.size <= PRELOAD_KEEP) break;
    const im = preloaded.get(key);
    if (key === pageUrl(state.index)) continue;
    if (im) im.src = "";
    preloaded.delete(key);
  }
}

/* ---------------- 界面状态 ---------------- */
function updateChrome() {
  const total = state.pages.length;
  const meta = state.pages[state.index];

  $("#page-total").textContent = String(total);
  $("#slider").max = String(Math.max(1, total));
  $("#slider").disabled = !total;
  $("#page-input").value = total ? String(state.index + 1) : "";
  $("#slider").value = String(state.index + 1);

  let range = "";
  if (meta) {
    if (state.mode === "double") {
      const [a, b] = spreadPair(state.index);
      range = b == null ? `${a + 1}` : `${a + 1}–${b + 1}`;
    } else {
      range = String(state.index + 1);
    }
  }
  $("#page-meta").textContent = meta
    ? `${range} / ${total} · ${meta.name} · ${meta.bytes_text || humanSize(meta.size)}`
    : "未打开文件";

  let atEnd = state.index >= total - 1;
  if (state.mode === "double" && total) {
    const [a, b] = spreadPair(state.index);
    atEnd = b === null && a >= total - 1;   // 封面单独时第 1 页不算结尾
  }
  $("#btn-prev").disabled = !total || state.index <= 0;
  $("#btn-next").disabled = !total || atEnd;
}

function setBusy(busy, overlay) {
  if (overlay) $("#spinner").classList.toggle("hidden", !busy);
}

/* ---------------- 全屏 ---------------- */
function toggleFull() {
  if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
  else document.documentElement.requestFullscreen().catch(() => toast("浏览器不允许全屏"));
}

/* ---------------- 模式 ---------------- */
function setMode(mode, force) {
  state.mode = mode;
  localStorage.setItem("comicpack.mode", mode);
  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.classList.toggle("active", b.id === "btn-mode-" + mode);
  });
  $("#cover-solo-wrap").classList.toggle("hidden", mode !== "double" || !state.pages.length);

  if (!state.pages.length) return;
  if (mode === "double") state.index = spreadPair(state.index)[0];
  renderView();
  if (mode === "scroll") {
    buildScroll();
    scrollToPage(state.index, true);
    updateChrome();
  } else {
    loadPage();
  }
}

/* ---------------- 绑定 ---------------- */
$("#btn-empty-open").addEventListener("click", () => openDialog("folder"));
$("#btn-open-dir").addEventListener("click", () => openDialog("folder"));
$("#btn-shelf").addEventListener("click", backToShelf);
$("#btn-page-prev").addEventListener("click", () => gotoPage(state.shelfPage - 1));
$("#btn-page-next").addEventListener("click", () => gotoPage(state.shelfPage + 1));

$("#picker-close").addEventListener("click", closePicker);
$("#picker-up").addEventListener("click", () => { if (picker.parent) loadPicker(picker.parent); });
$("#picker-go").addEventListener("click", () => loadPicker($("#picker-input").value.trim()));
$("#picker-input").addEventListener("keydown", (e) => {
  if (e.key === "Enter") loadPicker($("#picker-input").value.trim());
});
$("#picker-select").addEventListener("click", () => {
  if (!picker.path) return;
  const target = picker.path;
  closePicker();
  loadShelf(target);
});
$("#picker").addEventListener("click", (e) => {
  if (e.target === $("#picker")) closePicker();
});

$("#btn-prev").addEventListener("click", prev);
$("#btn-next").addEventListener("click", next);

$("#btn-mode-single").addEventListener("click", () => setMode("single"));
$("#btn-mode-double").addEventListener("click", () => setMode("double"));
$("#btn-mode-scroll").addEventListener("click", () => setMode("scroll"));

/* 书架顶栏：封面/文字视图、封面文字、属性显示 */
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

/* 顶栏弹出菜单 */
$("#btn-more").addEventListener("click", (e) => {
  e.stopPropagation();
  const menu = $("#more-menu");
  const open = menu.classList.contains("hidden");
  closePopovers();
  if (open) menu.classList.remove("hidden");
  showTopbar();
});
$("#zoom-label").addEventListener("click", (e) => {
  e.stopPropagation();
  const menu = $("#zoom-menu");
  const open = menu.classList.contains("hidden");
  closePopovers();
  if (open) menu.classList.remove("hidden");
  showTopbar();
});
document.addEventListener("click", (e) => {
  if (!e.target.closest(".more") && !e.target.closest(".zoom")) closePopovers();
});
$("#more-menu").addEventListener("click", closePopovers);
$("#zoom-menu").addEventListener("click", closePopovers);

$("#btn-chapters").addEventListener("click", () => setSidebar(!state.sidebarOpen));
$("#btn-chapters-hide").addEventListener("click", () => setSidebar(false));
$("#chapters-handle").addEventListener("click", () => setSidebar(true));
$("#btn-pure").addEventListener("click", () => setPure(true));
$("#btn-exit-pure").addEventListener("click", () => setPure(false));
$("#btn-next-chapter").addEventListener("click", nextChapter);
$("#btn-prev-chapter").addEventListener("click", prevChapter);

/* 属性编辑弹窗 */
$("#tag-close").addEventListener("click", closeTagEditor);
$("#tag-cancel").addEventListener("click", closeTagEditor);
$("#tag-save").addEventListener("click", saveTags);
$("#tag-add").addEventListener("click", addNewTag);
$("#tag-new").addEventListener("keydown", (e) => {
  if (e.key === "Enter") { e.preventDefault(); addNewTag(); }
});
$("#tag-modal").addEventListener("click", (e) => {
  if (e.target === $("#tag-modal")) closeTagEditor();
});

$("#btn-zoom-in").addEventListener("click", () => zoomBy(ZOOM_STEP));
$("#btn-zoom-out").addEventListener("click", () => zoomBy(1 / ZOOM_STEP));
$("#btn-fit-page").addEventListener("click", () => setFit("page"));
$("#btn-fit-w").addEventListener("click", () => setFit("width"));
$("#btn-actual").addEventListener("click", () => setFit("actual"));

$("#btn-full").addEventListener("click", toggleFull);

$("#cover-solo").addEventListener("change", () => {
  state.coverSolo = $("#cover-solo").checked;
  localStorage.setItem("comicpack.coversolo", state.coverSolo ? "1" : "0");
  if (state.mode === "double" && state.pages.length) {
    state.index = spreadPair(state.index)[0];
    loadPage();
  }
});

$("#page-input").addEventListener("keydown", (e) => {
  if (e.key !== "Enter") return;
  const n = parseInt($("#page-input").value, 10);
  if (Number.isFinite(n)) goTo(n - 1);
  else updateChrome();
  $("#page-input").blur();
});

$("#page-input").addEventListener("blur", updateChrome);

$("#slider").addEventListener("input", () => {
  const n = parseInt($("#slider").value, 10) || 1;
  $("#page-meta").textContent = `${n} / ${state.pages.length} · 松开跳到这一页`;
});

$("#slider").addEventListener("change", () => {
  const n = parseInt($("#slider").value, 10) || 1;
  goTo(n - 1);
});

$("#stage").addEventListener("wheel", (e) => {
  if (!state.pages.length) return;
  if (e.ctrlKey) {
    e.preventDefault();
    zoomBy(e.deltaY < 0 ? 1.1 : 1 / 1.1);
    return;
  }

  // 竖屏滚动：滚到底后继续往下滚 → 自动进入下一话
  if (state.mode === "scroll") {
    const stage = $("#stage");
    const atBottom = stage.scrollTop + stage.clientHeight >= stage.scrollHeight - 2;
    if (e.deltaY > 0 && atBottom) {
      e.preventDefault();
      wheelNextChapter();
    }
    return;
  }

  if (state.zoom > 1.02) return;            // 放大后滚轮用于平移
  const now = Date.now();
  if (now - state.wheelAt < 200) return;
  state.wheelAt = now;
  e.preventDefault();
  if (e.deltaY > 0) {
    if ($("#btn-next").disabled) wheelNextChapter();   // 最后一页还往下滚
    else next();
  } else {
    prev();
  }
}, { passive: false });

/* 滚轮到头后自动切下一话（带冷却，避免一次滚动触发好几次） */
let chapterWheelAt = 0;
function wheelNextChapter() {
  const now = Date.now();
  if (now - chapterWheelAt < 1200) return;
  chapterWheelAt = now;
  const nxt = state.chapters[state.chapterIndex + 1];
  if (!nxt) {
    if (state.chapters.length > 1) toast("已经是最后一话了");
    return;
  }
  nextChapter();
}

$("#stage").addEventListener("scroll", onScroll, { passive: true });

window.addEventListener("keydown", (e) => {
  const pickerOpen = !$("#picker").classList.contains("hidden");
  const tagOpen = !$("#tag-modal").classList.contains("hidden");
  if (e.key === "Escape") {
    if (!$("#more-menu").classList.contains("hidden") ||
        !$("#zoom-menu").classList.contains("hidden")) { closePopovers(); return; }
    if (tagOpen) { closeTagEditor(); return; }
    if (document.body.classList.contains("pure")) { setPure(false); return; }
    if (pickerOpen) closePicker();
    return;
  }
  if (pickerOpen || tagOpen) return;      // 弹窗打开时不响应翻页等快捷键
  if (e.target && e.target.matches("input, textarea, select")) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  const k = e.key;

  if (state.view === "shelf") {             // 书架：左右键翻页
    if (k === "ArrowRight" || k === "PageDown" || k === " ") {
      e.preventDefault(); gotoPage(state.shelfPage + 1); return;
    }
    if (k === "ArrowLeft" || k === "PageUp") {
      e.preventDefault(); gotoPage(state.shelfPage - 1); return;
    }
  }

  if (k === "ArrowRight" || k === "ArrowDown" || k === "PageDown" || k === " ") {
    e.preventDefault(); next();
  } else if (k === "ArrowLeft" || k === "ArrowUp" || k === "PageUp") {
    e.preventDefault(); prev();
  } else if (k === "Home") {
    e.preventDefault(); goTo(0);
  } else if (k === "End") {
    e.preventDefault(); goTo(state.pages.length - 1);
  } else if (k === "+" || k === "=") {
    e.preventDefault(); zoomBy(ZOOM_STEP);
  } else if (k === "-" || k === "_") {
    e.preventDefault(); zoomBy(1 / ZOOM_STEP);
  } else if (k === "0") {
    e.preventDefault(); setFit("page");
  } else if (k === "f" || k === "F") {
    e.preventDefault(); toggleFull();
  } else if (k === "o" || k === "O") {
    e.preventDefault(); openDialog("folder");
  } else if (k === "b" || k === "B") {
    e.preventDefault(); backToShelf();
  } else if (k === "n" || k === "N") {
    e.preventDefault(); nextChapter();
  }
});

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => { if (state.pages.length) applySizing(); }, 120);
});

document.addEventListener("fullscreenchange", () => {
  if (state.pages.length) applySizing();
});

$("#btn-quit").addEventListener("click", () => ComicPackShutdown());

/* ---------------- 初始化 ---------------- */
(function init() {
  const params = new URLSearchParams(location.search);
  const wanted = params.get("mode");
  state.mode = ["single", "double", "scroll"].includes(wanted)
    ? wanted
    : (localStorage.getItem("comicpack.mode") || "single");
  if (!["single", "double", "scroll"].includes(state.mode)) state.mode = "single";
  state.coverSolo = localStorage.getItem("comicpack.coversolo") !== "0";
  state.sidebarOpen = localStorage.getItem("comicpack.sidebar") !== "0";
  $("#cover-solo").checked = state.coverSolo;
  document.querySelectorAll(".mode-btn").forEach((b) => {
    b.classList.toggle("active", b.id === "btn-mode-" + state.mode);
  });
  $("#cover-solo-wrap").classList.toggle("hidden", state.mode !== "double");

  $("#btn-prev").disabled = true;
  $("#btn-next").disabled = true;
  updateChrome();

  const fromUrl = params.get("path");
  if (fromUrl) {
    $("#doc-name").textContent = "正在打开…";
    bootPath(fromUrl);
  } else {
    state.view = "empty";
    $("#btn-shelf").classList.add("hidden");
  }
})();

/* 打开时判断给的是文件夹还是单个包：文件夹直接进封面墙 */
async function bootPath(path) {
  try {
    const r = await post("/api/library/scan", { path });
    if (!r.ok) {
      toast(r.error || "打开失败");
      state.view = "empty";
      $("#empty").classList.remove("hidden");
      return;
    }
    if (r.kind === "book") {
      await openPath(path);
      return;
    }
    state.shelf = {
      path: r.path,
      name: r.name,
      items: r.items || [],
      count: r.count || 0,
      chapters: r.chapters || 0,
      folders: r.folders || 0,
      tag_names: r.tag_names || [],
      tag_folders: r.tag_folders || [],
    };
    state.tagFilter = "";
    state.tagSeries = "";
    state.shelfPage = shelfPageFor(r.path);
    openShelfView();
  } catch (e) {
    toast(e.message);
  }
}
