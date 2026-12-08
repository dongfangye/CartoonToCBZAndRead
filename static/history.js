/* ComicPack — 历史记录 / 收藏（localStorage 共享存储）
 * 漫画、小说、视频各存一份，按 path 去重，最近读的排前面。
 * 收藏单独存，历史更新时会同步收藏里的同一条记录。
 */
(function () {
  const HKEY = "comicpack.history.v1";
  const FKEY = "comicpack.favorites.v1";
  const MAX = 120;
  const TYPES = ["comic", "novel", "video"];

  function read(key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) || "null");
      return value && typeof value === "object" ? value : null;
    } catch (e) {
      return null;
    }
  }

  function write(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
  }

  function blank() {
    return { comic: [], novel: [], video: [] };
  }

  function all() {
    const data = read(HKEY) || blank();
    TYPES.forEach((type) => {
      if (!Array.isArray(data[type])) data[type] = [];
    });
    return data;
  }

  function list(type) {
    const arr = all()[type] || [];
    return arr.slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
  }

  function add(entry) {
    if (!entry || !entry.type || !entry.path) return;
    if (TYPES.indexOf(entry.type) < 0) return;

    const now = Date.now();
    const data = all();
    const arr = data[entry.type];
    const clean = Object.assign({}, entry, { updatedAt: now });
    const idx = arr.findIndex((x) => x.path === entry.path);
    if (idx >= 0) {
      clean.createdAt = arr[idx].createdAt || arr[idx].updatedAt || now;
      arr.splice(idx, 1);
    } else {
      clean.createdAt = now;
    }
    arr.unshift(clean);
    data[entry.type] = arr.slice(0, MAX);
    write(HKEY, data);

    // 已经收藏的同一条，位置也跟着更新
    const favs = favorites();
    const fi = favs.findIndex((x) => x.type === entry.type && x.path === entry.path);
    if (fi >= 0) {
      favs[fi] = Object.assign({}, favs[fi], clean);
      write(FKEY, favs);
    }
  }

  function remove(type, path) {
    const data = all();
    data[type] = (data[type] || []).filter((x) => x.path !== path);
    write(HKEY, data);
  }

  function removeMany(type, paths) {
    const drop = new Set(paths || []);
    if (!drop.size) return;
    const data = all();
    data[type] = (data[type] || []).filter((x) => !drop.has(x.path));
    write(HKEY, data);
  }

  function clearType(type) {
    const data = all();
    data[type] = [];
    write(HKEY, data);
  }

  function favorites() {
    const value = read(FKEY);
    return Array.isArray(value) ? value : [];
  }

  function clearFavorites() {
    write(FKEY, []);
  }

  function isFavorite(type, path) {
    return favorites().some((x) => x.type === type && x.path === path);
  }

  function toggleFavorite(entry) {
    if (!entry || !entry.type || !entry.path) return false;
    const favs = favorites();
    const idx = favs.findIndex((x) => x.type === entry.type && x.path === entry.path);
    if (idx >= 0) {
      favs.splice(idx, 1);
      write(FKEY, favs);
      return false;
    }
    favs.unshift(Object.assign({}, entry, { favoritedAt: Date.now() }));
    write(FKEY, favs.slice(0, MAX));
    return true;
  }

  function find(type, path) {
    return list(type).find((x) => x.path === path) || null;
  }

  window.ComicPackHistory = {
    list,
    add,
    remove,
    removeMany,
    clearType,
    find,
    favorites,
    isFavorite,
    toggleFavorite,
    clearFavorites,
    types: TYPES,
  };
})();
