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
  book: null,
  index: 0,
  fontSize: 18,
  pure: false,
};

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
    state.book = null;
    state.index = 0;
    localStorage.setItem(LS_ROOT, r.root);
    $("#path").value = r.root;
    $("#book-title").textContent = "书库";
    $("#book-meta").classList.add("hidden");
    $("#novel-article").classList.add("hidden");
    $("#novel-empty").classList.remove("hidden");
    $("#btn-back-shelf").classList.add("hidden");
    renderShelf();
    updateFooter();
  } catch (e) {
    toast(e.message);
  }
}

function renderShelf() {
  const list = $("#novel-list");
  list.innerHTML = "";
  $("#toc-count").textContent = String(state.books.length);
  if (!state.books.length) {
    const li = document.createElement("li");
    li.className = "cs-empty";
    li.textContent = "这个文件夹里没有 EPUB / MOBI";
    list.appendChild(li);
    return;
  }
  state.books.forEach((book) => {
    const li = document.createElement("li");
    li.title = book.path;

    const name = document.createElement("span");
    name.className = "chapter-name";
    name.textContent = book.name;

    const meta = document.createElement("span");
    meta.className = "cs-book-meta";
    meta.textContent = book.size_text;

    li.append(name, meta);
    li.addEventListener("click", () => openBook(book));
    list.appendChild(li);
  });
}

/* ---------------- 打开一本书 ---------------- */
async function openBook(book) {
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
    $("#novel-article").classList.remove("hidden");
    $("#btn-back-shelf").classList.remove("hidden");
    $("#novel-error").classList.add("hidden");
    renderToc();
    renderChapter();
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
  $(".novel-stage").scrollTop = 0;
  document.querySelectorAll("#novel-list li").forEach((li, i) => {
    li.classList.toggle("active", i === state.index);
  });
  const active = document.querySelector("#novel-list li.active");
  if (active) active.scrollIntoView({ block: "nearest" });
  saveIndex(state.book.path, state.index);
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
  $("#novel-progress").textContent =
    `第 ${state.index + 1} / ${total} 章${state.pure ? " · 纯净模式" : ""}`;
}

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
  $("#btn-pure").classList.toggle("btn-primary", on);
  updateFooter();
}

/* ---------------- 绑定 ---------------- */
$("#btn-open-dir").addEventListener("click", browse);
$("#btn-empty-open").addEventListener("click", browse);
$("#btn-scan").addEventListener("click", () => scan());
$("#path").addEventListener("keydown", (e) => { if (e.key === "Enter") scan(); });

$("#btn-back-shelf").addEventListener("click", () => {
  state.book = null;
  $("#novel-article").classList.add("hidden");
  $("#novel-empty").classList.remove("hidden");
  $("#btn-back-shelf").classList.add("hidden");
  $("#book-title").textContent = "书库";
  $("#book-meta").classList.add("hidden");
  renderShelf();
  updateFooter();
});

$("#btn-font-up").addEventListener("click", () => setFont(state.fontSize + 1));
$("#btn-font-down").addEventListener("click", () => setFont(state.fontSize - 1));

$("#btn-pure").addEventListener("click", () => setPure(true));
$("#btn-exit-pure").addEventListener("click", () => setPure(false));

document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA") return;
  if (e.key === "Escape") { setPure(false); return; }
  if (!state.book) return;
  if (e.key === "ArrowRight") { e.preventDefault(); goTo(state.index + 1); }
  else if (e.key === "ArrowLeft") { e.preventDefault(); goTo(state.index - 1); }
  else if (e.key === "+" || e.key === "=") { e.preventDefault(); setFont(state.fontSize + 1); }
  else if (e.key === "-") { e.preventDefault(); setFont(state.fontSize - 1); }
});

$("#btn-quit").addEventListener("click", async () => {
  if (!confirm("关闭本地服务？关闭后页面将无法继续使用。")) return;
  try { await post("/api/shutdown", {}); } catch (e) { /* ignore */ }
  document.body.innerHTML =
    '<div style="height:100vh;display:grid;place-items:center;color:#8b94a7;font-size:15px;font-family:Segoe UI,Microsoft YaHei">服务已关闭，可以关掉这个窗口了</div>';
});

/* ---------------- 初始化 ---------------- */
(function init() {
  setFont(Number(localStorage.getItem(LS_FONT)) || 18);
  renderShelf();
  const fromUrl = new URLSearchParams(location.search).get("path");
  const saved = localStorage.getItem(LS_ROOT);
  const start = fromUrl || saved;
  if (start) {
    $("#path").value = start;
    scan(start);
  }
})();
