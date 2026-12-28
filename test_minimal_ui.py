#!/usr/bin/env python3
"""Silent automated test suite for the ultra-minimal default JAM UI (/index.html) & Palace switch."""
import base64
import hashlib
import http.server
import json
import os
import re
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
    attachMedia(el) { this.media = el; }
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
  const cfg = window.__TEST_ENV || { mode: "android" };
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
    if (String(name).toLowerCase() === "src") return !!stOf(this).srcProp;
    return origHasAttr.call(this, name);
  };
  HTMLMediaElement.prototype.removeAttribute = function(name) {
    if (String(name).toLowerCase() === "src") { stOf(this).srcProp = ""; return; }
    return origRemoveAttr.call(this, name);
  };

  HTMLMediaElement.prototype.canPlayType = function(type) {
    if (cfg.mode === "ios" && /mpegurl/i.test(String(type || ""))) return "maybe";
    return "";
  };
  HTMLMediaElement.prototype.load = function() {
    log.loadCalls.push({ uid: stOf(this).uid, src: this.getAttribute("src") || "" });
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
    setTimeout(() => { this.dispatchEvent(new Event("pause")); }, 0);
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
      log.audioContexts.push(this);
    }
    resume() { this.state = "running"; return Promise.resolve(); }
    suspend() { this.state = "suspended"; return Promise.resolve(); }
    createAnalyser() { return { fftSize: 256, smoothingTimeConstant: 0.78, frequencyBinCount: 128, getByteFrequencyData: () => {} }; }
    createMediaStreamSource() { return { connect: () => {}, disconnect: () => {} }; }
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
    addEventListener(ev, fn) { if (ev === "statechange") audioSessionListeners.push(fn); },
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


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def test_integrity_and_budget():
    sync_targets = [
        "index.html",
        "palace.html",
        "jam-min.css",
        "jam-min.js",
        "jam-min.min.js",
        "jam-core.css",
        "jam-app.js",
        "jam-app.min.js",
    ]
    for rel in sync_targets:
        root_abs = os.path.join(ROOT, rel)
        www_abs = os.path.join(WWW, rel)
        assert os.path.isfile(root_abs), f"Missing root file: {root_abs}"
        assert os.path.isfile(www_abs), f"Missing www file: {www_abs}"
        assert sha256(root_abs) == sha256(www_abs), f"SHA-256 mismatch for {rel}"

    for rel in ["index.html", "palace.html", "jam-min.min.js", "jam-app.min.js"]:
        base = os.path.join(WWW, rel)
        for ext in (".br", ".gz", ".zst"):
            comp = base + ext
            assert os.path.isfile(comp), f"Missing sidecar: {comp}"
            assert os.path.getsize(comp) < os.path.getsize(base), f"Sidecar larger than raw: {comp}"

    idx_br = os.path.getsize(os.path.join(WWW, "index.html.br"))
    js_br = os.path.getsize(os.path.join(WWW, "jam-min.min.js.br"))
    combined_br = idx_br + js_br
    assert combined_br < 11264, f"Combined Brotli budget exceeded 11KB: {idx_br} + {js_br} = {combined_br}"

    index_html = open(os.path.join(WWW, "index.html"), encoding="utf-8").read()
    for tok in ["jamMinCss", "btnTheme", "btnSwitchPalace", "/palace.html", "/jam-min.min.js?v=20261228a", "hlsAudio", "__NP_BOOT"]:
        assert tok in index_html, f"Missing expected token in www/index.html: {tok}"
    for forbidden in ["<img", "<canvas", "presetrow", "preset-btn", "jam-app", "gacha", "pigwash", "mochitree", "ggbond", "nailoong", "cat.webp", "cat.png"]:
        assert forbidden not in index_html.lower(), f"Forbidden bloat token {forbidden!r} in www/index.html"

    palace_html = open(os.path.join(WWW, "palace.html"), encoding="utf-8").read()
    for tok in ["btnSwitchMinimal", "/jam-app.min.js?v=20261228a", "jamCoreCss", "heroEntriesCss"]:
        assert tok in palace_html, f"Missing expected token in www/palace.html: {tok}"

    for rel in ["jam-min.js", "jam-min.min.js", "jam-app.js", "jam-app.min.js"]:
        subprocess.check_call(["node", "--check", os.path.join(WWW, rel)], cwd=ROOT)

    for html_rel in ["index.html", "palace.html"]:
        html = open(os.path.join(WWW, html_rel), encoding="utf-8").read()
        scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", html)
        assert scripts, f"No inline <script> in {html_rel}"
        with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as tf:
            tf.write("\n".join(scripts))
            tmp_js = tf.name
        try:
            subprocess.check_call(["node", "--check", tmp_js], cwd=ROOT)
        finally:
            os.unlink(tmp_js)

    print(f"[PASS] Integrity, syntax & minimal budget checks (index.html.br={idx_br}B, jam-min.min.js.br={js_br}B, total={combined_br}B)")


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


