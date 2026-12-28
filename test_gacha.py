"""Silent automated verification suite for JAM 100B Gacha system."""
import functools
import hashlib
import http.server
import json
import os
import re
import socketserver
import subprocess
import sys
import tempfile
import threading

ROOT = os.path.dirname(os.path.abspath(__file__))
WWW = os.path.join(ROOT, "www")


def sha256(path):
    with open(path, "rb") as f:
        return hashlib.sha256(f.read()).hexdigest()


def test_file_sync_and_integrity():
    pairs = [
        ("index.html", os.path.join(WWW, "index.html")),
        ("gacha.css", os.path.join(WWW, "gacha.css")),
        ("gacha.js", os.path.join(WWW, "gacha.js")),
    ]
    for root_rel, www_abs in pairs:
        root_abs = os.path.join(ROOT, root_rel)
        assert os.path.isfile(root_abs), f"Missing {root_abs}"
        assert os.path.isfile(www_abs), f"Missing {www_abs}"
        assert sha256(root_abs) == sha256(www_abs), f"Hash mismatch for {root_rel}"

    # Verify admin-panel.html is untouched in git
    diff_admin = subprocess.check_output(["git", "status", "--porcelain", "admin-panel.html"], cwd=ROOT, text=True)
    assert diff_admin.strip() == "", f"admin-panel.html must not be modified: {diff_admin}"

    # Verify original features in www/index.html remain intact
    html = open(os.path.join(WWW, "index.html"), encoding="utf-8").read()
    for token in ["hlsAudio", "FX_MODES", "btnHifiBoost", "fxToybox", "nailoongDock", "gachaHudBtn", "btnOpenGacha", "JAM_PALACE_BRIDGE", "/gacha.css", "/gacha.js"]:
        assert token in html, f"Missing expected token in index.html: {token}"
    # Ensure gacha files never invoke /np/skip or /np/preset
    gacha_js = open(os.path.join(WWW, "gacha.js"), encoding="utf-8").read()
    assert "/np/skip" not in gacha_js and "/np/preset" not in gacha_js and "cmd.fifo" not in gacha_js
    print("[PASS] File sync, admin-panel isolation & HTML integrity checks")


def test_js_syntax():
    subprocess.check_call(["node", "--check", os.path.join(WWW, "gacha.js")], cwd=ROOT)
    html = open(os.path.join(WWW, "index.html"), encoding="utf-8").read()
    scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", html)
    assert scripts, "No inline <script> found in index.html"
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as tf:
        tf.write("\n".join(scripts))
        tmp_js = tf.name
    try:
        subprocess.check_call(["node", "--check", tmp_js], cwd=ROOT)
    finally:
        os.unlink(tmp_js)
    print("[PASS] Node JS syntax check for gacha.js and inline index.html scripts")


