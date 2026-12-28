"use strict";

/* ================= 0. 按需懒加载与 3D 许愿树宿主引擎 (零首屏阻塞 / 悬停仅 prefetch) ================= */
(function initLazyGameHosts(root) {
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

  /* ---- 3D 许愿树宿主控制 ---- */
  const MOCHI_URL = `/mochitree.html?v=${VER}`;
  let mochiModalEl = null;
  let mochiFrameEl = null;
  let mochiOpenFlag = false;

  function ensureMochiModal() {
    if (mochiModalEl) return mochiModalEl;
    mochiModalEl = document.getElementById("jamMochiModal");
    if (!mochiModalEl) {
      mochiModalEl = document.createElement("div");
      mochiModalEl.id = "jamMochiModal";
      mochiModalEl.className = "mochi-modal";
      mochiModalEl.setAttribute("role", "dialog");
      mochiModalEl.setAttribute("aria-modal", "true");
      mochiModalEl.setAttribute("aria-label", "JAM 3D 猪猪侠与奶龙许愿树");
      mochiModalEl.setAttribute("aria-hidden", "true");
      document.body.appendChild(mochiModalEl);
    }
    return mochiModalEl;
  }

  function postMochiPause(paused) {
    if (!mochiFrameEl || !mochiFrameEl.contentWindow) return;
    try {
      mochiFrameEl.contentWindow.postMessage({ type: "jam-mochi-pause", paused: !!paused }, window.location.origin);
    } catch (_) {}
    try {
      if (mochiFrameEl.contentWindow.JAM_MOCHITREE_CTRL) {
        mochiFrameEl.contentWindow.JAM_MOCHITREE_CTRL.setPaused(!!paused);
      }
    } catch (_) {}
  }

  function openMochi() {
    const m = ensureMochiModal();
    if (!mochiFrameEl) {
      mochiFrameEl = document.createElement("iframe");
      mochiFrameEl.id = "mochiTreeFrame";
      mochiFrameEl.src = MOCHI_URL;
      mochiFrameEl.title = "JAM 3D 猪猪侠与奶龙许愿树";
      mochiFrameEl.setAttribute("allow", "camera; microphone");
      mochiFrameEl.addEventListener("load", () => {
        postMochiPause(!mochiOpenFlag);
      });
      m.appendChild(mochiFrameEl);
    }
    mochiOpenFlag = true;
    document.body.classList.add("mochitree-open");
    m.classList.add("open");
    m.setAttribute("aria-hidden", "false");
    postMochiPause(false);
    setTimeout(() => {
      try { if (mochiFrameEl && mochiFrameEl.contentWindow) mochiFrameEl.contentWindow.focus(); } catch (_) {}
    }, 60);
  }

  function closeMochi() {
    if (!mochiOpenFlag && (!mochiModalEl || !mochiModalEl.classList.contains("open"))) return;
    mochiOpenFlag = false;
    document.body.classList.remove("mochitree-open");
    if (mochiModalEl) {
      mochiModalEl.classList.remove("open");
      mochiModalEl.setAttribute("aria-hidden", "true");
    }
    postMochiPause(true);
    window.dispatchEvent(new Event("jam:stage-resume"));
  }

  if (!root.JAM_MOCHITREE) {
    root.JAM_MOCHITREE = {
      open: openMochi,
      close: closeMochi,
      toggle: () => (mochiOpenFlag ? closeMochi() : openMochi()),
      isOpen: () => mochiOpenFlag,
      getFrame: () => mochiFrameEl,
    };
  }

  window.addEventListener("message", (ev) => {
    if (!ev || !ev.data || ev.origin !== window.location.origin) return;
    if (ev.data.type === "jam-mochi-close") closeMochi();
  });

  ["mochiHudBtn", "btnOpenMochiTree", "mochiFab"].forEach((id) => {
    const el = document.getElementById(id);
    if (!el || el.dataset.mochiBound) return;
    el.dataset.mochiBound = "1";
    bindHoverPrefetch(el, () => prefetchAsset(MOCHI_URL, "document"));
    el.addEventListener("click", (e) => {
      e.preventDefault();
      root.JAM_MOCHITREE.open();
    });
  });

  root.__JAM_HOST_BOUND = true;
})(window);

/* ================= 1. 音频播放引擎 (AAC-LC HLS 主路 + WebRTC WHEP 备路) ================= */
let audio = document.getElementById("hlsAudio");
const HLS_URL = "/hls/live_hls/index.m3u8";
const HLS_LIGHT_URL = "/hls.light.min.js?v=1.5.20";
const HLS_FALLBACK_URL = "/hls.js";
const IS_MOBILE = (
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1)
);
function freshHlsUrl() { return `${HLS_URL}?_t=${Date.now()}`; }

let hlsLoadPromise = null;
function loadHlsScript(url) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = url;
    s.async = true;
    s.onload = () => (window.Hls ? resolve(window.Hls) : reject(new Error("Hls missing")));
    s.onerror = () => reject(new Error("hls script load failed: " + url));
    document.head.appendChild(s);
  });
}

function ensureHlsLoaded() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsLoadPromise) return hlsLoadPromise;
  hlsLoadPromise = loadHlsScript(HLS_LIGHT_URL)
    .catch(() => loadHlsScript(HLS_FALLBACK_URL))
    .catch((err) => {
      hlsLoadPromise = null;
      throw err;
    });
  return hlsLoadPromise;
}

const srcParam = new URLSearchParams(location.search).get("src");
const WEBRTC_FIRST = srcParam === "webrtc";
const IS_APPLE_WEBKIT = (
  /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1) ||
  (/^((?!chrome|android|crios|fxios|edgios).)*safari/i.test(navigator.userAgent))
);
const supportsNativeHls = !!(audio.canPlayType && (
  audio.canPlayType("application/vnd.apple.mpegurl") !== "" ||
  audio.canPlayType("audio/mpegurl") !== ""
));
const mseCtor = window.MediaSource || window.ManagedMediaSource;
const supportsMseAacHls = !!(
  mseCtor && typeof mseCtor.isTypeSupported === "function" &&
  mseCtor.isTypeSupported('audio/mp4; codecs="mp4a.40.2"')
);
const useNativeHls = IS_APPLE_WEBKIT && supportsNativeHls;
const supportsHls = useNativeHls || supportsMseAacHls || supportsNativeHls;
let preferWebRtc = WEBRTC_FIRST || !supportsHls;
const REDUCED_MOTION = matchMedia("(prefers-reduced-motion: reduce)").matches;

/* ================= 2. 合成奢华音效 (12s 空闲自动挂起，绝不干扰直播 <audio>) ================= */
let fxActx = null;
let fxSuspendTimer = null;

function scheduleFxAudioSuspend() {
  clearTimeout(fxSuspendTimer);
  fxSuspendTimer = setTimeout(() => {
    if (fxActx && fxActx.state === "running") {
      fxActx.suspend().catch(() => {});
    }
  }, 12000);
}

function ensureFxAudio() {
  try {
    fxActx = fxActx || new (window.AudioContext || window.webkitAudioContext)();
    if (fxActx.state === "suspended" || fxActx.state === "interrupted") fxActx.resume().catch(() => {});
    scheduleFxAudioSuspend();
    return fxActx;
  } catch { return null; }
}

function playSynth(kind) {
  const ctx = ensureFxAudio();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    if (kind === "thunder" || kind === "pyro") {
      const dur = kind === "thunder" ? 0.55 : 0.42;
      const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / ch.length, 1.5);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const flt = ctx.createBiquadFilter();
      flt.type = "lowpass";
      flt.frequency.setValueAtTime(kind === "thunder" ? 950 : 620, now);
      flt.frequency.exponentialRampToValueAtTime(110, now + dur);
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.085, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      src.connect(flt); flt.connect(g); g.connect(ctx.destination);
      src.start(now);
      if (kind === "thunder") {
        const o = ctx.createOscillator(), og = ctx.createGain();
        o.type = "sawtooth"; o.frequency.setValueAtTime(1900, now);
        o.frequency.exponentialRampToValueAtTime(160, now + 0.14);
        og.gain.setValueAtTime(0.04, now); og.gain.exponentialRampToValueAtTime(0.0001, now + 0.15);
        o.connect(og); og.connect(ctx.destination); o.start(now); o.stop(now + 0.16);
      }
      return;
    }
    if (kind === "squeak") {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(540, now);
      osc.frequency.exponentialRampToValueAtTime(1150, now + 0.07);
      osc.frequency.exponentialRampToValueAtTime(720, now + 0.15);
      g.gain.setValueAtTime(0.08, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.17);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.18);
      return;
    }
    if (kind === "meow") {
      const osc = ctx.createOscillator(), g = ctx.createGain();
      osc.type = "triangle";
      osc.frequency.setValueAtTime(620, now);
      osc.frequency.exponentialRampToValueAtTime(1060, now + 0.08);
      osc.frequency.exponentialRampToValueAtTime(740, now + 0.21);
      g.gain.setValueAtTime(0.0001, now);
      g.gain.linearRampToValueAtTime(0.08, now + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, now + 0.23);
      osc.connect(g); g.connect(ctx.destination);
      osc.start(now); osc.stop(now + 0.24);
      return;
    }
    if (kind === "dragon") {
      const dur = 0.45;
      const buf = ctx.createBuffer(1, Math.floor(ctx.sampleRate * dur), ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < ch.length; i++) ch[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / ch.length, 1.2);
      const src = ctx.createBufferSource();
      src.buffer = buf;
      const flt = ctx.createBiquadFilter();
      flt.type = "bandpass";
      flt.frequency.setValueAtTime(340, now);
      flt.frequency.exponentialRampToValueAtTime(120, now + dur);
      flt.Q.value = 3.5;
      const g = ctx.createGain();
      g.gain.setValueAtTime(0.12, now);
      g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
      src.connect(flt); flt.connect(g); g.connect(ctx.destination);
      src.start(now);
      [440, 554, 659, 880].forEach((f, idx) => {
        const o = ctx.createOscillator(), og = ctx.createGain();
        const t0 = now + idx * 0.055;
        o.type = "triangle";
        o.frequency.setValueAtTime(f, t0);
        og.gain.setValueAtTime(0.05, t0);
        og.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.22);
        o.connect(og); og.connect(ctx.destination);
        o.start(t0); o.stop(t0 + 0.24);
      });
      return;
    }
    const notes = {
      fanfare: [523.25, 659.25, 783.99, 987.77, 1174.66, 1567.98],
      stop:    [523.25, 392.00, 261.63],
      warp:    [260, 440, 740, 1240, 1980],
      skip:    [587.33, 880.00, 1174.66],
      chime:   [783.99, 1046.50, 1318.51],
      hype:    [659.25, 783.99, 1046.50, 1318.51, 1567.98],
      coins:   [1318.51, 1567.98, 2093.00, 1760.00, 2349.32, 2637.02],
      rainbow: [523.25, 587.33, 659.25, 783.99, 880.00, 1046.50, 1318.51],
      disco:   [329.63, 440.00, 659.25, 880.00, 659.25, 987.77],
      matrix:  [880, 1174.66, 740, 1318.51, 987.77, 1567.98],
      danmaku: [783.99, 987.77, 1174.66, 1567.98],
      chaos:   [261.63, 392.00, 523.25, 659.25, 783.99, 1046.50, 1318.51, 1567.98, 2093.00],
    }[kind] || [660];
    notes.forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = (kind === "warp" || kind === "disco") ? "sawtooth" : (kind === "matrix" ? "square" : "triangle");
      const step = kind === "coins" || kind === "matrix" ? 0.032 : (kind === "fanfare" ? 0.045 : 0.038);
      const t0 = now + i * step;
      o.frequency.setValueAtTime(freq, t0);
      if (kind === "warp") o.frequency.exponentialRampToValueAtTime(freq * 1.55, t0 + 0.16);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(kind === "matrix" ? 0.024 : 0.045, t0 + 0.012);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + (kind === "chaos" || kind === "fanfare" ? 0.38 : 0.24));
      o.connect(g);
      g.connect(ctx.destination);
      o.start(t0);
      o.stop(t0 + 0.42);
    });
  } catch {}
}

/* ================= 3. 实时无侵入 Web Audio 频谱分析器 (后台/部分弹窗自动挂起) ================= */
let analyser = null;
let analyserCtx = null;
let freqData = null;
let tappedMediaStream = null;
let tappedSourceNode = null;

function syncAnalyserAudioState() {
  if (!analyserCtx) return;
  const shouldPause = document.hidden ||
    document.body.classList.contains("wash-open") ||
    document.body.classList.contains("gacha-open");
  if (shouldPause) {
    if (analyserCtx.state === "running") analyserCtx.suspend().catch(() => {});
  } else if (motorOn && started && !manualPause) {
    if (analyserCtx.state === "suspended" || analyserCtx.state === "interrupted") {
      analyserCtx.resume().catch(() => {});
    }
  }
}

function releaseAudioTap() {
  if (tappedSourceNode) {
    try { tappedSourceNode.disconnect(); } catch {}
    tappedSourceNode = null;
  }
  tappedMediaStream = null;
}

function tapStreamForVisualizer(stream) {
  if (!stream || tappedMediaStream === stream) return;
  try {
    analyserCtx = analyserCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (analyserCtx.state === "suspended" || analyserCtx.state === "interrupted") {
      analyserCtx.resume().catch(() => {});
    }
    if (!analyser) {
      analyser = analyserCtx.createAnalyser();
      analyser.fftSize = 256;
      analyser.smoothingTimeConstant = 0.78;
      freqData = new Uint8Array(analyser.frequencyBinCount);
    }
    if (tappedSourceNode) {
      try { tappedSourceNode.disconnect(); } catch {}
      tappedSourceNode = null;
    }
    tappedSourceNode = analyserCtx.createMediaStreamSource(stream);
    tappedSourceNode.connect(analyser);
    tappedMediaStream = stream;
    syncAnalyserAudioState();
  } catch {}
}

function tryTapAudioElement() {
  if (IS_MOBILE) return;
  if (audio.srcObject instanceof MediaStream) {
    tapStreamForVisualizer(audio.srcObject);
    return;
  }
  const cap = audio.captureStream || audio.mozCaptureStream;
  if (typeof cap === "function") {
    try {
      const s = cap.call(audio);
      if (s && s.getAudioTracks && s.getAudioTracks().length) {
        tapStreamForVisualizer(s);
      }
    } catch {}
  }
}

/* ================= 4. 状态与 DOM 引用 ================= */
let mode = null;          // "webrtc" | "hls" | null
let whepReader = null;
let whepSessionUrl = null;
let hls = null;
let hlsFails = 0;
let hlsRecoveries = 0;
let hlsAuthRetries = 0;
let webrtcFails = 0;
let waitTimes = [];
let manualPause = false;
let interruptedPause = false;
let needsFreshAudio = false;
let pausedAt = 0;
let startAttemptAt = 0;
let lastResumeTriggerAt = 0;
let started = false;
let waiting = false;
let motorOn = false;
let audioGen = 0;
let internalPauseDepth = 0;
let lastAudioTime = -1;
let lastAudioProgressAt = 0;
let hlsPlayTimer = null;
let webrtcConnectTimer = null;
let webrtcDisconnectTimer = null;
let playWatchdogTimer = null;
let resumeHealthTimer = null;
let watchdogRecoveries = 0;

let srcText = "JAM IMPERIAL RADIO";
let trackText = "";
let idxText = "";
let statusText = "✨ 准备就绪 · 点击「开启声宴」或中央巨型唱片开播";
let statusErr = false;
let currentCoverUrl = "";
let currentPresets = [
  { id: "daily", label: "日推" },
  { id: "fm", label: "私人FM" },
  { id: "library", label: "媒体库" },
];
let activePresetId = "";

const onairTxt = document.getElementById("onairTxt");
const netBadge = document.getElementById("netBadge");
const speedBadge = document.getElementById("speedBadge");
const vipCountBadge = document.getElementById("vipCountBadge");
const srcLabel = document.getElementById("srcLabel");
const idxChip = document.getElementById("idxChip");
const trackBox = document.getElementById("trackBox");
const trackScroll = document.getElementById("trackScroll");
const statusSub = document.getElementById("statusSub");
const titleTemple = document.getElementById("titleTemple");
const holoDisc = document.getElementById("holoDisc");
const medallion = document.getElementById("medallion");
const discCover = document.getElementById("discCover");
const btnStart = document.getElementById("btnStart");
const startIcon = document.getElementById("startIcon");
const startText = document.getElementById("startText");
const btnSkip = document.getElementById("btnSkip");
const skipLabel = document.getElementById("skipLabel");
const fxToybox = document.getElementById("fxToybox");
const fxWasteBadge = document.getElementById("fxWasteBadge");
const danmakuLayer = document.getElementById("danmakuLayer");
const presetRow = document.getElementById("presetRow");
const strobeFlash = document.getElementById("strobeFlash");
const hypeToast = document.getElementById("hypeToast");
const ribbonA = document.getElementById("ribbonA");
const ribbonB = document.getElementById("ribbonB");
const eqRow = document.getElementById("eqRow");
const stage3dEl = document.getElementById("stage3d");

const EQ_COUNT = 18;
const eqBars = [];
const lastEqScale = new Array(EQ_COUNT).fill("");
let eqSettledIdle = false;
let eqInViewport = true;
{
  const frag = document.createDocumentFragment();
  for (let i = 0; i < EQ_COUNT; i++) {
    const b = document.createElement("span");
    b.className = "eq-bar";
    frag.appendChild(b);
    eqBars.push(b);
  }
  eqRow.appendChild(frag);
}

let toastTimer = null;
function showToast(msg) {
  hypeToast.textContent = msg;
  hypeToast.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => hypeToast.classList.remove("show"), 2200);
}
function triggerFlash() {
  strobeFlash.classList.add("bang");
  requestAnimationFrame(() => requestAnimationFrame(() => strobeFlash.classList.remove("bang")));
}
function flashTemple() {
  titleTemple.classList.remove("flash");
  void titleTemple.offsetWidth;
  titleTemple.classList.add("flash");
}

/* ================= 5. 音源动态配色与 UI 渲染 ================= */
const SRC_THEMES = {
  spotify:    ["#00ff88", "#ffd700"],
  netease:    ["#ff2442", "#ffd700"],
  soundcloud: ["#ff6a00", "#ffd700"],
  bilibili:   ["#ff5c93", "#00f5ff"],
  youtube:    ["#ff1a3c", "#ffb700"],
  bandcamp:   ["#00d2ff", "#ffd700"],
  xiaoyuzhou: ["#5b7cff", "#ff5ee6"],
  qqmusic:    ["#31c27c", "#ffd700"],
  xiaohongshu: ["#ff2442", "#ff758c"],
  file:       ["#c060ff", "#00f5ff"],
  folder:     ["#c060ff", "#ffd700"],
};
let lastThemeSrc = "";
function applySourceTheme(srcName) {
  if (srcName === lastThemeSrc) return;
  lastThemeSrc = srcName;
  const pair = SRC_THEMES[srcName] || ["#ff1e8a", "#00f5ff"];
  document.documentElement.style.setProperty("--accent1", pair[0]);
  document.documentElement.style.setProperty("--accent2", pair[1]);
}