class StubServer:
    def __init__(self):
        self.lock = threading.Lock()
        self.posts = []
        self.np_payload = {
            "paused": False,
            "paused_sec": 0,
            "resumed": False,
            "speed": 1.5,
            "listeners": 4,
            "preset": "daily",
            "presets": [
                {"id": "daily", "label": "日推"},
                {"id": "fm", "label": "私人FM"},
                {"id": "library", "label": "媒体库"},
            ],
            "progress": {
                "pos_sec": 90.0,
                "duration_sec": 240.0,
                "playing": True,
                "speed": 1.5,
            },
            "source": {
                "name": "netease",
                "dir": "playlist:123456",
                "file": "98765 测试极简夜曲 - Test Artist",
                "idx": 1,
                "total": 12,
            },
            "cover": "",
        }
        server_ref = self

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
                    with server_ref.lock:
                        body = json.dumps(server_ref.np_payload).encode("utf-8")
                    self.send_response(200)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(body)))
                    self.end_headers()
                    self.wfile.write(body)
                    return
                if path_only == "/":
                    self.path = "/index.html"
                super().do_GET()

            def do_POST(self):
                path_only = self.path.split("?", 1)[0]
                clen = int(self.headers.get("Content-Length") or "0")
                raw = self.rfile.read(clen) if clen > 0 else b""
                with server_ref.lock:
                    server_ref.posts.append({"path": path_only, "raw": raw.decode("utf-8", errors="replace")})
                body = b'{"ok":true}'
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

        class QuietServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
            pass

        self.httpd = QuietServer(("127.0.0.1", 0), Handler)
        self.port = self.httpd.server_address[1]
        threading.Thread(target=self.httpd.serve_forever, daemon=True).start()

    def clear_posts(self):
        with self.lock:
            self.posts.clear()

    def get_posts(self):
        with self.lock:
            return list(self.posts)

    def stop(self):
        self.httpd.shutdown()