def test_monte_carlo_probabilities():
    node_script = r"""
const assert = require("assert");
const g = require("./www/gacha.js");

function runPacks(packKey, nPacks, opts = {}) {
  const counts = [0, 0, 0, 0, 0, 0, 0];
  let totalCards = 0;
  let lastMinTier = 99;
  for (let i = 0; i < nPacks; i++) {
    const state = {
      level: { lv: opts.lv || 1, exp: 0 },
      nonUrStreak: 0,
      insiderCheat: !!opts.insiderCheat,
    };
    const cards = g.openPackCards(packKey, state, { isPlaying: !!opts.playing, trackText: "Test <script>alert(1)</script> Track", srcText: "NETEASE" }, Math.random);
    assert.strictEqual(cards.length, g.PACKS[packKey].count);
    lastMinTier = Math.min(lastMinTier, cards[cards.length - 1].tier);
    if (packKey === "tenfold") {
      const exPlus = cards.filter(c => c.tier >= 5).length;
      assert(exPlus >= 2, `tenfold min EX+ failed: ${exPlus}`);
    }
    if (packKey === "nowplaying") {
      assert(cards.some(c => c.isNowPlaying && c.tier >= 4), "nowplaying pack missing UR+ track card");
    }
    if (packKey === "mascot") {
      const last = cards[cards.length - 1];
      assert(last.theme === "mascot" && last.tier >= 4, "mascot finale not mascot UR+");
    }
    for (const c of cards) {
      assert(c.attrs.length === 6, "card must have 6 attributes");
      assert(typeof c.score === "number" && c.score > 0);
      assert(Array.isArray(c.tags) && c.tags.length >= 1);
      counts[c.tier]++;
      totalCards++;
    }
  }
  return { counts, totalCards, lastMinTier };
}

const royal = runPacks("royal", 2000);
const rSsrPlus = (royal.counts[3] + royal.counts[4] + royal.counts[5] + royal.counts[6]) / royal.totalCards;
const rUrPlus = (royal.counts[4] + royal.counts[5] + royal.counts[6]) / royal.totalCards;
const rN = royal.counts[0] / royal.totalCards;
assert(royal.lastMinTier >= 4, `royal pack finale must be >= UR, got ${royal.lastMinTier}`);
assert(rSsrPlus >= 0.78, `royal SSR+ too low: ${rSsrPlus}`);
assert(rUrPlus >= 0.45, `royal UR+ too low: ${rUrPlus}`);
assert(rN <= 0.03, `royal N too high: ${rN}`);

const tenfold = runPacks("tenfold", 500);
const mascot = runPacks("mascot", 300);
const npRes = runPacks("nowplaying", 200);

const rigged = runPacks("rigged", 500);
const rigGodRate = rigged.counts[6] / rigged.totalCards;
const rigLow = rigged.counts[0] + rigged.counts[1] + rigged.counts[2] + rigged.counts[3];
assert.strictEqual(rigLow, 0, `rigged pack produced <UR cards: ${rigLow}`);
assert(rigGodRate >= 0.35, `rigged GOD rate too low: ${rigGodRate}`);

const cheat = runPacks("royal", 500, { insiderCheat: true, lv: 10, playing: true });
const cheatLow = cheat.counts[0] + cheat.counts[1] + cheat.counts[2];
const cheatGod = cheat.counts[6] / cheat.totalCards;
assert.strictEqual(cheatLow, 0, `insiderCheat allowed N/R/SR: ${cheatLow}`);
assert(cheatGod >= 0.28, `insiderCheat GOD rate too low: ${cheatGod}`);

// XSS escaping test
const escaped = g.escHtml("<script>alert('xss')</script>&\"");
assert(!escaped.includes("<script>") && escaped.includes("&lt;script&gt;"));

console.log(JSON.stringify({
  royal: { cards: royal.totalCards, ssrPlusPct: +(rSsrPlus * 100).toFixed(2), urPlusPct: +(rUrPlus * 100).toFixed(2), nPct: +(rN * 100).toFixed(2), godPct: +(royal.counts[6] / royal.totalCards * 100).toFixed(2) },
  tenfold: { cards: tenfold.totalCards, exPlusPct: +((tenfold.counts[5] + tenfold.counts[6]) / tenfold.totalCards * 100).toFixed(2) },
  mascot: { cards: mascot.totalCards, urPlusPct: +((mascot.counts[4] + mascot.counts[5] + mascot.counts[6]) / mascot.totalCards * 100).toFixed(2) },
  nowplaying: { cards: npRes.totalCards },
  rigged: { cards: rigged.totalCards, godPct: +(rigGodRate * 100).toFixed(2) },
  cheat: { cards: cheat.totalCards, godPct: +(cheatGod * 100).toFixed(2) }
}));
"""
    out = subprocess.check_output(["node", "-e", node_script], cwd=ROOT, text=True).strip()
    stats = json.loads(out)
    print(f"[PASS] Monte Carlo simulation: {json.dumps(stats, ensure_ascii=False)}")


