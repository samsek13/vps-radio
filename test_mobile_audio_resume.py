#!/usr/bin/env python3
"""Silent headless Chrome CDP test suite for mobile audio interruption & resume."""
import base64
import http.server
import json
import os
import shutil
import socket
import socketserver
import struct
import subprocess
import tempfile
import threading
import time
import urllib.request

ROOT = os.path.dirname(os.path.abspath(__file__))
WWW = os.path.join(ROOT, "www")


MOCK_HLS_JS = r"""
(function(root){
  class MockHls {
    static isSupported() { return true; }
    constructor(cfg) {
      this.cfg = cfg;
      this.handlers = {};
      this.media = null;
      this.url = null;
      this.startLoadCalls = 0;
      this.stopLoadCalls = 0;
      this.recoverCalls = 0;
      this.destroyed = false;
      this.liveSyncPosition = 10;
      root.__MOCK_AUDIO_LOG.hlsInstances.push(this);
    }
    on(ev, fn) {
      (this.handlers[ev] = this.handlers[ev] || []).push(fn);
    }
    emit(ev, data) {
      const list = this.handlers[ev] || [];
      for (const fn of list) fn(ev, data);
    }
    attachMedia(el) {
      this.media = el;
    }
    loadSource(url) {
      this.url = url;
      setTimeout(() => {
        if (this.destroyed) return;
        this.emit(MockHls.Events.MANIFEST_PARSED, {});
      }, 25);
    }
    startLoad() { this.startLoadCalls++; }
    stopLoad() { this.stopLoadCalls++; }
    recoverMediaError() { this.recoverCalls++; }
    destroy() { this.destroyed = true; }
  }
  MockHls.Events = {
    MANIFEST_PARSED: "hlsManifestParsed",
    FRAG_LOADED: "hlsFragLoaded",
    ERROR: "hlsError",
  };
  MockHls.ErrorTypes = {
    NETWORK_ERROR: "networkError",
    MEDIA_ERROR: "mediaError",
  };
  root.Hls = MockHls;
})(window);
"""