class CdpSession:
    def __init__(self, port, ua, mode_name, win_w, win_h, url_path="/"):
        chrome = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
        assert os.path.exists(chrome), f"Chrome not found at {chrome}"
        self.user_dir = tempfile.mkdtemp(prefix=f"jam_min_{mode_name}_")
        s_tmp = socket.socket()
        s_tmp.bind(("127.0.0.1", 0))
        cdp_port = s_tmp.getsockname()[1]
        s_tmp.close()

        self.proc = subprocess.Popen(
            [
                chrome,
                "--headless=new",
                "--no-sandbox",
                f"--window-size={win_w},{win_h}",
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
        platform = "iPhone" if mode_name == "ios" else ("Linux armv8l" if mode_name == "android" else "Win32")
        self.cdp("Emulation.setUserAgentOverride", {"userAgent": ua, "platform": platform})
        self.cdp("Page.addScriptToEvaluateOnNewDocument", {
            "source": f"window.__TEST_ENV = {json.dumps({'mode': mode_name})};\n{INIT_MOCK_SCRIPT}"
        })
        self.cdp("Page.navigate", {"url": f"http://127.0.0.1:{port}{url_path}"})
        ready = False
        for _ in range(50):
            time.sleep(0.1)
            ready = self.eval("!!(window.JAM_MIN_BRIDGE && document.getElementById('hlsAudio'))")
            if ready:
                break
        assert ready, "Minimal page failed to initialize"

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


def run_desktop_and_switch_e2e(srv):
    desktop_ua = (
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
    )
    for label, vw, vh in [("desktop", 1440, 900), ("mobile_viewport", 390, 844)]:
        srv.clear_posts()
        sess = CdpSession(srv.port, desktop_ua, "desktop", vw, vh, "/")
        try:
            sess.cdp("Emulation.setEmulatedMedia", {"features": [{"name": "prefers-color-scheme", "value": "light"}]})
            sess.wait_until("window.JAM_MIN_BRIDGE.getState().trackText === '测试极简夜曲 - Test Artist'", desc=f"{label} /np populate")
            snap = sess.eval("""
              (() => ({
                scrollW: document.documentElement.scrollWidth,
                clientW: document.documentElement.clientWidth,
                mediaNodes: document.querySelectorAll('img, canvas').length,
                presetRow: document.getElementById('presetRow'),
                presetBtns: document.querySelectorAll('.preset-btn').length,
                title: document.title,
                src: document.getElementById('srcLabel').textContent,
                idx: document.getElementById('idxChip').textContent,
                idxHidden: document.getElementById('idxChip').hidden,
                speed: document.getElementById('speedBadge').textContent,
                speedHidden: document.getElementById('speedBadge').hidden,
                listeners: document.getElementById('vipCountBadge').textContent,
                progTf: getComputedStyle(document.getElementById('progressFill')).transform,
                timeCode: document.getElementById('timeCode').textContent,
                net: document.getElementById('netBadge').textContent,
                bg: getComputedStyle(document.body).backgroundColor,
                metaTheme: document.getElementById('themeColorMeta').getAttribute('content'),
                themeBtn: document.getElementById('btnTheme').textContent,
                themeState: window.JAM_MIN_BRIDGE.getState().theme,
                trackMain: document.querySelector('#trackTitle .t-main').textContent,
                trackSub: (document.querySelector('#trackTitle .t-sub') || {}).textContent || '',
                icoPlayDisp: getComputedStyle(document.getElementById('icoPlay')).display,
                icoPauseDisp: getComputedStyle(document.getElementById('icoPause')).display,
              }))()
            """)
            assert snap["scrollW"] <= snap["clientW"], f"Horizontal overflow on {label}: {snap['scrollW']} > {snap['clientW']}"
            assert snap["mediaNodes"] == 0, f"Unexpected img/canvas on minimal UI: {snap['mediaNodes']}"
            assert snap["presetRow"] is None and snap["presetBtns"] == 0, snap
            assert snap["title"] == "测试极简夜曲 - Test Artist — JAM", snap
            assert snap["src"] == "网易云 · 歌单", snap
            assert snap["idx"] == "2/12" and snap["idxHidden"] is False, snap
            assert snap["speed"] == "1.5x" and snap["speedHidden"] is False, snap
            assert snap["listeners"] == "4 在线", snap
            assert snap["progTf"] != "none" and "matrix(0," not in snap["progTf"], snap
            assert re.match(r"^\d{2}:\d{2} / \d{2}:\d{2}$", snap["timeCode"]), snap
            assert snap["trackMain"] == "测试极简夜曲" and snap["trackSub"] == "Test Artist", snap
            assert snap["icoPlayDisp"] != "none" and snap["icoPauseDisp"] == "none", snap
            assert snap["net"] == "HLS", snap
            assert snap["bg"] == "rgb(220, 216, 207)", snap
            assert snap["metaTheme"] == "#dcd8cf", snap
            assert snap["themeBtn"] == "夜间", snap
            assert snap["themeState"] == "light", snap

            if label == "desktop":
                # Night mode toggle & persistence across reload
                sess.eval("document.getElementById('btnTheme').click();")
                sess.wait_until("document.documentElement.getAttribute('data-theme') === 'dark'", desc="switch to night mode")
                sess.wait_until("getComputedStyle(document.body).backgroundColor === 'rgb(17, 17, 16)'", desc="night mode bg")
                assert sess.eval("document.getElementById('themeColorMeta').getAttribute('content')") == "#111110"
                assert sess.eval("document.getElementById('btnTheme').textContent") == "日间"
                assert sess.eval("localStorage.getItem('jam_min_theme')") == "dark"
                assert sess.eval("window.JAM_MIN_BRIDGE.getState().theme") == "dark"

                sess.cdp("Page.reload")
                sess.wait_until("!!(window.JAM_MIN_BRIDGE && document.getElementById('btnTheme'))", desc="reload night mode ready")
                assert sess.eval("document.documentElement.getAttribute('data-theme')") == "dark"
                assert sess.eval("getComputedStyle(document.body).backgroundColor") == "rgb(17, 17, 16)"
                assert sess.eval("document.getElementById('themeColorMeta').getAttribute('content')") == "#111110"
                assert sess.eval("document.getElementById('btnTheme').textContent") == "日间"

                sess.eval("document.getElementById('btnTheme').click();")
                sess.wait_until("document.documentElement.getAttribute('data-theme') === 'light'", desc="switch back to day mode")
                sess.wait_until("getComputedStyle(document.body).backgroundColor === 'rgb(220, 216, 207)'", desc="day mode bg")
                assert sess.eval("document.getElementById('themeColorMeta').getAttribute('content')") == "#dcd8cf"
                assert sess.eval("document.getElementById('btnTheme').textContent") == "夜间"

                # Play & pause via button and verify /np/leave
                sess.eval("document.getElementById('btnStart').click();")
                sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="desktop play")
                assert sess.eval("document.body.classList.contains('playing')") is True
                assert sess.eval("document.getElementById('startText').textContent") == "暂停"
                assert sess.eval("document.getElementById('icoPlay').hidden === true && document.getElementById('icoPause').hidden === false")
                assert sess.eval("getComputedStyle(document.getElementById('icoPlay')).display === 'none'")
                assert sess.eval("getComputedStyle(document.getElementById('icoPause')).display !== 'none'")

                srv.clear_posts()
                sess.eval("document.getElementById('btnStart').click();")
                sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="desktop pause")
                assert sess.eval("document.getElementById('startText').textContent") == "播放"
                assert sess.eval("getComputedStyle(document.getElementById('icoPlay')).display !== 'none'")
                assert sess.eval("getComputedStyle(document.getElementById('icoPause')).display === 'none'")
                time.sleep(0.1)
                assert any(p["path"] == "/np/leave" for p in srv.get_posts()), f"Expected /np/leave on pause, got {srv.get_posts()}"

                # Space hotkey toggles play
                sess.eval("window.dispatchEvent(new KeyboardEvent('keydown', {code: 'Space', key: ' '}));")
                sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="Space hotkey play")
                sess.eval("window.dispatchEvent(new KeyboardEvent('keydown', {code: 'Space', key: ' '}));")
                sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="Space hotkey pause")

                # Transport toggle when idle
                sess.eval("document.getElementById('netBadge').click();")
                assert sess.eval("document.getElementById('netBadge').textContent") == "WebRTC"
                assert sess.eval("document.getElementById('statusSub').textContent") == "已选 WebRTC"
                sess.eval("document.getElementById('netBadge').click();")
                assert sess.eval("document.getElementById('netBadge').textContent") == "HLS"

                # Skip via N hotkey
                srv.clear_posts()
                sess.eval("window.dispatchEvent(new KeyboardEvent('keydown', {key: 'n'}));")
                sess.wait_until("document.getElementById('btnSkip').disabled === true && /s$/.test(document.getElementById('skipLabel').textContent)", desc="skip cooldown")
                assert any(p["path"] == "/np/skip" for p in srv.get_posts()), "Expected POST /np/skip on N hotkey"
                assert "s" in sess.eval("document.getElementById('skipLabel').textContent")

                # Bidirectional UI switch while idle
                sess.eval("document.getElementById('btnSwitchPalace').click();")
                sess.wait_until("!!(window.JAM_PALACE_BRIDGE && document.getElementById('btnSwitchMinimal'))", desc="switch minimal -> palace")
                assert "/palace.html" in sess.eval("location.pathname")
                assert sess.eval("window.JAM_PALACE_BRIDGE.getState().isPlaying === false")

                sess.eval("document.getElementById('btnSwitchMinimal').click();")
                sess.wait_until("!!(window.JAM_MIN_BRIDGE && document.getElementById('btnSwitchPalace'))", desc="switch palace -> minimal")
                assert sess.eval("window.JAM_MIN_BRIDGE.getState().isPlaying === false")

                # Bidirectional UI switch while playing -> carries playback state across pages
                sess.eval("document.getElementById('btnStart').click();")
                sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="play before switch to palace")
                sess.eval("document.getElementById('btnSwitchPalace').click();")
                sess.wait_until("!!(window.JAM_PALACE_BRIDGE && document.getElementById('btnSwitchMinimal'))", desc="palace loaded from playing minimal")
                sess.wait_until("window.JAM_PALACE_BRIDGE.getState().isPlaying === true", desc="palace autoplay handoff")
                assert sess.eval("sessionStorage.getItem('jam_switch_autoplay')") is None

                sess.eval("document.getElementById('btnSwitchMinimal').click();")
                sess.wait_until("!!(window.JAM_MIN_BRIDGE && document.getElementById('btnSwitchPalace'))", desc="minimal loaded from playing palace")
                sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="minimal autoplay handoff")
                assert sess.eval("sessionStorage.getItem('jam_switch_autoplay')") is None

            assert sess.runtime_errors == [], f"Runtime errors on {label}: {sess.runtime_errors}"
        finally:
            sess.close()

    print("[PASS] Desktop, mobile viewport, controls, hotkeys & bidirectional UI switch E2E checks")