let lastMarqueeKey = "";
let lastDisplayTitle = "";
function updateMarquee(displayTitle) {
  lastDisplayTitle = displayTitle;
  const boxW = Math.round((trackBox.clientWidth || 0) / 8);
  const key = displayTitle + "|" + boxW;
  if (key === lastMarqueeKey && trackScroll.firstChild) return;
  lastMarqueeKey = key;
  trackScroll.classList.remove("scroll");
  trackBox.classList.remove("scrolling");
  trackScroll.style.transform = "";
  trackScroll.innerHTML = "";
  const s1 = document.createElement("span");
  s1.className = "track-text";
  s1.textContent = displayTitle;
  trackScroll.appendChild(s1);
  if (s1.offsetWidth > trackBox.clientWidth - 8) {
    const gap = 84;
    const spacer = document.createElement("span");
    spacer.style.cssText = `display:inline-block;flex:0 0 ${gap}px`;
    const s2 = s1.cloneNode(true);
    trackScroll.appendChild(spacer);
    trackScroll.appendChild(s2);
    const shift = s1.offsetWidth + gap;
    trackScroll.style.setProperty("--shift", shift + "px");
    trackScroll.style.animationDuration = Math.max(shift / 52, 5.5) + "s";
    trackBox.classList.add("scrolling");
    trackScroll.classList.add("scroll");
  }
}

let lastRibbonTxt = "";
function updateRibbon() {
  const liveTxt = trackText
    ? `✦ 👑 GRAND JAM PALACE LIVE ✦ 正在热播：${trackText} ✦ ${srcText || "ROYAL STREAM"} ✦ HIGH-VOLTAGE AUDIO SPECTACLE ✦`
    : `✦ 👑 GRAND JAM PALACE ✦ 皇家尊享超高规格私人电台 ✦ FULL-VOLTAGE AUDIO SPECTACLE ✦ 全星际实时同步直连 ✦`;
  if (liveTxt === lastRibbonTxt) return;
  lastRibbonTxt = liveTxt;
  ribbonA.textContent = liveTxt;
  ribbonB.textContent = liveTxt;
}

function renderUI() {
  const isLive = motorOn && started && !manualPause;
  document.body.classList.toggle("playing", isLive);

  onairTxt.textContent = isLive
    ? "ON AIR · 皇家直连"
    : (motorOn && !manualPause ? "IGNITING · 点火中" : (manualPause ? "PAUSED · 已暂停" : "STANDBY · 待命"));

  netBadge.textContent = !mode
    ? (preferWebRtc ? "⚡ WEBRTC READY" : "💎 HLS READY")
    : (mode === "hls" ? "💎 HLS · 超稳无损" : "⚡ WEBRTC · 极速直连");

  startIcon.textContent = motorOn && !manualPause ? "⏸" : "👑";
  startText.textContent = motorOn && !manualPause ? "暂停声宴" : "开启声宴";

  srcLabel.textContent = srcText || "JAM IMPERIAL RADIO";
  if (idxText) {
    idxChip.textContent = idxText;
    idxChip.style.display = "inline-block";
  } else {
    idxChip.style.display = "none";
  }

  let headline = trackText || "点击皇冠唱片 · 开启声浪盛宴";
  let sub = statusText;
  if (statusErr) {
    sub = statusText || "连接异常";
  } else if (manualPause) {
    if (interruptedPause && statusText) {
      sub = statusText;
    } else {
      sub = (serverPaused && serverPausedSec > 0)
        ? `⏸ 声宴待机挂起于 ${fmtSec(serverPausedSec)} · 点击「开启声宴」断点续播`
        : "⏸ 声宴已暂停 · 点击「开启声宴」瞬间回归";
    }
  } else if (waiting) {
    sub = statusText || "⏳ 高能缓冲中…";
  } else if (motorOn && !started) {
    sub = statusText || "🚀 正在接入皇家音频总线…";
  } else if (isLive) {
    sub = mode === "hls" ? "✨ HLS 稳定直连中 · 全景声浪同步广播" : "⚡ WebRTC 低延迟直连中 · 实时同步广播";
  } else if (serverPaused && serverPausedSec > 0) {
    sub = `⏸ 声宴待机挂起于 ${fmtSec(serverPausedSec)} · 点击「开启声宴」断点续播`;
  }

  statusSub.textContent = sub;
  statusSub.classList.toggle("err", statusErr);
  updateMarquee(headline);
  updateRibbon();
  syncAnalyserAudioState();
}

let serverPaused = false;
let serverPausedSec = 0;
const pageLoadedAt = Date.now();

function fmtSec(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`
    : `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function isActivelyListening() {
  if (manualPause) return false;
  if (motorOn) return true;
  return (Date.now() - pageLoadedAt) < 25000;
}

function setState(text, isErr) {
  statusText = text;
  statusErr = !!isErr;
  renderUI();
}
function modeText() {
  if (mode === "hls") return "HLS · 稳定直播";
  if (mode === "webrtc") return preferWebRtc ? "WebRTC · 实时直播" : "WebRTC · 备路";
  return "连接中…";
}
function startPrimary() {
  if (preferWebRtc) startWebRTC(); else startHLS();
}

function clearPlaybackTimers() {
  clearTimeout(hlsPlayTimer); hlsPlayTimer = null;
  clearTimeout(webrtcConnectTimer); webrtcConnectTimer = null;
  clearTimeout(webrtcDisconnectTimer); webrtcDisconnectTimer = null;
  clearTimeout(resumeHealthTimer); resumeHealthTimer = null;
}

function stopPlayWatchdog() {
  clearInterval(playWatchdogTimer);
  playWatchdogTimer = null;
}

function recreateAudioElement() {
  audioGen++;
  releaseAudioTap();
  const prev = audio;
  internalPauseDepth++;
  try {
    if (prev) {
      try { prev.pause(); } catch {}
      try { prev.srcObject = null; } catch {}
      if (prev.hasAttribute && prev.hasAttribute("src")) {
        try { prev.removeAttribute("src"); prev.load(); } catch {}
      }
    }
  } finally {
    internalPauseDepth--;
  }
  const next = document.createElement("audio");
  next.id = "hlsAudio";
  next.setAttribute("playsinline", "");
  next.setAttribute("webkit-playsinline", "");
  next.playsInline = true;
  next.volume = 1;
  next.muted = false;
  if (prev && prev.parentNode) {
    prev.parentNode.replaceChild(next, prev);
  } else {
    document.body.appendChild(next);
  }
  audio = next;
  lastAudioTime = -1;
  lastAudioProgressAt = 0;
  bindAudioEvents(next, audioGen);
  return next;
}

function teardownTransport({ recreate = false } = {}) {
  clearPlaybackTimers();
  stopPlayWatchdog();
  if (hls) { try { hls.destroy(); } catch {} hls = null; }
  closeWhep();
  if (recreate) {
    recreateAudioElement();
  } else {
    releaseAudioTap();
    internalPauseDepth++;
    try {
      if (audio) {
        try { audio.pause(); } catch {}
        try { audio.srcObject = null; } catch {}
        if (audio.hasAttribute && audio.hasAttribute("src")) {
          try { audio.removeAttribute("src"); audio.load(); } catch {}
        }
      }
    } finally {
      internalPauseDepth--;
    }
    lastAudioTime = -1;
    lastAudioProgressAt = 0;
  }
  started = false;
  waiting = false;
  mode = null;
  needsFreshAudio = false;
}

function attemptAudioPlay(el, gen) {
  if (!el || gen !== audioGen || manualPause || !motorOn) {
    return Promise.resolve(false);
  }
  try {
    el.muted = false;
    el.volume = 1;
    const p = el.play();
    if (p && typeof p.then === "function") {
      return p.then(
        () => true,
        (err) => {
          if (gen !== audioGen || manualPause || !motorOn) return false;
          if (err && err.name === "NotAllowedError") {
            onExternalPause("⏸ 请点击「开启声宴」恢复播放");
          }
          return false;
        }
      );
    }
    return Promise.resolve(true);
  } catch (err) {
    if (gen === audioGen && !manualPause && motorOn && err && err.name === "NotAllowedError") {
      onExternalPause("⏸ 请点击「开启声宴」恢复播放");
    }
    return Promise.resolve(false);
  }
}

function onExternalPause(reason) {
  if (manualPause && !motorOn) return;
  clearPlaybackTimers();
  stopPlayWatchdog();
  lastResumeTriggerAt = 0;
  pausedAt = pausedAt || Date.now();
  interruptedPause = true;
  needsFreshAudio = true;
  motorOn = false;
  manualPause = true;
  started = false;
  waiting = false;
  if (hls) { try { hls.stopLoad(); } catch {} }
  if (analyserCtx && analyserCtx.state === "running") {
    analyserCtx.suspend().catch(() => {});
  }
  setState(reason || "⏸ 播放已被其他应用中断 · 点击「开启声宴」恢复");
  syncMediaSession();
}

function rebuildCurrentTransport(reason, { fromUserGesture = false } = {}) {
  if (manualPause || !motorOn) return;
  teardownTransport({ recreate: true });
  startAttemptAt = Date.now();
  if (preferWebRtc || !supportsHls) {
    startWebRTC(reason, { fromUserGesture });
  } else {
    startHLS(reason);
  }
}

function resumeFromInterruption(reason) {
  const now = Date.now();
  if (motorOn && !manualPause && ((started && !audio.paused) || (lastResumeTriggerAt > 0 && now - lastResumeTriggerAt < 1500))) {
    return;
  }
  lastResumeTriggerAt = now;
  manualPause = false;
  interruptedPause = false;
  motorOn = true;
  watchdogRecoveries = 0;
  hlsAuthRetries = 0;
  rebuildCurrentTransport(reason || "正在自动恢复播放…");
  refreshNP();
  const checkGen = audioGen;
  clearTimeout(resumeHealthTimer);
  resumeHealthTimer = setTimeout(() => {
    resumeHealthTimer = null;
    if (checkGen === audioGen && motorOn && !manualPause && !started && audio.paused) {
      onExternalPause("⏸ 请点击「开启声宴」恢复播放");
    }
  }, 3500);
}

function startPlayWatchdog() {
  stopPlayWatchdog();
  playWatchdogTimer = setInterval(() => {
    if (!motorOn || manualPause || !mode) return;
    if (audio.paused && started) {
      onExternalPause("⏸ 播放已中断 · 点击「开启声宴」恢复");
      return;
    }
    if (!document.hidden && started && !audio.paused && Date.now() - lastSkipTime >= 8000) {
      if (mode === "webrtc" && isWebRtcDead()) {
        if (watchdogRecoveries < 2) {
          watchdogRecoveries++;
          rebuildCurrentTransport("WebRTC 音频中断，重连中…");
        }
        return;
      }
      if (mode === "hls") {
        const curTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
        const progressDelta = lastAudioTime >= 0 ? Math.abs(curTime - lastAudioTime) : 0;
        if (lastAudioProgressAt > 0 && (Date.now() - lastAudioProgressAt >= 8000) && progressDelta < 0.05) {
          if (watchdogRecoveries < 2) {
            watchdogRecoveries++;
            lastAudioProgressAt = Date.now();
            rebuildCurrentTransport("音频流卡滞，自动重建中…");
          }
        }
      }
    }
  }, 3000);
}

/* ================= 6. WebRTC / WHEP ================= */
function closeWhep(pcOverride) {
  const targetPc = pcOverride || whepReader;
  const needsHttpDelete = !pcOverride && whepSessionUrl && (!targetPc || targetPc.connectionState !== "connected");
  if (!pcOverride && whepSessionUrl) {
    const u = whepSessionUrl;
    whepSessionUrl = null;
    if (needsHttpDelete) fetch(u, { method: "DELETE" }).catch(() => {});
  }
  if (targetPc) {
    try { targetPc.close(); } catch {}
    if (!pcOverride || whepReader === targetPc) whepReader = null;
  }
}

function isWebRtcDead() {
  if (!whepReader) return true;
  const cs = whepReader.connectionState;
  const ics = whepReader.iceConnectionState;
  if (cs === "failed" || cs === "closed" || cs === "disconnected") return true;
  if (ics === "failed" || ics === "closed" || ics === "disconnected") return true;
  if (started) {
    const stream = audio.srcObject;
    const tracks = stream && stream.getAudioTracks ? stream.getAudioTracks() : [];
    if (!tracks.length || tracks.every((t) => t.readyState !== "live")) return true;
  }
  return false;
}

function buildTrickleFragment(sdp, cand) {
  if (!sdp || !cand || !cand.candidate) return null;
  const ufrag = (sdp.match(/^a=ice-ufrag:([^\r\n]+)/m) || [])[1];
  const pwd = (sdp.match(/^a=ice-pwd:([^\r\n]+)/m) || [])[1];
  const media = (sdp.match(/^m=([^\r\n]+)/m) || [])[1] || "audio 9 UDP/TLS/RTP/SAVPF 111";
  const mid = cand.sdpMid || (sdp.match(/^a=mid:([^\r\n]+)/m) || [])[1] || "0";
  if (!ufrag || !pwd) return null;
  return `a=ice-ufrag:${ufrag}\r\na=ice-pwd:${pwd}\r\nm=${media}\r\na=mid:${mid}\r\na=${cand.candidate}\r\n`;
}

async function whepStart(targetAudio, myGen) {
  const pc = new RTCPeerConnection({ iceServers: [] });
  let sessionUrl = null;
  let localOfferSdp = "";
  const pending = [];

  const sendCandidate = (cand) => {
    if (!sessionUrl) return;
    const frag = buildTrickleFragment(localOfferSdp, cand);
    if (!frag) return;
    fetch(sessionUrl, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/trickle-ice-sdpfrag",
        "If-Match": "*",
      },
      body: frag,
    }).catch(() => {});
  };

  pc.addTransceiver("audio", { direction: "recvonly" });
  pc.ontrack = (ev) => {
    if (myGen !== audioGen || manualPause || !motorOn) return;
    if (ev.receiver && ev.receiver.jitterBufferTarget !== undefined) {
      try { ev.receiver.jitterBufferTarget = 1000; } catch {}
    }
    targetAudio.srcObject = ev.streams[0];
    if (!IS_MOBILE) tapStreamForVisualizer(ev.streams[0]);
    attemptAudioPlay(targetAudio, myGen);
    targetAudio.addEventListener("canplay", () => {
      if (myGen === audioGen && mode === "webrtc" && !manualPause && motorOn) {
        attemptAudioPlay(targetAudio, myGen);
      }
    }, { once: true });
  };

  const handleStateChange = () => {
    if (whepReader !== pc || myGen !== audioGen) return;
    const cs = pc.connectionState;
    const ics = pc.iceConnectionState;
    if (cs === "connected" || ics === "connected" || ics === "completed") {
      clearTimeout(webrtcDisconnectTimer); webrtcDisconnectTimer = null;
      clearTimeout(webrtcConnectTimer); webrtcConnectTimer = null;
      return;
    }
    if (cs === "failed" || cs === "closed" || ics === "failed" || ics === "closed") {
      teardownTransport({ recreate: true });
      if (!manualPause && motorOn) {
        if (supportsHls && !preferWebRtc) {
          setState("切回 HLS 稳定播放…", true);
          startHLS();
        } else {
          setState("连接断开, 重连中…", true);
          startWebRTC();
        }
      }
      return;
    }
    if ((cs === "disconnected" || ics === "disconnected") && !manualPause && motorOn) {
      if (!webrtcDisconnectTimer) {
        webrtcDisconnectTimer = setTimeout(() => {
          webrtcDisconnectTimer = null;
          if (whepReader === pc && myGen === audioGen && !manualPause && motorOn && isWebRtcDead()) {
            teardownTransport({ recreate: true });
            if (supportsHls && !preferWebRtc) {
              setState("切回 HLS 稳定播放…", true);
              startHLS();
            } else {
              startWebRTC("网络切换，重连中");
            }
          }
        }, 4000);
      }
    }
  };
  pc.onconnectionstatechange = handleStateChange;
  pc.oniceconnectionstatechange = handleStateChange;
  pc.onicecandidate = (ev) => {
    if (ev.candidate && sessionUrl) {
      sendCandidate(ev.candidate);
    } else if (ev.candidate) {
      pending.push(ev.candidate);
    }
  };

  const offer = await pc.createOffer();
  localOfferSdp = offer.sdp || "";
  await pc.setLocalDescription(offer);

  const res = await fetch("/whep", {
    method: "POST",
    headers: { "Content-Type": "application/sdp" },
    body: offer.sdp,
  });
  if (!res.ok) throw new Error("WHEP " + res.status);
  const loc = res.headers.get("Location");
  sessionUrl = loc ? new URL(loc, location.href).href : null;
  const answer = await res.text();
  await pc.setRemoteDescription({ type: "answer", sdp: answer });

  for (const c of pending) sendCandidate(c);
  return { pc, sessionUrl };
}

async function startWebRTC(reason, { fromUserGesture = false } = {}) {
  if (manualPause || !motorOn) return;
  if (mode !== null || needsFreshAudio || hls || whepReader || audio.srcObject || (audio.hasAttribute && audio.hasAttribute("src"))) {
    teardownTransport({ recreate: true });
  } else {
    clearPlaybackTimers();
    stopPlayWatchdog();
  }
  const myGen = audioGen;
  const myAudio = audio;
  startAttemptAt = Date.now();
  setState("🚀 正在建立极速 WebRTC 直连…");
  if (fromUserGesture) {
    try { const p = myAudio.play(); if (p && p.catch) p.catch(() => {}); } catch {}
  }
  try {
    const { pc, sessionUrl } = await whepStart(myAudio, myGen);
    if (manualPause || !motorOn || myGen !== audioGen) {
      closeWhep(pc);
      if (sessionUrl) fetch(sessionUrl, { method: "DELETE" }).catch(() => {});
      return;
    }
    whepReader = pc;
    whepSessionUrl = sessionUrl;
    mode = "webrtc";
    webrtcFails = 0;
    waitTimes = [];
    setState((reason ? reason + " · " : "") + modeText());
    clearTimeout(webrtcConnectTimer);
    webrtcConnectTimer = setTimeout(() => {
      if (myGen === audioGen && mode === "webrtc" && whepReader === pc && !manualPause && motorOn && !started && pc.connectionState !== "connected") {
        failWebRTC(new Error("WebRTC connect timeout"));
      }
    }, 8000);
  } catch (e) {
    if (myGen === audioGen) failWebRTC(e);
  }
}

function failWebRTC() {
  webrtcFails++;
  teardownTransport({ recreate: true });
  if (manualPause || !motorOn) return;
  if (webrtcFails >= 2) {
    if (supportsHls && !preferWebRtc) {
      startHLS("WebRTC 不通，切入 HLS 稳定直连");
    } else if (supportsHls && preferWebRtc) {
      preferWebRtc = false;
      startHLS("WebRTC 不通，自动降级至 HLS 稳定直连");
    } else {
      setState("网络不佳，5 秒后自动重试…", true);
      webrtcConnectTimer = setTimeout(() => { if (!manualPause && motorOn) startWebRTC(); }, 5000);
    }
  } else {
    setState("WebRTC 重试中…", true);
    webrtcConnectTimer = setTimeout(() => { if (!manualPause && motorOn) startWebRTC(); }, 1500);
  }
}

