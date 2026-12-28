"""Silent automated verification & performance redline suite for JAM user frontend."""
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


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def test_file_sync_and_integrity():
    rel_files = [
        "index.html",
        "jam-core.css",
        "hero-entries.css",
        "jam-app.js",
        "jam-app.min.js",
        "games-lazy.js",
        "mochitree.html",
        "mochitree.css",
        "mochitree.min.css",
        "mochitree.js",
        "mochitree.min.js",
        "mochitree-host.js",
        "pigwash.css",
        "pigwash.min.css",
        "pigwash.js",
        "pigwash.min.js",
        "gacha.css",
        "gacha.min.css",
        "gacha.js",
        "gacha.min.js",
        "hls.light.min.js",
        "ggbond.webp",
        "nailoong.webp",
        "cat.webp",
        os.path.join("vendor", "three.min.js"),
        os.path.join("vendor", "confetti.browser.min.js"),
        os.path.join("mochitree-assets", "sp-hood.webp"),
    ] + [os.path.join("mochitree-assets", f"sp-{i}.webp") for i in range(9)]

    for rel in rel_files:
        root_abs = os.path.join(ROOT, rel)
        www_abs = os.path.join(WWW, rel)
        assert os.path.isfile(root_abs), f"Missing root file: {root_abs}"
        assert os.path.isfile(www_abs), f"Missing www file: {www_abs}"
        assert sha256(root_abs) == sha256(www_abs), f"SHA-256 mismatch for {rel}"

    # Verify precompressed sidecars & strict Brotli budget on index.html
    for rel in [
        "index.html",
        "jam-app.min.js",
        "gacha.min.css",
        "gacha.min.js",
        "pigwash.min.css",
        "pigwash.min.js",
        "mochitree.html",
        "mochitree.min.css",
        "mochitree.min.js",
        "hls.light.min.js",
        os.path.join("vendor", "three.min.js"),
    ]:
        base = os.path.join(WWW, rel)
        for ext in [".br", ".zst", ".gz"]:
            comp = base + ext
            assert os.path.isfile(comp), f"Missing precompressed file: {comp}"
            assert os.path.getsize(comp) < os.path.getsize(base), f"Sidecar not smaller than raw: {comp}"

    idx_br_size = os.path.getsize(os.path.join(WWW, "index.html.br"))
    assert idx_br_size < 16384, f"index.html.br exceeds 16KB budget: {idx_br_size}"

    index_html = open(os.path.join(WWW, "index.html"), encoding="utf-8").read()
    required_tokens = [
        "hlsAudio",
        "btnHifiBoost",
        "fxToybox",
        "nailoongDock",
        "washHudBtn",
        "btnOpenWash",
        "gachaHudBtn",
        "btnOpenGacha",
        "mochiHudBtn",
        "btnOpenMochiTree",
        "mochiFab",
        "/jam-app.min.js",
        "id=\"jamCoreCss\"",
        "id=\"heroEntriesCss\"",
        "__NP_BOOT",
        "/ggbond.webp",
        "/nailoong.webp",
        "/cat.webp",
    ]
    for tok in required_tokens:
        assert tok in index_html, f"Missing expected token in www/index.html: {tok}"

    forbidden_blocking = [
        '<link rel="stylesheet"',
        '<script src="/hls.js"',
        'href="/gacha.css',
        'href="/pigwash.css',
        'src="/gacha.js',
        'src="/pigwash.js',
        'ggbond.png',
        'nailoong.png',
        'cat.png',
        'backdrop-filter: blur(',
        'cheapNeonBorder',
        'perfToggle',
        'fxToggle',
        'FX_MODES',
        'shouldAutoLite',
        'drawRadialSpectrum',
        'drawGridFloor',
        '-webkit-mask-composite',
        'class="spotlights"',
    ]
    for tok in forbidden_blocking:
        assert tok not in index_html, f"Blocking/slow token must not appear in www/index.html: {tok}"

    for css_rel in ["jam-core.css", "hero-entries.css", "gacha.css", "gacha.min.css", "pigwash.css", "pigwash.min.css", "mochitree.css", "mochitree.min.css"]:
        c = open(os.path.join(WWW, css_rel), encoding="utf-8").read()
        assert "@property" not in c, f"@property found in {css_rel}"
        assert "backdrop-filter" not in c, f"backdrop-filter found in {css_rel}"
        assert "cheapNeonBorder" not in c, f"cheapNeonBorder found in {css_rel}"

    mochi_html = open(os.path.join(WWW, "mochitree.html"), encoding="utf-8").read()
    assert "/mochitree.min.css" in mochi_html
    assert "/mochitree.min.js" in mochi_html
    assert "/vendor/three.min.js" in mochi_html
    assert "/vendor/confetti.browser.min.js" in mochi_html
    assert not re.search(r'<script[^>]+src=["\']https?://', mochi_html, re.I), (
        "mochitree.html must not block on external CDN <script> tags"
    )

    for rel in ["mochitree.js", "mochitree.min.js", "mochitree-host.js", "mochitree.html", "gacha.js", "gacha.min.js", "pigwash.js", "pigwash.min.js"]:
        content = open(os.path.join(WWW, rel), encoding="utf-8").read()
        for forbidden in ["/np/skip", "/np/preset", "/api/command", "cmd.fifo", "audio.fifo"]:
            assert forbidden not in content, f"Forbidden radio control token {forbidden} in {rel}"

    # Verify gacha CommonJS export works in both source and minified versions
    node_cjs = """
    const assert = require('assert');
    const a = require('./www/gacha.js');
    const b = require('./www/gacha.min.js');
    assert.strictEqual(Object.keys(a.PACKS).length, Object.keys(b.PACKS).length);
    assert(a.openPackCards('royal', {level:{lv:1,exp:0}, nonUrStreak:0}, {}, Math.random).length > 0);
    assert(b.openPackCards('royal', {level:{lv:1,exp:0}, nonUrStreak:0}, {}, Math.random).length > 0);
    """
    subprocess.check_call(["node", "-e", node_cjs], cwd=ROOT)

    print(f"[PASS] File sync, precompression (index.html.br={idx_br_size}B), CSS purity & CJS checks")


