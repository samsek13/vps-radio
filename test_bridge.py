#!/usr/bin/env python3
"""test_bridge.py — radio-bridge DSP 算法、双卡座与 Spotify 前瞻切分、radio-admin API 综合单元测试。"""
from importlib.machinery import SourceFileLoader
import json
import math
import os
from pathlib import Path
import shutil
import tempfile
import threading
import time
import unittest
from unittest.mock import patch
import urllib.error
import urllib.request

import numpy as np

ROOT = os.path.abspath(os.path.dirname(__file__))
bridge_loader = SourceFileLoader("radio_bridge_mod", os.path.join(ROOT, "radio-bridge"))
rb = bridge_loader.load_module()

admin_loader = SourceFileLoader("radio_admin_bridge_mod", os.path.join(ROOT, "radio-admin"))
ra = admin_loader.load_module()


def make_sine_blocks(freq_hz: float, amp: float, duration_sec: float) -> list[np.ndarray]:
    n_blocks = max(1, int(round(duration_sec / rb.BLOCK_SEC)))
    total_samples = n_blocks * rb.BLOCK_SAMPLES
    t = np.arange(total_samples, dtype=np.float64) / rb.SAMPLE_RATE
    wave = (amp * np.sin(2.0 * np.pi * freq_hz * t)).astype(np.float32)
    stereo = np.column_stack((wave, wave))
    return [stereo[i * rb.BLOCK_SAMPLES:(i + 1) * rb.BLOCK_SAMPLES].copy() for i in range(n_blocks)]


def make_silence_blocks(duration_sec: float) -> list[np.ndarray]:
    n_blocks = max(1, int(round(duration_sec / rb.BLOCK_SEC)))
    return [np.zeros((rb.BLOCK_SAMPLES, rb.CHANNELS), dtype=np.float32) for _ in range(n_blocks)]


def band_energy(sig: np.ndarray, lo_hz: float, hi_hz: float) -> float:
    mono = np.mean(sig, axis=1)
    spec = np.abs(np.fft.rfft(mono))
    freqs = np.fft.rfftfreq(len(mono), d=1.0 / rb.SAMPLE_RATE)
    mask = (freqs >= lo_hz) & (freqs <= hi_hz)
    return float(np.sqrt(np.mean(np.square(spec[mask])))) if np.any(mask) else 0.0