def run_ios_scenarios(srv):
    ios_ua = (
        "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) "
        "AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"
    )
    sess = CdpSession(srv.port, ios_ua, "ios", 390, 844, "/")
    try:
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="iOS minimal initial play")
        uid1 = sess.eval("document.getElementById('hlsAudio').__uid")
        src1 = sess.eval("document.getElementById('hlsAudio').getAttribute('src')")
        assert "/hls/live_hls/index.m3u8?_t=" in src1

        # External pause interruption
        sess.eval("""
          (() => {
            const el = document.getElementById('hlsAudio');
            window.__OLD_AUDIO_EL = el;
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="iOS external pause")
        assert sess.eval("document.getElementById('startText').textContent") == "播放"
        assert "中断" in sess.eval("document.getElementById('statusSub').textContent")

        # Single click recreates <audio> + fresh ?_t=
        prev_len = sess.eval("window.__MOCK_AUDIO_LOG.playCalls.length")
        sess.eval("document.getElementById('btnStart').click();")
        uid2 = sess.eval("document.getElementById('hlsAudio').__uid")
        src2 = sess.eval("document.getElementById('hlsAudio').getAttribute('src')")
        assert uid2 > uid1 and src2 != src1 and "/hls/live_hls/index.m3u8?_t=" in src2
        new_plays = sess.eval(f"window.__MOCK_AUDIO_LOG.playCalls.slice({prev_len})")
        assert new_plays and new_plays[0]["uid"] == uid2 and not new_plays[0]["muted"] and new_plays[0]["volume"] == 1
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="iOS single-click resume")

        # Late events on replaced <audio> ignored
        sess.eval("""
          (() => {
            window.__OLD_AUDIO_EL.__mockPaused = true;
            window.__OLD_AUDIO_EL.dispatchEvent(new Event('pause'));
            window.__OLD_AUDIO_EL.dispatchEvent(new Event('error'));
          })()
        """)
        time.sleep(0.15)
        assert sess.eval("window.JAM_MIN_BRIDGE.getState().isPlaying === true")
        assert sess.eval("document.getElementById('hlsAudio').__uid") == uid2

        # Manual pause stays paused on foreground return
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="iOS manual pause")
        sess.eval("window.__setMockHidden(true);")
        time.sleep(0.15)
        sess.eval("window.__setMockHidden(false);")
        time.sleep(0.2)
        assert sess.eval("window.JAM_MIN_BRIDGE.getState().isPlaying === false")
        assert sess.eval("document.getElementById('hlsAudio').__uid") == uid2

        sess.eval("document.getElementById('btnStart').click();")
        uid3 = sess.eval("document.getElementById('hlsAudio').__uid")
        assert uid3 > uid2
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="iOS manual resume")

        # Background interrupt auto-resumes on foreground return
        sess.eval("""
          (() => {
            window.__setMockHidden(true);
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="iOS background pause")
        sess.eval("window.__setMockHidden(false);")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="iOS foreground auto-resume")
        uid4 = sess.eval("document.getElementById('hlsAudio').__uid")
        assert uid4 > uid3

        # audioSession interrupted -> active auto-resumes
        assert sess.eval("window.__MOCK_AUDIO_SESSION.type === 'playback'")
        sess.eval("window.__MOCK_AUDIO_SESSION.emitState('interrupted');")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="audioSession interrupted")
        sess.eval("window.__MOCK_AUDIO_SESSION.emitState('active');")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="audioSession active")
        assert sess.eval("document.getElementById('hlsAudio').__uid") > uid4

        # Zero captureStream & zero AudioContext
        assert sess.eval("window.__MOCK_AUDIO_LOG.captureCalls.length") == 0
        assert sess.eval("window.__MOCK_AUDIO_LOG.audioContexts.length") == 0
        assert sess.runtime_errors == [], f"iOS runtime errors: {sess.runtime_errors}"
    finally:
        sess.close()

    print("[PASS] iOS Safari minimal audio interruption & auto-resume scenarios")