/* ================= 7. HLS 主路 (全平台 AAC-LC fMP4) ================= */
function startHLS(reason) {
  if (manualPause || !motorOn) return;
  if (!supportsHls) {
    startWebRTC(reason || "切至 WebRTC 播放");
    return;
  }
  if (mode === "hls" && !needsFreshAudio) {
    attemptAudioPlay(audio, audioGen);
    return;
  }
  if (mode !== null || needsFreshAudio || hls || whepReader || audio.srcObject || (audio.hasAttribute && audio.hasAttribute("src"))) {
    teardownTransport({ recreate: true });
  } else {
    clearPlaybackTimers();
    stopPlayWatchdog();
  }
  const myGen = audioGen;
  const url = freshHlsUrl();
  startAttemptAt = Date.now();
  started = false;
  waiting = false;
  mode = "hls";
  hlsRecoveries = 0;
  waitTimes = [];
  setState(reason ? reason + " · " + modeText() : "💎 正在接入 HLS 黄金音频流…");

  if (useNativeHls) {
    audio.src = url;
    audio.load();
  } else if (supportsMseAacHls) {
    if (!window.Hls) {
      setState("💎 正在按需装载 HLS 解码器…");
      ensureHlsLoaded()
        .then(() => {
          if (myGen !== audioGen || mode !== "hls" || manualPause || !motorOn || preferWebRtc) return;
          if (!window.Hls || !Hls.isSupported()) {
            failHLS();
            return;
          }
          mode = null;
          startHLS(reason);
        })
        .catch(() => {
          if (myGen === audioGen && mode === "hls" && !manualPause && motorOn) failHLS();
        });
      return;
    }
    if (!Hls.isSupported()) {
      failHLS();
      return;
    }
    if (!window.MediaSource && window.ManagedMediaSource) {
      audio.disableRemotePlayback = true;
    }
    hls = new Hls({
      lowLatencyMode: false,
      liveSyncDurationCount: 5,
      liveMaxLatencyDurationCount: 16,
      maxBufferLength: 30,
      maxMaxBufferLength: 60,
      backBufferLength: 30,
      enableWorker: true,
      manifestLoadingTimeOut: 20000,
      fragLoadingTimeOut: 20000,
      xhrSetup: (xhr) => { xhr.withCredentials = true; },
    });
    hls.attachMedia(audio);
    hls.loadSource(url);
    hls.on(Hls.Events.MANIFEST_PARSED, () => {
      if (myGen === audioGen && mode === "hls" && !manualPause && motorOn) {
        attemptAudioPlay(audio, myGen);
      }
    });
    hls.on(Hls.Events.FRAG_LOADED, () => {
      if (myGen !== audioGen) return;
      hlsRecoveries = 0;
      hlsAuthRetries = 0;
    });
    hls.on(Hls.Events.ERROR, (_, d) => {
      if (myGen !== audioGen || !d || !d.fatal) return;
      const respCode = d.response && d.response.code;
      if (d.type === Hls.ErrorTypes.NETWORK_ERROR && (respCode === 401 || respCode === 403)) {
        hlsAuthRetries++;
        if (hlsAuthRetries <= 2) {
          rebuildCurrentTransport("刷新 HLS 会话中…");
        } else {
          hlsAuthRetries = 0;
          failHLS();
        }
        return;
      }
      hlsRecoveries++;
      if (hlsRecoveries <= 3 && d.type === Hls.ErrorTypes.NETWORK_ERROR) {
        hls.startLoad();
      } else if (hlsRecoveries <= 3 && d.type === Hls.ErrorTypes.MEDIA_ERROR) {
        hls.recoverMediaError();
      } else {
        failHLS();
      }
    });
  } else if (supportsNativeHls) {
    audio.src = url;
    audio.load();
  } else {
    mode = null;
    startWebRTC("浏览器无 HLS 支持");
    return;
  }
  const playEl = audio;
  playEl.addEventListener("canplay", () => {
    if (myGen === audioGen && mode === "hls" && !manualPause && motorOn) {
      attemptAudioPlay(playEl, myGen);
    }
  }, { once: true });
  attemptAudioPlay(playEl, myGen);
  clearTimeout(hlsPlayTimer);
  hlsPlayTimer = setTimeout(() => {
    if (myGen === audioGen && mode === "hls" && !manualPause && motorOn && !started) {
      failHLS();
    }
  }, 12000);
}

function failHLS() {
  hlsFails++;
  hlsAuthRetries = 0;
  teardownTransport({ recreate: true });
  if (manualPause || !motorOn) return;
  if (hlsFails >= 2) {
    startWebRTC("HLS 暂不可用，切入 WebRTC 备路");
  } else {
    setState("HLS 重试中…", true);
    hlsPlayTimer = setTimeout(() => {
      hlsPlayTimer = null;
      if (!manualPause && motorOn) startHLS();
    }, 1500);
  }
}

/* ================= 8. 播放 / 暂停 & 协议手动切换 ================= */
function toggleTransport() {
  if (!supportsHls) {
    showToast("⚡ 当前浏览器不支持 HLS，已自动使用 WebRTC 直连");
    return;
  }
  const activeMode = mode || (preferWebRtc ? "webrtc" : "hls");
  const nextIsWebRtc = activeMode === "hls";
  preferWebRtc = nextIsWebRtc;
  playSynth("chime");
  if (motorOn && !manualPause) {
    if (nextIsWebRtc) {
      showToast("⚡ 正在切换至 WebRTC 极速低延迟直连");
      startWebRTC("手动切至 WebRTC", { fromUserGesture: true });
    } else {
      showToast("💎 正在切换至 HLS 超稳防变调主路");
      startHLS("手动切至 HLS");
    }
  } else {
    if (mode || hls || whepReader || audio.srcObject || (audio.hasAttribute && audio.hasAttribute("src"))) {
      teardownTransport({ recreate: false });
      needsFreshAudio = true;
    }
    showToast(nextIsWebRtc ? "⚡ 已预设 WebRTC 极速模式 (低延迟)" : "💎 已预设 HLS 超稳主路 (防变调抗丢包)");
    renderUI();
  }
}
netBadge.addEventListener("click", toggleTransport);

function togglePlay() {
  if (!motorOn) {
    lastResumeTriggerAt = 0;
    manualPause = false;
    interruptedPause = false;
    motorOn = true;
    watchdogRecoveries = 0;
    hlsAuthRetries = 0;
    if (mode !== null || needsFreshAudio || hls || whepReader || audio.srcObject || (audio.hasAttribute && audio.hasAttribute("src"))) {
      teardownTransport({ recreate: true });
    }
    startAttemptAt = Date.now();
    setState("🚀 正在点燃音频引擎…");
    if (preferWebRtc || !supportsHls) {
      startWebRTC(undefined, { fromUserGesture: true });
    } else {
      startHLS();
    }
    refreshNP();
    playSynth("fanfare");
    triggerFlash();
    launchSalvo(3);
    spawnShockwave(discCenter.x, discCenter.y, "#ffd700", 1.35);
    showToast("👑 皇家声宴已点燃 · FULL POWER!");
    resumeMainLoop();
    return;
  }
  if (mode && !started) {
    if (Date.now() - startAttemptAt > 1500 || (mode === "webrtc" && isWebRtcDead()) || audio.paused) {
      rebuildCurrentTransport("重新接入音频流…", { fromUserGesture: true });
      return;
    }
    attemptAudioPlay(audio, audioGen);
    setState("🚀 正在接入音频流…");
    return;
  }
  if (audio.paused) {
    rebuildCurrentTransport("恢复播放中…", { fromUserGesture: true });
    refreshNP();
    return;
  }
  clearPlaybackTimers();
  stopPlayWatchdog();
  internalPauseDepth++;
  try {
    audio.pause();
    if (hls) { try { hls.stopLoad(); } catch {} }
  } finally {
    internalPauseDepth--;
  }
  pausedAt = Date.now();
  lastResumeTriggerAt = 0;
  manualPause = true;
  interruptedPause = false;
  needsFreshAudio = true;
  motorOn = false;
  started = false;
  waiting = false;
  playSynth("stop");
  setState("已暂停");
  syncMediaSession();
  try { if (tabChan) tabChan.postMessage("tab-closing"); } catch {}
  try {
    fetch(`/np/leave?cid=${encodeURIComponent(CLIENT_ID)}`, { method: "POST", keepalive: true }).catch(() => {});
  } catch {}
}

btnStart.addEventListener("click", togglePlay);
medallion.addEventListener("click", togglePlay);
medallion.addEventListener("keydown", (e) => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); togglePlay(); }
});

// 鼠标划过或触摸播放键瞬间按需拉取 hls.light.min.js
if (!useNativeHls && supportsMseAacHls && !preferWebRtc) {
  const prewarmHls = () => { ensureHlsLoaded().catch(() => {}); };
  [btnStart, medallion].forEach((el) => {
    el.addEventListener("pointerenter", prewarmHls, { once: true, passive: true });
    el.addEventListener("touchstart", prewarmHls, { once: true, passive: true });
  });
}

/* ================= 9. SKIP 切歌 / 频道预设 / 撒花狂欢 ================= */
let skipCooldownTimer = null;
let lastSkipTime = 0;
function setSkipCooldown(sec) {
  let rem = sec;
  btnSkip.disabled = true;
  clearInterval(skipCooldownTimer);
  skipLabel.textContent = `${rem}S 冷却`;
  skipCooldownTimer = setInterval(() => {
    rem--;
    if (rem <= 0) {
      clearInterval(skipCooldownTimer);
      btnSkip.disabled = false;
      skipLabel.textContent = "华丽切歌";
    } else {
      skipLabel.textContent = `${rem}S 冷却`;
    }
  }, 1000);
}

btnSkip.addEventListener("click", async () => {
  if (btnSkip.disabled) return;
  btnSkip.disabled = true;
  playSynth("skip");
  triggerFlash();
  warpBoost = 3.2;
  launchSalvo(3);
  spawnShockwave(discCenter.x, discCenter.y, "#ff1e8a", 1.7);
  flashTemple();
  showToast("🚀 华丽切歌中 · NEXT TRACK!");
  lastSkipTime = Date.now();
  resumeMainLoop();
  try {
    const r = await fetch(`/np/skip?cid=${encodeURIComponent(CLIENT_ID)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cid: CLIENT_ID }),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok) {
      setSkipCooldown(15);
      setTimeout(refreshNP, 1500);
      setTimeout(refreshNP, 4000);
    } else if (r.status === 429) {
      setSkipCooldown(Math.ceil(data.retry_after || 5));
    } else {
      setSkipCooldown(5);
    }
  } catch {
    setSkipCooldown(5);
  }
});

let presetCooldownUntil = 0;
let lastPresetsSig = "";
function renderPresets() {
  const now = Date.now();
  const cooling = now < presetCooldownUntil;
  const sig = currentPresets.map((p) => p.id + ":" + p.label).join("|") + "|" + activePresetId + "|" + (cooling ? 1 : 0);
  if (sig === lastPresetsSig && presetRow.children.length > 0) return;
  lastPresetsSig = sig;

  const frag = document.createDocumentFragment();
  const label = document.createElement("span");
  label.className = "preset-label";
  label.textContent = "✦ 皇家频道";
  frag.appendChild(label);
  for (const p of currentPresets) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "preset-btn" + (p.id === activePresetId ? " active" : "");
    btn.textContent = p.label;
    btn.disabled = cooling;
    btn.addEventListener("click", () => switchPreset(p.id, p.label));
    frag.appendChild(btn);
  }
  presetRow.innerHTML = "";
  presetRow.appendChild(frag);
}

async function switchPreset(id, label) {
  if (Date.now() < presetCooldownUntil) return;
  presetCooldownUntil = Date.now() + 15000;
  renderPresets();
  playSynth("chime");
  triggerFlash();
  launchSalvo(3);
  spawnShockwave(discCenter.x, discCenter.y, "#ffd700", 1.5);
  showToast(`👑 切入皇家频道「${label}」!`);
  lastSkipTime = Date.now();
  resumeMainLoop();
  try {
    const r = await fetch(`/np/preset?cid=${encodeURIComponent(CLIENT_ID)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id, cid: CLIENT_ID }),
    });
    const data = await r.json().catch(() => ({}));
    if (r.ok) {
      activePresetId = id;
      presetCooldownUntil = Date.now() + 15000;
      setTimeout(refreshNP, 1500);
      setTimeout(refreshNP, 4000);
    } else if (r.status === 429) {
      const waitSec = Math.ceil(data.retry_after || 5);
      presetCooldownUntil = Date.now() + waitSec * 1000;
      showToast(`⏳ 频道切换冷却中 (${waitSec}s)`);
    } else {
      presetCooldownUntil = Date.now() + 3000;
    }
  } catch {
    presetCooldownUntil = Date.now() + 3000;
  }
  renderPresets();
  setTimeout(renderPresets, Math.max(200, presetCooldownUntil - Date.now() + 80));
}

/* ================= 10. 尊贵无用特效台 ================= */
let wastedClicks = parseInt(sessionStorage.getItem("jam_waste_clicks") || "0", 10) || 0;
function bumpWastedClicks() {
  wastedClicks++;
  try { sessionStorage.setItem("jam_waste_clicks", String(wastedClicks)); } catch {}
  fxWasteBadge.textContent = `已纯炫酷 ${wastedClicks} 次`;
}
if (wastedClicks > 0) fxWasteBadge.textContent = `已纯炫酷 ${wastedClicks} 次`;

let shakeTimer = null, rainbowTimer = null, warpAnimTimer = null;
function triggerBodyAnim(cls, ms, slot) {
  document.body.classList.remove(cls);
  void document.body.offsetWidth;
  document.body.classList.add(cls);
  if (slot === "shake") { clearTimeout(shakeTimer); shakeTimer = setTimeout(() => document.body.classList.remove(cls), ms); }
  else if (slot === "rainbow") { clearTimeout(rainbowTimer); rainbowTimer = setTimeout(() => document.body.classList.remove(cls), ms); }
  else if (slot === "warp") { clearTimeout(warpAnimTimer); warpAnimTimer = setTimeout(() => document.body.classList.remove(cls), ms); }
}

function triggerFlashColor(bg) {
  strobeFlash.style.background = bg || "";
  strobeFlash.classList.add("bang");
  requestAnimationFrame(() => requestAnimationFrame(() => strobeFlash.classList.remove("bang")));
}

const DANMAKU_POOL = [
  "👑 666666666666666!!",
  "🎆 太浮夸了救命但我好爱!!",
  "💎 尊贵无敌 · 皇家电台万岁!!",
  "🤣 这个按钮屁用没有但我停不下来!!",
  "⚡ 音质瞬间提升 999% (纯心理作用)",
  "🔥 赛博凡尔赛宫 · 排面拉满!!",
  "💰 壕无人性 · 全场撒黄金!!",
  "🎇 蹦迪模式全开 · 全员起立!!",
  "🐉 弹幕护体 · 气场两米八!!",
  "✨ 这特效看着像花了一百万!!",
  "🚀 皇冠唱片永不熄火!!",
  "🌈 七彩圣光普照大地!!",
  "🎉 恭喜您成功浪费了一次点击!!",
  "💫 全星际最浮夸私人电台!!",
];
const DANMAKU_COLORS = ["#ffd700", "#ff4db8", "#00f5ff", "#fff7b8", "#c084fc", "#34d399", "#ff9d00"];

function fireDanmaku(count) {
  const n = count || 16;
  for (let i = 0; i < n; i++) {
    setTimeout(() => {
      if (danmakuLayer.childElementCount > 45) return;
      const el = document.createElement("div");
      el.className = "danmaku-item";
      el.textContent = DANMAKU_POOL[(Math.random() * DANMAKU_POOL.length) | 0];
      el.style.top = (8 + Math.random() * 76) + "vh";
      el.style.fontSize = (16 + Math.random() * 18) + "px";
      el.style.color = DANMAKU_COLORS[(Math.random() * DANMAKU_COLORS.length) | 0];
      const dur = 3.2 + Math.random() * 2.6;
      el.style.animationDuration = dur + "s";
      danmakuLayer.appendChild(el);
      setTimeout(() => el.remove(), dur * 1000 + 200);
    }, i * 110);
  }
}

function runUselessFx(fx, silentToast) {
  if (!silentToast) bumpWastedClicks();
  if (fx === "confetti") {
    playSynth("hype");
    triggerFlashColor();
    warpBoost = Math.min(4.5, warpBoost + 2.0);
    launchSalvo(2, true);
    spawnShockwave(discCenter.x, discCenter.y, "#ffd700", 1.7);
    if (!silentToast) showToast("🎆 全场撒金箔礼花！！(啥也没改变)");
  } else if (fx === "lightning") {
    playSynth("thunder");
    triggerBodyAnim("fx-shake", 460, "shake");
    triggerFlashColor("radial-gradient(circle at 50% 25%, rgba(220,255,255,.92), rgba(0,245,255,.4) 48%, transparent 80%)");
    spawnLightningStorm(3);
    spawnShockwave(discCenter.x, discCenter.y, "#00f5ff", 1.6);
    if (!silentToast) showToast("⚡ 九天紫电降临！！(音轨纹丝不动)");
  } else if (fx === "goldrain") {
    playSynth("coins");
    spawnGoldRain(28);
    spawnShockwave(discCenter.x, discCenter.y, "#ffd700", 1.35);
    if (!silentToast) showToast("🌧️ 天降黄金钻石雨！！(余额 +0.00)");
  } else if (fx === "vortex") {
    playSynth("warp");
    triggerBodyAnim("fx-warp", 850, "warp");
    warpBoost = 4.8;
    spawnWarpStars(40);
    spawnShockwave(discCenter.x, discCenter.y, "#c084fc", 2.0);
    if (!silentToast) showToast("🌀 曲速空间扭曲启动！！(原地踏步)");
  } else if (fx === "rainbow") {
    playSynth("rainbow");
    triggerBodyAnim("fx-rainbow", 1400, "rainbow");
    triggerFlashColor("radial-gradient(circle at 50% 45%, rgba(255,255,255,.85), rgba(255,30,138,.45) 45%, rgba(0,245,255,.25) 75%, transparent 90%)");
    ["#ff1e56", "#ffd700", "#00f5ff", "#c084fc"].forEach((col, i) => {
      setTimeout(() => spawnShockwave(discCenter.x, discCenter.y, col, 1.1 + i * 0.2), i * 80);
    });
    burstParticles(discCenter.x, discCenter.y, 28, PALETTE, true);
    if (!silentToast) showToast("🌈 七彩彩虹核爆！！(毫无实际用途)");
  } else if (fx === "disco") {
    playSynth("disco");
    discoTimer = Math.max(discoTimer, 2.8);
    warpBoost = Math.min(4.0, warpBoost + 1.8);
    spawnShockwave(discCenter.x, discCenter.y, "#ff4db8", 1.5);
    if (!silentToast) showToast("🎇 皇家迪厅激光网全开！！(假装在蹦迪)");
  } else if (fx === "meteors") {
    playSynth("chime");
    spawnMeteorShower(7);
    if (!silentToast) showToast("☄️ 七连星陨石轰炸！！(许愿也没用)");
  } else if (fx === "pyro") {
    playSynth("pyro");
    triggerBodyAnim("fx-shake", 420, "shake");
    pyroTimer = Math.max(pyroTimer, 1.8);
    triggerFlashColor("radial-gradient(circle at 50% 95%, rgba(255,210,90,.85), rgba(255,70,0,.42) 45%, transparent 80%)");
    if (!silentToast) showToast("🔥 舞台烈焰喷泉！！(温度 +0°C)");
  } else if (fx === "matrix") {
    playSynth("matrix");
    startMatrixRain(3.2);
    if (!silentToast) showToast("💚 赛博黑客矩阵入侵！！(其实啥也没黑)");
  } else if (fx === "danmaku") {
    playSynth("danmaku");
    fireDanmaku(10);
    if (!silentToast) showToast("🐉 皇家奢华弹幕护体！！(气势 +9999)");
  } else if (fx === "nailoong") {
    triggerNailoongRampage();
  } else if (fx === "chaos") {
    playSynth("chaos");
    triggerBodyAnim("fx-shake", 550, "shake");
    triggerBodyAnim("fx-rainbow", 1600, "rainbow");
    triggerBodyAnim("fx-warp", 850, "warp");
    triggerFlashColor();
    warpBoost = 5.0;
    launchSalvo(3, true);
    spawnLightningStorm(3);
    spawnGoldRain(28);
    spawnWarpStars(36);
    spawnMeteorShower(6);
    discoTimer = 2.8;
    pyroTimer = 2.0;
    startMatrixRain(3.0);
    fireDanmaku(10);
    if (typeof spawnAllStarClones === "function") spawnAllStarClones();
    ["#ffd700", "#ff1e8a", "#00f5ff", "#c084fc"].forEach((col, i) => {
      setTimeout(() => spawnShockwave(discCenter.x, discCenter.y, col, 1.4 + i * 0.28), i * 110);
    });
    showToast("☢️ 全部特效 + 三宠齐飞全开！！(依然屁用没有！！)");
  }
  resumeMainLoop();
}

