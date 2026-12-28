(() => {
"use strict";

/* ================= 1. 音频播放引擎 (HLS 主路 + WebRTC WHEP 备路) ================= */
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

/* ================= 2. 状态与 DOM 引用 ================= */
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

let srcName = "", srcText = "JAM", trackText = "", idxText = "";
let statusText = "";
let statusErr = false;
let noticeText = "";
let noticeTimer = null;
let currentCoverUrl = "";

let serverPaused = false;
let serverPausedSec = 0;
let lastSpeed = 1.0;
let lastListeners = 0;
const pageLoadedAt = Date.now();

let progPos = 0;
let progDur = 0;
let progUpdatedAt = 0;
let progPlaying = false;
let progSpeed = 1.0;
let progressTimer = null;

const netBadge = document.getElementById("netBadge");
const speedBadge = document.getElementById("speedBadge");
const vipCountBadge = document.getElementById("vipCountBadge");
const srcLabel = document.getElementById("srcLabel");
const idxChip = document.getElementById("idxChip");
const trackTitle = document.getElementById("trackTitle");
const tMain = document.getElementById("tMain");
const tSub = document.getElementById("tSub");
const progressRule = document.getElementById("progressRule");
const progressFill = document.getElementById("progressFill");
const timeCode = document.getElementById("timeCode");
const statusSub = document.getElementById("statusSub");
const btnStart = document.getElementById("btnStart");
const icoPlay = document.getElementById("icoPlay");
const icoPause = document.getElementById("icoPause");
const startText = document.getElementById("startText");
const btnSkip = document.getElementById("btnSkip");
const skipLabel = document.getElementById("skipLabel");
const btnTheme = document.getElementById("btnTheme");
const themeColorMeta = document.getElementById("themeColorMeta");
const btnSwitchPalace = document.getElementById("btnSwitchPalace");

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

function setNotice(msg) {
  noticeText = msg || "";
  clearTimeout(noticeTimer);
  if (noticeText) {
    noticeTimer = setTimeout(() => {
      noticeText = "";
      renderUI();
    }, 2200);
  }
  renderUI();
}

function updateProgressBar() {
  if (!progressFill) return;
  if (progDur <= 0) {
    progressFill.style.transform = "scaleX(0)";
    if (progressRule) progressRule.classList.remove("has-prog");
    if (timeCode) timeCode.textContent = "";
    return;
  }
  const cur = Math.max(0, Math.min(progDur, progPos + (progPlaying && !serverPaused && progUpdatedAt > 0 ? ((Date.now() - progUpdatedAt) / 1000) * progSpeed : 0)));
  const r = (cur / progDur).toFixed(4);
  progressFill.style.transform = `scaleX(${r})`;
  if (progressRule) {
    progressRule.style.setProperty("--prog", r);
    progressRule.classList.add("has-prog");
  }
  if (timeCode) timeCode.textContent = `${fmtSec(cur)} / ${fmtSec(progDur)}`;
}

function syncProgressTimer() {
  const shouldTick = !document.hidden && progDur > 0 && progPlaying && !serverPaused;
  if (shouldTick) {
    if (!progressTimer) {
      progressTimer = setInterval(updateProgressBar, 1000);
    }
  } else if (progressTimer) {
    clearInterval(progressTimer);
    progressTimer = null;
  }
}

/* ================= 3. UI 渲染 ================= */
function renderUI() {
  const isLive = motorOn && started && !manualPause;
  const isConnecting = motorOn && !started && !manualPause;
  document.body.classList.toggle("playing", isLive);
  document.body.classList.toggle("connecting", isConnecting);

  const activePlay = motorOn && !manualPause;
  startText.textContent = activePlay ? "暂停" : "播放";
  const setHid = (el, v) => { if (el) { el.hidden = v; el.toggleAttribute("hidden", v); } };
  setHid(icoPlay, activePlay);
  setHid(icoPause, !activePlay);

  netBadge.textContent = !mode
    ? (preferWebRtc ? "WebRTC" : "HLS")
    : (mode === "webrtc" ? "WebRTC" : "HLS");

  srcLabel.textContent = srcText || "JAM";
  idxChip.textContent = idxText || "";
  idxChip.hidden = !idxText;

  const headline = trackText || "—";
  const key = `${srcName}\0${headline}`;
  if (trackTitle._k !== key) {
    const hadPrev = !!trackTitle._k;
    trackTitle._k = key;
    const i = trackText.lastIndexOf(" - ");
    const left = i > 0 ? trackText.slice(0, i).trim() : "";
    const right = i > 0 ? trackText.slice(i + 3).trim() : "";
    const [main, subArtist] = (left && right)
      ? (srcName === "bandcamp" ? [right, left] : [left, right])
      : [headline, ""];
    tMain.textContent = main;
    tSub.textContent = subArtist;
    tSub.hidden = !subArtist;
    trackTitle.classList.toggle("has-sub", !!subArtist);
    if (hadPrev) {
      trackTitle.classList.remove("track-swap");
      void trackTitle.offsetWidth;
      trackTitle.classList.add("track-swap");
    }
  }
  trackTitle.title = trackText || "";
  document.title = trackText ? `${trackText} — JAM` : "JAM";

  let sub = "";
  if (statusErr) {
    sub = statusText || "连接异常";
  } else if (noticeText) {
    sub = noticeText;
  } else if (manualPause) {
    if (interruptedPause && statusText) {
      sub = statusText;
    } else if (serverPaused && serverPausedSec > 0) {
      sub = `已暂停 · ${fmtSec(serverPausedSec)}`;
    } else {
      sub = "已暂停";
    }
  } else if (waiting) {
    sub = statusText || "缓冲中…";
  } else if (isConnecting) {
    sub = statusText || "连接中…";
  } else if (isLive) {
    sub = "";
  } else if (serverPaused && serverPausedSec > 0) {
    sub = `待机于 ${fmtSec(serverPausedSec)}`;
  }

  statusSub.textContent = sub;
  statusSub.classList.toggle("err", statusErr);
}

function setState(text, isErr) {
  noticeText = "";
  clearTimeout(noticeTimer);
  statusText = text;
  statusErr = !!isErr;
  renderUI();
}

function modeText() {
  if (mode === "hls") return "HLS";
  if (mode === "webrtc") return "WebRTC";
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
            onExternalPause("请点击播放恢复");
          }
          return false;
        }
      );
    }
    return Promise.resolve(true);
  } catch (err) {
    if (gen === audioGen && !manualPause && motorOn && err && err.name === "NotAllowedError") {
      onExternalPause("请点击播放恢复");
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
  setState(reason || "播放已中断 · 点击播放恢复");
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
  rebuildCurrentTransport(reason || "恢复中…");
  refreshNP();
  const checkGen = audioGen;
  clearTimeout(resumeHealthTimer);
  resumeHealthTimer = setTimeout(() => {
    resumeHealthTimer = null;
    if (checkGen === audioGen && motorOn && !manualPause && !started && audio.paused) {
      onExternalPause("请点击播放恢复");
    }
  }, 3500);
}

function startPlayWatchdog() {
  stopPlayWatchdog();
  playWatchdogTimer = setInterval(() => {
    if (!motorOn || manualPause || !mode) return;
    if (audio.paused && started) {
      onExternalPause("播放已中断 · 点击播放恢复");
      return;
    }
    if (!document.hidden && started && !audio.paused && Date.now() - lastSkipTime >= 8000) {
      if (mode === "webrtc" && isWebRtcDead()) {
        if (watchdogRecoveries < 2) {
          watchdogRecoveries++;
          rebuildCurrentTransport("重连中…");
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
            rebuildCurrentTransport("重连中…");
          }
        }
      }
    }
  }, 3000);
}