INIT_MOCK_SCRIPT = r"""
(() => {
  const cfg = window.__TEST_ENV || { mode: "ios" };
  const log = window.__MOCK_AUDIO_LOG = {
    elements: [],
    playCalls: [],
    pauseCalls: [],
    loadCalls: [],
    captureCalls: [],
    hlsInstances: [],
    audioContexts: [],
    rejectNextPlayName: null,
    suppressAutoPlaying: false,
  };

  let nextElId = 1;
  const states = new WeakMap();
  function stOf(el) {
    let s = states.get(el);
    if (!s) {
      s = {
        uid: nextElId++,
        paused: true,
        currentTime: 0,
        muted: false,
        volume: 1,
        srcProp: "",
        srcObj: null,
        canPlayTypeCalls: 0,
      };
      states.set(el, s);
      if (el.tagName === "AUDIO") log.elements.push(el);
    }
    return s;
  }

  Object.defineProperty(HTMLMediaElement.prototype, "__uid", {
    get() { return stOf(this).uid; },
    configurable: true,
  });
  Object.defineProperty(HTMLMediaElement.prototype, "__mockPaused", {
    get() { return stOf(this).paused; },
    set(v) { stOf(this).paused = !!v; },
    configurable: true,
  });
  Object.defineProperty(HTMLMediaElement.prototype, "__mockTime", {
    get() { return stOf(this).currentTime; },
    set(v) { stOf(this).currentTime = Number(v) || 0; },
    configurable: true,
  });
  Object.defineProperty(HTMLMediaElement.prototype, "paused", {
    get() { return stOf(this).paused; },
    configurable: true,
  });
  Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
    get() { return stOf(this).currentTime; },
    set(v) { stOf(this).currentTime = Number(v) || 0; },
    configurable: true,
  });
  Object.defineProperty(HTMLMediaElement.prototype, "muted", {
    get() { return stOf(this).muted; },
    set(v) { stOf(this).muted = !!v; },
    configurable: true,
  });
  Object.defineProperty(HTMLMediaElement.prototype, "volume", {
    get() { return stOf(this).volume; },
    set(v) { stOf(this).volume = Number(v); },
    configurable: true,
  });
  Object.defineProperty(HTMLMediaElement.prototype, "srcObject", {
    get() { return stOf(this).srcObj; },
    set(v) { stOf(this).srcObj = v || null; },
    configurable: true,
  });
  Object.defineProperty(HTMLMediaElement.prototype, "src", {
    get() { return stOf(this).srcProp; },
    set(v) { stOf(this).srcProp = v ? String(v) : ""; },
    configurable: true,
  });
  const origGetAttr = Element.prototype.getAttribute;
  const origSetAttr = Element.prototype.setAttribute;
  const origHasAttr = Element.prototype.hasAttribute;
  const origRemoveAttr = Element.prototype.removeAttribute;
  HTMLMediaElement.prototype.getAttribute = function(name) {
    if (String(name).toLowerCase() === "src") {
      const sp = stOf(this).srcProp;
      return sp ? sp : null;
    }
    return origGetAttr.call(this, name);
  };
  HTMLMediaElement.prototype.setAttribute = function(name, val) {
    if (String(name).toLowerCase() === "src") {
      stOf(this).srcProp = val ? String(val) : "";
      return;
    }
    return origSetAttr.call(this, name, val);
  };
  HTMLMediaElement.prototype.hasAttribute = function(name) {
    if (String(name).toLowerCase() === "src") {
      return !!stOf(this).srcProp;
    }
    return origHasAttr.call(this, name);
  };
  HTMLMediaElement.prototype.removeAttribute = function(name) {
    if (String(name).toLowerCase() === "src") {
      stOf(this).srcProp = "";
      return;
    }
    return origRemoveAttr.call(this, name);
  };

  HTMLMediaElement.prototype.canPlayType = function(type) {
    stOf(this).canPlayTypeCalls++;
    if (cfg.mode === "ios" && /mpegurl/i.test(String(type || ""))) {
      return "maybe";
    }
    return "";
  };

  HTMLMediaElement.prototype.load = function() {
    const s = stOf(this);
    log.loadCalls.push({ uid: s.uid, src: this.getAttribute("src") || "" });
  };

  HTMLMediaElement.prototype.play = function() {
    const s = stOf(this);
    log.playCalls.push({
      uid: s.uid,
      src: this.getAttribute("src") || "",
      muted: s.muted,
      volume: s.volume,
      ts: Date.now(),
    });
    if (log.rejectNextPlayName) {
      const errName = log.rejectNextPlayName;
      log.rejectNextPlayName = null;
      return Promise.reject(new DOMException("Mock play rejected", errName));
    }
    s.paused = false;
    if (!log.suppressAutoPlaying) {
      setTimeout(() => {
        if (!s.paused) {
          this.dispatchEvent(new Event("canplay"));
          this.dispatchEvent(new Event("playing"));
        }
      }, 20);
    }
    return Promise.resolve();
  };

  HTMLMediaElement.prototype.pause = function() {
    const s = stOf(this);
    s.paused = true;
    log.pauseCalls.push({ uid: s.uid, ts: Date.now() });
    setTimeout(() => {
      this.dispatchEvent(new Event("pause"));
    }, 0);
  };

  HTMLMediaElement.prototype.captureStream = function() {
    log.captureCalls.push({ uid: stOf(this).uid, ts: Date.now() });
    return null;
  };
  HTMLMediaElement.prototype.mozCaptureStream = HTMLMediaElement.prototype.captureStream;

  if (cfg.mode === "ios") {
    try { delete window.MediaSource; } catch {}
    try { delete window.ManagedMediaSource; } catch {}
    try {
      Object.defineProperty(window, "MediaSource", { value: undefined, configurable: true });
      Object.defineProperty(window, "ManagedMediaSource", { value: undefined, configurable: true });
    } catch {}
  } else {
    window.MediaSource = {
      isTypeSupported: (mime) => /mp4a\.40\.2/.test(String(mime || "")),
    };
  }

  class MockAudioContext {
    constructor() {
      this.state = "running";
      this.sampleRate = 48000;
      this.currentTime = 0;
      this.destination = {};
      this.resumeCalls = 0;
      this.suspendCalls = 0;
      log.audioContexts.push(this);
    }
    resume() {
      this.resumeCalls++;
      this.state = "running";
      return Promise.resolve();
    }
    suspend() {
      this.suspendCalls++;
      this.state = "suspended";
      return Promise.resolve();
    }
    createBuffer(ch, len, sr) {
      return { getChannelData: () => new Float32Array(len) };
    }
    createBufferSource() {
      return { buffer: null, connect: () => {}, start: () => {}, stop: () => {} };
    }
    createBiquadFilter() {
      return { type: "", frequency: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }, Q: { value: 1 }, connect: () => {} };
    }
    createGain() {
      return { gain: { setValueAtTime: () => {}, linearRampToValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }, connect: () => {} };
    }
    createOscillator() {
      return { type: "", frequency: { setValueAtTime: () => {}, exponentialRampToValueAtTime: () => {} }, connect: () => {}, start: () => {}, stop: () => {} };
    }
    createAnalyser() {
      return { fftSize: 256, smoothingTimeConstant: 0.78, frequencyBinCount: 128, getByteFrequencyData: () => {} };
    }
    createMediaStreamSource() {
      return { connect: () => {}, disconnect: () => {} };
    }
  }
  window.AudioContext = MockAudioContext;
  window.webkitAudioContext = MockAudioContext;

  let mockHidden = false;
  Object.defineProperty(document, "hidden", {
    get() { return mockHidden; },
    configurable: true,
  });
  window.__setMockHidden = (val) => {
    mockHidden = !!val;
    document.dispatchEvent(new Event("visibilitychange"));
  };

  const audioSessionListeners = [];
  window.__MOCK_AUDIO_SESSION = {
    type: "auto",
    state: "inactive",
    addEventListener(ev, fn) {
      if (ev === "statechange") audioSessionListeners.push(fn);
    },
    emitState(nextState) {
      this.state = nextState;
      for (const fn of audioSessionListeners) fn();
    },
  };
  try {
    Object.defineProperty(navigator, "audioSession", {
      value: window.__MOCK_AUDIO_SESSION,
      configurable: true,
    });
  } catch {}
})();
"""


