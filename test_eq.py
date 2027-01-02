#!/usr/bin/env python3
"""Offline unit & HTTP integration tests for the 10-band bus equalizer (zero live VPS traffic)."""
import importlib.machinery
import importlib.util
import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent


def load_module(name: str, path: Path):
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    spec = importlib.util.spec_from_loader(name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


class TestEqualizerLogicAndAPI(unittest.TestCase):
    def setUp(self):
        self.ra = load_module("radio_admin_eq_test", ROOT / "radio-admin")
        self.tmpdir = Path(tempfile.mkdtemp(prefix="test_eq_"))
        self.eq_file = self.tmpdir / "bus_eq.json"
        self.audit_file = self.tmpdir / "audit.jsonl"
        self.state_file = self.tmpdir / "source.state"
        self.cmd_fifo = self.tmpdir / "cmd.fifo"
        self.cmd_result = self.tmpdir / "cmd.result"
        self.idle_flag = self.tmpdir / "idle.on"
        self.token = "eq-test-secret-token"
        self.token_file = self.tmpdir / "admin_token"
        self.token_file.write_text(self.token, encoding="utf-8")
        self.state_file.write_text(
            f"netease|daily|186016 晴天 - 周杰伦|0|30|loop|{int(time.time())}\n",
            encoding="utf-8",
        )

        self.patches = [
            mock.patch.object(self.ra, "EQ_FILE", self.eq_file),
            mock.patch.object(self.ra, "AUDIT_LOG_FILE", self.audit_file),
            mock.patch.object(self.ra, "STATE_FILE", self.state_file),
            mock.patch.object(self.ra, "CMD_FIFO", self.cmd_fifo),
            mock.patch.object(self.ra, "CMD_RESULT_FILE", self.cmd_result),
            mock.patch.object(self.ra, "IDLE_FLAG", self.idle_flag),
            mock.patch.object(self.ra, "TOKEN_FILE", self.token_file),
            mock.patch.object(self.ra, "VOL_FILE", self.tmpdir / "bus_volume"),
            mock.patch.object(self.ra, "SPEED_FILE", self.tmpdir / "play_speed"),
            mock.patch.object(self.ra, "RUN_SPEED_FILE", self.tmpdir / "run_play_speed"),
            mock.patch.object(self.ra, "SEEK_OFFSET_FILE", self.tmpdir / "seek_offset"),
            mock.patch.object(self.ra, "FFMPEG_PROGRESS_FILE", self.tmpdir / "ffmpeg.progress"),
            mock.patch.object(self.ra, "FFMPEG_DURATION_FILE", self.tmpdir / "ffmpeg.duration"),
            mock.patch.object(self.ra, "FFMPEG_RELAY_OFFSET_FILE", self.tmpdir / "ffmpeg.relay_offset"),
            mock.patch.object(self.ra, "BRIDGE_CONFIG_FILE", self.tmpdir / "bridge_config.json"),
            mock.patch.object(self.ra, "BRIDGE_STATE_FILE", self.tmpdir / "bridge.state"),
            mock.patch.object(self.ra, "NETEASE_COOKIE", self.tmpdir / "netease_cookie"),
            mock.patch.object(self.ra, "QQM_CRED_FILE", self.tmpdir / "qqmusic_cred.json"),
            mock.patch.object(self.ra, "XHS_COOKIE_FILE", self.tmpdir / "xiaohongshu_cookie"),
            mock.patch.object(self.ra, "BILI_COOKIE_FILE", self.tmpdir / "bilibili_cookie"),
            mock.patch.object(self.ra, "SPOTIFY_AUTH_FILE", self.tmpdir / "spotify_auth.json"),
            mock.patch.object(self.ra, "LISTENERS_FILE", self.tmpdir / "listeners"),
            mock.patch.object(self.ra, "LISTENERS_JSON", self.tmpdir / "listeners.json"),
        ]
        for p in self.patches:
            p.start()

        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        self.srv = self.ra.RadioHTTPServer(("127.0.0.1", 0), self.ra.Handler)
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.thread.join(timeout=2)
        for p in reversed(self.patches):
            p.stop()
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _req(self, method: str, path: str, body=None, auth: bool = True, headers: dict | None = None):
        hdrs = {}
        if auth:
            hdrs["Authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            hdrs["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        if headers:
            hdrs.update(headers)
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=data,
            method=method,
            headers=hdrs,
        )
        try:
            with self.opener.open(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8"))

    def _read_audit(self) -> list[dict]:
        if not self.audit_file.exists():
            return []
        return [json.loads(line) for line in self.audit_file.read_text(encoding="utf-8").splitlines() if line.strip()]

    def test_auth_required_for_eq_endpoints(self):
        st_get, d_get = self._req("GET", "/api/eq", auth=False)
        self.assertEqual(st_get, 401)
        self.assertEqual(d_get["error"], "unauthorized")

        st_post, d_post = self._req("POST", "/api/eq", {"preset": "bass"}, auth=False)
        self.assertEqual(st_post, 401)
        self.assertEqual(d_post["error"], "unauthorized")

    def test_get_eq_defaults_and_presets(self):
        st, d = self._req("GET", "/api/eq")
        self.assertEqual(st, 200)
        self.assertTrue(d["enabled"])
        self.assertEqual(d["preset"], "flat")
        self.assertEqual(d["freqs"], [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000])
        self.assertEqual(len(d["labels"]), 10)
        self.assertEqual(d["bands"], [0.0] * 10)
        self.assertEqual(d["min_db"], -12.0)
        self.assertEqual(d["max_db"], 12.0)
        self.assertEqual(
            set(d["presets"].keys()),
            {"flat", "bass", "vocal", "electronic", "rock", "jazz", "classical", "pop", "late_night"},
        )

    def test_post_eq_presets_bands_single_band_bypass_and_reset(self):
        calls = []

        def fake_zmq(bands, enabled=True):
            calls.append((list(bands), enabled))
            return True, "ok"

        with mock.patch.object(self.ra, "send_zmq_eq", side_effect=fake_zmq):
            # 1. Preset switch
            st, d = self._req("POST", "/api/eq", {"preset": "vocal"}, headers={"X-Remote-User": "alice"})
            self.assertEqual(st, 200)
            self.assertTrue(d["ok"])
            self.assertEqual(d["eq"]["preset"], "vocal")
            self.assertTrue(d["eq"]["enabled"])
            self.assertEqual(d["eq"]["bands"], [-2.0, -1.0, 0.0, 2.0, 4.0, 4.0, 3.0, 1.0, 0.0, -1.0])
            self.assertEqual(calls[-1][1], True)

            # 2. Custom 10 bands
            custom = [1.24, -3.56, 0, 2, 4.1, 3.0, 1.5, -0.5, -2.0, 6.0]
            st, d = self._req("POST", "/api/eq", {"bands": custom})
            self.assertEqual(st, 200)
            self.assertEqual(d["eq"]["preset"], "custom")
            self.assertEqual(d["eq"]["bands"], [1.2, -3.6, 0.0, 2.0, 4.1, 3.0, 1.5, -0.5, -2.0, 6.0])

            # 3. Bands matching existing preset auto-detects preset name
            bass_bands = list(self.ra.EQ_PRESETS["bass"]["bands"])
            st, d = self._req("POST", "/api/eq", {"bands": bass_bands})
            self.assertEqual(st, 200)
            self.assertEqual(d["eq"]["preset"], "bass")

            # 4. Single band by index, string alias ("1k", "16kHz"), and freq key
            st, d = self._req("POST", "/api/eq", {"band": 0, "gain": 3.5})
            self.assertEqual(st, 200)
            self.assertEqual(d["eq"]["bands"][0], 3.5)
            self.assertEqual(d["eq"]["preset"], "custom")

            st, d = self._req("POST", "/api/eq", {"band": "1k", "gain": 4.24})
            self.assertEqual(st, 200)
            self.assertEqual(d["eq"]["bands"][5], 4.2)

            st, d = self._req("POST", "/api/eq", {"freq": "16kHz", "gain": -2.5})
            self.assertEqual(st, 200)
            self.assertEqual(d["eq"]["bands"][9], -2.5)

            st, d = self._req("POST", "/api/eq", {"freq": 1000, "gain": -1.5})
            self.assertEqual(st, 200)
            self.assertEqual(d["eq"]["bands"][5], -1.5)
            saved_bands = list(d["eq"]["bands"])

            # 5. Bypass preserves bands on disk, pushes flat zeros via ZMQ
            st, d = self._req("POST", "/api/eq", {"enabled": False})
            self.assertEqual(st, 200)
            self.assertFalse(d["eq"]["enabled"])
            self.assertEqual(d["eq"]["bands"], saved_bands)
            self.assertEqual(calls[-1], (saved_bands, False))

            # 6. Re-enable restores saved curve
            st, d = self._req("POST", "/api/eq", {"enabled": True})
            self.assertEqual(st, 200)
            self.assertTrue(d["eq"]["enabled"])
            self.assertEqual(d["eq"]["bands"], saved_bands)
            self.assertEqual(calls[-1], (saved_bands, True))

            # 7. Reset zeroes all bands and enables EQ
            self._req("POST", "/api/eq", {"enabled": False})
            st, d = self._req("POST", "/api/eq", {"reset": True})
            self.assertEqual(st, 200)
            self.assertTrue(d["eq"]["enabled"])
            self.assertEqual(d["eq"]["preset"], "flat")
            self.assertEqual(d["eq"]["bands"], [0.0] * 10)

        persisted = json.loads(self.eq_file.read_text(encoding="utf-8"))
        self.assertEqual(persisted["preset"], "flat")
        self.assertEqual(persisted["bands"], [0.0] * 10)

        entries = self._read_audit()
        self.assertTrue(entries)
        self.assertEqual(entries[0]["actor"], "alice")
        self.assertEqual(entries[0]["action"], "eq")
        self.assertEqual(entries[0]["category"], "audio")
        self.assertEqual(entries[0]["before"]["source"], "netease")

    def test_idle_deferred_and_zmq_warning(self):
        self.idle_flag.write_text("", encoding="utf-8")
        with mock.patch.object(self.ra, "send_zmq_eq") as m_zmq:
            st, d = self._req("POST", "/api/eq", {"preset": "rock"})
            m_zmq.assert_not_called()
        self.assertEqual(st, 200)
        self.assertTrue(d.get("deferred"))
        self.assertIn("待机中", self.cmd_result.read_text(encoding="utf-8"))

        self.idle_flag.unlink()
        with mock.patch.object(self.ra, "send_zmq_eq", return_value=(False, "timed out")):
            st2, d2 = self._req("POST", "/api/eq", {"preset": "jazz"})
        self.assertEqual(st2, 200)
        self.assertEqual(d2["eq"]["preset"], "jazz")
        self.assertIn("已存盘，但总线未立即响应", d2.get("warning", ""))
        self.assertIn("总线未响应", self.cmd_result.read_text(encoding="utf-8"))

    def test_post_eq_validation_errors(self):
        self._req("POST", "/api/eq", {"preset": "bass"})
        before_raw = self.eq_file.read_text(encoding="utf-8")

        bad_payloads = [
            {},
            {"reset": False},
            {"reset": "yes"},
            {"enabled": "true"},
            {"preset": "metal"},
            {"bands": [0.0] * 9},
            {"bands": [0.0] * 9 + [12.5]},
            {"bands": [0.0] * 9 + [float("nan")]} if False else {"bands": [0.0] * 9 + [-13.0]},
            {"bands": [True] + [0.0] * 9},
            {"band": 0},
            {"freq": 1000},
            {"band": 10, "gain": 1.0},
            {"band": True, "gain": 1.0},
            {"band": None, "gain": 1.0},
            {"freq": "42hz", "gain": 1.0},
            {"band": 0, "gain": True},
            {"band": 0, "gain": "NaN"},
            {"band": 0, "gain": "inf"},
            {"band": 0, "gain": 12.1},
            {"band": 0, "gain": -12.1},
        ]
        with mock.patch.object(self.ra, "send_zmq_eq", return_value=(True, "ok")):
            for payload in bad_payloads:
                st, d = self._req("POST", "/api/eq", payload)
                self.assertEqual(st, 400, f"Expected 400 for {payload!r}, got {st}: {d}")
                self.assertIn("error", d)

        self.assertEqual(self.eq_file.read_text(encoding="utf-8"), before_raw)
        rejected = [e for e in self._read_audit() if e["status"] == "rejected"]
        self.assertEqual(len(rejected), len(bad_payloads))

    def test_api_command_eq_variants_and_status(self):
        with (
            mock.patch.object(self.ra, "send_zmq_eq", return_value=(True, "ok")),
            mock.patch.object(self.ra, "service_active", return_value=True),
        ):
            cases = [
                (["preset", "vocal"], "vocal", True),
                (["rock"], "rock", True),
                (["off"], "rock", False),
                (["on"], "rock", True),
                (["bands", "6,5,4,2,0,0,0,0,0,0"], "bass", True),
                (["bands", "0", "0", "0", "0", "0", "0", "0", "0", "0", "0"], "flat", True),
                (["band", "1k", "3.5"], "custom", True),
                (["0", "-2.5"], "custom", True),
                (["reset"], "flat", True),
            ]
            for args, exp_preset, exp_enabled in cases:
                st, d = self._req("POST", "/api/command", {"cmd": "eq", "args": args})
                self.assertEqual(st, 200, f"args={args} failed: {d}")
                self.assertEqual(d["eq"]["preset"], exp_preset)
                self.assertEqual(d["eq"]["enabled"], exp_enabled)

            for bad_args in ([], ["preset"], ["band", "1k"], ["bogus"], ["bands", "1,2,3"]):
                st, d = self._req("POST", "/api/command", {"cmd": "eq", "args": bad_args})
                self.assertEqual(st, 400, f"Expected 400 for cmd eq args={bad_args}, got {st}: {d}")

            st_s, d_s = self._req("GET", "/api/status")
            self.assertEqual(st_s, 200)
            self.assertIn("eq", d_s)
            self.assertEqual(d_s["eq"]["preset"], "flat")
            self.assertEqual(len(d_s["eq"]["bands"]), 10)
            self.assertIn("volume", d_s)
            self.assertIn("speed", d_s)
            self.assertIn("bridge", d_s)


class TestEqualizerRepoIntegrity(unittest.TestCase):
    def test_radio_admin_mirror_identical(self):
        root_bytes = (ROOT / "radio-admin").read_bytes()
        srv_bytes = (ROOT / "server" / "radio-admin").read_bytes()
        self.assertEqual(root_bytes, srv_bytes)
        self.assertEqual(root_bytes.count(b"\r\n"), 0)

    def test_admin_panel_contains_eq_and_preserves_existing_features(self):
        html_bytes = (ROOT / "admin-panel.html").read_bytes()
        self.assertEqual(html_bytes.count(b"\r\n"), 0)
        html = html_bytes.decode("utf-8")
        for tok in (
            "05 // 音频均衡器",
            'id="eqRack"',
            'id="eqPresets"',
            'id="eqFaders"',
            'id="eqCurveSvg"',
            'id="eqToggleBtn"',
            'id="eqResetBtn"',
            "/admin/api/eq",
            'id="bridgeCard"',
            "srcXiaohongshu",
            "collections",
        ):
            self.assertIn(tok, html, f"Missing expected token in admin-panel.html: {tok}")

        scripts = re.findall(r"<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)</script>", html)
        self.assertTrue(scripts)
        if shutil.which("node"):
            with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as tf:
                tf.write("\n".join(scripts))
                tmp_js = tf.name
            try:
                subprocess.run(["node", "--check", tmp_js], check=True, capture_output=True, text=True)
            finally:
                os.unlink(tmp_js)

    def test_shell_scripts_lf_and_hooks(self):
        radiod_bytes = (ROOT / "radiod.sh").read_bytes()
        radioctl_bytes = (ROOT / "radioctl").read_bytes()
        self.assertEqual(radiod_bytes.count(b"\r\n"), 0)
        self.assertEqual(radioctl_bytes.count(b"\r\n"), 0)

        radiod_txt = radiod_bytes.decode("utf-8")
        for tok in ("EQ_FILE=", "EQ_FILTER=", "equalizer@eq", "resync_bus_eq_async", "eq)"):
            self.assertIn(tok, radiod_txt)

        radioctl_txt = radioctl_bytes.decode("utf-8")
        for tok in ("radioctl eq", "_cur_eq=", "bus_eq.json", "    eq)"):
            self.assertIn(tok, radioctl_txt)


if __name__ == "__main__":
    unittest.main()
