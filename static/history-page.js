/* ComicPack — 历史记录页 */
(function () {
  const $ = (sel) => document.querySelector(sel);

  const CATS = {
    comic: { name: "漫画", icon: "📖", empty: "还没有看过漫画。打开一本漫画翻几页，就会出现在这里。" },
    novel: { name: "小说", icon: "📚", empty: "还没有看过小说。打开一本书读几章，就会出现在这里。" },
    video: { name: "视频", icon: "🎬", empty: "还没有播放过视频。去「播放」页放一个视频吧。" },
    favorites: { name: "我的收藏", icon: "⭐", empty: "还没有收藏。在历史记录里点 ☆ 就可以收藏漫画、小说或视频。" },
  };

  let cat = "comic";

  function fmtTime(ts) {
    if (!ts) return "";
    const date = new Date(ts);
    const now = new Date();
    const diff = now.getTime() - date.getTime();
    if (diff < 60 * 1000) return "刚刚";
    if (diff < 60 * 60 * 1000) return `${Math.floor(diff / 60000)} 分钟前`;
    const sameDay = date.toDateString() === now.toDateString();
    const hm = `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
    if (sameDay) return `今天 ${hm}`;
    return `${date.getMonth() + 1}-${date.getDate()} ${hm}`;
  }

  function typeName(type) {
    return type === "comic" ? "漫画" : type === "novel" ? "小说" : "视频";
  }

  function renderCounts() {
    const counts = {
      comic: ComicPackHistory.list("comic").length,
      novel: ComicPackHistory.list("novel").length,
      video: ComicPackHistory.list("video").length,
      favorites: ComicPackHistory.favorites().length,
    };
    Object.keys(counts).forEach((key) => {
      const el = document.querySelector(`[data-count="${key}"]`);
      if (el) el.textContent = String(counts[key]);
    });
  }

  function currentItems() {
    if (cat === "favorites") {
      return ComicPackHistory.favorites()
        .slice()
        .sort((a, b) => (b.favoritedAt || 0) - (a.favoritedAt || 0))
        .map((fav) => {
          const latest = ComicPackHistory.find(fav.type, fav.path);
          return latest ? Object.assign({}, fav, latest) : fav;
        });
    }
    return ComicPackHistory.list(cat);
  }

  function makeCover(entry) {
    const box = document.createElement("div");
    box.className = "history-cover";
    const fallback = document.createElement("span");
    fallback.textContent = CATS[entry.type] ? CATS[entry.type].icon : "📄";
    box.appendChild(fallback);
    if (entry.cover) {
      const img = document.createElement("img");
      img.loading = "lazy";
      img.alt = entry.title || "";
      img.src = entry.cover;
      img.addEventListener("error", () => { img.remove(); });
      box.appendChild(img);
    }
    return box;
  }

  function makeCard(entry) {
    const card = document.createElement("div");
    card.className = "history-card";
    card.title = entry.path || "";

    const cover = makeCover(entry);

    const info = document.createElement("div");
    info.className = "history-info";

    const name = document.createElement("div");
    name.className = "history-name";
    name.textContent = entry.title || entry.path;

    const sub = document.createElement("div");
    sub.className = "history-sub";
    sub.textContent = entry.sub || typeName(entry.type);

    const progress = document.createElement("div");
    progress.className = "history-progress";
    progress.textContent = entry.progress || "重新打开";

    const meta = document.createElement("div");
    meta.className = "history-meta";
    meta.textContent = `${typeName(entry.type)} · ${fmtTime(entry.updatedAt || entry.favoritedAt)}`;

    info.append(name, sub, progress, meta);

    const actions = document.createElement("div");
    actions.className = "history-actions";

    const open = document.createElement("button");
    open.type = "button";
    open.className = "history-btn primary";
    open.textContent = "继续";
    open.addEventListener("click", (e) => {
      e.stopPropagation();
      if (entry.href) location.href = entry.href;
    });
    actions.appendChild(open);

    const star = document.createElement("button");
    star.type = "button";
    star.className = "history-star" + (ComicPackHistory.isFavorite(entry.type, entry.path) ? " on" : "");
    star.textContent = ComicPackHistory.isFavorite(entry.type, entry.path) ? "★" : "☆";
    star.title = "收藏 / 取消收藏";
    star.addEventListener("click", (e) => {
      e.stopPropagation();
      ComicPackHistory.toggleFavorite(entry);
      renderCounts();
      render();
    });
    actions.appendChild(star);

    if (cat !== "favorites") {
      const del = document.createElement("button");
      del.type = "button";
      del.className = "history-btn";
      del.textContent = "删除";
      del.title = "从历史记录中删除";
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        ComicPackHistory.remove(entry.type, entry.path);
        renderCounts();
        render();
      });
      actions.appendChild(del);
    }

    card.append(cover, info, actions);

    if (entry.href) {
      card.addEventListener("click", () => { location.href = entry.href; });
    }
    return card;
  }

  function render() {
    document.querySelectorAll(".history-cat").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.cat === cat);
    });
    $("#history-title").textContent = CATS[cat].name;
    const items = currentItems();
    $("#history-count").textContent = items.length ? `${items.length} 条` : "";

    const list = $("#history-list");
    list.innerHTML = "";
    if (!items.length) {
      const empty = document.createElement("div");
      empty.className = "history-empty";
      empty.textContent = CATS[cat].empty;
      list.appendChild(empty);
      return;
    }
    items.forEach((entry) => list.appendChild(makeCard(entry)));
  }

  document.querySelectorAll(".history-cat").forEach((btn) => {
    btn.addEventListener("click", () => {
      cat = btn.dataset.cat;
      render();
    });
  });

  $("#history-clear").addEventListener("click", () => {
    const label = CATS[cat].name;
    if (!confirm(`清空「${label}」？此操作只删除浏览器里的记录，不影响文件。`)) return;
    if (cat === "favorites") ComicPackHistory.clearFavorites();
    else ComicPackHistory.clearType(cat);
    renderCounts();
    render();
  });

  renderCounts();
  render();
})();