fxToybox.addEventListener("click", (e) => {
  const btn = e.target.closest("button[data-fx]");
  if (!btn) return;
  runUselessFx(btn.dataset.fx, false);
});

/* ================= 11. 独立巨型「终极音质提升」玄学假按钮 ================= */
const btnHifiBoost = document.getElementById("btnHifiBoost");
const hiresSealBot = document.getElementById("hiresSealBot");
const hifiTitleEl = document.getElementById("hifiTitle");
const hifiSubEl = document.getElementById("hifiSub");
const hifiLvlPill = document.getElementById("hifiLvlPill");
const hifiHudBadge = document.getElementById("hifiHudBadge");
const hifiOverlay = document.getElementById("hifiOverlay");
const hifiRitualTag = document.getElementById("hifiRitualTag");
const hifiRitualIco = document.getElementById("hifiRitualIco");
const hifiRitualName = document.getElementById("hifiRitualName");
const hifiStatBit = document.getElementById("hifiStatBit");
const hifiStatRate = document.getElementById("hifiStatRate");
const hifiStatBrain = document.getElementById("hifiStatBrain");
const hifiProgFill = document.getElementById("hifiProgFill");
const hifiRitualNote = document.getElementById("hifiRitualNote");

const HIFI_TIERS = [
  { ico: "⚡", pill: "Lv.1 火电",   seal: "320K",   hud: "⚡ 火电玄学",   name: "华北火电直供 · 声底温暖",     bit: "320 kbps",    rate: "48 kHz",    brain: "+188%",   note: "✓ 人声似乎暖了一点（实际音频 0 改动）" },
  { ico: "💧", pill: "Lv.2 水电",   seal: "24BIT",  hud: "💧 水电通透",   name: "雅鲁藏布纯水电 · 声场通透",   bit: "1,411 kbps",  rate: "96 kHz",    brain: "+360%",   note: "✓ 感觉通透得像山泉（其实是同一条 Opus 流）" },
  { ico: "☢️", pill: "Lv.3 核电",   seal: "DSD256", hud: "☢️ 核电暴烈",   name: "大亚湾核电直驱 · 动态暴烈",   bit: "9,216 kbps",  rate: "DSD256",    brain: "+666%",   note: "✓ 低频下潜至地心（全凭脑放想象）" },
  { ico: "🪙", pill: "Lv.4 单晶金", seal: "DSD512", hud: "🪙 单晶足金",   name: "9999足金单晶铜 · 空气感拉满", bit: "22,579 kbps", rate: "DSD512",    brain: "+999%",   note: "✓ 听见了不存在的松香味（依然 0 字节变动）" },
  { ico: "🔮", pill: "Lv.5 量子",   seal: "MQA∞",   hud: "🔮 量子母带",   name: "量子避震脚钉 · 漆黑背景零噪", bit: "88,888 kbps", rate: "768 kHz",   brain: "+2888%",  note: "✓ 高音甜中音准低音沉（纯玄学脑补）" },
  { ico: "🌌", pill: "Lv.6 黑洞",   seal: "9999K",  hud: "🌌 黑洞母带",   name: "银河系黑洞母带 · 耳边喘气级", bit: "999,999k",    rate: "9999 kHz",  brain: "+9999%",  note: "✓ 歌手仿佛坐在你肩膀上唱（其实啥也没改）" },
  { ico: "👑", pill: "Lv.MAX 神级", seal: "GOD∞",   hud: "👑 宇宙神级",   name: "宇宙终极玄学神级母带！！",     bit: "∞ Gbps",      rate: "∞ Hz",      brain: "+99999%", note: "✓ 已突破物理定律（真实码率仍是 128k Opus）" },
];

let hifiLevel = 0;
let hifiHideTimer = null;
let hifiScrambleRaf = null;

function playHifiAscension(lvl) {
  const ctx = ensureFxAudio();
  if (!ctx) return;
  try {
    const now = ctx.currentTime;
    const shift = Math.pow(1.06, Math.min(lvl, 12));
    const chord = [261.63, 329.63, 392.00, 523.25, 659.25, 783.99, 1046.50, 1318.51, 1567.98];
    chord.forEach((f, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = i % 2 === 0 ? "triangle" : "sine";
      const t0 = now + i * 0.042;
      o.frequency.setValueAtTime(f * shift, t0);
      o.frequency.exponentialRampToValueAtTime(f * shift * 1.015, t0 + 0.55);
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(0.042, t0 + 0.025);
      g.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.62);
      o.connect(g);
      g.connect(ctx.destination);
      o.start(t0);
      o.stop(t0 + 0.65);
    });
  } catch {}
}

function triggerHifiBoost() {
  hifiLevel++;
  bumpWastedClicks();
  const tierIdx = Math.min(hifiLevel - 1, HIFI_TIERS.length - 1);
  const tier = HIFI_TIERS[tierIdx];
  const over = hifiLevel > HIFI_TIERS.length ? hifiLevel - HIFI_TIERS.length : 0;

  btnHifiBoost.classList.add("active");
  hiresSealBot.textContent = tier.seal;
  hifiLvlPill.textContent = over > 0 ? `神级 +${over}` : tier.pill;
  hifiTitleEl.textContent = over > 0
    ? `👑 终极音质提升 · 脑放超频 ×${over + 1}！！`
    : `💎 终极音质提升 · ${tier.pill} 已激活`;
  hifiSubEl.textContent = over > 0
    ? `声场已冲出太阳系！脑放功率 +${99999 + over * 50000}%（实际音频 0 变动）`
    : `${tier.name} · ${tier.bit} / ${tier.rate} (纯心理作用)`;
  hifiHudBadge.textContent = over > 0 ? `👑 神级+${over}` : tier.hud;
  hifiHudBadge.style.display = "inline-flex";

  playHifiAscension(hifiLevel);
  triggerBodyAnim("fx-shake", 460, "shake");
  triggerFlashColor("radial-gradient(circle at 50% 45%, rgba(255,253,215,.95), rgba(255,200,0,.55) 42%, rgba(255,30,138,.25) 75%, transparent 92%)");
  warpBoost = Math.min(5.0, warpBoost + 3.0);
  hifiPillarTimer = 1.5;
  spawnHifiHelix(36);
  ["#ffd700", "#00f5ff"].forEach((col, i) => {
    setTimeout(() => spawnShockwave(discCenter.x, discCenter.y, col, 1.2 + i * 0.28), i * 85);
  });
  burstParticles(discCenter.x, discCenter.y, 26, ["#fffbe0", "#ffd700", "#ffaa00", "#00f5ff", "#ffffff"], true);
  flashTemple();

  hifiRitualTag.textContent = over > 0
    ? `✦ GOD-TIER OVERCLOCK ×${over + 1} ✦`
    : `✦ HI-RES QUANTUM MASTERING · LV.${tierIdx + 1} ✦`;
  hifiRitualIco.textContent = over > 0 ? "👑" : tier.ico;
  hifiRitualName.textContent = over > 0 ? `宇宙神级母带再超频 ×${over + 1}！！` : tier.name;
  hifiRitualNote.textContent = tier.note;
  hifiProgFill.style.transition = "none";
  hifiProgFill.style.width = "0%";
  hifiOverlay.classList.add("show");
  requestAnimationFrame(() => requestAnimationFrame(() => {
    hifiProgFill.style.transition = "width .58s cubic-bezier(.16, 1, .3, 1)";
    hifiProgFill.style.width = "100%";
  }));

  cancelAnimationFrame(hifiScrambleRaf);
  const startT = performance.now();
  const scramble = (now) => {
    const p = Math.min(1, (now - startT) / 560);
    if (p < 1) {
      hifiStatBit.textContent = `${Math.floor(128 + p * 999871 * (0.85 + Math.random() * 0.3)).toLocaleString()}k`;
      hifiStatRate.textContent = `${Math.floor(44 + p * 724 * (0.9 + Math.random() * 0.2))} kHz`;
      hifiStatBrain.textContent = `+${Math.floor(p * 9999 * (0.8 + Math.random() * 0.4))}%`;
      hifiScrambleRaf = requestAnimationFrame(scramble);
    } else {
      hifiStatBit.textContent = tier.bit;
      hifiStatRate.textContent = tier.rate;
      hifiStatBrain.textContent = over > 0 ? `+${99999 + over * 50000}%` : tier.brain;
    }
  };
  hifiScrambleRaf = requestAnimationFrame(scramble);

  clearTimeout(hifiHideTimer);
  hifiHideTimer = setTimeout(() => {
    hifiOverlay.classList.remove("show");
  }, 1950);
  resumeMainLoop();
}

btnHifiBoost.addEventListener("click", triggerHifiBoost);

// 键盘快捷键
addEventListener("keydown", (e) => {
  if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
  const mochiOpen = !!(window.JAM_MOCHITREE && typeof window.JAM_MOCHITREE.isOpen === "function" && window.JAM_MOCHITREE.isOpen());
  const washOpen = !!(window.JAM_PIGWASH && typeof window.JAM_PIGWASH.isOpen === "function" && window.JAM_PIGWASH.isOpen());
  const gachaOpen = !!(window.JAM_GACHA && typeof window.JAM_GACHA.isOpen === "function" && window.JAM_GACHA.isOpen());
  if (mochiOpen) {
    if (e.key === "Escape" || e.key === "t" || e.key === "T") {
      e.preventDefault();
      if (window.JAM_MOCHITREE && typeof window.JAM_MOCHITREE.close === "function") window.JAM_MOCHITREE.close();
    }
    return;
  }
  if (washOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      if (window.JAM_PIGWASH && typeof window.JAM_PIGWASH.close === "function") window.JAM_PIGWASH.close();
    }
    return;
  }
  if (e.key === "g" || e.key === "G") {
    e.preventDefault();
    if (window.JAM_GACHA && typeof window.JAM_GACHA.toggle === "function") window.JAM_GACHA.toggle();
    return;
  }
  if (gachaOpen) {
    if (e.key === "Escape") {
      e.preventDefault();
      if (window.JAM_GACHA && typeof window.JAM_GACHA.close === "function") window.JAM_GACHA.close();
      return;
    }
    if (e.code === "Space") { e.preventDefault(); togglePlay(); }
    return;
  }
  if (e.key === "w" || e.key === "W") {
    e.preventDefault();
    if (window.JAM_PIGWASH && typeof window.JAM_PIGWASH.open === "function") window.JAM_PIGWASH.open();
    return;
  }
  if (e.key === "t" || e.key === "T") {
    e.preventDefault();
    if (window.JAM_MOCHITREE && typeof window.JAM_MOCHITREE.open === "function") window.JAM_MOCHITREE.open();
    return;
  }
  if (e.code === "Space") { e.preventDefault(); togglePlay(); }
  else if (e.key === "n" || e.key === "N") { btnSkip.click(); }
  else if (e.key === "q" || e.key === "Q") { triggerHifiBoost(); }
  else if (e.key === "f" || e.key === "F") { runUselessFx("confetti", false); }
  else if (e.key === "c" || e.key === "C") { runUselessFx("chaos", false); }
  else if (e.key === "d" || e.key === "D") { runUselessFx("nailoong", false); }
  else if (e.key === "m" || e.key === "M") { if (typeof cycleMascot === "function") cycleMascot(true); }
});

/* ================= 12. 锁屏 MediaSession & Audio 生命周期 ================= */
function syncMediaSession() {
  try {
    if (!("mediaSession" in navigator)) return;
    const artwork = currentCoverUrl ? [{ src: currentCoverUrl, sizes: "512x512" }] : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: trackText || "JAM Imperial Radio",
      artist: srcText || "JAM Radio",
      album: "JAM Imperial Radio",
      artwork,
    });
    navigator.mediaSession.playbackState = (motorOn && started && !manualPause) ? "playing" : "paused";
  } catch {}
}
try {
  if ("mediaSession" in navigator) {
    navigator.mediaSession.setActionHandler("play", () => {
      if (!motorOn) togglePlay();
      else if (audio.paused) rebuildCurrentTransport("恢复播放中…", { fromUserGesture: true });
      else attemptAudioPlay(audio, audioGen);
    });
    navigator.mediaSession.setActionHandler("pause", () => { if (motorOn) togglePlay(); });
    navigator.mediaSession.setActionHandler("nexttrack", () => { if (!btnSkip.disabled) btnSkip.click(); });
  }
} catch {}
try {
  if (navigator.audioSession) {
    navigator.audioSession.type = "playback";
    navigator.audioSession.addEventListener("statechange", () => {
      const st = navigator.audioSession.state;
      if (st === "interrupted" && motorOn && !manualPause) {
        onExternalPause("⏸ 播放已被其他应用中断 · 点击「开启声宴」恢复");
      } else if (st === "active" && interruptedPause && !document.hidden) {
        resumeFromInterruption("正在自动恢复播放…");
      }
    });
  }
} catch {}

function bindAudioEvents(el, gen) {
  el.addEventListener("playing", () => {
    if (gen !== audioGen) return;
    lastResumeTriggerAt = 0;
    started = true;
    waiting = false;
    interruptedPause = false;
    lastAudioTime = Number.isFinite(el.currentTime) ? el.currentTime : 0;
    lastAudioProgressAt = Date.now();
    clearTimeout(hlsPlayTimer); hlsPlayTimer = null;
    tryTapAudioElement();
    if (mode === "hls") { hlsFails = 0; hlsRecoveries = 0; hlsAuthRetries = 0; setState(modeText()); }
    else if (mode === "webrtc") { webrtcFails = 0; setState(modeText()); }
    else renderUI();
    syncMediaSession();
    startPlayWatchdog();
    resumeMainLoop();
  });
  el.addEventListener("waiting", () => {
    if (gen !== audioGen || manualPause || !mode) return;
    waiting = true;
    const now = Date.now();
    const isSkipGrace = (now - lastSkipTime < 8000);
    const graceMsg = "🚀 切歌缓冲中…";
    if (mode === "hls") {
      setState(isSkipGrace ? graceMsg : "💎 黄金缓冲中…");
    } else {
      if (!isSkipGrace) {
        waitTimes = waitTimes.filter((t) => now - t < 30000);
        waitTimes.push(now);
        if (waitTimes.length >= 3 && supportsHls) {
          waitTimes = [];
          waiting = false;
          preferWebRtc = false;
          startHLS("WebRTC 弱网，已切入 HLS 稳定直连");
          return;
        }
      }
      setState(isSkipGrace ? graceMsg : "⚡ 网络波动重整中…");
    }
  });
  el.addEventListener("play", () => {
    if (gen !== audioGen || internalPauseDepth > 0) return;
    if (interruptedPause && manualPause && !motorOn) {
      resumeFromInterruption("正在自动恢复播放…");
    }
  });
  el.addEventListener("pause", () => {
    if (gen !== audioGen) return;
    if (!manualPause && internalPauseDepth === 0 && motorOn && started) {
      onExternalPause("⏸ 播放已被其他应用中断 · 点击「开启声宴」恢复");
    }
  });
  el.addEventListener("ended", () => {
    if (gen !== audioGen) return;
    if (!manualPause && internalPauseDepth === 0 && motorOn) {
      if (document.hidden) {
        onExternalPause("⏸ 播放已中断 · 点击「开启声宴」恢复");
      } else {
        rebuildCurrentTransport("音频流中断，正在重连…");
      }
    }
  });
  el.addEventListener("error", () => {
    if (gen !== audioGen) return;
    if (!manualPause && internalPauseDepth === 0 && mode === "hls" && !hls) {
      failHLS();
    }
  });
  el.addEventListener("timeupdate", () => {
    if (gen !== audioGen) return;
    if (Number.isFinite(el.currentTime)) {
      if (lastAudioTime < 0 || Math.abs(el.currentTime - lastAudioTime) >= 0.15) {
        lastAudioTime = el.currentTime;
        lastAudioProgressAt = Date.now();
        watchdogRecoveries = 0;
      }
    }
    if (Date.now() - lastNpPoll >= 15000) refreshNP();
  });
}

audio.volume = 1;
audio.muted = false;
bindAudioEvents(audio, audioGen);

function handleReturnToForeground() {
  resumeMainLoop();
  if (interruptedPause) {
    resumeFromInterruption("正在自动恢复播放…");
    return;
  }
  refreshNP();
  if (manualPause || !motorOn) return;
  if (audio.paused) {
    resumeFromInterruption("正在自动恢复播放…");
    return;
  }
  if (mode === "webrtc" && isWebRtcDead()) {
    rebuildCurrentTransport("恢复连接中…");
    return;
  }
  if (!mode) {
    startPrimary();
    return;
  }
  clearTimeout(resumeHealthTimer);
  if (mode === "hls") {
    const snapTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    const snapGen = audioGen;
    resumeHealthTimer = setTimeout(() => {
      resumeHealthTimer = null;
      if (snapGen !== audioGen || !motorOn || manualPause || mode !== "hls" || document.hidden) return;
      const curTime = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
      if (audio.paused || Math.abs(curTime - snapTime) < 0.05) {
        rebuildCurrentTransport("音频流已休眠，正在重连…");
      }
    }, 2200);
  }
}

document.addEventListener("visibilitychange", () => {
  document.body.classList.toggle("tab-hidden", document.hidden);
  syncAnalyserAudioState();
  if (!document.hidden) {
    handleReturnToForeground();
  } else {
    clearTimeout(resumeHealthTimer);
    resumeHealthTimer = null;
  }
});
window.addEventListener("pageshow", (ev) => {
  if (ev && ev.persisted) {
    document.body.classList.toggle("tab-hidden", document.hidden);
    syncAnalyserAudioState();
    if (!document.hidden) handleReturnToForeground();
  }
});
window.addEventListener("online", () => {
  if (!manualPause && motorOn) {
    if ((mode === "webrtc" && isWebRtcDead()) || !mode || audio.paused) {
      rebuildCurrentTransport("网络恢复，重连中…");
    }
  }
});