def test_js_syntax():
    for rel in [
        "jam-app.js", "jam-app.min.js", "games-lazy.js", "mochitree-host.js",
        "mochitree.js", "mochitree.min.js", "pigwash.js", "pigwash.min.js",
        "gacha.js", "gacha.min.js", "hls.light.min.js",
    ]:
        subprocess.check_call(["node", "--check", os.path.join(WWW, rel)], cwd=ROOT)

    html = open(os.path.join(WWW, "index.html"), encoding="utf-8").read()
    scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", html)
    assert scripts, "No inline <script> found in www/index.html"
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as tf:
        tf.write("\n".join(scripts))
        tmp_js = tf.name
    try:
        subprocess.check_call(["node", "--check", tmp_js], cwd=ROOT)
    finally:
        os.unlink(tmp_js)
    print("[PASS] Node JS syntax checks passed for all modules, bundles, and inline scripts")


def test_headless_browser_e2e():
    chrome = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
    if not os.path.exists(chrome):
        print("[SKIP] Chrome not found for headless E2E check")
        return

    requested_paths = []
    not_found_paths = []
    req_lock = threading.Lock()

    class SilentStaticHandler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=WWW, **kwargs)

        def log_message(self, *args, **kwargs):
            pass

        def send_error(self, code, message=None, explain=None):
            if code == 404:
                with req_lock:
                    not_found_paths.append(self.path)
            super().send_error(code, message, explain)

        def do_GET(self):
            path_only = self.path.split("?", 1)[0]
            with req_lock:
                requested_paths.append(path_only)
            if path_only in ("/hls.js", "/hls.light.min.js"):
                body = b"window.Hls = window.Hls || { isSupported: () => false };"
                self.send_response(200)
                self.send_header("Content-Type", "application/javascript")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path_only == "/np":
                body = json.dumps({
                    "paused": False,
                    "source": {"name": "netease", "file": "12345 猪猪侠之五灵威力主题曲"},
                    "listeners": 8,
                }).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
            if path_only.startswith("/cards/") and not os.path.exists(os.path.join(WWW, path_only.lstrip("/"))):
                fallback = open(os.path.join(WWW, "ggbond.webp"), "rb").read()
                self.send_response(200)
                self.send_header("Content-Type", "image/webp")
                self.send_header("Content-Length", str(len(fallback)))
                self.end_headers()
                self.wfile.write(fallback)
                return
            super().do_GET()

    class QuietServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
        pass

    httpd = QuietServer(("127.0.0.1", 0), SilentStaticHandler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()

    user_dir = tempfile.mkdtemp(prefix="jam_mt_cdp_")
    s_tmp = socket.socket()
    s_tmp.bind(("127.0.0.1", 0))
    cdp_port = s_tmp.getsockname()[1]
    s_tmp.close()

    proc = subprocess.Popen(
        [
            chrome,
            "--headless=new",
            "--no-sandbox",
            "--window-size=1280,800",
            "--use-gl=angle",
            "--use-angle=swiftshader",
            "--enable-webgl",
            "--ignore-gpu-blocklist",
            f"--remote-debugging-port={cdp_port}",
            f"--user-data-dir={user_dir}",
            f"http://127.0.0.1:{port}/index.html",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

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
        sock.sendall(bytes(h := bytes(header)) + bytes(b ^ mask[i % 4] for i, b in enumerate(data)))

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

    try:
        targets = None
        for _ in range(40):
            try:
                targets = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{cdp_port}/json", timeout=2).read())
                if targets:
                    break
            except Exception:
                time.sleep(0.2)
        assert targets, "CDP targets unavailable"
        page_t = next(tg for tg in targets if tg.get("type") == "page")
        ws_path = page_t["webSocketDebuggerUrl"].split(f":{cdp_port}", 1)[1]
        ws = ws_connect("127.0.0.1", cdp_port, ws_path)
        msg_id = [0]
        runtime_errors = []

        def cdp(method, params=None):
            msg_id[0] += 1
            cid = msg_id[0]
            ws_send(ws, json.dumps({"id": cid, "method": method, "params": params or {}}))
            while True:
                msg = json.loads(ws_recv(ws))
                if msg.get("method") == "Runtime.exceptionThrown":
                    runtime_errors.append(msg["params"])
                if msg.get("id") == cid:
                    return msg.get("result", {})

        # 0. Verify lazy boot + idle performance metrics
        cdp("Runtime.enable")
        cdp("Performance.enable")
        time.sleep(1.2)

        with req_lock:
            boot_reqs = list(requested_paths)
        for unrequested in [
            "/hls.js", "/hls.light.min.js",
            "/gacha.js", "/gacha.min.js", "/gacha.css", "/gacha.min.css",
            "/pigwash.js", "/pigwash.min.js", "/pigwash.css", "/pigwash.min.css",
            "/mochitree.html", "/hero-entries.css",
        ]:
            assert unrequested not in boot_reqs, f"Non-critical asset fetched eagerly on boot: {unrequested} in {boot_reqs}"
        assert "/np" in boot_reqs, f"Early /np boot fetch missing in {boot_reqs}"

        # Measure 3-second idle delta after initial load/image decode settle (LayoutCount & RecalcStyleCount must be 0!)
        time.sleep(1.0)
        m1 = {x["name"]: x["value"] for x in cdp("Performance.getMetrics")["metrics"]}
        time.sleep(3.0)
        m2 = {x["name"]: x["value"] for x in cdp("Performance.getMetrics")["metrics"]}
        d_layout = int(m2.get("LayoutCount", 0) - m1.get("LayoutCount", 0))
        d_recalc = int(m2.get("RecalcStyleCount", 0) - m1.get("RecalcStyleCount", 0))
        assert d_layout == 0, f"Idle LayoutCount delta expected 0, got {d_layout}"
        assert d_recalc == 0, f"Idle RecalcStyleCount delta expected 0, got {d_recalc}"

        r0 = cdp("Runtime.evaluate", {"expression": """
          (() => {
            const anims = document.getAnimations().map(a => ({
              name: a.animationName || '',
              cls: a.effect && a.effect.target ? String(a.effect.target.className || '') : '',
              state: a.playState
            }));
            const mandalaAnim = anims.some(a => a.cls.includes('hifi-mandala') && a.state === 'running');
            const borderAnim = anims.some(a => a.name === 'cheapNeonBorder');
            return {
              hasGachaProxy: !!(window.JAM_GACHA && window.JAM_GACHA._real === false),
              hasWashProxy: !!(window.JAM_PIGWASH && window.JAM_PIGWASH._real === false),
              hasMochi: !!window.JAM_MOCHITREE,
              bridgeLite: window.JAM_PALACE_BRIDGE.getState().isLite === true,
              track: window.JAM_PALACE_BRIDGE.getState().trackText,
              dprOne: document.getElementById('fxCanvas').width === window.innerWidth,
              eqCount: document.querySelectorAll('#eqRow .eq-bar').length,
              mandalaAnim,
              borderAnim,
              animCount: anims.length,
            };
          })()
        """, "returnByValue": True})
        v0 = r0["result"]["value"]
        assert v0["hasGachaProxy"] and v0["hasWashProxy"] and v0["hasMochi"], f"Proxy init failed: {v0}"
        assert v0["bridgeLite"] and v0["dprOne"] and v0["eqCount"] == 18, f"Fast mode assertions failed: {v0}"
        assert "猪猪侠" in v0["track"], f"Early /np failed to hydrate trackText: {v0}"
        assert not v0["mandalaAnim"] and not v0["borderAnim"], f"Forbidden background animations running: {v0}"

        # Click Gacha & verify lazy chunk loads, opens cleanly, pauses host animations, and rips packs
        cdp("Runtime.evaluate", {"expression": "document.getElementById('btnOpenGacha').click();"})
        gacha_ok = False
        for _ in range(30):
            time.sleep(0.15)
            chk = cdp("Runtime.evaluate", {"expression": "!!(window.JAM_GACHA && window.JAM_GACHA._real && window.JAM_GACHA.isOpen())", "returnByValue": True})
            if chk.get("result", {}).get("value"):
                gacha_ok = True
                break
        assert gacha_ok, "Lazy-loaded JAM_GACHA failed to open"

        r_pause = cdp("Runtime.evaluate", {"expression": """
          (() => ({
            gachaOpen: document.body.classList.contains('gacha-open'),
            ribbonState: getComputedStyle(document.querySelector('.ribbon-track')).animationPlayState,
            haloState: getComputedStyle(document.querySelector('.halo-ring')).animationPlayState,
          }))()
        """, "returnByValue": True})
        assert r_pause["result"]["value"]["gachaOpen"] and r_pause["result"]["value"]["ribbonState"] == "paused" and r_pause["result"]["value"]["haloState"] == "paused", f"Background CSS not paused during Gacha: {r_pause}"

        cdp("Runtime.evaluate", {"expression": "document.getElementById('gcFastBtn').click(); document.getElementById('gcBtnRipOne').click();"})
        card_ready = False
        for _ in range(25):
            time.sleep(0.12)
            chk = cdp("Runtime.evaluate", {"expression": "!!(document.querySelector('#gcPersonCard .gc-card-name')?.textContent)", "returnByValue": True})
            if chk.get("result", {}).get("value"):
                card_ready = True
                break
        assert card_ready, "Gacha card reveal did not complete in time"
        r_gc = cdp("Runtime.evaluate", {"expression": """
          (() => {
            const g = window.JAM_GACHA;
            const name = document.querySelector('#gcPersonCard .gc-card-name')?.textContent || '';
            document.querySelector('button[data-gview="binder"]').click();
            const binderCnt = document.querySelectorAll('#gcBinderList .gc-binder-card').length;
            document.querySelector('button[data-gview="trophy"]').click();
            const trophyDone = document.querySelectorAll('#gcTrophyList .gc-trophy-item.done').length;
            document.querySelector('button[data-gview="market"]').click();
            document.querySelector('#gcMarketGrid button[data-offer="0"]').click();
            window.JAM_GACHA.close();
            return { packs: g.getSave().stats.packsOpened, name, binderCnt, trophyDone, closed: !g.isOpen() };
          })()
        """, "returnByValue": True})["result"]["value"]
        assert r_gc["packs"] == 1 and r_gc["name"] and r_gc["binderCnt"] == 5 and r_gc["trophyDone"] >= 1 and r_gc["closed"], f"Gacha E2E failed: {r_gc}"

        # Click PigWash & verify lazy chunk loads, opens, starts round, and closes cleanly
        cdp("Runtime.evaluate", {"expression": "document.getElementById('btnOpenWash').click();"})
        wash_ok = False
        for _ in range(30):
            time.sleep(0.15)
            chk = cdp("Runtime.evaluate", {"expression": "!!(window.JAM_PIGWASH && window.JAM_PIGWASH._real && window.JAM_PIGWASH.isOpen())", "returnByValue": True})
            if chk.get("result", {}).get("value"):
                wash_ok = True
                break
        assert wash_ok, "Lazy-loaded JAM_PIGWASH failed to open"
        r_pw = cdp("Runtime.evaluate", {"expression": """
          (() => {
            document.getElementById('pwStartBtn').click();
            const phase = window.JAM_PIGWASH.getGame().phase;
            window.JAM_PIGWASH.close();
            return { phase, closed: !window.JAM_PIGWASH.isOpen() };
          })()
        """, "returnByValue": True})["result"]["value"]
        assert r_pw["phase"] == "playing" and r_pw["closed"], f"Pigwash E2E failed: {r_pw}"

        # Verify MochiTree open + 64 ornaments + lineup + dispense + postcard (with preserveDrawingBuffer: false)
        r1 = cdp("Runtime.evaluate", {"expression": """
          (() => {
            document.getElementById('btnOpenMochiTree').click();
            const frame = document.getElementById('mochiTreeFrame');
            return {
              ok: true,
              isOpen: window.JAM_MOCHITREE.isOpen(),
              bodyClass: document.body.classList.contains('mochitree-open'),
              hasFrame: !!frame,
            };
          })()
        """, "returnByValue": True})
        v1 = r1["result"]["value"]
        assert v1["ok"] and v1["isOpen"] and v1["bodyClass"] and v1["hasFrame"], f"Host open failed: {v1}"

        ctrl_ready = None
        for _ in range(40):
            time.sleep(0.25)
            chk = cdp("Runtime.evaluate", {"expression": """
              (() => {
                const f = document.getElementById('mochiTreeFrame');
                const cw = f && f.contentWindow;
                if (!cw || !cw.JAM_MOCHITREE_CTRL) return null;
                return cw.JAM_MOCHITREE_CTRL.getStats();
              })()
            """, "returnByValue": True})
            val = chk.get("result", {}).get("value")
            if val and val.get("total", 0) == 64:
                ctrl_ready = val
                break

        assert ctrl_ready, "MochiTree iframe failed to initialize 64 ornaments"
        assert ctrl_ready["webglOk"], f"WebGL failed to initialize: {ctrl_ready}"
        assert ctrl_ready["lineupMode"] == "allstar"
        assert ctrl_ready["counts"]["ggbond"] >= 16 and ctrl_ready["counts"]["nailoong"] >= 16

        r2 = cdp("Runtime.evaluate", {"expression": """
          (() => {
            const cw = document.getElementById('mochiTreeFrame').contentWindow;
            const doc = cw.document;
            const ctrl = cw.JAM_MOCHITREE_CTRL;
            doc.querySelector('button[data-lineup="ggbond"]').click();
            const sPig = ctrl.getStats();
            doc.querySelector('button[data-lineup="nailoong"]').click();
            const sDragon = ctrl.getStats();
            doc.querySelector('button[data-lineup="allstar"]').click();
            const sMix = ctrl.getStats();
            doc.getElementById('nozzleAmmoBtn').click();
            const ammo1 = ctrl.getStats().nozzleAmmo;
            doc.getElementById('btnInstantDispense').click();
            return { sPig, sDragon, sMix, ammo1 };
          })()
        """, "returnByValue": True})
        v2 = r2["result"]["value"]
        assert v2["sPig"]["counts"]["ggbond"] == 64 and v2["sDragon"]["counts"]["nailoong"] == 64
        assert v2["sMix"]["counts"]["ggbond"] >= 16 and v2["ammo1"] == "ggbond"

        mid_stats = None
        for _ in range(30):
            time.sleep(0.15)
            chk = cdp("Runtime.evaluate", {"expression": "document.getElementById('mochiTreeFrame').contentWindow.JAM_MOCHITREE_CTRL.getStats()", "returnByValue": True})
            st = chk.get("result", {}).get("value")
            if st and st.get("total", 0) >= 65:
                mid_stats = st
                break
        assert mid_stats and mid_stats["total"] == 65, f"First dispense did not complete in time: {mid_stats}"

        cdp("Runtime.evaluate", {"expression": """
          (() => {
            const cw = document.getElementById('mochiTreeFrame').contentWindow;
            cw.document.getElementById('nozzleAmmoBtn').click();
            cw.document.getElementById('btnInstantDispense').click();
          })()
        """})
        for _ in range(30):
            time.sleep(0.15)
            chk = cdp("Runtime.evaluate", {"expression": "document.getElementById('mochiTreeFrame').contentWindow.JAM_MOCHITREE_CTRL.getStats()", "returnByValue": True})
            st = chk.get("result", {}).get("value")
            if st and st.get("total", 0) >= 66:
                break

        r4 = cdp("Runtime.evaluate", {"expression": """
          (() => {
            const cw = document.getElementById('mochiTreeFrame').contentWindow;
            const doc = cw.document;
            const ctrl = cw.JAM_MOCHITREE_CTRL;
            const afterStats = ctrl.getStats();
            doc.querySelector('button[data-mode="heart"]').click();
            const heartMode = ctrl.getStats().spatialMode;
            doc.querySelector('button[data-mode="tree"]').click();
            doc.getElementById('partyGatherBtn').click();
            const gatherActive = doc.body.classList.contains('gather-active');
            doc.getElementById('postcardBtn').click();
            const posterSrc = doc.getElementById('postcardPreviewImg').getAttribute('src') || '';
            doc.getElementById('postcardCloseBtn').click();
            doc.getElementById('jamExitTreeBtn').click();
            return {
              afterStats,
              heartMode,
              gatherActive,
              posterOk: posterSrc.startsWith('data:image/png;base64,') && posterSrc.length > 5000,
              posterLen: posterSrc.length,
              closedIsOpen: window.JAM_MOCHITREE.isOpen(),
              closedPaused: ctrl.getStats().paused,
            };
          })()
        """, "returnByValue": True})
        v4 = r4["result"]["value"]
        assert v4["afterStats"]["total"] == 66, f"Expected 66 ornaments after 2 dispenses: {v4}"
        assert v4["heartMode"] == "heart" and v4["gatherActive"] is True
        assert v4["posterOk"] is True, f"Postcard WebGL capture failed: {v4}"
        assert v4["closedIsOpen"] is False and v4["closedPaused"] is True

        r5 = cdp("Runtime.evaluate", {"expression": """
          (() => {
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 't', bubbles: true }));
            const opened = window.JAM_MOCHITREE.isOpen();
            const cw = document.getElementById('mochiTreeFrame').contentWindow;
            const resumed = !cw.JAM_MOCHITREE_CTRL.getStats().paused;
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
            const closed = !window.JAM_MOCHITREE.isOpen();
            return { opened, resumed, closed };
          })()
        """, "returnByValue": True})
        v5 = r5["result"]["value"]
        assert v5["opened"] and v5["resumed"] and v5["closed"], f"Hotkey open/close failed: {v5}"

        assert not not_found_paths, f"404 requests detected: {not_found_paths}"
        assert not runtime_errors, f"Runtime JS exceptions detected: {runtime_errors}"
        ws.close()
        print(f"[PASS] Headless Chrome CDP E2E & perf redlines -> idleLayoutDelta={d_layout}, idleRecalcDelta={d_recalc}, posterLen={v4['posterLen']}, finalTotal={v4['afterStats']['total']}")
    finally:
        proc.terminate()
        httpd.shutdown()
        httpd.server_close()
        shutil.rmtree(user_dir, ignore_errors=True)


if __name__ == "__main__":
    test_file_sync_and_integrity()
    test_js_syntax()
    test_headless_browser_e2e()
    print("ALL MOCHITREE & 9999X PERFORMANCE CHECKS PASSED!")
