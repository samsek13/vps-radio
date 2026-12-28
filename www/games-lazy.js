/* JAM 极速按需懒加载引擎: 首屏 0 阻塞加载抽卡与洗猪猪侠, 悬停仅 prefetch, 0.1ms 微水合徽章 */
(function (root) {
  "use strict";
  if (root.__JAM_HOST_BOUND) return;

  const VER = "20261207c";
  const CSS_ANCHOR_ID = "heroEntriesCss";
  const assetPromises = Object.create(null);
  const loadedMods = { gacha: false, pigwash: false };
  const prefetched = Object.create(null);

  function isSaveData() {
    return !!(navigator.connection && navigator.connection.saveData);
  }

  function prefetchAsset(href, asType) {
    if (prefetched[href] || isSaveData()) return;
    prefetched[href] = true;
    const l = document.createElement("link");
    l.rel = "prefetch";
    if (asType) l.as = asType;
    l.href = href;
    document.head.appendChild(l);
  }

  function loadCss(href) {
    if (assetPromises[href]) return assetPromises[href];
    assetPromises[href] = new Promise((resolve) => {
      const link = document.createElement("link");
      link.rel = "stylesheet";
      link.href = href;
      link.onload = () => resolve();
      link.onerror = () => resolve();
      const anchor = document.getElementById(CSS_ANCHOR_ID);
      if (anchor && anchor.parentNode) {
        anchor.parentNode.insertBefore(link, anchor);
      } else {
        document.head.appendChild(link);
      }
    });
    return assetPromises[href];
  }

  function loadScript(src) {
    if (assetPromises[src]) return assetPromises[src];
    assetPromises[src] = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = src;
      s.async = true;
      s.onload = () => resolve();
      s.onerror = (err) => {
        delete assetPromises[src];
        reject(err);
      };
      document.head.appendChild(s);
    });
    return assetPromises[src];
  }

  function ensureGachaLoaded() {
    if (loadedMods.gacha && root.JAM_GACHA && root.JAM_GACHA._real) {
      return Promise.resolve(root.JAM_GACHA);
    }
    return Promise.all([
      loadCss(`/gacha.min.css?v=${VER}`),
      loadScript(`/gacha.min.js?v=${VER}`),
    ]).then(() => {
      loadedMods.gacha = true;
      if (root.JAM_GACHA) root.JAM_GACHA._real = true;
      return root.JAM_GACHA;
    });
  }

  function ensurePigwashLoaded() {
    if (loadedMods.pigwash && root.JAM_PIGWASH && root.JAM_PIGWASH._real) {
      return Promise.resolve(root.JAM_PIGWASH);
    }
    return Promise.all([
      loadCss(`/pigwash.min.css?v=${VER}`),
      loadScript(`/pigwash.min.js?v=${VER}`),
    ]).then(() => {
      loadedMods.pigwash = true;
      if (root.JAM_PIGWASH) root.JAM_PIGWASH._real = true;
      return root.JAM_PIGWASH;
    });
  }

  if (!root.JAM_GACHA) {
    root.JAM_GACHA = {
      _real: false,
      isOpen: () => false,
      open: () => ensureGachaLoaded().then((g) => g && g.open && g.open()),
      toggle: () => ensureGachaLoaded().then((g) => g && g.toggle && g.toggle()),
      close: () => {},
      getSave: () => {
        try { return JSON.parse(localStorage.getItem("jam_gacha_v1") || "null"); } catch { return null; }
      },
    };
  }

  if (!root.JAM_PIGWASH) {
    root.JAM_PIGWASH = {
      _real: false,
      isOpen: () => false,
      open: () => ensurePigwashLoaded().then((w) => w && w.open && w.open()),
      close: () => {},
      getSave: () => {
        try { return JSON.parse(localStorage.getItem("jam_pigwash_v1") || "null"); } catch { return null; }
      },
    };
  }

  function hydrateBadgesFromStorage() {
    try {
      const gs = JSON.parse(localStorage.getItem("jam_gacha_v1") || "null");
      if (gs && gs.level) {
        const lv = gs.level.lv || 1;
        const chests = gs.chests || 0;
        const hudBtn = document.getElementById("gachaHudBtn");
        const entryPill = document.getElementById("gachaEntryPill");
        const entrySub = document.getElementById("gachaEntrySub");
        const fabBadge = document.getElementById("gachaFabBadge");
        if (hudBtn) {
          hudBtn.textContent = chests > 0 ? `🎴 抽卡 Lv.${lv} · 🎁${chests}` : `🎴 抽卡 Lv.${lv}`;
          hudBtn.classList.toggle("has-chest", chests > 0);
        }
        if (entryPill) entryPill.textContent = chests > 0 ? `🎁 ${chests} 宝箱待拆` : `🔥 Lv.${lv} 狂撕`;
        if (entrySub && Array.isArray(gs.binder)) {
          const st = gs.stats || {};
          entrySub.textContent = `已收录 ${gs.binder.length} 张全图神卡 (UR+ ${st.urPlusCount || 0} / GOD ${st.godCount || 0}) · 按 G 立刻狂撕！`;
        }
        if (fabBadge) fabBadge.textContent = chests > 0 ? `🎁${chests}` : "UR+";
      }
    } catch (_) {}

    try {
      const ws = JSON.parse(localStorage.getItem("jam_pigwash_v1") || "null");
      if (ws && ws.bestScore) {
        const washSub = document.getElementById("washHeroSub");
        if (washSub) {
          washSub.textContent = `最高战绩 ${ws.bestScore} 分 · 360°高压搓澡 · 按 W 开洗！`;
        }
      }
    } catch (_) {}
  }

  function bindHoverPrefetch(el, fn) {
    let timer = null;
    el.addEventListener("pointerenter", () => {
      if (timer || isSaveData()) return;
      timer = setTimeout(() => { fn(); }, 150);
    }, { passive: true });
    el.addEventListener("pointerleave", () => {
      if (timer) { clearTimeout(timer); timer = null; }
    }, { passive: true });
  }

  function bindLazyTriggers() {
    hydrateBadgesFromStorage();

    ["gachaHudBtn", "btnOpenGacha", "gachaFab"].forEach((id) => {
      const el = document.getElementById(id);
      if (!el || el.dataset.lazyBound) return;
      el.dataset.lazyBound = "1";
      bindHoverPrefetch(el, () => {
        if (!loadedMods.gacha) {
          prefetchAsset(`/gacha.min.css?v=${VER}`, "style");
          prefetchAsset(`/gacha.min.js?v=${VER}`, "script");
        }
      });
      el.addEventListener("click", (e) => {
        if (loadedMods.gacha) return;
        e.preventDefault();
        ensureGachaLoaded().then((g) => { if (g && g.open) g.open(); }).catch(() => {});
      });
    });

    ["washHudBtn", "btnOpenWash", "washFab"].forEach((id) => {
      const el = document.getElementById(id);
      if (!el || el.dataset.lazyBound) return;
      el.dataset.lazyBound = "1";
      bindHoverPrefetch(el, () => {
        if (!loadedMods.pigwash) {
          prefetchAsset(`/pigwash.min.css?v=${VER}`, "style");
          prefetchAsset(`/pigwash.min.js?v=${VER}`, "script");
        }
      });
      el.addEventListener("click", (e) => {
        if (loadedMods.pigwash) return;
        e.preventDefault();
        ensurePigwashLoaded().then((w) => { if (w && w.open) w.open(); }).catch(() => {});
      });
    });

    ["mochiHudBtn", "btnOpenMochiTree", "mochiFab"].forEach((id) => {
      const el = document.getElementById(id);
      if (!el || el.dataset.mochiPrefetchBound) return;
      el.dataset.mochiPrefetchBound = "1";
      bindHoverPrefetch(el, () => prefetchAsset(`/mochitree.html?v=${VER}`, "document"));
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindLazyTriggers, { once: true });
  } else {
    bindLazyTriggers();
  }
})(window);