/* ================= 13. VIP 贵宾席座位灯 ================= */
const SEAT_N = 24;
const seatsEl = document.getElementById("seats");
{
  const frag = document.createDocumentFragment();
  for (let i = 0; i < SEAT_N; i++) frag.appendChild(document.createElement("i"));
  seatsEl.appendChild(frag);
}
let lastSeatCount = -1;
function renderSeats(n) {
  const count = typeof n === "number" && n >= 0 ? n : 0;
  if (count === lastSeatCount) return;
  lastSeatCount = count;
  vipCountBadge.textContent = count > 0 ? `👑 ${count} 位贵宾在线` : "👑 虚席以待";
  const lit = Math.min(count, SEAT_N);
  const dots = seatsEl.children;
  for (let i = 0; i < SEAT_N; i++) {
    const on = i < lit;
    if (on && !dots[i].classList.contains("on")) {
      setTimeout(((el) => () => el.classList.add("on"))(dots[i]), i * 40);
    } else if (!on) {
      dots[i].classList.remove("on");
    }
  }
}

/* ================= 14. Now Playing (/np 轮询，首屏复用并行预取) ================= */
const SRC_NAMES = {
  spotify: "SPOTIFY", file: "本地文件", folder: "媒体库", netease: "网易云",
  soundcloud: "SOUNDCLOUD", bilibili: "BILIBILI", youtube: "YOUTUBE",
  bandcamp: "BANDCAMP", xiaoyuzhou: "小宇宙", qqmusic: "QQ音乐", xiaohongshu: "小红书",
};
const CTX_NAMES = {
  "playlist:": "歌单", "album:": "专辑", "podcast:": "播客", "episode:": "单集",
  "video:": "视频", "user:": "博主主页", "fav:": "收藏夹", "season:": "合集",
  "song:": "单曲", "singer:": "歌手", "toplist:": "榜单",
  fm: "私人 FM", daily: "每日推荐", search: "搜索点歌", "likes:": "Likes",
};
const SC_CTX_NAMES = { "playlist:": "歌单", search: "搜索点歌" };

function getClientId() {
  if (window.__JAM_CID) return window.__JAM_CID;
  const KEY = "jam_cid";
  let id = localStorage.getItem(KEY);
  if (!id) {
    id = (crypto.randomUUID ? crypto.randomUUID()
      : Array.from(crypto.getRandomValues(new Uint8Array(16)))
          .map((b) => b.toString(16).padStart(2, "0")).join(""));
    localStorage.setItem(KEY, id);
  }
  return id;
}
const CLIENT_ID = getClientId();

function updateCover(url) {
  const nextUrl = (url || "").replace(/^http:\/\//i, "https://");
  if (nextUrl === currentCoverUrl) return;
  currentCoverUrl = nextUrl;
  if (!nextUrl) {
    discCover.classList.remove("loaded");
    discCover.removeAttribute("src");
    return;
  }
  discCover.classList.remove("loaded");
  discCover.referrerPolicy = "no-referrer";
  discCover.onload = () => { if (currentCoverUrl === nextUrl) discCover.classList.add("loaded"); };
  discCover.onerror = () => { discCover.classList.remove("loaded"); };
  discCover.src = nextUrl;
}

let npLast = "";
let lastNpPoll = 0;
async function refreshNP() {
  lastNpPoll = Date.now();
  try {
    let s = null;
    if (window.__NP_BOOT) {
      const bootPromise = window.__NP_BOOT;
      window.__NP_BOOT = null;
      s = await bootPromise;
    }
    if (!s) {
      const listening = isActivelyListening() ? "1" : "0";
      const r = await fetch(`/np?cid=${encodeURIComponent(CLIENT_ID)}&listening=${listening}`, { cache: "no-store" });
      if (!r.ok) return;
      s = await r.json();
    }
    renderSeats(s.listeners);
    const nextPaused = !!s.paused;
    const nextPausedSec = typeof s.paused_sec === "number" ? s.paused_sec : 0;
    const pauseChanged = (nextPaused !== serverPaused || nextPausedSec !== serverPausedSec);
    serverPaused = nextPaused;
    serverPausedSec = nextPausedSec;
    if (pauseChanged) renderUI();

    if (typeof s.speed === "number" && Math.abs(s.speed - 1.0) > 0.01) {
      speedBadge.textContent = `⏩ ${s.speed}x`;
      speedBadge.style.display = "inline-flex";
    } else {
      speedBadge.style.display = "none";
    }

    if (Array.isArray(s.presets) && s.presets.length) currentPresets = s.presets;
    activePresetId = s.preset || "";
    renderPresets();
    updateCover(s.cover || "");

    if (s.resumed && mode === "hls" && motorOn && !manualPause) {
      const jumpLiveIfBehind = () => {
        try {
          if (manualPause || !motorOn || mode !== "hls" || audio.paused) return;
          if (hls && hls.liveSyncPosition && (hls.liveSyncPosition - audio.currentTime) > 5.0) {
            audio.currentTime = hls.liveSyncPosition;
          } else if (!hls && audio.seekable && audio.seekable.length) {
            const liveEnd = audio.seekable.end(audio.seekable.length - 1);
            if (liveEnd - audio.currentTime > 5.0) {
              audio.currentTime = Math.max(audio.seekable.start(0), liveEnd - 2);
            }
          }
        } catch {}
      };
      setTimeout(jumpLiveIfBehind, 1500);
      setTimeout(jumpLiveIfBehind, 4000);
    }

    if (s.source && s.source.name) applySourceTheme(s.source.name);

    let src = s.source ? (SRC_NAMES[s.source.name] || s.source.name) : "";
    if (s.source && s.source.dir) {
      const dir = s.source.dir;
      if (s.source.name === "soundcloud" && dir.startsWith("likes:")) {
        const user = dir.slice("likes:".length) || "我";
        src = (src ? src + " · " : "") + user + " 的 Likes";
      } else {
        const ctxMap = s.source.name === "soundcloud" ? SC_CTX_NAMES : CTX_NAMES;
        for (const [k, v] of Object.entries(ctxMap)) {
          if (dir.startsWith(k)) { src = (src ? src + " · " : "") + v; break; }
        }
      }
    }
    idxText = s.source && typeof s.source.idx === "number" && s.source.total > 1
      ? `${s.source.idx + 1}/${s.source.total}` : "";

    let track = "";
    if (s.source && s.source.file) {
      if (["netease", "soundcloud", "bilibili", "youtube", "bandcamp", "xiaoyuzhou", "qqmusic", "xiaohongshu", "spotify"].includes(s.source.name)) {
        track = s.source.file.split(" ").slice(1).join(" ") || s.source.file;
      } else {
        track = s.source.file.split("/").pop();
      }
    } else if (s.source && s.source.name === "spotify") {
      track = "Spotify Connect 同步广播中";
    }

    const stamp = src + "\0" + track + "\0" + idxText;
    if (stamp !== npLast) {
      const first = npLast === "";
      npLast = stamp;
      srcText = src;
      trackText = track;
      renderUI();
      syncMediaSession();
      if (!first && track) {
        flashTemple();
        launchSalvo(1);
        spawnShockwave(discCenter.x, discCenter.y, "#ffd700", 1.2);
        if (typeof maybeRotateMascotOnTrack === "function") maybeRotateMascotOnTrack();
      }
    }
  } catch {}
}
refreshNP();
setInterval(() => {
  if (!document.hidden || (motorOn && !manualPause)) refreshNP();
}, 12000);
// timeupdate listener is managed by bindAudioEvents(el, gen)

let tabChan = null;
try {
  if (typeof BroadcastChannel !== "undefined") {
    tabChan = new BroadcastChannel("jam_radio");
    tabChan.onmessage = (ev) => {
      if (ev.data === "tab-closing" && isActivelyListening()) {
        if (!document.hidden) refreshNP();
        else setTimeout(refreshNP, 150);
      }
    };
  }
} catch {}
addEventListener("pagehide", () => {
  try { if (tabChan) tabChan.postMessage("tab-closing"); } catch {}
  if (whepSessionUrl) {
    try { fetch(whepSessionUrl, { method: "DELETE", keepalive: true }).catch(() => {}); } catch {}
  }
  const leaveUrl = `/np/leave?cid=${encodeURIComponent(CLIENT_ID)}`;
  try {
    if (navigator.sendBeacon) navigator.sendBeacon(leaveUrl);
    else fetch(leaveUrl, { method: "POST", keepalive: true }).catch(() => {});
  } catch {}
});

/* ================= 15. 极速低耗自适应 Canvas 视效引擎 (0 强制同步布局 / 0 后台空转) ================= */
const canvas = document.getElementById("fxCanvas");
const ctx = canvas.getContext("2d");
let W = 0, H = 0;
const discCenter = { x: innerWidth / 2, y: innerHeight * 0.36, r: 110 };
let discDirty = true;

function syncDiscCenter() {
  discDirty = false;
  const rect = medallion.getBoundingClientRect();
  if (rect.width > 0) {
    discCenter.x = rect.left + rect.width / 2;
    discCenter.y = rect.top + rect.height / 2;
    discCenter.r = (medallion.offsetWidth || rect.width) / 2;
  }
}

function adaptMobileDensity() {
  const narrow = window.innerWidth <= 680;
  document.body.classList.remove("big-font");
  if (!narrow) return;
  const rootFs = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  let clipped = false;
  const sampleBtns = fxToybox.querySelectorAll(".toy-btn");
  for (let i = 0; i < Math.min(6, sampleBtns.length); i++) {
    if (sampleBtns[i].scrollWidth > sampleBtns[i].clientWidth + 2) {
      clipped = true;
      break;
    }
  }
  if (rootFs > 18 || clipped || window.innerWidth <= 345) {
    document.body.classList.add("big-font");
  }
}

let lastMeasuredW = 0, lastMeasuredH = 0;
let vvResizeTimer = null;
let scrollSyncRaf = 0;

function measureStage(force) {
  const nextW = window.innerWidth;
  const nextH = window.innerHeight;
  if (!force && Math.abs(nextW - lastMeasuredW) < 2 && Math.abs(nextH - lastMeasuredH) < 2) {
    return;
  }
  W = nextW;
  H = nextH;
  lastMeasuredW = nextW;
  lastMeasuredH = nextH;
  canvas.width = Math.floor(W);
  canvas.height = Math.floor(H);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  adaptMobileDensity();
  syncDiscCenter();
  if (lastDisplayTitle) updateMarquee(lastDisplayTitle);
}
addEventListener("resize", () => measureStage(false), { passive: true });
addEventListener("scroll", () => {
  if (scrollSyncRaf) return;
  scrollSyncRaf = requestAnimationFrame(() => {
    scrollSyncRaf = 0;
    discDirty = true;
  });
}, { passive: true });
if (window.visualViewport) {
  window.visualViewport.addEventListener("resize", () => {
    clearTimeout(vvResizeTimer);
    vvResizeTimer = setTimeout(() => measureStage(false), 140);
  });
}
if (typeof ResizeObserver === "function" && stage3dEl) {
  new ResizeObserver(() => { discDirty = true; }).observe(stage3dEl);
}
requestAnimationFrame(() => measureStage(true));

// 视口观察：滚出屏幕的看板暂停 CSS 动画，EQ 滚出屏幕跳过 DOM 写
if (typeof IntersectionObserver === "function") {
  const heroObs = new IntersectionObserver((entries) => {
    for (const ent of entries) {
      if (ent.target === eqRow) {
        eqInViewport = ent.isIntersecting;
      } else {
        ent.target.classList.toggle("hero-offscreen", !ent.isIntersecting);
      }
    }
  }, { rootMargin: "80px" });
  ["washHeroStage", "gachaHeroStage", "mochiHeroStage"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) heroObs.observe(el);
  });
  heroObs.observe(eqRow);
}

// 监听 body.class 变化，自动唤醒主页循环或挂起 Web Audio
if (typeof MutationObserver === "function") {
  new MutationObserver(() => {
    syncAnalyserAudioState();
    if (!isMainStageSuspended()) resumeMainLoop();
  }).observe(document.body, { attributes: true, attributeFilter: ["class"] });
}
window.addEventListener("jam:stage-resume", () => {
  syncAnalyserAudioState();
  resumeMainLoop();
});

addEventListener("pointerdown", (e) => {
  if (e.target && e.target.closest("button, #medallion, #nailoongDock, .wash-hero-stage, #washFab, #jamWashModal, .gacha-hero-stage, #gachaFab, #jamGachaModal, .mochi-hero-stage, #mochiFab, #jamMochiModal")) return;
  spawnShockwave(e.clientX, e.clientY, Math.random() > 0.5 ? "#ffd700" : "#ff1e8a", 0.85);
  burstParticles(e.clientX, e.clientY, 10, ["#ffd700", "#fff7c2", "#ff1e8a", "#00f5ff"]);
});

// 粒子库
const PALETTE = ["#ffd700", "#fff7b8", "#ff1e8a", "#00f5ff", "#c060ff", "#ff8c00", "#ffffff"];
const ambients = [];
const bursts = [];
const shockwaves = [];

function seedAmbients() {
  ambients.length = 0;
  for (let i = 0; i < 64; i++) {
    ambients.push({
      x: Math.random() * Math.max(W, 1280),
      y: Math.random() * Math.max(H, 800),
      vx: (Math.random() - 0.5) * 22,
      vy: -(16 + Math.random() * 48),
      size: 1.3 + Math.random() * 3.8,
      color: PALETTE[i % PALETTE.length],
      phase: Math.random() * Math.PI * 2,
      diamond: i % 3 === 0,
    });
  }
}
seedAmbients();

function burstParticles(x, y, count, colors) {
  const cols = colors || PALETTE;
  for (let i = 0; i < count; i++) {
    if (bursts.length > 620) bursts.shift();
    const ang = Math.random() * Math.PI * 2;
    const spd = 75 + Math.random() * 340;
    const isRibbon = i % 3 === 0;
    const life = 0.9 + Math.random() * 1.25;
    bursts.push({
      x, y,
      vx: Math.cos(ang) * spd,
      vy: Math.sin(ang) * spd - (isRibbon ? 95 : 40),
      life, maxLife: life,
      size: isRibbon ? (5 + Math.random() * 5) : (2.2 + Math.random() * 3.2),
      color: cols[(Math.random() * cols.length) | 0],
      rot: Math.random() * 6.28,
      vrot: (Math.random() - 0.5) * 14,
      ribbon: isRibbon,
      gravity: isRibbon ? 150 : 210,
    });
  }
  resumeMainLoop();
}

function spawnShockwave(x, y, color, mult) {
  if (shockwaves.length > 22) shockwaves.shift();
  shockwaves.push({
    x, y, r: 18,
    maxR: Math.max(W, H) * 0.46 * (mult || 1),
    color: color || "#ffd700",
    alpha: 0.92,
  });
  resumeMainLoop();
}

function launchSalvo(n, force) {
  const rounds = Math.min(n, 3);
  for (let i = 0; i < rounds; i++) {
    setTimeout(() => {
      const rx = W * (0.14 + Math.random() * 0.72);
      const ry = H * (0.14 + Math.random() * 0.46);
      burstParticles(rx, ry, 20, PALETTE, force);
      spawnShockwave(rx, ry, PALETTE[(Math.random() * PALETTE.length) | 0], 0.78);
    }, i * 165);
  }
}

const bolts = [];
const coins = [];
const warpStars = [];
const pyroFlames = [];
const matrixCols = [];
const hifiHelix = [];
let discoTimer = 0;
let pyroTimer = 0;
let matrixTimer = 0;
let hifiPillarTimer = 0;

function spawnHifiHelix(count) {
  for (let i = 0; i < count; i++) {
    if (hifiHelix.length > 260) hifiHelix.shift();
    hifiHelix.push({
      ang: (i / count) * Math.PI * 6,
      radius: 18 + Math.random() * Math.min(W, H) * 0.24,
      y: H * (0.4 + Math.random() * 0.65),
      vy: -(240 + Math.random() * 440),
      vang: (i % 2 === 0 ? 1 : -1) * (4 + Math.random() * 6),
      size: 2.4 + Math.random() * 3.8,
      color: i % 3 === 0 ? "#ffffff" : (i % 3 === 1 ? "#ffd700" : "#00f5ff"),
      life: 1.1 + Math.random() * 0.85,
      maxLife: 1.95,
    });
  }
  resumeMainLoop();
}
const MATRIX_GLYPHS = "JAM👑💎⚡🔥0123456789アイウエオカキクケコサシスセソタチツテト";

function buildBoltPath(x1, y1, x2, y2, disp, depth) {
  if (depth === 0) return [{ x: x1, y: y1 }, { x: x2, y: y2 }];
  const mx = (x1 + x2) / 2 + (Math.random() - 0.5) * disp;
  const my = (y1 + y2) / 2 + (Math.random() - 0.5) * disp * 0.35;
  const left = buildBoltPath(x1, y1, mx, my, disp * 0.55, depth - 1);
  const right = buildBoltPath(mx, my, x2, y2, disp * 0.55, depth - 1);
  return left.concat(right.slice(1));
}

function spawnLightningStorm(count) {
  for (let i = 0; i < count; i++) {
    setTimeout(() => {
      const sx = W * (0.1 + Math.random() * 0.8);
      const ex = sx + (Math.random() - 0.5) * W * 0.35;
      const ey = H * (0.52 + Math.random() * 0.38);
      const pts = buildBoltPath(sx, 0, ex, ey, 110, 4);
      const branches = [];
      for (let b = 0; b < 2; b++) {
        const anchor = pts[Math.floor(pts.length * (0.3 + b * 0.25))];
        if (anchor) {
          branches.push(buildBoltPath(anchor.x, anchor.y, anchor.x + (Math.random() - 0.5) * 200, anchor.y + 110 + Math.random() * 140, 55, 3));
        }
      }
      bolts.push({
        pts, branches,
        life: 0.42 + Math.random() * 0.22,
        maxLife: 0.64,
        color: Math.random() > 0.35 ? "#00f5ff" : "#d946ef",
      });
      burstParticles(ex, ey, 22, ["#ffffff", "#00f5ff", "#ffd700"]);
    }, i * 75);
  }
  resumeMainLoop();
}

function spawnGoldRain(count) {
  for (let i = 0; i < count; i++) {
    if (coins.length > 220) coins.shift();
    coins.push({
      x: Math.random() * W,
      y: -20 - Math.random() * H * 0.65,
      vx: (Math.random() - 0.5) * 90,
      vy: 140 + Math.random() * 260,
      size: 9 + Math.random() * 10,
      spin: Math.random() * 6.28,
      vspin: 5 + Math.random() * 9,
      diamond: i % 4 === 0,
      bounces: 0,
      life: 3.6 + Math.random() * 1.6,
      maxLife: 5.2,
    });
  }
  resumeMainLoop();
}