def run_android_scenarios(srv):
    android_ua = (
        "Mozilla/5.0 (Linux; Android 14; Pixel 8) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Mobile Safari/537.36"
    )
    sess = CdpSession(srv.port, android_ua, "android", 390, 844, "/")
    try:
        # Initial play via hls.js
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="Android initial play")
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances.length") == 1
        assert sess.eval("window.__MOCK_AUDIO_LOG.captureCalls.length") == 0
        assert sess.eval("window.__MOCK_AUDIO_LOG.audioContexts.length") == 0

        # External pause -> stopLoad + single-click rebuild
        sess.eval("""
          (() => {
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="Android external pause")
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances[0].stopLoadCalls >= 1")
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="Android resume")
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances[0].destroyed === true")
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances.length") == 2

        # 401 session error -> rebuilds Hls instead of startLoad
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
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 3", desc="Android 401 rebuild")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="Android 401 restored")
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances[1].startLoadCalls === 0")

        # Background freeze without pause event -> foreground return auto-rebuilds
        sess.eval("window.__setMockHidden(true);")
        sess.eval("document.getElementById('hlsAudio').__mockPaused = true;")
        sess.eval("window.__setMockHidden(false);")
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 4", desc="Android missed-pause auto-rebuild")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="Android missed-pause playing")

        # OS play event after pause -> rebuilds
        sess.eval("""
          (() => {
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="paused before OS play")
        sess.eval("""
          (() => {
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = false;
            el.dispatchEvent(new Event('play'));
          })()
        """)
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 5", desc="Android OS play rebuild")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="Android OS play restored")

        # Manual pause stays paused on foreground return
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="Android manual pause")
        sess.eval("window.__setMockHidden(true);")
        time.sleep(0.15)
        sess.eval("window.__setMockHidden(false);")
        time.sleep(0.2)
        assert sess.eval("window.JAM_MIN_BRIDGE.getState().isPlaying === false")
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances.length === 5")

        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 6", desc="Android manual resume")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="Android playing")

        # Healthy background playback does not rebuild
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
        time.sleep(2.5)
        assert sess.eval("window.__MOCK_AUDIO_LOG.hlsInstances.length === 6"), "Healthy audio should not rebuild"

        # Zombie stream (paused=false, frozen currentTime) -> auto rebuild after 2.2s
        sess.eval("""
          (() => {
            window.__setMockHidden(true);
            document.getElementById('hlsAudio').__mockTime = 50.0;
            window.__setMockHidden(false);
          })()
        """)
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 7", timeout=4.0, desc="zombie auto-rebuild")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="zombie restored")

        # NotAllowedError fallback -> tap-to-resume -> 1 click recovers
        sess.eval("""
          (() => {
            window.__setMockHidden(true);
            const el = document.getElementById('hlsAudio');
            el.__mockPaused = true;
            el.dispatchEvent(new Event('pause'));
          })()
        """)
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="paused before NotAllowedError")
        sess.eval("""
          (() => {
            window.__MOCK_AUDIO_LOG.rejectNextPlayName = 'NotAllowedError';
            window.__setMockHidden(false);
          })()
        """)
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 8", timeout=4.0, desc="auto-resume Hls #8")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === false", desc="NotAllowedError drops to paused")
        assert "请点击播放恢复" in sess.eval("document.getElementById('statusSub').textContent")
        sess.eval("document.getElementById('btnStart').click();")
        sess.wait_until("window.__MOCK_AUDIO_LOG.hlsInstances.length === 9", desc="single click after NotAllowedError")
        sess.wait_until("window.JAM_MIN_BRIDGE.getState().isPlaying === true", desc="single click restored playing")

        assert sess.eval("window.__MOCK_AUDIO_LOG.captureCalls.length") == 0
        assert sess.eval("window.__MOCK_AUDIO_LOG.audioContexts.length") == 0
        assert sess.runtime_errors == [], f"Android runtime errors: {sess.runtime_errors}"
    finally:
        sess.close()

    print("[PASS] Android Chrome minimal audio interruption & auto-resume scenarios")


def main():
    test_integrity_and_budget()
    srv = StubServer()
    try:
        run_desktop_and_switch_e2e(srv)
        run_ios_scenarios(srv)
        run_android_scenarios(srv)
        print("[PASS] All minimal UI & audio continuity tests passed!")
    finally:
        srv.stop()


if __name__ == "__main__":
    main()