def ws_connect(host, port_num, path):
    sock = socket.create_connection((host, port_num), timeout=15)
    key = base64.b64encode(os.urandom(16)).decode()
    req = (
        f"GET {path} HTTP/1.1\r\nHost: {host}:{port_num}\r\nUpgrade: websocket\r\n"
        f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n"
    )
    sock.sendall(req.encode())
    buf = b""
    while b"\r\n\r\n" not in buf:
        buf += sock.recv(4096)
    return sock


def ws_send(sock, text):
    data = text.encode("utf-8")
    mask = os.urandom(4)
    header = bytearray([0x81])
    n = len(data)
    if n < 126:
        header.append(0x80 | n)
    elif n < 65536:
        header.extend([0x80 | 126, (n >> 8) & 255, n & 255])
    else:
        header.extend([0x80 | 127] + list(struct.pack(">Q", n)))
    header.extend(mask)
    sock.sendall(bytes(header) + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))


def ws_recv(sock):
    def read_exact(k):
        out = bytearray()
        while len(out) < k:
            chunk = sock.recv(k - len(out))
            if not chunk:
                raise EOFError()
            out.extend(chunk)
        return bytes(out)

    while True:
        b1, b2 = read_exact(2)
        ln = b2 & 0x7F
        if ln == 126:
            ln = struct.unpack(">H", read_exact(2))[0]
        elif ln == 127:
            ln = struct.unpack(">Q", read_exact(8))[0]
        if b2 & 0x80:
            read_exact(4)
        payload = read_exact(ln)
        if (b1 & 0x0F) == 0x8:
            raise EOFError()
        if (b1 & 0x0F) == 0x9:
            continue
        return payload.decode("utf-8", errors="replace")