function spawnWarpStars(count) {
  for (let i = 0; i < count; i++) {
    if (warpStars.length > 260) warpStars.shift();
    const ang = Math.random() * Math.PI * 2;
    const dist = 16 + Math.random() * 90;
    warpStars.push({
      ang, dist,
      speed: 520 + Math.random() * 1150,
      len: 28 + Math.random() * 80,
      color: PALETTE[(Math.random() * PALETTE.length) | 0],
      life: 0.9 + Math.random() * 0.65,
      maxLife: 1.55,
    });
  }
  resumeMainLoop();
}

function spawnMeteorShower(count) {
  for (let i = 0; i < count; i++) {
    setTimeout(() => {
      const fromLeft = Math.random() > 0.3;
      const sx = fromLeft ? Math.random() * W * 0.75 : W * (0.25 + Math.random() * 0.75);
      comets.push({
        x: sx,
        y: -20,
        vx: (fromLeft ? 1 : -1) * (420 + Math.random() * 380),
        vy: 380 + Math.random() * 340,
        life: 1.4,
        maxLife: 1.4,
        color: PALETTE[(Math.random() * PALETTE.length) | 0],
        explode: true,
      });
    }, i * 85);
  }
  resumeMainLoop();
}

function startMatrixRain(sec) {
  matrixTimer = Math.max(matrixTimer, sec);
  const colW = 34;
  const cols = Math.min(22, Math.ceil(W / colW));
  matrixCols.length = 0;
  for (let i = 0; i < cols; i++) {
    matrixCols.push({
      x: i * colW + 6,
      y: -Math.random() * H * 0.7,
      speed: 220 + Math.random() * 340,
      len: 5 + ((Math.random() * 6) | 0),
      seed: (Math.random() * 999) | 0,
    });
  }
  resumeMainLoop();
}

setTimeout(() => {
  measureStage(true);
  burstParticles(discCenter.x, discCenter.y, 18, PALETTE);
}, 320);

let discAngle = 0;
let discVel = 0;
let gridScroll = 0;
let warpBoost = 0;
let smoothBass = 0;
let smoothMid = 0;
let lastFrameT = performance.now();
let lastRenderT = 0;
let mainRaf = 0;
const comets = [];

function spawnComet() {
  const fromLeft = Math.random() > 0.5;
  comets.push({
    x: fromLeft ? -40 : W + 40,
    y: H * (0.06 + Math.random() * 0.32),
    vx: (fromLeft ? 1 : -1) * (480 + Math.random() * 420),
    vy: 60 + Math.random() * 110,
    life: 1.2,
    maxLife: 1.2,
    color: Math.random() > 0.4 ? "#ffd700" : "#00f5ff",
  });
}

const BINS = 88;
const synthSpectrum = new Float32Array(BINS);

function computeAudioBands(t, isLive) {
  let hasReal = false;
  let bass = 0, mid = 0, total = 0;
  if (analyser && freqData && isLive) {
    analyser.getByteFrequencyData(freqData);
    for (let i = 0; i < 48; i++) total += freqData[i];
    if (total > 20) {
      hasReal = true;
      for (let i = 0; i < BINS; i++) {
        const idx = Math.min(freqData.length - 1, Math.floor((i / BINS) * 72));
        synthSpectrum[i] = freqData[idx] / 255;
      }
      for (let i = 0; i < 8; i++) bass += freqData[i] / 255;
      bass /= 8;
      for (let i = 8; i < 32; i++) mid += freqData[i] / 255;
      mid /= 24;
    }
  }
  if (!hasReal) {
    const drive = isLive ? 0.96 : 0.48;
    const beat = Math.pow(0.5 + 0.5 * Math.sin(t * (isLive ? 7.4 : 3.2)), 2.5);
    bass = drive * (0.4 + 0.6 * beat);
    mid = drive * (0.35 + 0.45 * (0.5 + 0.5 * Math.sin(t * 4.4 + 1.2)));
    for (let i = 0; i < BINS; i++) {
      const f = i / BINS;
      const w1 = Math.sin(t * (isLive ? 5.6 : 2.5) + i * 0.36);
      const w2 = Math.cos(t * (isLive ? 8.8 : 3.6) - i * 0.54);
      const env = Math.exp(-Math.pow((f - 0.22) * 1.85, 2)) * 0.65 + 0.35;
      synthSpectrum[i] = Math.max(0.14, Math.min(1, drive * env * (0.45 + 0.35 * beat + 0.28 * (w1 * 0.5 + w2 * 0.5 + 0.5))));
    }
  }
  return { bass, mid };
}

