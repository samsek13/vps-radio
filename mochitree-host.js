/* JAM 3D 许愿树全屏宿主控制器（纯前端娱乐，按需挂载同源 /mochitree.html，零音频总线干扰） */
(function (root) {
  "use strict";
  if (root.__JAM_HOST_BOUND) return;

  const GAME_URL = "/mochitree.html?v=20261207c";
  let modalEl = null;
  let frameEl = null;
  let openFlag = false;

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.getElementById("jamMochiModal");
    if (!modalEl) {
      modalEl = document.createElement("div");
      modalEl.id = "jamMochiModal";
      modalEl.className = "mochi-modal";
      modalEl.setAttribute("role", "dialog");
      modalEl.setAttribute("aria-modal", "true");
      modalEl.setAttribute("aria-label", "JAM 3D 猪猪侠与奶龙许愿树");
      modalEl.setAttribute("aria-hidden", "true");
      document.body.appendChild(modalEl);
    }
    return modalEl;
  }

  function postPauseState(paused) {
    if (!frameEl || !frameEl.contentWindow) return;
    try {
      frameEl.contentWindow.postMessage({ type: "jam-mochi-pause", paused: !!paused }, window.location.origin);
    } catch (_) {}
    try {
      if (frameEl.contentWindow.JAM_MOCHITREE_CTRL) {
        frameEl.contentWindow.JAM_MOCHITREE_CTRL.setPaused(!!paused);
      }
    } catch (_) {}
  }

  function open() {
    const m = ensureModal();
    if (!frameEl) {
      frameEl = document.createElement("iframe");
      frameEl.id = "mochiTreeFrame";
      frameEl.src = GAME_URL;
      frameEl.title = "JAM 3D 猪猪侠与奶龙许愿树";
      frameEl.setAttribute("allow", "camera; microphone");
      frameEl.addEventListener("load", () => {
        postPauseState(!openFlag);
      });
      m.appendChild(frameEl);
    }
    openFlag = true;
    document.body.classList.add("mochitree-open");
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
    postPauseState(false);
    setTimeout(() => {
      try { if (frameEl && frameEl.contentWindow) frameEl.contentWindow.focus(); } catch (_) {}
    }, 60);
  }

  function close() {
    if (!openFlag && (!modalEl || !modalEl.classList.contains("open"))) return;
    openFlag = false;
    document.body.classList.remove("mochitree-open");
    if (modalEl) {
      modalEl.classList.remove("open");
      modalEl.setAttribute("aria-hidden", "true");
    }
    postPauseState(true);
    window.dispatchEvent(new Event("jam:stage-resume"));
  }

  function toggle() {
    if (openFlag) close();
    else open();
  }

  function isOpen() {
    return openFlag;
  }

  window.addEventListener("message", (ev) => {
    if (!ev || !ev.data || ev.origin !== window.location.origin) return;
    if (ev.data.type === "jam-mochi-close") {
      close();
    }
  });

  function bindTriggers() {
    ["mochiHudBtn", "btnOpenMochiTree", "mochiFab"].forEach((id) => {
      const el = document.getElementById(id);
      if (el && !el.dataset.mochiBound) {
        el.dataset.mochiBound = "1";
        el.addEventListener("click", (e) => {
          e.preventDefault();
          open();
        });
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", bindTriggers, { once: true });
  } else {
    bindTriggers();
  }

  root.JAM_MOCHITREE = {
    open,
    close,
    toggle,
    isOpen,
    getFrame: () => frameEl,
  };
})(window);