/* ================= 4. WebRTC / WHEP ================= */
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
          setState("切换 HLS…", true);
          startHLS();
        } else {
          setState("重连中…", true);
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
              setState("切换 HLS…", true);
              startHLS();
            } else {
              startWebRTC("重连中…");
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
  setState(reason || "连接中…");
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
    setState(reason || modeText());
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
      startHLS("切换 HLS…");
    } else if (supportsHls && preferWebRtc) {
      preferWebRtc = false;
      startHLS("切换 HLS…");
    } else {
      setState("5 秒后重试…", true);
      webrtcConnectTimer = setTimeout(() => { if (!manualPause && motorOn) startWebRTC(); }, 5000);
    }
  } else {
    setState("WebRTC 重试中…", true);
    webrtcConnectTimer = setTimeout(() => { if (!manualPause && motorOn) startWebRTC(); }, 1500);
  }
}

/* ================= 5. HLS 主路 (全平台 AAC-LC fMP4) ================= */
function startHLS(reason) {
  if (manualPause || !motorOn) return;
  if (!supportsHls) {
    startWebRTC(reason || "切换 WebRTC…");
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
  setState(reason || "连接中…");

  if (useNativeHls) {
    audio.src = url;
    audio.load();
  } else if (supportsMseAacHls) {
    if (!window.Hls) {
      setState("加载解码器…");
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
          rebuildCurrentTransport("刷新会话中…");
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
    startWebRTC("切换 WebRTC…");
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
    startWebRTC("切换 WebRTC…");
  } else {
    setState("HLS 重试中…", true);
    hlsPlayTimer = setTimeout(() => {
      hlsPlayTimer = null;
      if (!manualPause && motorOn) startHLS();
    }, 1500);
  }
}

/* ================= 6. 播放 / 暂停 & 协议手动切换 ================= */
function toggleTransport() {
  if (!supportsHls) {
    setNotice("当前浏览器仅支持 WebRTC");
    return;
  }
  const activeMode = mode || (preferWebRtc ? "webrtc" : "hls");
  const nextIsWebRtc = activeMode === "hls";
  preferWebRtc = nextIsWebRtc;
  if (motorOn && !manualPause) {
    if (nextIsWebRtc) {
      startWebRTC("切换 WebRTC…", { fromUserGesture: true });
    } else {
      startHLS("切换 HLS…");
    }
  } else {
    if (mode || hls || whepReader || audio.srcObject || (audio.hasAttribute && audio.hasAttribute("src"))) {
      teardownTransport({ recreate: false });
      needsFreshAudio = true;
    }
    setNotice(nextIsWebRtc ? "已选 WebRTC" : "已选 HLS");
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
    setState("连接中…");
    if (preferWebRtc || !supportsHls) {
      startWebRTC(undefined, { fromUserGesture: true });
    } else {
      startHLS();
    }
    refreshNP();
    return;
  }
  if (mode && !started) {
    if (Date.now() - startAttemptAt > 1500 || (mode === "webrtc" && isWebRtcDead()) || audio.paused) {
      rebuildCurrentTransport("连接中…", { fromUserGesture: true });
      return;
    }
    attemptAudioPlay(audio, audioGen);
    setState("连接中…");
    return;
  }
  if (audio.paused) {
    rebuildCurrentTransport("恢复中…", { fromUserGesture: true });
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
  setState("已暂停");
  syncMediaSession();
  try { if (tabChan) tabChan.postMessage("tab-closing"); } catch {}
  try {
    fetch(`/np/leave?cid=${encodeURIComponent(CLIENT_ID)}`, { method: "POST", keepalive: true }).catch(() => {});
  } catch {}
}

btnStart.addEventListener("click", togglePlay);

if (!useNativeHls && supportsMseAacHls && !preferWebRtc) {
  const prewarmHls = () => { ensureHlsLoaded().catch(() => {}); };
  btnStart.addEventListener("pointerenter", prewarmHls, { once: true, passive: true });
  btnStart.addEventListener("touchstart", prewarmHls, { once: true, passive: true });
}

/* ================= 7. SKIP 切歌 / 快捷键 ================= */
let skipCooldownTimer = null;
let lastSkipTime = 0;
function setSkipCooldown(sec) {
  let rem = sec;
  btnSkip.disabled = true;
  clearInterval(skipCooldownTimer);
  skipLabel.textContent = `${rem}s`;
  skipCooldownTimer = setInterval(() => {
    rem--;
    if (rem <= 0) {
      clearInterval(skipCooldownTimer);
      btnSkip.disabled = false;
      skipLabel.textContent = "下一首";
    } else {
      skipLabel.textContent = `${rem}s`;
    }
  }, 1000);
}

btnSkip.addEventListener("click", async () => {
  if (btnSkip.disabled) return;
  btnSkip.disabled = true;
  lastSkipTime = Date.now();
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
      const waitSec = Math.ceil(data.retry_after || 5);
      setSkipCooldown(waitSec);
      setNotice(`切歌冷却中 (${waitSec}s)`);
    } else {
      setSkipCooldown(5);
    }
  } catch {
    setSkipCooldown(5);
  }
});

addEventListener("keydown", (e) => {
  if (e.target && (e.target.tagName === "INPUT" || e.target.tagName === "TEXTAREA")) return;
  if (e.code === "Space") {
    e.preventDefault();
    togglePlay();
  } else if (e.key === "n" || e.key === "N") {
    btnSkip.click();
  }
});

/* ================= 8. MediaSession & Audio 生命周期 ================= */
function syncMediaSession() {
  try {
    if (!("mediaSession" in navigator)) return;
    const artwork = currentCoverUrl ? [{ src: currentCoverUrl, sizes: "512x512" }] : [];
    navigator.mediaSession.metadata = new MediaMetadata({
      title: trackText || "JAM Radio",
      artist: srcText || "JAM",
      album: "JAM",
      artwork,
    });
    navigator.mediaSession.playbackState = (motorOn && started && !manualPause) ? "playing" : "paused";
  } catch {}
}
try {
  if ("mediaSession" in navigator) {
    navigator.mediaSession.setActionHandler("play", () => {
      if (!motorOn) togglePlay();
      else if (audio.paused) rebuildCurrentTransport("恢复中…", { fromUserGesture: true });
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
        onExternalPause("播放已中断 · 点击播放恢复");
      } else if (st === "active" && interruptedPause && !document.hidden) {
        resumeFromInterruption("恢复中…");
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
    if (mode === "hls") { hlsFails = 0; hlsRecoveries = 0; hlsAuthRetries = 0; setState("", false); }
    else if (mode === "webrtc") { webrtcFails = 0; setState("", false); }
    else renderUI();
    syncMediaSession();
    startPlayWatchdog();
  });
  el.addEventListener("waiting", () => {
    if (gen !== audioGen || manualPause || !mode) return;
    waiting = true;
    const now = Date.now();
    const isSkipGrace = (now - lastSkipTime < 8000);
    if (mode === "hls") {
      setState(isSkipGrace ? "切歌中…" : "缓冲中…");
    } else {
      if (!isSkipGrace) {
        waitTimes = waitTimes.filter((t) => now - t < 30000);
        waitTimes.push(now);
        if (waitTimes.length >= 3 && supportsHls) {
          waitTimes = [];
          waiting = false;
          preferWebRtc = false;
          startHLS("切换 HLS…");
          return;
        }
      }
      setState(isSkipGrace ? "切歌中…" : "缓冲中…");
    }
  });
  el.addEventListener("play", () => {
    if (gen !== audioGen || internalPauseDepth > 0) return;
    if (interruptedPause && manualPause && !motorOn) {
      resumeFromInterruption("恢复中…");
    }
  });
  el.addEventListener("pause", () => {
    if (gen !== audioGen) return;
    if (!manualPause && internalPauseDepth === 0 && motorOn && started) {
      onExternalPause("播放已中断 · 点击播放恢复");
    }
  });
  el.addEventListener("ended", () => {
    if (gen !== audioGen) return;
    if (!manualPause && internalPauseDepth === 0 && motorOn) {
      if (document.hidden) {
        onExternalPause("播放已中断 · 点击播放恢复");
      } else {
        rebuildCurrentTransport("重连中…");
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
  updateProgressBar();
  syncProgressTimer();
  if (interruptedPause) {
    resumeFromInterruption("恢复中…");
    return;
  }
  refreshNP();
  if (manualPause || !motorOn) return;
  if (audio.paused) {
    resumeFromInterruption("恢复中…");
    return;
  }
  if (mode === "webrtc" && isWebRtcDead()) {
    rebuildCurrentTransport("重连中…");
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
        rebuildCurrentTransport("重连中…");
      }
    }, 2200);
  }
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    handleReturnToForeground();
  } else {
    clearTimeout(resumeHealthTimer);
    resumeHealthTimer = null;
    syncProgressTimer();
  }
});
window.addEventListener("pageshow", (ev) => {
  if (ev && ev.persisted && !document.hidden) {
    handleReturnToForeground();
  }
});
window.addEventListener("online", () => {
  if (!manualPause && motorOn) {
    if ((mode === "webrtc" && isWebRtcDead()) || !mode || audio.paused) {
      rebuildCurrentTransport("重连中…");
    }
  }
});

/* ================= 9. Now Playing (/np 轮询，复用首屏并行预取) ================= */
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
    const count = typeof s.listeners === "number" && s.listeners >= 0 ? s.listeners : 0;
    lastListeners = count;
    vipCountBadge.textContent = `${count} 在线`;

    const nextPaused = !!s.paused;
    const nextPausedSec = typeof s.paused_sec === "number" ? s.paused_sec : 0;
    const pauseChanged = (nextPaused !== serverPaused || nextPausedSec !== serverPausedSec);
    serverPaused = nextPaused;
    serverPausedSec = nextPausedSec;
    if (pauseChanged) renderUI();

    if (typeof s.speed === "number" && Math.abs(s.speed - 1.0) > 0.01) {
      lastSpeed = s.speed;
      speedBadge.textContent = `${s.speed}x`;
      speedBadge.hidden = false;
    } else {
      lastSpeed = 1.0;
      speedBadge.hidden = true;
    }

    const pr = s.progress;
    if (pr && typeof pr.duration_sec === "number" && pr.duration_sec > 0) {
      progDur = pr.duration_sec;
      progPos = typeof pr.pos_sec === "number" ? Math.max(0, pr.pos_sec) : 0;
      progPlaying = !!pr.playing;
      progSpeed = typeof pr.speed === "number" && pr.speed > 0 ? pr.speed : 1.0;
      progUpdatedAt = Date.now();
    } else {
      progDur = 0;
      progPos = 0;
      progPlaying = false;
    }
    updateProgressBar();
    syncProgressTimer();

    currentCoverUrl = (s.cover || "").replace(/^http:\/\//i, "https://");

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

    const nextSrcName = (s.source && s.source.name) ? String(s.source.name) : "";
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
      track = "Spotify Connect";
    }

    const stamp = nextSrcName + "\0" + src + "\0" + track + "\0" + idxText;
    if (stamp !== npLast) {
      npLast = stamp;
      srcName = nextSrcName;
      srcText = src;
      trackText = track;
      renderUI();
      syncMediaSession();
    }
  } catch {}
}