class TestBridgeDSP(unittest.TestCase):
    def test_crossfade_equal_power_and_no_clipping(self):
        eng = rb.BridgeEngine({"mode": "crossfade", "duration": 2.0, "loudness_match": False, "trim_silence": False})
        a_blocks = make_sine_blocks(440.0, 0.5, 2.5)
        b_blocks = make_sine_blocks(880.0, 0.5, 2.5)

        eng.decks["a"].blocks.extend(a_blocks)
        eng.decks["a"].meta = {"source": "folder", "ctx": "", "track": "a.mp3"}
        eng.decks["a"].body_rms_ema = rb.block_rms_linear(a_blocks[0])
        eng.decks["b"].blocks.extend(b_blocks)
        eng.decks["b"].meta = {"source": "folder", "ctx": "", "track": "b.mp3"}
        eng.decks["b"].body_rms_ema = rb.block_rms_linear(b_blocks[0])
        eng.active_name = "a"
        eng.standby_name = "b"
        eng.state = "playing"

        eng.handle_command({"cmd": "promote", "deck": "b", "reason": "natural"})
        self.assertEqual(eng.state, "bridging")
        self.assertEqual(eng.bridge_style, "crossfade")

        out = []
        while eng.state == "bridging":
            out.append(eng.render_block())
        mix = np.vstack(out)
        self.assertFalse(np.isnan(mix).any())
        self.assertLessEqual(float(np.max(np.abs(mix))), 1.0)
        # 检查等功率中点能量与单曲近似 (cos^2 + sin^2 == 1, 非相关信号功率恒定)
        mid = out[len(out) // 2]
        mid_rms = rb.block_rms_linear(mid)
        single_rms = rb.block_rms_linear(a_blocks[0])
        self.assertAlmostEqual(mid_rms, single_rms, delta=0.06)
        self.assertEqual(eng.bridges_count, 1)

    def test_dj_eq_bass_swap_spectrum(self):
        eng = rb.BridgeEngine({"mode": "dj_eq", "duration": 2.0, "loudness_match": False, "trim_silence": False})
        # A 含 80Hz 低频 (能量明显), B 含 100Hz 低频 + 2000Hz 高频
        a_blocks = make_sine_blocks(80.0, 0.6, 2.5)
        b_blocks = [x + y for x, y in zip(make_sine_blocks(100.0, 0.6, 2.5), make_sine_blocks(2000.0, 0.35, 2.5))]
        eng.decks["a"].blocks.extend(a_blocks)
        eng.decks["a"].meta = {"source": "soundcloud", "ctx": "likes", "track": "a"}
        eng.decks["b"].blocks.extend(b_blocks)
        eng.decks["b"].meta = {"source": "soundcloud", "ctx": "likes", "track": "b"}
        eng.active_name = "a"
        eng.standby_name = "b"
        eng.state = "playing"

        eng.handle_command({"cmd": "promote", "deck": "b", "reason": "natural"})
        self.assertEqual(eng.bridge_style, "dj_eq")
        out = []
        while eng.state == "bridging":
            out.append(eng.render_block())
        early = np.vstack(out[4:14])
        late = np.vstack(out[-14:-4])

        # 前段应保留 A 的 80Hz 低音，抑制 B 的 100Hz 低音
        self.assertGreater(band_energy(early, 70, 90), band_energy(early, 92, 110) * 3.0)
        # 后段低频已交换至 B 的 100Hz，A 的 80Hz 明显衰减
        self.assertGreater(band_energy(late, 92, 110), band_energy(late, 70, 90) * 3.0)
        # 后段包含 B 的 2000Hz 高频
        self.assertGreater(band_energy(late, 1900, 2100), 1.0)

    def test_echo_tail_decays_without_nan(self):
        echo = rb.StereoDubEcho()
        pulse = make_sine_blocks(440.0, 0.7, 0.2)
        silence = make_silence_blocks(2.2)
        outs = []
        for blk in pulse:
            outs.append(echo.process(blk, feed_gain=1.0, wet_gain=0.8))
        for blk in silence:
            outs.append(echo.process(blk, feed_gain=0.0, wet_gain=0.8))
        full = np.vstack(outs)
        self.assertFalse(np.isnan(full).any())
        # 回声窗口内 (0.375s~0.9s) 能量应显著大于零
        win_early = full[int(0.36 * rb.SAMPLE_RATE):int(0.9 * rb.SAMPLE_RATE)]
        win_late = full[int(1.8 * rb.SAMPLE_RATE):int(2.3 * rb.SAMPLE_RATE)]
        self.assertGreater(rb.block_rms_linear(win_early), 0.05)
        # 随反馈阻尼自然衰减
        self.assertLess(rb.block_rms_linear(win_late), rb.block_rms_linear(win_early))

    def test_vinyl_brake_pitch_drops_smoothly(self):
        src = make_sine_blocks(1000.0, 0.5, 0.8)
        braked = rb.synthesize_vinyl_brake(src, max_sec=1.2)
        self.assertGreaterEqual(len(braked), 20)
        full = np.vstack(braked)
        self.assertFalse(np.isnan(full).any())
        self.assertLessEqual(float(np.max(np.abs(full))), 1.0)
        # 用过零率验证频率随时间持续下降
        head = braked[1][:, 0]
        mid = braked[len(braked) // 2][:, 0]
        z_head = int(np.sum(np.diff(np.signbit(head))))
        z_mid = int(np.sum(np.diff(np.signbit(mid))))
        self.assertGreater(z_head, z_mid)
        # 末端应衰减至接近零防咔嗒
        self.assertLess(rb.block_rms_linear(braked[-1]), 0.05)

    def test_silence_trim_respects_max_cap(self):
        sil = make_silence_blocks(6.0)
        tone = make_sine_blocks(440.0, 0.4, 1.0)
        trimmed_lead, n_lead = rb.trim_leading_silence(sil + tone, max_trim_sec=4.0)
        self.assertAlmostEqual(n_lead * rb.BLOCK_SEC, 4.0, delta=0.05)
        self.assertGreater(len(trimmed_lead), len(tone))

        trimmed_trail, n_trail = rb.trim_trailing_silence(tone + sil, max_trim_sec=4.0)
        self.assertAlmostEqual(n_trail * rb.BLOCK_SEC, 4.0, delta=0.05)
        self.assertGreater(len(trimmed_trail), len(tone))

    def test_loudness_match_clamping_and_release(self):
        self.assertEqual(rb.compute_loudness_gain(0.5, 0.1), 1.55)
        self.assertEqual(rb.compute_loudness_gain(0.1, 0.5), 0.65)
        self.assertAlmostEqual(rb.compute_loudness_gain(0.3, 0.3), 1.0, delta=1e-3)

        eng = rb.BridgeEngine({"mode": "crossfade", "duration": 1.0, "loudness_match": True})
        eng.current_gain = 1.4
        rel_blocks = int(round(rb.LOUDNESS_RELEASE_SEC / rb.BLOCK_SEC))
        eng.gain_target_release_step = (1.0 - 1.4) / rel_blocks
        for _ in range(rel_blocks + 5):
            eng._release_gain(make_sine_blocks(440.0, 0.2, rb.BLOCK_SEC)[0])
        self.assertAlmostEqual(eng.current_gain, 1.0, delta=1e-3)

    def test_smart_style_selection_branches(self):
        loud_tail = make_sine_blocks(220.0, 0.4, 2.0)
        quiet_tail = make_sine_blocks(220.0, 0.01, 2.0)

        # 1) 播客源 -> 1.8s 短 crossfade
        s, d = rb.choose_smart_style({"source": "xiaoyuzhou"}, {"source": "xiaoyuzhou"}, loud_tail, 0.3, True, "natural", 6.0)
        self.assertEqual(s, "crossfade")
        self.assertAlmostEqual(d, 1.8, delta=0.01)

        s, d = rb.choose_smart_style({"source": "netease", "ctx": "podcast"}, {"source": "netease", "ctx": "podcast"}, loud_tail, 0.3, True, "natural", 6.0)
        self.assertEqual(s, "crossfade")
        self.assertAlmostEqual(d, 1.8, delta=0.01)

        # 2) skip/switch/未就绪 -> echo
        s, _ = rb.choose_smart_style({"source": "netease"}, {"source": "netease"}, loud_tail, 0.3, True, "skip", 5.0)
        self.assertEqual(s, "echo")
        s, _ = rb.choose_smart_style({"source": "netease"}, {"source": "netease"}, loud_tail, 0.3, False, "natural", 5.0)
        self.assertEqual(s, "echo")

        # 3) 低能量曲尾 -> crossfade
        s, d = rb.choose_smart_style({"source": "netease"}, {"source": "netease"}, quiet_tail, 0.3, True, "natural", 5.0)
        self.assertEqual(s, "crossfade")
        self.assertAlmostEqual(d, 5.0, delta=0.01)

        # 4) 高能量曲尾 -> dj_eq
        s, d = rb.choose_smart_style({"source": "netease"}, {"source": "netease"}, loud_tail, 0.3, True, "natural", 5.0)
        self.assertEqual(s, "dj_eq")
        self.assertAlmostEqual(d, 5.0, delta=0.01)


class TestSpotifyBridging(unittest.TestCase):
    def test_spotify_natural_eot_and_manual_skip_and_seek_pause(self):
        eng = rb.BridgeEngine({"mode": "crossfade", "duration": 3.0, "spotify_bridge": True, "trim_silence": False, "loudness_match": False})
        eng.active_name = "spotify"
        eng.state = "playing"
        eng.sp_track_id = "trackA"
        eng.sp_lookahead.extend(make_sine_blocks(440.0, 0.4, 3.2))

        # 自然 end_of_track -> 自动进入 wash_wait 冻结 A 尾音，新到字节归入 B 后自动转入 bridging 双轨混音
        eng.handle_command({"cmd": "sp_event", "event": "end_of_track", "track_id": "trackA"}, now=100.0)
        self.assertEqual(eng.state, "wash_wait")
        self.assertEqual(len(eng.sp_lookahead), 0)
        eng.sp_lookahead.extend(make_sine_blocks(880.0, 0.4, 3.2))
        eng.handle_command({"cmd": "sp_event", "event": "track_changed", "track_id": "trackB"}, now=100.2)
        out_nat = [eng.render_block()]
        self.assertEqual(eng.state, "bridging")
        self.assertGreater(rb.block_rms_linear(out_nat[0]), 0.1)
        # 完成本次自然过渡并校验中段同时包含 440Hz (A) 与 880Hz (B)
        while eng.state == "bridging":
            out_nat.append(eng.render_block())
        mid_idx = len(out_nat) // 2
        mid_win = np.vstack(out_nat[max(0, mid_idx - 4):mid_idx + 4])
        self.assertGreater(band_energy(mid_win, 420, 460), 0.5)
        self.assertGreater(band_energy(mid_win, 860, 900), 0.5)
        self.assertEqual(eng.bridges_count, 1)

        # 手动切歌 (>3s 无 end_of_track) -> 截短至 <= 1.8s 快速过渡
        eng.sp_lookahead.clear()
        eng.sp_lookahead.extend(make_sine_blocks(523.0, 0.4, 4.0))
        eng.handle_command({"cmd": "sp_event", "event": "track_changed", "track_id": "trackC"}, now=120.0)
        self.assertLessEqual(eng.bridge_total_blocks * rb.BLOCK_SEC, 1.85)
        self.assertEqual(eng.bridge_reason, "skip")
        eng.sp_lookahead.extend(make_sine_blocks(659.0, 0.4, 2.0))
        while eng.state in ("wash_wait", "bridging"):
            eng.render_block()
        self.assertEqual(eng.bridges_count, 2)

        # seeked -> 0.22s 微淡化并清空陈旧前瞻
        eng.sp_lookahead.extend(make_sine_blocks(440.0, 0.4, 2.0))
        eng.handle_command({"cmd": "sp_event", "event": "seeked", "track_id": "trackC"}, now=130.0)
        self.assertEqual(eng.state, "fade_out")
        self.assertEqual(len(eng.sp_lookahead), 0)
        self.assertAlmostEqual(eng.fade_total * rb.BLOCK_SEC, rb.SEEK_FADE_SEC, delta=0.05)

        # paused -> 0.35s 柔淡出
        eng.state = "playing"
        eng.sp_lookahead.extend(make_sine_blocks(440.0, 0.4, 2.0))
        eng.handle_command({"cmd": "sp_event", "event": "paused", "track_id": "trackC"}, now=140.0)
        self.assertEqual(eng.state, "fade_out")
        self.assertEqual(len(eng.sp_lookahead), 0)
        self.assertAlmostEqual(eng.fade_total * rb.BLOCK_SEC, rb.PAUSE_FADE_SEC, delta=0.05)

    def test_spotify_idle_pause_and_resume_restores_spotify_deck(self):
        eng = rb.BridgeEngine({"mode": "smart", "duration": 5.0, "spotify_bridge": True})
        eng.active_name = "spotify"
        eng.state = "playing"
        eng.sp_lookahead.extend(make_sine_blocks(440.0, 0.3, 1.0))

        eng.handle_command({"cmd": "idle_pause"})
        self.assertTrue(eng.idle_paused)
        self.assertEqual(eng.paused_active_name, "spotify")
        self.assertEqual(eng.active_name, "")
        while eng.state == "fade_out":
            eng.render_block()
        self.assertEqual(eng.state, "idle")

        eng.handle_command({"cmd": "idle_resume"})
        self.assertFalse(eng.idle_paused)
        self.assertEqual(eng.active_name, "spotify")
        self.assertEqual(eng.state, "playing")
        eng.sp_lookahead.extend(make_sine_blocks(523.0, 0.3, 0.5))
        self.assertGreater(rb.block_rms_linear(eng.render_block()), 0.1)

    def test_short_outgoing_tail_clamps_crossfade_duration(self):
        eng = rb.BridgeEngine({"mode": "crossfade", "duration": 6.0, "loudness_match": False, "trim_silence": False})
        # 出曲仅剩 1.0s，入曲充足 -> bridge_total_blocks 应钳制在 ~1.0s 避免中途能量凹陷
        eng.decks["a"].blocks.extend(make_sine_blocks(440.0, 0.4, 1.0))
        eng.decks["b"].blocks.extend(make_sine_blocks(880.0, 0.4, 4.0))
        eng.active_name = "a"
        eng.standby_name = "b"
        eng.state = "playing"

        eng.handle_command({"cmd": "promote", "deck": "b", "reason": "natural"})
        self.assertLessEqual(eng.bridge_total_blocks * rb.BLOCK_SEC, 1.05)
        outs = []
        while eng.state == "bridging":
            outs.append(eng.render_block())
        # 全过渡期任一块 RMS 均不应跌落成静音凹陷
        min_rms = min(rb.block_rms_linear(b) for b in outs)
        self.assertGreater(min_rms, 0.2)

    def test_seek_does_not_trim_leading_silence(self):
        eng = rb.BridgeEngine({"mode": "smart", "duration": 5.0, "trim_silence": True})
        eng.handle_command({"cmd": "load", "deck": "a", "gen": 1, "fifo": "/nonexistent", "role": "active", "reason": "seek", "source": "folder", "track": "a.mp3"})
        self.assertTrue(eng.decks["a"].skip_leading_trim)
        eng.handle_command({"cmd": "load", "deck": "b", "gen": 2, "fifo": "/nonexistent", "role": "standby", "reason": "natural", "source": "folder", "track": "b.mp3"})
        self.assertFalse(eng.decks["b"].skip_leading_trim)


class TestRadioAdminBridgeAPI(unittest.TestCase):
    def setUp(self):
        self.tmpdir = Path(tempfile.mkdtemp(prefix="test_ra_bridge_"))
        self.orig = {
            "BRIDGE_CONFIG_FILE": ra.BRIDGE_CONFIG_FILE,
            "BRIDGE_STATE_FILE": ra.BRIDGE_STATE_FILE,
            "BRIDGE_SOCK_PATH": ra.BRIDGE_SOCK_PATH,
            "CMD_FIFO": ra.CMD_FIFO,
            "STATE_FILE": ra.STATE_FILE,
            "AUDIT_LOG_FILE": ra.AUDIT_LOG_FILE,
            "TOKEN_FILE": ra.TOKEN_FILE,
            "FFMPEG_PROGRESS_FILE": ra.FFMPEG_PROGRESS_FILE,
            "SEEK_OFFSET_FILE": ra.SEEK_OFFSET_FILE,
            "IDLE_FLAG": ra.IDLE_FLAG,
        }
        ra.BRIDGE_CONFIG_FILE = self.tmpdir / "bridge_config.json"
        ra.BRIDGE_STATE_FILE = self.tmpdir / "bridge.state"
        ra.BRIDGE_SOCK_PATH = str(self.tmpdir / "bridge.sock")
        ra.CMD_FIFO = self.tmpdir / "cmd.fifo"
        ra.STATE_FILE = self.tmpdir / "source.state"
        ra.AUDIT_LOG_FILE = self.tmpdir / "audit.jsonl"
        ra.TOKEN_FILE = self.tmpdir / "admin_token"
        ra.TOKEN_FILE.write_text("test-token-123", encoding="utf-8")
        ra.FFMPEG_PROGRESS_FILE = self.tmpdir / "ffmpeg.progress"
        ra.SEEK_OFFSET_FILE = self.tmpdir / "seek_offset"
        ra.IDLE_FLAG = self.tmpdir / "idle.on"
        ra.STATE_FILE.write_text(f"folder|/media|/media/a.mp3|0|2|loop|{int(time.time())}\n", encoding="utf-8")

        self.srv = ra.RadioHTTPServer(("127.0.0.1", 0), ra.Handler)
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        self.thread.join(timeout=2)
        for k, v in self.orig.items():
            setattr(ra, k, v)
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _req(self, method: str, path: str, body: dict | None = None, auth: bool = True):
        data = json.dumps(body).encode("utf-8") if body is not None else None
        headers = {"Content-Type": "application/json"} if body is not None else {}
        if auth:
            headers["Authorization"] = "Bearer test-token-123"
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8"))

    def test_bridge_api_validation_status_np_and_audit(self):
        # 1) 未鉴权 401
        code, _ = self._req("POST", "/api/bridge", {"mode": "dj_eq"}, auth=False)
        self.assertEqual(code, 401)

        # 2) 非法参数 400
        code, _ = self._req("POST", "/api/bridge", {"mode": "bogus"})
        self.assertEqual(code, 400)
        code, _ = self._req("POST", "/api/bridge", {"duration": 25.0})
        self.assertEqual(code, 400)

        # 3) 正常热更新
        with patch.object(ra, "service_active", return_value=True):
            code, data = self._req("POST", "/api/bridge", {"mode": "dj_eq", "duration": 6.5, "spotify_bridge": False})
            self.assertEqual(code, 200)
            self.assertEqual(data["bridge"]["mode"], "dj_eq")
            self.assertEqual(data["bridge"]["duration"], 6.5)
            self.assertFalse(data["bridge"]["spotify_bridge"])

            # 写入模拟实时状态
            ra.BRIDGE_STATE_FILE.write_text(json.dumps({
                "state": "bridging",
                "bridging": True,
                "active_deck": "b",
                "standby_deck": "",
                "active_buf_sec": 5.2,
                "bridge_style": "dj_eq",
                "bridges_count": 3,
                "underruns": 0,
            }), encoding="utf-8")

            # 4) /api/status 合并配置与实时遥测
            code, st = self._req("GET", "/api/status")
            self.assertEqual(code, 200)
            self.assertEqual(st["bridge"]["mode"], "dj_eq")
            self.assertTrue(st["bridge"]["bridging"])
            self.assertEqual(st["bridge"]["bridges_count"], 3)

            # 5) /np 返回轻量 bridge 字段
            code, np_data = self._req("GET", "/np", auth=False)
            self.assertEqual(code, 200)
            self.assertEqual(np_data["bridge"], {"mode": "dj_eq", "duration": 6.5, "bridging": True})

        # 6) 审计日志已记录 action=bridge
        lines = [json.loads(x) for x in ra.AUDIT_LOG_FILE.read_text(encoding="utf-8").splitlines() if x.strip()]
        bridge_logs = [x for x in lines if x.get("action") == "bridge" and x.get("status") == "ok"]
        self.assertGreaterEqual(len(bridge_logs), 1)
        self.assertEqual(bridge_logs[-1]["category"], "audio")

    def test_progress_dynamic_buffer_compensation(self):
        now = time.time()
        ra.BRIDGE_STATE_FILE.write_text(json.dumps({"active_buf_sec": 6.0}), encoding="utf-8")
        ra.FFMPEG_PROGRESS_FILE.write_text("out_time_us=15000000\nprogress=continue\n", encoding="utf-8")
        os.utime(ra.FFMPEG_PROGRESS_FILE, (now, now))
        src = {"name": "folder", "dir": "/media", "file": "/media/a.mp3", "ts": int(now - 10)}
        prog = ra.compute_track_progress(src, is_paused=False, speed=1.0, now=now)
        # 已解码 15s - (6.0 + 0.14)s 缓冲 ≈ 8.86s
        self.assertAlmostEqual(prog["pos_sec"], 8.9, delta=0.4)
        self.assertTrue(prog["playing"])

    def test_server_radio_admin_byte_sync(self):
        p1 = Path(ROOT) / "radio-admin"
        p2 = Path(ROOT) / "server" / "radio-admin"
        self.assertEqual(p1.read_bytes(), p2.read_bytes())


if __name__ == "__main__":
    unittest.main()