class CdpSession:
    def __init__(self, port, ua, mode_name):
        chrome = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
        assert os.path.exists(chrome), f"Chrome not found at {chrome}"
        self.user_dir = tempfile.mkdtemp(prefix=f"jam_mob_{mode_name}_")
        s_tmp = socket.socket()
        s_tmp.bind(("127.0.0.1", 0))
        cdp_port = s_tmp.getsockname()[1]
        s_tmp.close()

        self.proc = subprocess.Popen(
            [
                chrome,
                "--headless=new",
                "--no-sandbox",
                "--window-size=390,844",
                "--disable-gpu",
                f"--remote-debugging-port={cdp_port}",
                f"--user-data-dir={self.user_dir}",
                "about:blank",
            ],
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
        targets = None
        for _ in range(40):
            try:
                targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{cdp_port}/json", timeout=2).read())
                if targets:
                    break
            except Exception:
                time.sleep(0.15)
        assert targets, "CDP targets unavailable"
        page_t = next(tg for tg in targets if tg.get("type") == "page")
        ws_path = page_t["webSocketDebuggerUrl"].split(f":{cdp_port}", 1)[1]
        self.ws = ws_connect("127.0.0.1", cdp_port, ws_path)
        self.msg_id = 0
        self.runtime_errors = []

        self.cdp("Page.enable")
        self.cdp("Runtime.enable")
        self.cdp("Emulation.setUserAgentOverride", {"userAgent": ua, "platform": "iPhone" if mode_name == "ios" else "Linux armv8l"})
        self.cdp("Page.addScriptToEvaluateOnNewDocument", {
            "source": f"window.__TEST_ENV = {json.dumps({'mode': mode_name})};\n{INIT_MOCK_SCRIPT}"
        })
        self.cdp("Page.navigate", {"url": f"http://127.0.0.1:{port}/palace.html"})
        for _ in range(40):
            time.sleep(0.1)
            ready = self.eval("!!(window.JAM_PALACE_BRIDGE && document.getElementById('hlsAudio'))")
            if ready:
                break
        assert ready, "Page failed to initialize"

    def cdp(self, method, params=None):
        self.msg_id += 1
        cid = self.msg_id
        ws_send(self.ws, json.dumps({"id": cid, "method": method, "params": params or {}}))
        while True:
            msg = json.loads(ws_recv(self.ws))
            if msg.get("method") == "Runtime.exceptionThrown":
                self.runtime_errors.append(msg["params"])
            if msg.get("id") == cid:
                return msg.get("result", {})

    def eval(self, expr):
        res = self.cdp("Runtime.evaluate", {"expression": expr, "returnByValue": True})
        if "exceptionDetails" in res:
            raise RuntimeError(f"JS eval error: {res['exceptionDetails']}")
        return res.get("result", {}).get("value")

    def wait_until(self, expr, timeout=5.0, desc="condition"):
        deadline = time.time() + timeout
        last = None
        while time.time() < deadline:
            last = self.eval(expr)
            if last:
                return last
            time.sleep(0.05)
        raise AssertionError(f"Timed out waiting for {desc}; last={last!r}")

    def close(self):
        try:
            self.ws.close()
        except Exception:
            pass
        self.proc.terminate()
        try:
            self.proc.wait(timeout=5)
        except Exception:
            self.proc.kill()
        shutil.rmtree(self.user_dir, ignore_errors=True)


def start_stub_server():
    class Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=WWW, **kwargs)

        def log_message(self, *args, **kwargs):
            pass

        def do_GET(self):
            path_only = self.path.split("?", 1)[0]
            if path_only in ("/hls.light.min.js", "/hls.js"):
                body = MOCK_HLS_JS.encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path_only == "/np":
                body = json.dumps({
                    "paused": False,
                    "source": {"name": "netease", "file": "100 Test Song - Artist"},
                    "listeners": 3,
                }).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            super().do_GET()

        def do_POST(self):
            body = b'{"ok":true}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    class QuietServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
        pass

    httpd = QuietServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd


