/* ComicPack — 阅读设置（阅读页 / 小说页共用）
 * 背景颜色、双页间隔、小说阅读模式（竖屏滚动 / 双页）
 */

(function () {
  const KEY = "comicpack.settings";
  const DEFAULTS = {
    bg: "default", gap: 6, novel: "scroll", skip: 0,
    cover: 240, novelCover: 150, hideTitles: false,
    viewMode: "cover", hideTags: false,
  };
  const BGS = [
    { id: "default", name: "默认", color: "" },
    { id: "black", name: "纯黑", color: "#000000", fg: "#d6dce7" },
    { id: "gray", name: "深灰", color: "#1b1f26", fg: "#d6dce7" },
    { id: "sepia", name: "米黄", color: "#f2e8d5", fg: "#3b2f22" },
    { id: "white", name: "白色", color: "#ffffff", fg: "#1d2129" },
    { id: "green", name: "护眼", color: "#c9ead0", fg: "#1f3324" },
  ];

  let state = read();
  let modal = null;

  function read() {
    try {
      return Object.assign({}, DEFAULTS, JSON.parse(localStorage.getItem(KEY) || "{}"));
    } catch (e) {
      return Object.assign({}, DEFAULTS);
    }
  }

  function write() {
    localStorage.setItem(KEY, JSON.stringify(state));
  }

  function apply() {
    const bg = BGS.find((b) => b.id === state.bg) || BGS[0];
    document.body.dataset.readerBg = state.bg;
    document.body.classList.toggle("reader-tinted", !!bg.color);
    document.documentElement.style.setProperty("--reader-bg", bg.color || "#080a0e");
    document.documentElement.style.setProperty("--reader-fg", bg.fg || "#d6dce7");
    document.documentElement.style.setProperty("--reader-gap", state.gap + "px");
    document.documentElement.style.setProperty("--shelf-cover-min", state.cover + "px");
    document.documentElement.style.setProperty("--novel-cover-min", state.novelCover + "px");
    document.body.classList.toggle("hide-cover-titles", !!state.hideTitles);
    document.body.classList.toggle("hide-tag-labels", !!state.hideTags);
    document.body.classList.toggle("list-view", state.viewMode === "list");
    window.dispatchEvent(new CustomEvent("comicpack:settings", {
      detail: Object.assign({}, state),
    }));
  }

  function set(patch) {
    state = Object.assign({}, state, patch);
    write();
    apply();
    sync();
  }

  function sync() {
    if (!modal) return;
    modal.querySelectorAll(".swatch").forEach((b) => {
      b.classList.toggle("active", b.dataset.bg === state.bg);
    });
    const gap = modal.querySelector("#settings-gap");
    gap.value = String(state.gap);
    modal.querySelector("#settings-gap-label").textContent = state.gap + " px";
    const skip = modal.querySelector("#settings-skip");
    skip.value = String(state.skip);
    modal.querySelector("#settings-skip-label").textContent = state.skip + " 张";
    const cover = modal.querySelector("#settings-cover");
    cover.value = String(state.cover);
    modal.querySelector("#settings-cover-label").textContent = state.cover + " px";
    const ncover = modal.querySelector("#settings-novel-cover");
    ncover.value = String(state.novelCover);
    modal.querySelector("#settings-novel-cover-label").textContent = state.novelCover + " px";
    modal.querySelectorAll("[data-titles]").forEach((b) => {
      b.classList.toggle("active",
        (b.dataset.titles === "hide") === !!state.hideTitles);
    });
    modal.querySelectorAll("[data-novel]").forEach((b) => {
      b.classList.toggle("active", b.dataset.novel === state.novel);
    });
  }

  function initModal() {
    modal = document.createElement("div");
    modal.id = "settings-modal";
    modal.className = "settings-modal hidden";
    modal.innerHTML = `
      <div class="settings-box">
        <div class="settings-head">
          <span>阅读设置</span>
          <button id="settings-close" class="chapter-x" title="关闭（Esc）">×</button>
        </div>
        <div class="settings-row">
          <label>背景颜色</label>
          <div id="settings-swatches" class="settings-swatches"></div>
        </div>
        <div class="settings-row">
          <label>双页间隔</label>
          <input id="settings-gap" type="range" min="0" max="64" step="1">
          <span id="settings-gap-label" class="settings-gap-label">6 px</span>
        </div>
        <div class="settings-row" id="settings-cover-row">
          <label>漫画封面</label>
          <input id="settings-cover" type="range" min="120" max="320" step="10">
          <span id="settings-cover-label" class="settings-gap-label">240 px</span>
        </div>
        <div class="settings-row" id="settings-novel-cover-row">
          <label>小说封面</label>
          <input id="settings-novel-cover" type="range" min="90" max="260" step="10">
          <span id="settings-novel-cover-label" class="settings-gap-label">150 px</span>
        </div>
        <div class="settings-row" id="settings-title-row">
          <label>封面标题</label>
          <div class="settings-seg">
            <button data-titles="show">显示</button>
            <button data-titles="hide">隐藏</button>
          </div>
        </div>
        <div class="settings-row" id="settings-skip-row">
          <label>跳过前几张</label>
          <input id="settings-skip" type="range" min="0" max="30" step="1">
          <span id="settings-skip-label" class="settings-gap-label">0 张</span>
        </div>
        <div class="settings-row" id="settings-novel-row">
          <label>小说阅读</label>
          <div class="settings-seg">
            <button data-novel="scroll">竖屏滚动</button>
            <button data-novel="paged">双页</button>
          </div>
        </div>
        <div class="settings-tip">设置立即生效，并会记住。「跳过前几张」用于去掉每话开头重复的封面/广告页。</div>
      </div>`;
    document.body.appendChild(modal);

    const swatches = modal.querySelector("#settings-swatches");
    BGS.forEach((bg) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "swatch" + (bg.id === "default" ? " swatch-default" : "");
      btn.dataset.bg = bg.id;
      btn.title = bg.name;
      if (bg.color) btn.style.background = bg.color;
      btn.addEventListener("click", () => set({ bg: bg.id }));
      swatches.appendChild(btn);
    });

    modal.querySelector("#settings-gap").addEventListener("input", (e) => {
      set({ gap: Number(e.target.value) });
    });
    modal.querySelector("#settings-skip").addEventListener("input", (e) => {
      set({ skip: Number(e.target.value) });
    });
    modal.querySelector("#settings-cover").addEventListener("input", (e) => {
      set({ cover: Number(e.target.value) });
    });
    modal.querySelector("#settings-novel-cover").addEventListener("input", (e) => {
      set({ novelCover: Number(e.target.value) });
    });
    modal.querySelectorAll("[data-titles]").forEach((btn) => {
      btn.addEventListener("click", () => set({ hideTitles: btn.dataset.titles === "hide" }));
    });
    modal.querySelectorAll("[data-novel]").forEach((btn) => {
      btn.addEventListener("click", () => set({ novel: btn.dataset.novel }));
    });
    modal.querySelector("#settings-close").addEventListener("click", close);
    modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && modal && !modal.classList.contains("hidden")) close();
    });

    // 没有小说阅读区时，隐藏小说模式那一行
    if (!document.querySelector(".novel-stage")) {
      modal.querySelector("#settings-novel-row").style.display = "none";
    }
    // 小说页没有漫画的「跳过前几张 / 漫画封面」
    if (!document.querySelector(".stage")) {
      modal.querySelector("#settings-skip-row").style.display = "none";
      modal.querySelector("#settings-cover-row").style.display = "none";
    }
    // 阅读页没有小说封面设置
    if (!document.querySelector(".novel-stage")) {
      modal.querySelector("#settings-novel-cover-row").style.display = "none";
    }
  }

  function open() {
    if (!modal) initModal();
    sync();
    modal.classList.remove("hidden");
  }

  function close() {
    if (modal) modal.classList.add("hidden");
  }

  window.ComicPackSettings = {
    get: () => Object.assign({}, state),
    set,
    open,
    close,
  };

  function bind() {
    const btn = document.getElementById("btn-settings");
    if (btn) btn.addEventListener("click", open);
    apply();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bind);
  } else {
    bind();
  }
})();