refreshNP();
setInterval(() => {
  if (!document.hidden || (motorOn && !manualPause)) refreshNP();
}, 12000);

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

/* ================= 10. 昼夜切换 / UI 切换与只读状态桥接 ================= */
const darkQuery = window.matchMedia ? window.matchMedia("(prefers-color-scheme: dark)") : null;

function isNightMode() {
  const attr = document.documentElement.getAttribute("data-theme");
  if (attr === "dark") return true;
  if (attr === "light") return false;
  return !!(darkQuery && darkQuery.matches);
}

function syncThemeUI() {
  const dark = isNightMode();
  if (btnTheme) {
    btnTheme.textContent = dark ? "日间" : "夜间";
    btnTheme.setAttribute("aria-pressed", dark ? "true" : "false");
  }
  if (themeColorMeta) {
    themeColorMeta.setAttribute("content", dark ? "#111110" : "#dcd8cf");
  }
}

if (btnTheme) {
  btnTheme.addEventListener("click", () => {
    const next = isNightMode() ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem("jam_min_theme", next); } catch {}
    syncThemeUI();
  });
}

if (darkQuery && typeof darkQuery.addEventListener === "function") {
  darkQuery.addEventListener("change", syncThemeUI);
}

if (btnSwitchPalace) {
  btnSwitchPalace.addEventListener("click", () => {
    try {
      if (motorOn && !manualPause) {
        sessionStorage.setItem("jam_switch_autoplay", String(Date.now()));
      } else {
        sessionStorage.removeItem("jam_switch_autoplay");
      }
    } catch {}
  });
}

window.JAM_MIN_BRIDGE = {
  getState: () => ({
    isPlaying: !!(motorOn && started && !manualPause),
    isConnecting: !!(motorOn && !started && !manualPause),
    mode: mode || null,
    preferWebRtc: !!preferWebRtc,
    trackText: trackText || "",
    srcText: srcText || "JAM",
    idxText: idxText || "",
    listeners: lastListeners,
    speed: lastSpeed,
    serverPaused: !!serverPaused,
    manualPause: !!manualPause,
    started: !!started,
    motorOn: !!motorOn,
    theme: isNightMode() ? "dark" : "light",
  }),
  togglePlay: () => togglePlay(),
  toggleTransport: () => toggleTransport(),
  refreshNP: () => refreshNP(),
};

syncThemeUI();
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
      fetch(HLS_LIGHT_URL, { priority: "low" }).then((r) => r.arrayBuffer()).catch(() => {});
    }, { timeout: 2000 });
  }, 2500);
}, { once: true });
})();