def run_ios_scenarios(port):
    ios_ua = (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
    )
    sess = CdpSession(port, ios_ua, "ios")
    try:
        # 1. Start playback -> native HLS playing
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="iOS initial play")
        uid1 = sess.eval("document.getElementById('hlsAudio').__uid")
        src1 = sess.eval("document.getElementById('hlsAudio').getAttribute('src')")
        assert "/hls/live_hls/index.m3u8?_t=" in src1, f"Expected cache-busted HLS url, got {src1}"

        # Simulate external 3rd-party app interruption (sets paused=true + dispatches pause event)
        sess.eval("""
          (() => {
            const el = document.getElementById('hlsAudio');
            window.__OLD_AUDIO_EL = el;
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === false", desc="iOS paused on interrupt")
        btn_txt = sess.eval("document.getElementById('startText').textContent")
        sub_txt = sess.eval("document.getElementById('statusSub').textContent")
        assert btn_txt == "开启声宴", f"Expected button '开启声宴', got {btn_txt!r}"
        assert "中断" in sub_txt, f"Expected interruption hint in subtitle, got {sub_txt!r}"

        # Click play ONCE -> must recreate <audio> node, assign new ?_t= url, unmute, volume=1, play synchronously
        prev_play_len = sess.eval("window.__MOCK_AUDIO_LOG.playCalls.length")
        sess.eval("document.getElementById('btnStart').click();")
        uid2 = sess.eval("document.getElementById('hlsAudio').__uid")
        src2 = sess.eval("document.getElementById('hlsAudio').getAttribute('src')")
        assert uid2 > uid1, f"Expected fresh <audio> element after interrupt, got uid1={uid1}, uid2={uid2}"
        assert "/hls/live_hls/index.m3u8?_t=" in src2 and src2 != src1, f"Expected new ?_t= URL: {src1} vs {src2}"
        new_plays = sess.eval(f"window.__MOCK_AUDIO_LOG.playCalls.slice({prev_play_len})")
        assert len(new_plays) >= 1 and new_plays[0]["uid"] == uid2, f"Expected sync play on new <audio>: {new_plays}"
        assert new_plays[0]["muted"] is False and new_plays[0]["volume"] == 1
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="iOS resume after interrupt")

        # 7. Late events on replaced old <audio> must NOT disrupt active playback
        sess.eval("""
          (() => {
            window.__OLD_AUDIO_EL.__mockPaused = true;
            window.__OLD_AUDIO_EL.dispatchEvent(new Event('pause'));
            window.__OLD_AUDIO_EL.dispatchEvent(new Event('error'));
          })()
        """)
        time.sleep(0.15)
        assert sess.eval("window.JAM_PALACE_BRIDGE.getState().isPlaying === true"), "Old <audio> events broke active stream!"
        assert sess.eval("document.getElementById('hlsAudio').__uid") == uid2

        # 2. Short pause (<15s) -> manual pause stays paused even across foreground return, clicking play rebuilds fresh <audio>
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === false", desc="iOS manual pause")
        sess.eval("window.__setMockHidden(true);")
        time.sleep(0.2)
        sess.eval("window.__setMockHidden(false);")
        time.sleep(0.2)
        assert sess.eval("window.JAM_PALACE_BRIDGE.getState().isPlaying === false"), "Manual pause must NOT auto-resume on foreground!"
        assert sess.eval("document.getElementById('hlsAudio').__uid") == uid2
        sess.eval("document.getElementById('btnStart').click();")
        uid3 = sess.eval("document.getElementById('hlsAudio').__uid")
        assert uid3 > uid2, f"Expected fresh <audio> even on short (<15s) pause, got uid2={uid2}, uid3={uid3}"
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="iOS short pause resume")

        # 10a. iOS foreground return auto-resumes after background interruption (without user click)
        sess.eval("""
          (() => {
            window.__setMockHidden(true);
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === false", desc="iOS background interrupt")
        sess.eval("window.__setMockHidden(false);")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="iOS auto-resume on foreground return")
        uid4 = sess.eval("document.getElementById('hlsAudio').__uid")
        assert uid4 > uid3, f"Expected fresh <audio> on iOS auto-resume, got uid3={uid3}, uid4={uid4}"

        # 10b. iOS OS-dispatched audioSession active / native play auto-resumes when interrupted in foreground
        assert sess.eval("window.__MOCK_AUDIO_SESSION.type === 'playback'"), "Expected audioSession.type === 'playback'"
        sess.eval("window.__MOCK_AUDIO_SESSION.emitState('interrupted');")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === false", desc="audioSession interrupted")
        sess.eval("window.__MOCK_AUDIO_SESSION.emitState('active');")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="audioSession active auto-resume")
        uid5 = sess.eval("document.getElementById('hlsAudio').__uid")
        assert uid5 > uid4

        # 9. iOS AudioContext "interrupted" state recovery
        sess.eval("document.getElementById('btnHifiBoost').click();")
        sess.wait_until("window.__MOCK_AUDIO_LOG.audioContexts.length >= 1", desc="fxActx created")
        sess.eval("window.__MOCK_AUDIO_LOG.audioContexts[0].state = 'interrupted';")
        before_resumes = sess.eval("window.__MOCK_AUDIO_LOG.audioContexts[0].resumeCalls")
        sess.eval("document.getElementById('btnHifiBoost').click();")
        after_resumes = sess.eval("window.__MOCK_AUDIO_LOG.audioContexts[0].resumeCalls")
        state_after = sess.eval("window.__MOCK_AUDIO_LOG.audioContexts[0].state")
        assert after_resumes > before_resumes and state_after == "running", (
            f"AudioContext did not resume from interrupted: before={before_resumes}, after={after_resumes}, state={state_after}"
        )

        assert sess.runtime_errors == [], f"Unexpected runtime errors in iOS scenarios: {sess.runtime_errors}"
        print("[PASS] iOS Safari scenarios (1, 2, 7, 9, 10a, 10b)")
    finally:
        sess.close()


def run_android_scenarios(port):
    android_ua = (
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
    )
    sess = CdpSession(port, android_ua, "android")
    try:
        # 3. Android Chrome hls.js MSE playback + IS_MOBILE must not call captureStream()
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="Android initial hls.js play")
        hls1_info = sess.eval("({ len: window.__MOCK_AUDIO_LOG.hlsInstances.length, url: window.__MOCK_AUDIO_LOG.hlsInstances[0].url })")
        assert hls1_info["len"] == 1 and "/hls/live_hls/index.m3u8?_t=" in hls1_info["url"], hls1_info
        assert sess.eval("window.__MOCK_AUDIO_LOG.captureCalls.length") == 0, "captureStream() must not run on mobile!"
        uid1 = sess.eval("document.getElementById('hlsAudio').__uid")

        # 3b. Simulate 3rd-party app pause -> stopLoad called, UI switches to paused; single click rebuilds Hls + <audio>
        sess.eval("""
          (() => {
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === false", desc="Android interrupt pause")
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances[0].stopLoadCalls >= 1"), "Expected hls.stopLoad() on external pause"

        time.sleep(0.05)
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="Android single-click resume")
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances[0].destroyed === true"), "Old Hls instance not destroyed"
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances.length") == 2
        uid2 = sess.eval("document.getElementById('hlsAudio').__uid")
        assert uid2 > uid1
        url2 = sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances[1].url")
        assert url2 != hls1_info["url"] and "/hls/live_hls/index.m3u8?_t=" in url2

        # 4. MediaMTX 401 hlsSession expired -> rebuilds fresh Hls + index.m3u8?_t= instead of futile startLoad()
        sess.eval("""
          (() => {
            const h2 = window.__MOCK_AUDIO_LOG.hlsInstances[1];
            h2.emit(window.Hls.Events.ERROR, {
              fatal: true,
              type: window.Hls.ErrorTypes.NETWORK_ERROR,
              response: { code: 401 }
            });
          })()
        """)
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 3", desc="401 triggers fresh Hls rebuild")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="401 recovery playing")
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances[1].startLoadCalls === 0"), "Should rebuild instead of startLoad on 401"
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances[1].destroyed === true")

        # 5. Background freeze without pause event -> returning to foreground AUTO-RESUMES with fresh Hls & <audio>
        sess.eval("window.__setMockHidden(true);")
        sess.eval("document.getElementById('hlsAudio').__mockPaused = true;")
        sess.eval("window.__setMockHidden(false);")
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 4", desc="foreground return auto-rebuilds Hls after missed pause")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="auto-resumed playing after missed pause")

        # 5b. OS-dispatched native 'play' event after interruption triggers full rebuild
        sess.eval("""
          (() => {
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === false", desc="paused before OS play event")
        sess.eval("""
          (() => {
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = false;
            el.dispatchEvent(new Event('play'));
          })()
        """)
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 5", desc="OS play triggers Hls rebuild")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="OS play restored playing")

        # 5c. User manual pause must NEVER auto-resume on foreground return
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === false", desc="Android manual pause")
        sess.eval("window.__setMockHidden(true);")
        time.sleep(0.15)
        sess.eval("window.__setMockHidden(false);")
        time.sleep(0.25)
        assert sess.eval("window.JAM_PALACE_BRIDGE.getState().isPlaying === false"), "Manual pause auto-resumed!"
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances.length === 5"), "Manual pause created unexpected Hls!"
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 6", desc="manual play after manual pause")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="playing after manual resume")

        # 8. Healthy background playback (currentTime advances) must NOT trigger rebuild on return to foreground
        sess.eval("""
          (() => {
            window.__setMockHidden(true);
            const el = document.getElementById('hlsAudio');
            el.__mockTime = 20.0;
            el.dispatchEvent(new Event('timeupdate'));
            window.__setMockHidden(false);
            setTimeout(() => {
              const cur = document.getElementById('hlsAudio');
              cur.__mockTime = 21.5;
              cur.dispatchEvent(new Event('timeupdate'));
            }, 900);
          })()
        """)
        time.sleep(2.6)
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances.length === 6"), "Healthy background audio should NOT rebuild!"

        # 6a. Zombie silent stream (paused===false, currentTime frozen across foreground return) -> auto rebuild after 2.2s
        sess.eval("""
          (() => {
            window.__setMockHidden(true);
            const el = document.getElementById('hlsAudio');
            el.__mockTime = 50.0;
            window.__setMockHidden(false);
          })()
        """)
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 7", timeout=4.0, desc="zombie stream auto rebuild")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="zombie auto rebuild restored playing")

        # 6b. Auto-resume on foreground return rejected with NotAllowedError -> cleanly drops to paused tap-to-resume UI, 1 click recovers
        sess.eval("""
          (() => {
            window.__setMockHidden(true);
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === false", desc="paused before blocked auto-resume")
        sess.eval("""
          (() => {
            window.__MOCK_AUDIO_LOG.rejectNextPlayName = 'NotAllowedError';
            window.__setMockHidden(false);
          })()
        """)
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 8", timeout=4.0, desc="auto-resume attempted Hls #8")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === false", desc="NotAllowedError flips UI to paused")
        sub_err = sess.eval("document.getElementById('statusSub').textContent")
        assert "开启声宴" in sub_err, f"Expected tap-to-resume prompt, got {sub_err!r}"
        assert sess.eval("document.getElementById('startText').textContent") == "开启声宴"
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 9", desc="single click after NotAllowedError")
        sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="single click restored playing")

        assert sess.runtime_errors == [], f"Unexpected runtime errors in Android scenarios: {sess.runtime_errors}"
        print("[PASS] Android Chrome scenarios (3, 4, 5, 5b, 5c, 6a, 6b, 8)")
    finally:
        sess.close()


def main():
    httpd = start_stub_server()
    port = httpd.server_address[1]
    try:
        run_ios_scenarios(port)
        run_android_scenarios(port)
        print("[PASS] All mobile audio interruption & resume tests passed!")
    finally:
        httpd.shutdown()


if __name__ == "__main__":
    main()