/* ---- 批量化极速雷霆 Canvas 管线 ---- */
function drawLiteGridFloor(energy) {
  const horizonY = H * 0.68;
  const floorH = H - horizonY;
  if (floorH < 40) return;

  ctx.fillStyle = `rgba(255, 30, 138, ${(0.14 + energy * 0.14).toFixed(2)})`;
  ctx.fillRect(0, horizonY - 2, W, 3);

  const cx = W * 0.5;
  ctx.lineWidth = 1.2;
  const vLines = 10;

  // 竖线按两色合批为 2 次 stroke
  ctx.strokeStyle = "rgba(255, 215, 0, 0.34)";
  ctx.beginPath();
  for (let i = -vLines; i <= vLines; i += 2) {
    if ((i & 2) !== 0) continue;
    const ratio = i / vLines;
    ctx.moveTo(cx + ratio * W * 0.18, horizonY);
    ctx.lineTo(cx + ratio * W * 1.4, H + 4);
  }
  ctx.stroke();

  ctx.strokeStyle = "rgba(0, 245, 255, 0.28)";
  ctx.beginPath();
  for (let i = -vLines; i <= vLines; i += 2) {
    if ((i & 2) === 0) continue;
    const ratio = i / vLines;
    ctx.moveTo(cx + ratio * W * 0.18, horizonY);
    ctx.lineTo(cx + ratio * W * 1.4, H + 4);
  }
  ctx.stroke();

  const rows = 7;
  for (let i = 0; i < rows; i++) {
    const p = ((i / rows) + gridScroll) % 1;
    const y = horizonY + p * p * Math.sqrt(p) * floorH;
    ctx.strokeStyle = `rgba(255, 215, 0, ${(p * (0.28 + energy * 0.26)).toFixed(2)})`;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
}

function drawLiteLasers(t, energy) {
  const e08 = (0.08 + energy * 0.08).toFixed(2);
  const e07 = (0.07 + energy * 0.07).toFixed(2);
  const specs = [
    { ox: W * 0.12, oy: 0, ang: Math.sin(t * 1.35) * 0.42 + 1.57, col: `rgba(255, 215, 0, ${e08})` },
    { ox: W * 0.88, oy: 0, ang: Math.cos(t * 1.15) * 0.42 + 1.57, col: `rgba(255, 30, 138, ${e08})` },
    { ox: 0, oy: H, ang: -0.78 + Math.sin(t * 1.6) * 0.26, col: `rgba(0, 245, 255, ${e07})` },
    { ox: W, oy: H, ang: -2.36 + Math.cos(t * 1.5) * 0.26, col: `rgba(192, 96, 255, ${e07})` },
  ];
  const len = Math.max(W, H) * 1.35;
  for (let i = 0; i < 4; i++) {
    const s = specs[i];
    ctx.fillStyle = s.col;
    ctx.beginPath();
    ctx.moveTo(s.ox, s.oy);
    ctx.lineTo(s.ox + Math.cos(s.ang - 0.075) * len, s.oy + Math.sin(s.ang - 0.075) * len);
    ctx.lineTo(s.ox + Math.cos(s.ang + 0.075) * len, s.oy + Math.sin(s.ang + 0.075) * len);
    ctx.closePath();
    ctx.fill();
  }
}

const SPECTRUM_COLS = ["#ffd700", "#ff2e88", "#00f5ff"];
function drawLiteSpectrumAndBolts(t, cx, cy, baseR, energy, isLive) {
  // 视口裁剪：圆盘完全滚出屏幕则跳过绘制
  if (cy + baseR * 2.4 < 0 || cy - baseR * 2.4 > H) return;

  // 8 道星芒按 2 色合批为 2 次 stroke
  const rays = 8;
  const rotBase = t * 0.32;
  const rayLen = baseR * (1.45 + energy * 0.75);
  const rayIn = baseR * 0.92;
  ctx.lineWidth = 3.2;
  for (let parity = 0; parity < 2; parity++) {
    ctx.strokeStyle = parity === 0 ? "rgba(255, 215, 0, 0.22)" : "rgba(0, 245, 255, 0.2)";
    ctx.beginPath();
    for (let i = parity; i < rays; i += 2) {
      const ang = rotBase + (i / rays) * Math.PI * 2;
      const cos = Math.cos(ang), sin = Math.sin(ang);
      ctx.moveTo(cx + cos * rayIn, cy + sin * rayIn);
      ctx.lineTo(cx + cos * rayLen, cy + sin * rayLen);
    }
    ctx.stroke();
  }

  // 32 段频谱柱按 3 色合批为 3 次 stroke (原 32 次!)
  const bars = 32;
  const rInner = baseR + 10;
  const maxBar = Math.min(W, H) * 0.16;
  const boostScale = 1 + warpBoost * 0.25;
  const spinOff = -Math.PI / 2 + t * 0.18;
  ctx.lineWidth = 4.2;
  ctx.lineCap = "round";
  for (let grp = 0; grp < 3; grp++) {
    ctx.strokeStyle = SPECTRUM_COLS[grp];
    ctx.beginPath();
    for (let i = grp; i < bars; i += 3) {
      const binIdx = Math.floor((i / bars) * BINS);
      const val = synthSpectrum[binIdx];
      const h = 8 + val * maxBar * boostScale;
      const ang = (i / bars) * Math.PI * 2 + spinOff;
      const cos = Math.cos(ang), sin = Math.sin(ang);
      ctx.moveTo(cx + cos * rInner, cy + sin * rInner);
      ctx.lineTo(cx + cos * (rInner + h), cy + sin * (rInner + h));
    }
    ctx.stroke();
  }

  // 4 颗实心轨道宝石卫星
  const satR = 4.0 + energy * 2.0;
  for (let i = 0; i < 4; i++) {
    const ang = t * (i % 2 === 0 ? 1.25 : -0.95) + (i / 4) * Math.PI * 2;
    const rOrb = baseR + 22 + (i % 2) * 14 + energy * 14;
    ctx.fillStyle = PALETTE[i];
    ctx.beginPath();
    ctx.arc(cx + Math.cos(ang) * rOrb, cy + Math.sin(ang) * rOrb, satR, 0, Math.PI * 2);
    ctx.fill();
  }

  // 雷霆电弧特效
  if (isLive || energy > 0.34) {
    const arcCount = (isLive && energy > 0.55) ? 3 : 2;
    const stepSeed = (t * 11) | 0;
    for (let a = 0; a < arcCount; a++) {
      const a0 = ((stepSeed * 1.9 + a * 2.15) % (Math.PI * 2));
      const span = 0.72 + ((a + stepSeed) % 3) * 0.18;
      const rArc = baseR + 14 + a * 9;
      ctx.beginPath();
      for (let s = 0; s <= 5; s++) {
        const th = a0 + (s / 5) * span;
        const jit = (s === 0 || s === 5) ? 0 : (Math.sin(stepSeed * 7.3 + a * 13 + s * 5.7) * (8 + energy * 14));
        const px = cx + Math.cos(th) * (rArc + jit);
        const py = cy + Math.sin(th) * (rArc + jit);
        if (s === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = a % 2 === 0 ? "rgba(0, 245, 255, 0.72)" : "rgba(255, 215, 0, 0.72)";
      ctx.lineWidth = 5;
      ctx.stroke();
      ctx.strokeStyle = "#ffffff";
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }
  }
  ctx.lineCap = "butt";
}

function isMainStageSuspended() {
  return document.hidden ||
    document.body.classList.contains("wash-open") ||
    document.body.classList.contains("gacha-open") ||
    document.body.classList.contains("mochitree-open");
}

function hasActiveFx() {
  return !!(
    bursts.length || shockwaves.length || bolts.length || coins.length ||
    warpStars.length || pyroFlames.length || comets.length ||
    matrixTimer > 0 || discoTimer > 0 || pyroTimer > 0 ||
    hifiPillarTimer > 0 || hifiHelix.length || warpBoost > 0.05
  );
}

const isLowPowerDevice = window.matchMedia("(pointer: coarse)").matches || (navigator.hardwareConcurrency || 4) <= 4;
const ACTIVE_FRAME_MS = isLowPowerDevice ? 40 : 33;
const IDLE_FRAME_MS = 100;
let stageSettledIdle = false;

function resumeMainLoop() {
  if (mainRaf || isMainStageSuspended()) return;
  lastFrameT = performance.now();
  mainRaf = requestAnimationFrame(tick);
}

function tick(now) {
  if (isMainStageSuspended()) {
    mainRaf = 0;
    return;
  }

  const isLive = motorOn && started && !manualPause;
  const activeFx = hasActiveFx();
  const minInterval = (isLive || activeFx) ? ACTIVE_FRAME_MS : IDLE_FRAME_MS;

  if (now - lastRenderT < minInterval) {
    mainRaf = requestAnimationFrame(tick);
    return;
  }

  // 在写任何 DOM transform 之前先同步圆盘布局 (0 Layout Thrashing)
  if (discDirty) syncDiscCenter();

  const rawDt = now - lastFrameT;
  const dt = Math.min(Math.max(rawDt, 0) / 1000, 0.12);
  lastFrameT = now;
  lastRenderT = now;

  const t = now / 1000;
  const { bass, mid } = computeAudioBands(t, isLive);
  smoothBass += (bass - smoothBass) * Math.min(1, dt * 14);
  smoothMid += (mid - smoothMid) * Math.min(1, dt * 12);
  warpBoost *= Math.exp(-2.8 * dt);

  const driveStageDom = isLive || warpBoost > 0.08;
  if (!driveStageDom) {
    if (!stageSettledIdle) {
      document.body.classList.remove("fx-spinning");
      medallion.style.transform = "";
      holoDisc.style.transform = "";
      if (nailoongFigure) nailoongFigure.style.transform = "";
      if (nailoongPedestal) nailoongPedestal.style.transform = "";
      stageSettledIdle = true;
    }
  } else {
    stageSettledIdle = false;
    document.body.classList.toggle("fx-spinning", !isLive && warpBoost > 0.08);
    medallion.style.transform = `scale(${(1 + smoothBass * 0.065).toFixed(3)})`;
    if (typeof updateMascotDance === "function") {
      updateMascotDance(t, dt, smoothBass, smoothMid, isLive);
    }
    const targetVel = isLive ? 105 : (motorOn ? 52 : 14);
    discVel += (targetVel + warpBoost * 220 - discVel) * Math.min(1, dt * 4.5);
    discAngle = (discAngle + discVel * dt) % 360;
    holoDisc.style.transform = `rotate(${discAngle.toFixed(2)}deg)`;
  }

  // 均衡器更新：待机只归位 1 次，播放且在视口才按差异更新
  const half = EQ_COUNT >> 1;
  if (!isLive) {
    if (!eqSettledIdle) {
      for (let i = 0; i < half; i++) {
        const val = (0.14 + (half - 1 - i) * 0.018).toFixed(2);
        const tf = `scaleY(${val})`;
        const lIdx = half - 1 - i, rIdx = half + i;
        if (lastEqScale[lIdx] !== tf) { lastEqScale[lIdx] = tf; eqBars[lIdx].style.transform = tf; }
        if (lastEqScale[rIdx] !== tf) { lastEqScale[rIdx] = tf; eqBars[rIdx].style.transform = tf; }
      }
      eqSettledIdle = true;
    }
  } else if (eqInViewport) {
    eqSettledIdle = false;
    for (let i = 0; i < half; i++) {
      const binIdx = Math.min(BINS - 1, Math.floor((i / half) * 44));
      const v = Math.max(0.1, Math.min(1, synthSpectrum[binIdx]));
      const tf = `scaleY(${v.toFixed(2)})`;
      const lIdx = half - 1 - i, rIdx = half + i;
      if (lastEqScale[lIdx] !== tf) { lastEqScale[lIdx] = tf; eqBars[lIdx].style.transform = tf; }
      if (lastEqScale[rIdx] !== tf) { lastEqScale[rIdx] = tf; eqBars[rIdx].style.transform = tf; }
    }
  }

  if (isLive && Math.random() < 0.01 && comets.length < 2) {
    spawnComet();
  }

  gridScroll = (gridScroll + dt * ((isLive ? 0.55 : 0.18) + smoothBass * 0.7 + warpBoost * 1.6)) % 1;

  ctx.clearRect(0, 0, W, H);
  drawLiteGridFloor(smoothBass);
  drawLiteLasers(t, smoothBass);
  drawLiteSpectrumAndBolts(t, discCenter.x, discCenter.y, discCenter.r, smoothBass, isLive);

  if (matrixTimer > 0) {
    matrixTimer = Math.max(0, matrixTimer - dt);
    const fade = Math.min(1, matrixTimer / 0.8);
    ctx.font = "bold 15px monospace";
    for (let i = 0; i < matrixCols.length; i++) {
      const col = matrixCols[i];
      col.y += col.speed * dt;
      if (col.y - col.len * 18 > H) col.y = -40;
      for (let k = 0; k < col.len; k++) {
        const gy = col.y - k * 18;
        if (gy < -20 || gy > H + 20) continue;
        const ch = MATRIX_GLYPHS[(col.seed + k + ((t * 14) | 0)) % MATRIX_GLYPHS.length];
        const a = (1 - k / col.len) * fade * 0.88;
        ctx.fillStyle = k === 0 ? `rgba(255,255,240,${a})` : (k < 3 ? `rgba(0,255,170,${a})` : `rgba(255,215,0,${a * 0.75})`);
        ctx.fillText(ch, col.x, gy);
      }
    }
  }

  if (discoTimer > 0) {
    discoTimer = Math.max(0, discoTimer - dt);
    const fade = Math.min(1, discoTimer / 0.6);
    const origins = [[0, 0], [W, 0], [0, H], [W, H]];
    ctx.lineWidth = 3.2;
    const len = Math.max(W, H) * 1.4;
    for (let o = 0; o < 4; o++) {
      const [ox, oy] = origins[o];
      for (let b = 0; b < 2; b++) {
        const ang = Math.sin(t * (3.2 + b * 0.7) + o * 1.4 + b) * 0.95 + (o === 0 ? 0.75 : o === 1 ? 2.4 : o === 2 ? -0.75 : -2.4);
        const hue = (t * 210 + o * 90 + b * 45) % 360;
        ctx.strokeStyle = `hsla(${hue | 0}, 100%, 62%, ${(0.46 * fade).toFixed(2)})`;
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(ox + Math.cos(ang) * len, oy + Math.sin(ang) * len);
        ctx.stroke();
      }
    }
  }

  if (comets.length) {
    ctx.lineCap = "round";
    for (let i = comets.length - 1; i >= 0; i--) {
      const c = comets[i];
      c.life -= dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      if (c.explode && c.y > H * 0.72) {
        burstParticles(c.x, c.y, 10, [c.color, "#ffd700", "#ffffff"]);
        spawnShockwave(c.x, c.y, c.color, 0.42);
        comets.splice(i, 1);
        continue;
      }
      if (c.life <= 0 || c.x < -140 || c.x > W + 140 || c.y > H + 120) { comets.splice(i, 1); continue; }
      ctx.globalAlpha = Math.min(1, c.life / c.maxLife) * 0.92;
      ctx.strokeStyle = c.color;
      ctx.lineWidth = c.explode ? 4.2 : 2.6;
      ctx.beginPath();
      ctx.moveTo(c.x, c.y);
      ctx.lineTo(c.x - c.vx * 0.14, c.y - c.vy * 0.14);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = "butt";
  }

  if (warpStars.length) {
    ctx.lineWidth = 2.6;
    ctx.lineCap = "round";
    const maxD = Math.max(W, H) * 1.1;
    for (let i = warpStars.length - 1; i >= 0; i--) {
      const s = warpStars[i];
      s.life -= dt;
      s.dist += s.speed * dt;
      if (s.life <= 0 || s.dist > maxD) { warpStars.splice(i, 1); continue; }
      const cos = Math.cos(s.ang), sin = Math.sin(s.ang);
      ctx.globalAlpha = Math.min(1, s.life / s.maxLife);
      ctx.strokeStyle = s.color;
      ctx.beginPath();
      ctx.moveTo(discCenter.x + cos * s.dist, discCenter.y + sin * s.dist);
      ctx.lineTo(discCenter.x + cos * (s.dist + s.len), discCenter.y + sin * (s.dist + s.len));
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = "butt";
  }

  if (pyroTimer > 0) {
    pyroTimer = Math.max(0, pyroTimer - dt);
    for (let j = 0; j < 4; j++) {
      const jx = W * (0.1 + (j / 3) * 0.8);
      if (pyroFlames.length < 120) {
        pyroFlames.push({
          x: jx + (Math.random() - 0.5) * 20,
          y: H + 8,
          vx: (Math.random() - 0.5) * 65,
          vy: -(440 + Math.random() * 440),
          r: 14 + Math.random() * 18,
          life: 0.6 + Math.random() * 0.45,
          maxLife: 1.05,
        });
      }
    }
  }
  if (pyroFlames.length) {
    for (let i = pyroFlames.length - 1; i >= 0; i--) {
      const f = pyroFlames[i];
      f.life -= dt;
      if (f.life <= 0) { pyroFlames.splice(i, 1); continue; }
      f.x += f.vx * dt;
      f.y += f.vy * dt;
      f.vy *= Math.exp(-1.7 * dt);
      const p = f.life / f.maxLife;
      const rad = f.r * (1.3 - p * 0.45);
      ctx.globalAlpha = p * 0.8;
      ctx.fillStyle = p > 0.6 ? "#ffd700" : "#ff4500";
      ctx.beginPath();
      ctx.arc(f.x, f.y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  if (coins.length) {
    ctx.lineWidth = 1.6;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (let i = coins.length - 1; i >= 0; i--) {
      const c = coins[i];
      c.life -= dt;
      if (c.life <= 0) { coins.splice(i, 1); continue; }
      c.vy += 580 * dt;
      c.x += c.vx * dt;
      c.y += c.vy * dt;
      c.spin += c.vspin * dt;
      if (c.y > H - c.size && c.bounces < 2) {
        c.y = H - c.size;
        c.vy = -c.vy * 0.52;
        c.bounces++;
      }
      ctx.save();
      ctx.globalAlpha = Math.min(1, c.life / 0.7);
      ctx.translate(c.x, c.y);
      if (c.diamond) {
        ctx.rotate(c.spin * 0.4);
        ctx.fillStyle = "#00f5ff";
        ctx.strokeStyle = "#ffffff";
        ctx.beginPath();
        ctx.moveTo(0, -c.size);
        ctx.lineTo(c.size * 0.82, 0);
        ctx.lineTo(0, c.size);
        ctx.lineTo(-c.size * 0.82, 0);
        ctx.closePath();
        ctx.fill();
        ctx.stroke();
      } else {
        ctx.scale(Math.max(0.18, Math.abs(Math.cos(c.spin))), 1);
        ctx.fillStyle = "#ffd700";
        ctx.strokeStyle = "#fff4a8";
        ctx.beginPath();
        ctx.arc(0, 0, c.size, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = "#7a4100";
        ctx.font = `900 ${Math.round(c.size)}px sans-serif`;
        ctx.fillText("¥", 0, 1);
      }
      ctx.restore();
    }
  }

  if (bolts.length) {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    for (let i = bolts.length - 1; i >= 0; i--) {
      const b = bolts[i];
      b.life -= dt;
      if (b.life <= 0) { bolts.splice(i, 1); continue; }
      ctx.globalAlpha = Math.min(1, b.life / b.maxLife);
      const drawSeg = (pts, width) => {
        if (!pts.length) return;
        ctx.beginPath();
        ctx.moveTo(pts[0].x, pts[0].y);
        for (let k = 1; k < pts.length; k++) ctx.lineTo(pts[k].x, pts[k].y);
        ctx.strokeStyle = b.color;
        ctx.lineWidth = width * 2.8;
        ctx.stroke();
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = width;
        ctx.stroke();
      };
      drawSeg(b.pts, 3.2);
      for (const br of b.branches) drawSeg(br, 1.6);
    }
    ctx.globalAlpha = 1;
    ctx.lineCap = "butt";
    ctx.lineJoin = "miter";
  }

  // 环境上升金箔 (极速正方形块)
  const ambCount = isLive ? 20 : 12;
  const boost = 1 + smoothBass * 1.8 + warpBoost * 2.0;
  for (let i = 0; i < ambCount; i++) {
    const p = ambients[i];
    p.x += p.vx * dt * boost;
    p.y += p.vy * dt * boost;
    if (p.y < -15) { p.y = H + 12; p.x = Math.random() * W; }
    if (p.x < -15) p.x = W + 12;
    if (p.x > W + 15) p.x = -12;
    const s = p.size * 1.3;
    ctx.fillStyle = p.color;
    ctx.fillRect(p.x - s * 0.5, p.y - s * 0.5, s, s);
  }

  if (hifiPillarTimer > 0) {
    hifiPillarTimer = Math.max(0, hifiPillarTimer - dt);
    const fade = Math.min(1, hifiPillarTimer / 0.7);
    const pw = Math.min(W * 0.42, 260) * (0.75 + 0.25 * Math.sin(t * 14));
    ctx.fillStyle = `rgba(255, 230, 120, ${(0.24 * fade).toFixed(2)})`;
    ctx.fillRect(discCenter.x - pw * 0.45, 0, pw * 0.9, H);
  }

  if (hifiHelix.length) {
    for (let i = hifiHelix.length - 1; i >= 0; i--) {
      const h = hifiHelix[i];
      h.life -= dt;
      if (h.life <= 0) { hifiHelix.splice(i, 1); continue; }
      h.ang += h.vang * dt;
      h.y += h.vy * dt;
      const x = discCenter.x + Math.cos(h.ang) * h.radius;
      const alpha = Math.min(1, h.life / h.maxLife);
      ctx.globalAlpha = alpha;
      ctx.fillStyle = h.color;
      ctx.beginPath();
      ctx.arc(x, h.y, h.size * alpha + 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  if (shockwaves.length) {
    for (let i = shockwaves.length - 1; i >= 0; i--) {
      const sw = shockwaves[i];
      sw.r += (sw.maxR - sw.r) * Math.min(1, dt * 4.5) + 180 * dt;
      sw.alpha -= dt * 1.25;
      if (sw.alpha <= 0.01 || sw.r >= sw.maxR) {
        shockwaves.splice(i, 1);
        continue;
      }
      ctx.globalAlpha = sw.alpha;
      ctx.strokeStyle = sw.color;
      ctx.lineWidth = 3.5 * sw.alpha + 1;
      ctx.beginPath();
      ctx.arc(sw.x, sw.y, sw.r, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
  }

  if (bursts.length) {
    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.life -= dt;
      if (b.life <= 0) { bursts.splice(i, 1); continue; }
      b.vx *= Math.exp(-1.5 * dt);
      b.vy = b.vy * Math.exp(-1.1 * dt) + b.gravity * dt;
      b.x += b.vx * dt;
      b.y += b.vy * dt;
      b.rot += b.vrot * dt;
      const alpha = Math.max(0, b.life / b.maxLife);
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.fillStyle = b.color;
      ctx.translate(b.x, b.y);
      ctx.rotate(b.rot);
      if (b.ribbon) {
        ctx.scale(1, Math.cos(b.rot * 1.7));
        ctx.fillRect(-b.size, -b.size * 0.42, b.size * 2, b.size * 0.84);
      } else {
        ctx.beginPath();
        ctx.arc(0, 0, b.size * alpha + 0.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  if (REDUCED_MOTION && !hasActiveFx()) {
    mainRaf = 0;
    return;
  }
  mainRaf = requestAnimationFrame(tick);
}
mainRaf = requestAnimationFrame(tick);

/* ================= 16. 皇家吉祥物舞团控制器 ================= */
const nailoongDock = document.getElementById("nailoongDock");
const mascotStage = document.getElementById("mascotStage");
const nailoongSpeech = document.getElementById("nailoongSpeech");
const nailoongFigure = document.getElementById("nailoongFigure");
const nailoongImg = document.getElementById("nailoongImg");
const nailoongPedestal = document.getElementById("nailoongPedestal");
const nailoongCounter = document.getElementById("nailoongCounter");
const nailoongCombo = document.getElementById("nailoongCombo");
const mascotSwitcher = document.getElementById("mascotSwitcher");
const btnMascotRotate = document.getElementById("btnMascotRotate");
const btnNailoongRampage = document.getElementById("btnNailoongRampage");

const MASCOT_ORDER = ["nailoong", "ggbond", "cat"];
const MASCOTS = {
  nailoong: {
    id: "nailoong",
    name: "奶龙",
    emoji: "🐲",
    src: "/nailoong.webp?v=20261207c",
    alt: "飞车奶龙吉祥物",
    storageKey: "jam_nailoong_pets",
    counterVerb: "摸龙",
    counterUnit: "次",
    crown: { top: "6px", left: "45%" },
    shades: { top: "30px", left: "52%" },
    sound: "squeak",
    rampageSound: "dragon",
    danceMode: "nailoong",
    fireEmojis: ["🔥", "💥", "⚡", "✨", "☄️", "🔥", "🔥"],
    petEmojis: ["💖", "✨", "⭐", "🎉", "🔥", "🥰", "🍉"],
    idleQuotes: [
      "嗷呜~ 听歌蹦迪！",
      "摇起来！低音再大点！",
      "本龙 100% 纯视觉，零实际功能！",
      "点我肚皮会弹起来哦~",
      "墨镜一戴，全场最帅！",
      "我是电台首席吉祥物！",
      "嗝~ 龙息积蓄中…",
      "全天候不掉线，嗷！",
      "按哪都不会碰你的音轨！",
      "拖我到处跑也行！",
    ],
    petQuotes: [
      "嗷！好痒好痒~ 😆",
      "肚皮Q弹！！💥",
      "嘿咻~ 摇摆起来！💃",
      "呼噜噜~ 太舒服了！🥰",
      "大招充能中！⚡",
      "按我纯属无聊但很酷！✨",
      "看我720°凌空大回旋！💫",
      "墨镜一戴，谁都不爱！🕶️",
      "多重影分身之术！！！👥",
      "终极龙息烈焰喷火！！！🔥",
    ],
    rampageSpeech: "嗷呜嗷呜！！全屏暴走蹦迪模式！！！⚡",
    rampageToast: "🐲 奶龙全场暴走蹦迪！！(依然屁用没有！！)",
  },
  ggbond: {
    id: "ggbond",
    name: "猪猪侠",
    emoji: "🐷",
    src: "/ggbond.webp?v=20261207c",
    alt: "超人猪猪侠吉祥物",
    storageKey: "jam_ggbond_pets",
    counterVerb: "投喂",
    counterUnit: "根棒棒糖",
    crown: { top: "2px", left: "47%" },
    shades: { top: "29px", left: "43%" },
    sound: "chime",
    rampageSound: "fanfare",
    danceMode: "ggbond",
    fireEmojis: ["🍭", "⚡", "💥", "🌟", "🔥", "👑"],
    petEmojis: ["🍭", "⚡", "🌟", "🔥", "🐷", "💪", "✨"],
    idleQuotes: [
      "可是还缺少一样东西…再来首嗨歌！",
      "超人猪猪侠，随叫随到！🐷",
      "降龙十巴掌！跟着鼓点摇！",
      "超级棒棒糖充能中… 🍭",
      "聪明勇敢有力气，听歌第一名！",
      "五灵威力全开，音浪翻倍！",
      "猪猪开天辟地大蹦迪！⚡",
      "看我举起手指，节拍就在这！☝️",
    ],
    petQuotes: [
      "呜哇！超级棒棒糖味道不错！🍭",
      "铁拳虎附体！！节拍超稳！⚡",
      "嘿！看我英雄式晃胯！🕺",
      "猪猪侠从不冷场！！🔥",
      "五灵变身能量满格！🌟",
      "再来一根棒棒糖就能起飞！🚀",
      "看我720°超人腾空大回旋！💫",
      "超人墨镜一戴，谁也别想抢风头！🕶️",
      "五灵多重影分身！！！👥",
      "终极超级棒棒糖轰炸！！！🍭🔥",
    ],
    rampageSpeech: "五灵威力全开！！超人暴走蹦迪！！！🍭⚡",
    rampageToast: "🐷 猪猪侠五灵全开暴走！！(依然屁用没有！！)",
  },
  cat: {
    id: "cat",
    name: "快乐小猫",
    emoji: "🐱",
    src: "/cat.webp?v=20261207c",
    alt: "Happy Happy 快乐小猫吉祥物",
    storageKey: "jam_cat_pets",
    counterVerb: "撸猫",
    counterUnit: "次",
    crown: { top: "10px", left: "59%" },
    shades: { top: "23px", left: "59%" },
    sound: "meow",
    rampageSound: "hype",
    danceMode: "cat",
    fireEmojis: ["🐟", "🐾", "🎵", "💖", "✨", "🐱"],
    petEmojis: ["🐟", "🐾", "💖", "🎵", "✨", "😺", "🎉"],
    idleQuotes: [
      "Happy~ Happy~ Happy~ 🐱🎵",
      "喵呜！举起双爪跟着晃！🐾",
      "左右横跳！魔性停不下来！",
      "给我小鱼干我就跳更快！🐟",
      "耳朵跟着低音一起颤！🎶",
      "本喵只负责可爱和蹦迪！✨",
      "喵喵教主驾到，全员摇摆！",
      "左爪！右爪！一起 Happy！💃",
    ],
    petQuotes: [
      "喵呜~ 呼噜呼噜好舒服~ 😻",
      "Happy! Happy! Happy!! 🎵",
      "快看我魔性左右横跳！🐾",
      "被撸一下！心情 +999！💖",
      "小鱼干雷达启动！！🐟⚡",
      "喵星人无线电波已接通！📡",
      "看我720°猫咪空中转体！💫",
      "酷猫墨镜一戴，高冷又快乐！🕶️",
      "猫咪军团影分身！！！🐱👥",
      "天降小鱼干音浪风暴！！！🐟🔥",
    ],
    rampageSpeech: "HAPPY HAPPY HAPPY！！全屏疯狂举爪！！🐱⚡",
    rampageToast: "🐱 快乐小猫魔性暴走！！(依然屁用没有！！)",
  },
};

const mascotPetsMap = {};
for (const k of MASCOT_ORDER) {
  mascotPetsMap[k] = parseInt(localStorage.getItem(MASCOTS[k].storageKey) || "0", 10) || 0;
}

const savedMascotId = localStorage.getItem("jam_mascot_id");
let activeMascotId = MASCOTS[savedMascotId] ? savedMascotId : "nailoong";
let autoRotateMascot = localStorage.getItem("jam_mascot_rotate") !== "0";
let lastMascotSwitchAt = Date.now();

let nailoongComboCount = 0;
let nailoongComboTimer = null;
let isNailoongStunting = false;
let nailoongSpeechTimer = null;
let nailoongRampageTimer = null;

function curMascot() {
  return MASCOTS[activeMascotId] || MASCOTS.nailoong;
}

function updateNailoongCounterText() {
  if (!nailoongCounter) return;
  const m = curMascot();
  const n = mascotPetsMap[m.id] || 0;
  nailoongCounter.textContent = `${m.counterVerb} ${n} ${m.counterUnit}`;
}

function syncMascotUI() {
  const m = curMascot();
  if (nailoongImg) {
    if (nailoongImg.getAttribute("src") !== m.src) {
      nailoongImg.src = m.src;
    }
    nailoongImg.alt = m.alt;
  }
  if (mascotStage) {
    mascotStage.style.setProperty("--crown-top", m.crown.top);
    mascotStage.style.setProperty("--crown-left", m.crown.left);
    mascotStage.style.setProperty("--shades-top", m.shades.top);
    mascotStage.style.setProperty("--shades-left", m.shades.left);
  }
  if (btnNailoongRampage) {
    btnNailoongRampage.textContent = `${m.emoji} ${m.name}暴走`;
    btnNailoongRampage.title = `吉祥物${m.name}全场暴走蹦迪 (纯浮夸无用特效)`;
  }
  if (mascotSwitcher) {
    const btns = mascotSwitcher.querySelectorAll("button[data-mascot]");
    btns.forEach((b) => b.classList.toggle("active", b.dataset.mascot === m.id));
  }
  if (btnMascotRotate) {
    btnMascotRotate.classList.toggle("active", autoRotateMascot);
    btnMascotRotate.title = autoRotateMascot ? "自动轮换已开启（点击暂停）" : "自动轮换已暂停（点击开启三宠轮换）";
  }
  updateNailoongCounterText();
}

function setNailoongSpeech(text, holdMs = 2800) {
  if (!nailoongSpeech) return;
  nailoongSpeech.textContent = text;
  nailoongSpeech.style.opacity = "1";
  nailoongSpeech.style.transform = "scale(1.05)";
  clearTimeout(nailoongSpeechTimer);
  nailoongSpeechTimer = setTimeout(() => {
    nailoongSpeech.style.transform = "scale(1)";
  }, 220);
  if (holdMs > 0) {
    clearTimeout(nailoongSpeechTimer);
    nailoongSpeechTimer = setTimeout(() => {
      const pool = curMascot().idleQuotes;
      nailoongSpeech.textContent = pool[Math.floor(Math.random() * pool.length)];
    }, holdMs);
  }
}

function switchMascot(nextId, opts = {}) {
  if (!MASCOTS[nextId]) return;
  const changed = nextId !== activeMascotId;
  activeMascotId = nextId;
  lastMascotSwitchAt = Date.now();
  try { localStorage.setItem("jam_mascot_id", activeMascotId); } catch {}
  syncMascotUI();

  const m = curMascot();
  if (changed && nailoongFigure) {
    isNailoongStunting = true;
    nailoongFigure.classList.remove("stunt-swap");
    void nailoongFigure.offsetWidth;
    nailoongFigure.classList.add("stunt-swap");
    setTimeout(() => {
      nailoongFigure.classList.remove("stunt-swap");
      isNailoongStunting = false;
    }, 430);
  }

  setNailoongSpeech(m.idleQuotes[0], 3200);

  if (opts.fromUser) {
    autoRotateMascot = false;
    try { localStorage.setItem("jam_mascot_rotate", "0"); } catch {}
    syncMascotUI();
    playSynth(m.sound);
    if (nailoongDock) {
      const r = nailoongDock.getBoundingClientRect();
      burstParticles(r.left + r.width / 2, r.top + r.height / 2, 10, PALETTE);
    }
    showToast(`${m.emoji} 已召唤「${m.name}」闪亮登台舞动！`);
  } else if (opts.autoToast) {
    showToast(`🔁 舞伴轮换：${m.emoji} ${m.name} 接棒蹦迪！`);
  }
}

function cycleMascot(fromUser) {
  const idx = MASCOT_ORDER.indexOf(activeMascotId);
  const nextId = MASCOT_ORDER[(idx + 1) % MASCOT_ORDER.length];
  switchMascot(nextId, { fromUser: !!fromUser, autoToast: !fromUser });
}

function maybeRotateMascotOnTrack() {
  if (!autoRotateMascot || isNailoongStunting || nailoongComboCount > 0) return;
  if (Date.now() - lastMascotSwitchAt < 15000) return;
  cycleMascot(false);
}

syncMascotUI();
setNailoongSpeech(curMascot().idleQuotes[0], 0);

if (mascotSwitcher) {
  mascotSwitcher.addEventListener("pointerdown", (e) => {
    e.stopPropagation();
  });
  mascotSwitcher.addEventListener("click", (e) => {
    e.stopPropagation();
    const targetBtn = e.target.closest("button[data-mascot]");
    if (targetBtn) {
      switchMascot(targetBtn.dataset.mascot, { fromUser: true });
      return;
    }
    if (e.target.closest("#btnMascotRotate")) {
      autoRotateMascot = !autoRotateMascot;
      try { localStorage.setItem("jam_mascot_rotate", autoRotateMascot ? "1" : "0"); } catch {}
      syncMascotUI();
      playSynth("chime");
      showToast(autoRotateMascot ? "🔁 已开启三宠自动轮换（每 40 秒接棒蹦迪）" : "⏸ 已锁定当前吉祥物，暂停自动轮换");
    }
  });
}

setInterval(() => {
  if (document.hidden || isMainStageSuspended()) return;
  if (!nailoongDock || isNailoongStunting || nailoongComboCount > 0) return;
  if (autoRotateMascot && (Date.now() - lastMascotSwitchAt >= 39000)) {
    cycleMascot(false);
    return;
  }
  const pool = curMascot().idleQuotes;
  setNailoongSpeech(pool[Math.floor(Math.random() * pool.length)], 0);
}, 14000);

(function initNailoongDrag() {
  if (!nailoongDock) return;
  let isDragging = false;
  let hasMoved = false;
  let startX = 0, startY = 0;
  let origLeft = 0, origTop = 0;

  try {
    const saved = localStorage.getItem("jam_nailoong_pos");
    if (saved) {
      const pos = JSON.parse(saved);
      if (typeof pos.x === "number" && typeof pos.y === "number") {
        const maxX = Math.max(10, window.innerWidth - 130);
        const maxY = Math.max(10, window.innerHeight - 170);
        const cx = Math.min(Math.max(10, pos.x), maxX);
        const cy = Math.min(Math.max(10, pos.y), maxY);
        nailoongDock.style.left = `${cx}px`;
        nailoongDock.style.top = `${cy}px`;
        nailoongDock.style.right = "auto";
        nailoongDock.style.bottom = "auto";
        nailoongDock.classList.toggle("speech-left", cx < window.innerWidth * 0.4);
      }
    }
  } catch {}

  nailoongDock.addEventListener("pointerdown", (e) => {
    if (e.target && e.target.closest(".mascot-switcher")) return;
    if (e.button !== 0 && e.pointerType === "mouse") return;
    isDragging = true;
    hasMoved = false;
    startX = e.clientX;
    startY = e.clientY;
    const rect = nailoongDock.getBoundingClientRect();
    origLeft = rect.left;
    origTop = rect.top;
    try { nailoongDock.setPointerCapture(e.pointerId); } catch {}
    nailoongDock.classList.add("dragging");
  });

  nailoongDock.addEventListener("pointermove", (e) => {
    if (!isDragging) return;
    const dx = e.clientX - startX;
    const dy = e.clientY - startY;
    if (!hasMoved && (Math.abs(dx) > 5 || Math.abs(dy) > 5)) {
      hasMoved = true;
      setNailoongSpeech("起飞啦~~~ ✈️", 0);
    }
    if (hasMoved) {
      let nx = origLeft + dx;
      let ny = origTop + dy;
      const maxX = Math.max(10, window.innerWidth - nailoongDock.offsetWidth - 10);
      const maxY = Math.max(10, window.innerHeight - nailoongDock.offsetHeight - 10);
      nx = Math.min(Math.max(8, nx), maxX);
      ny = Math.min(Math.max(8, ny), maxY);
      nailoongDock.style.left = `${nx}px`;
      nailoongDock.style.top = `${ny}px`;
      nailoongDock.style.right = "auto";
      nailoongDock.style.bottom = "auto";
    }
  });

  const onPointerUp = (e) => {
    if (!isDragging) return;
    isDragging = false;
    nailoongDock.classList.remove("dragging");
    try { nailoongDock.releasePointerCapture(e.pointerId); } catch {}
    if (hasMoved) {
      const rect = nailoongDock.getBoundingClientRect();
      nailoongDock.classList.toggle("speech-left", rect.left < window.innerWidth * 0.4);
      try {
        localStorage.setItem("jam_nailoong_pos", JSON.stringify({ x: Math.round(rect.left), y: Math.round(rect.top) }));
      } catch {}
      setNailoongSpeech("落地安全着陆！🛬", 2200);
    } else {
      onNailoongClick(e);
    }
  };

  nailoongDock.addEventListener("pointerup", onPointerUp);
  nailoongDock.addEventListener("pointercancel", onPointerUp);
})();

function spawnFloatingEmoji(emoji, targetX, targetY) {
  const el = document.createElement("div");
  el.className = "dragon-fire";
  el.textContent = emoji;
  el.style.left = `${targetX - 12}px`;
  el.style.top = `${targetY - 12}px`;
  document.body.appendChild(el);

  const angle = Math.random() * Math.PI * 2;
  const dist = 40 + Math.random() * 55;
  const tx = Math.cos(angle) * dist;
  const ty = Math.sin(angle) * dist - 35;
  const rot = (Math.random() - 0.5) * 60;

  el.animate([
    { transform: "translate(0, 0) scale(0.6)", opacity: 1 },
    { transform: `translate(${tx}px, ${ty}px) scale(1.35) rotate(${rot}deg)`, opacity: 0 }
  ], {
    duration: 750,
    easing: "cubic-bezier(0.18, 0.89, 0.32, 1.28)",
    fill: "forwards"
  });

  setTimeout(() => el.remove(), 780);
}

function spawnDragonFire() {
  if (!nailoongDock) return;
  const rect = nailoongDock.getBoundingClientRect();
  const mouthX = rect.left + rect.width * 0.42;
  const mouthY = rect.top + rect.height * 0.30;
  const flames = curMascot().fireEmojis;
  for (let i = 0; i < 8; i++) {
    setTimeout(() => {
      const el = document.createElement("div");
      el.className = "dragon-fire";
      el.textContent = flames[Math.floor(Math.random() * flames.length)];
      el.style.left = `${mouthX}px`;
      el.style.top = `${mouthY}px`;
      document.body.appendChild(el);

      const vx = -(180 + Math.random() * 320);
      const vy = (Math.random() - 0.6) * 160;
      const rot = (Math.random() - 0.5) * 180;

      el.animate([
        { transform: "scale(0.5) translate(0, 0)", opacity: 1 },
        { transform: `scale(${1.2 + Math.random() * 0.8}) translate(${vx}px, ${vy}px) rotate(${rot}deg)`, opacity: 0 }
      ], {
        duration: 900 + Math.random() * 300,
        easing: "cubic-bezier(0.12, 0.8, 0.32, 1)",
        fill: "forwards"
      });
      setTimeout(() => el.remove(), 1250);
    }, i * 50);
  }
}

function spawnShadowClones(allStar) {
  if (!nailoongDock) return;
  const rect = nailoongDock.getBoundingClientRect();
  const centerX = rect.left + rect.width / 2;
  const centerY = rect.top + rect.height / 2;
  const cloneCount = allStar ? 3 : 4;
  const clones = [];

  for (let i = 0; i < cloneCount; i++) {
    const m = allStar ? MASCOTS[MASCOT_ORDER[i % MASCOT_ORDER.length]] : curMascot();
    const angle = (i / cloneCount) * Math.PI * 2;
    const clone = document.createElement("div");
    clone.className = "nailoong-clone";
    const img = document.createElement("img");
    img.src = m.src;
    img.alt = `${m.name}影分身`;
    img.draggable = false;
    clone.appendChild(img);
    clone.style.left = `${centerX - 30}px`;
    clone.style.top = `${centerY - 35}px`;
    document.body.appendChild(clone);
    clones.push(clone);

    const dist = Math.min(window.innerWidth, window.innerHeight) * (0.28 + Math.random() * 0.16);
    const tx = Math.cos(angle) * dist;
    const ty = Math.sin(angle) * dist;

    clone.animate([
      { transform: "scale(0) rotate(0deg)", opacity: 0 },
      { transform: `translate(${tx * 0.4}px, ${ty * 0.4}px) scale(1.3) rotate(180deg)`, opacity: 0.95, offset: 0.25 },
      { transform: `translate(${tx}px, ${ty}px) scale(1) rotate(360deg)`, opacity: 0.9, offset: 0.55 },
      { transform: `translate(${tx * 1.1}px, ${ty * 1.1}px) scale(0) rotate(720deg)`, opacity: 0 }
    ], {
      duration: 2500,
      easing: "cubic-bezier(0.2, 0.8, 0.3, 1)",
      fill: "forwards"
    });
  }

  setTimeout(() => {
    clones.forEach((c) => {
      try {
        const cr = c.getBoundingClientRect();
        burstParticles(cr.left + 30, cr.top + 35, 6, ["#ffd700", "#ff007f", "#00f5ff"]);
        c.remove();
      } catch {}
    });
  }, 2550);
}

function spawnAllStarClones() {
  spawnShadowClones(true);
}

function onNailoongClick(e) {
  e.preventDefault();
  e.stopPropagation();

  const m = curMascot();
  mascotPetsMap[m.id] = (mascotPetsMap[m.id] || 0) + 1;
  try { localStorage.setItem(m.storageKey, String(mascotPetsMap[m.id])); } catch {}
  updateNailoongCounterText();
  bumpWastedClicks();

  const rect = nailoongDock.getBoundingClientRect();
  const clickX = e.clientX || (rect.left + rect.width / 2);
  const clickY = e.clientY || (rect.top + rect.height / 2);

  nailoongComboCount++;
  clearTimeout(nailoongComboTimer);
  nailoongComboTimer = setTimeout(() => {
    nailoongComboCount = 0;
    if (nailoongCombo) nailoongCombo.classList.remove("active");
  }, 2200);

  if (nailoongCombo) {
    nailoongCombo.textContent = `x${nailoongComboCount} COMBO!`;
    nailoongCombo.classList.add("active");
  }

  playSynth(m.sound);

  const emojis = m.petEmojis;
  for (let i = 0; i < 2; i++) {
    spawnFloatingEmoji(emojis[Math.floor(Math.random() * emojis.length)], clickX, clickY);
  }

  spawnShockwave(clickX, clickY, "#ffd700", 0.65);

  const quotes = m.petQuotes;
  if (nailoongComboCount === 3) {
    isNailoongStunting = true;
    nailoongFigure.classList.add("stunt-spin720");
    setNailoongSpeech(quotes[6], 2600);
    setTimeout(() => {
      nailoongFigure.classList.remove("stunt-spin720");
      isNailoongStunting = false;
    }, 850);
  } else if (nailoongComboCount === 5) {
    setNailoongSpeech(quotes[9], 2600);
    spawnDragonFire();
  } else if (nailoongComboCount === 7) {
    nailoongDock.classList.add("with-shades");
    setNailoongSpeech(quotes[7], 2800);
    setTimeout(() => {
      nailoongDock.classList.remove("with-shades");
    }, 4500);
  } else if (nailoongComboCount === 9) {
    setNailoongSpeech(quotes[8], 3400);
    spawnShadowClones(false);
  } else if (nailoongComboCount >= 12) {
    triggerNailoongRampage();
  } else {
    setNailoongSpeech(quotes[nailoongComboCount % quotes.length], 2000);
  }
}

function triggerNailoongRampage() {
  if (!nailoongDock) return;
  const m = curMascot();
  bumpWastedClicks();
  playSynth(m.rampageSound);

  nailoongDock.classList.add("rampage", "with-shades");
  isNailoongStunting = true;
  nailoongFigure.classList.add("stunt-spin720");

  setNailoongSpeech(m.rampageSpeech, 4000);
  showToast(m.rampageToast);

  spawnDragonFire();
  spawnShadowClones(false);
  spawnGoldRain(18);

  const rect = nailoongDock.getBoundingClientRect();
  spawnShockwave(rect.left + rect.width / 2, rect.top + rect.height / 2, "#ffd700", 1.8);

  clearTimeout(nailoongRampageTimer);
  nailoongRampageTimer = setTimeout(() => {
    nailoongFigure.classList.remove("stunt-spin720");
    isNailoongStunting = false;
    nailoongDock.classList.remove("rampage", "with-shades");
  }, 4800);
}

function updateMascotDance(t, dt, bass, mid, isLive) {
  if (!nailoongFigure || isNailoongStunting) return;
  const dMode = curMascot().danceMode;

  if (dMode === "cat") {
    const speed = isLive ? 10.6 : 3.2;
    const bounceAmp = isLive ? (14 + bass * 22) : 3.5;
    const flip = Math.cos(t * (isLive ? 5.6 : 2.1)) >= 0 ? 1 : -1;
    const hop = -Math.abs(Math.sin(t * speed)) * bounceAmp;
    const sway = Math.sin(t * speed * 0.5) * (isLive ? (6 + bass * 12) : 2.5);
    const squash = 1 + bass * 0.18;
    const stretch = 1 - bass * 0.08;
    nailoongFigure.style.transform = `translateY(${hop.toFixed(1)}px) rotate(${sway.toFixed(1)}deg) scale(${(flip * stretch).toFixed(3)}, ${squash.toFixed(3)})`;
  } else if (dMode === "ggbond") {
    const speed = isLive ? 9.0 : 2.8;
    const bounceAmp = isLive ? (13 + bass * 20) : 3.0;
    const swayAmp = isLive ? (11 + bass * 16) : 3.0;
    const hop = -Math.abs(Math.sin(t * speed)) * bounceAmp;
    const sway = Math.sin(t * (speed * 0.5)) * swayAmp;
    const squash = 1 + bass * 0.20;
    const stretch = 1 - bass * 0.09;
    nailoongFigure.style.transform = `translateY(${hop.toFixed(1)}px) rotate(${sway.toFixed(1)}deg) scale(${stretch.toFixed(3)}, ${squash.toFixed(3)})`;
  } else {
    const speed = isLive ? 8.2 : 2.6;
    const bounceAmp = isLive ? (12 + bass * 22) : 3;
    const swayAmp = isLive ? (10 + bass * 18) : 2.5;
    const hop = isLive ? -Math.abs(Math.sin(t * speed)) * bounceAmp : -Math.sin(t * speed) * bounceAmp;
    const sway = Math.sin(t * (speed * 0.5)) * swayAmp;
    const squash = 1 + bass * 0.24 - mid * 0.08;
    const stretch = 1 - bass * 0.12 + mid * 0.08;
    nailoongFigure.style.transform = `translateY(${hop.toFixed(1)}px) rotate(${sway.toFixed(1)}deg) scale(${stretch.toFixed(3)}, ${squash.toFixed(3)})`;
  }

  if (nailoongPedestal) {
    const pScale = 1 + bass * 0.28;
    nailoongPedestal.style.transform = `translateX(-50%) scale(${pScale.toFixed(2)})`;
  }
}

/* ================= 17. 只读状态桥接 ================= */
window.JAM_PALACE_BRIDGE = {
  getState: () => ({
    isPlaying: !!(motorOn && started && !manualPause),
    isLite: true,
    fxMode: "lightning",
    trackText: trackText || "",
    srcText: srcText || "JAM IMPERIAL RADIO",
    coverUrl: currentCoverUrl || "",
    listeners: parseInt((vipCountBadge?.textContent || "").replace(/[^\d]/g, ""), 10) || 0,
    hifiLevel: hifiLevel || 0,
    wastedClicks: wastedClicks || 0,
    activeMascotId: activeMascotId || "nailoong",
  }),
  togglePlay: () => togglePlay(),
  ensureFxAudio: () => ensureFxAudio(),
  getAudioPulse: () => {
    const isLive = !!(motorOn && started && !manualPause);
    if (!isLive) return { isLive: false, bass: 0, mid: 0 };
    const b = computeAudioBands(performance.now() / 1000, true);
    return { isLive: true, bass: b.bass || 0, mid: b.mid || 0 };
  },
  showToast: (msg) => showToast(msg),
  celebrateTier: (tier) => {
    if (tier >= 3) {
      launchSalvo(2, true);
      spawnShockwave(discCenter.x, discCenter.y, tier >= 6 ? "#ffd700" : (tier >= 5 ? "#00f5ff" : "#ff1e8a"), 1.5);
      triggerFlashColor();
    }
    if (tier >= 4) spawnGoldRain(16);
    if (tier >= 5) {
      spawnLightningStorm(2);
      fireDanmaku(6);
    }
    if (tier >= 6) {
      triggerBodyAnim("fx-shake", 520, "shake");
      spawnWarpStars(24);
      spawnAllStarClones();
    }
    resumeMainLoop();
  },
};

/* ================= 18. 初始渲染 & 空闲零解析预热 HLS 缓存 ================= */
const btnSwitchMinimal = document.getElementById("btnSwitchMinimal");
if (btnSwitchMinimal) {
  btnSwitchMinimal.addEventListener("click", () => {
    try {
      if (motorOn && !manualPause) {
        sessionStorage.setItem("jam_switch_autoplay", String(Date.now()));
      } else {
        sessionStorage.removeItem("jam_switch_autoplay");
      }
    } catch {}
  });
}

renderPresets();
renderUI();

try {
  const switchTs = sessionStorage.getItem("jam_switch_autoplay");
  sessionStorage.removeItem("jam_switch_autoplay");
  if (switchTs && (Date.now() - Number(switchTs)) < 8000 && !motorOn) {
    manualPause = false;
    interruptedPause = false;
    motorOn = true;
    watchdogRecoveries = 0;
    hlsAuthRetries = 0;
    startAttemptAt = Date.now();
    startPrimary();
    refreshNP();
  }
} catch {}

window.addEventListener("load", () => {
  if (useNativeHls || !supportsMseAacHls || preferWebRtc) return;
  setTimeout(() => {
    const idle = window.requestIdleCallback || ((cb) => cb());
    idle(() => {
      if (window.Hls || hlsLoadPromise || document.hidden) return;
      if (navigator.connection && navigator.connection.saveData) return;
      // Warm HTTP cache without mutating <head> DOM or parsing JS
      fetch(HLS_LIGHT_URL, { priority: "low" }).then((r) => r.arrayBuffer()).catch(() => {});
    }, { timeout: 2000 });
  }, 2500);
}, { once: true });