def test_headless_browser_smoke():
    chrome = r"C:\Program Files\Google\Chrome\Application\chrome.exe"
    if not os.path.exists(chrome):
        print("[SKIP] Chrome not found for headless DOM smoke check")
        return

    import base64
    import shutil
    import socket
    import struct
    import time
    import urllib.request

    handler = functools.partial(http.server.SimpleHTTPRequestHandler, directory=WWW)
    handler.log_message = lambda *args, **kwargs: None

    class QuietServer(socketserver.ThreadingMixIn, http.server.HTTPServer):
        pass

    httpd = QuietServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()
    user_dir = tempfile.mkdtemp(prefix="jam_gc_cdp_")
    s_tmp = socket.socket()
    s_tmp.bind(("127.0.0.1", 0))
    cdp_port = s_tmp.getsockname()[1]
    s_tmp.close()

    proc = subprocess.Popen(
        [
            chrome,
            "--headless=new",
            "--disable-gpu",
            "--no-sandbox",
            f"--remote-debugging-port={cdp_port}",
            f"--user-data-dir={user_dir}",
            f"http://127.0.0.1:{port}/index.html",
        ],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )

    def ws_connect(host, port_num, path):
        sock = socket.create_connection((host, port_num), timeout=10)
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

    try:
        targets = None
        for _ in range(30):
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

        cdp("Runtime.enable")
        time.sleep(0.8)
        r1 = cdp("Runtime.evaluate", {"expression": """
          (() => {
            const g = window.JAM_GACHA;
            const b = window.JAM_PALACE_BRIDGE;
            if (!g || !b) return { ok: false };
            document.getElementById('btnOpenGacha').click();
            document.getElementById('gcFastBtn').click();
            document.getElementById('gcBtnRipOne').click();
            return { ok: true, isOpen: g.isOpen() };
          })()
        """, "returnByValue": True})
        assert r1["result"]["value"]["ok"] and r1["result"]["value"]["isOpen"]
        time.sleep(0.8)
        r2 = cdp("Runtime.evaluate", {"expression": """
          (() => {
            const g = window.JAM_GACHA;
            const name = document.querySelector('#gcPersonCard .gc-card-name')?.textContent || '';
            document.querySelector('button[data-gview="binder"]').click();
            const binderCnt = document.querySelectorAll('#gcBinderList .gc-binder-card').length;
            document.querySelector('button[data-gview="trophy"]').click();
            const trophyDone = document.querySelectorAll('#gcTrophyList .gc-trophy-item.done').length;
            document.querySelector('button[data-gview="market"]').click();
            document.querySelector('#gcMarketGrid button[data-offer="0"]').click();
            window.dispatchEvent(new KeyboardEvent('keydown', { key: 'n', bubbles: true }));
            const skipDisabled = document.getElementById('btnSkip').disabled;
            document.getElementById('gcCloseBtn').click();
            return { packs: g.getSave().stats.packsOpened, name, binderCnt, trophyDone, skipDisabled, closed: !g.isOpen() };
          })()
        """, "returnByValue": True})
        v2 = r2["result"]["value"]
        assert v2["packs"] == 1 and v2["name"] and v2["binderCnt"] == 5 and v2["trophyDone"] >= 1 and not v2["skipDisabled"] and v2["closed"]
        assert not runtime_errors, f"Runtime JS exceptions: {runtime_errors}"
        ws.close()
        print(f"[PASS] Headless Chrome CDP E2E check on http://127.0.0.1:{port}/index.html -> {v2}")
    finally:
        proc.terminate()
        httpd.shutdown()
        httpd.server_close()
        shutil.rmtree(user_dir, ignore_errors=True)


if __name__ == "__main__":
    test_file_sync_and_integrity()
    test_js_syntax()
    test_monte_carlo_probabilities()
    test_headless_browser_smoke()
    print("ALL GACHA CHECKS PASSED!")
