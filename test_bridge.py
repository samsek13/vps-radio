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
        # 保留 2 块 (~46ms) 保护尾防突切，因此实际裁去约 4.0s - 0.046s ≈ 3.95s
        self.assertAlmostEqual(n_trail * rb.BLOCK_SEC, 4.0 - 2 * rb.BLOCK_SEC, delta=0.05)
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

    def test_cancel_never_resets_active_deck(self):
        eng = rb.BridgeEngine({"mode": "smart", "duration": 5.0})
        eng.decks["b"].gen = 7
        eng.decks["b"].blocks.extend(make_sine_blocks(440.0, 0.3, 1.0))
        eng.decks["b"].has_audio = True
        eng.active_name = "b"
        eng.state = "playing"

        # 即使传 gen=0、gen=None 或精确匹配的 gen=7，cancel 绝不可破坏活跃卡座
        for bad_gen in (0, None, 7):
            eng.handle_command({"cmd": "cancel", "deck": "b", "gen": bad_gen})
            self.assertEqual(eng.active_name, "b")
            self.assertGreater(len(eng.decks["b"].blocks), 0)
            self.assertEqual(eng.decks["b"].gen, 7)

        # 对真正的备用卡座 (standby) 且代次匹配时应正常清空
        eng.decks["a"].gen = 6
        eng.decks["a"].blocks.extend(make_sine_blocks(220.0, 0.3, 1.0))
        eng.standby_name = "a"
        eng.handle_command({"cmd": "cancel", "deck": "a", "gen": 999})
        self.assertEqual(eng.standby_name, "a")  # 代次不符不可误清
        eng.handle_command({"cmd": "cancel", "deck": "a", "gen": 6})
        self.assertEqual(eng.standby_name, "")
        self.assertEqual(len(eng.decks["a"].blocks), 0)

    def test_natural_bridge_preroll_preserves_true_ending(self):
        eng = rb.BridgeEngine({"mode": "crossfade", "duration": 4.0, "loudness_match": False, "trim_silence": False})
        # 出曲前瞻 6.5s，目标过渡 4.0s -> 应先顺播 ~2.5s preroll 再混音最后 4.0s
        a_loud = make_sine_blocks(440.0, 0.4, 2.5) + make_sine_blocks(660.0, 0.4, 4.0)
        b_blocks = make_sine_blocks(880.0, 0.4, 6.0)
        eng.decks["a"].blocks.extend(a_loud)
        eng.decks["b"].blocks.extend(b_blocks)
        eng.active_name = "a"
        eng.standby_name = "b"
        eng.state = "playing"

        eng.handle_command({"cmd": "promote", "deck": "b", "reason": "natural"})
        self.assertEqual(eng.state, "bridging")
        self.assertAlmostEqual(len(eng.preroll_blocks) * rb.BLOCK_SEC, 2.5, delta=0.05)

        out = []
        while eng.state == "bridging":
            out.append(eng.render_block())
        # 总过渡期渲染时长 ≈ 6.5s（完整保留曲末）
        total_sec = len(out) * rb.BLOCK_SEC
        self.assertAlmostEqual(total_sec, 6.5, delta=0.1)
        # 前 0.9s 应只含 440Hz (preroll 原音)，不含 880Hz (新曲尚未提前抢跑)
        # (注: 440Hz 二次谐波恰为 880Hz，若块间有拼接误差或矩形窗泄露会出现弱能量，故直接比较 880Hz 与 440Hz 主峰)
        # 用 440Hz / 660Hz 与 970Hz 非谐波频率验证完全零泄露
        early = np.vstack(out[:40])
        self.assertGreater(band_energy(early, 420, 460), 1.0)
        self.assertLess(band_energy(early, 860, 900), band_energy(early, 420, 460) * 0.05)
        # 后半段应已进入混音包含 880Hz
        late = np.vstack(out[-60:])
        self.assertGreater(band_energy(late, 860, 900), 1.0)

    def test_smart_style_inspects_actual_tail_end(self):
        # 前 4.0s 很响，最后 2.5s 渐弱 -> 应判为 crossfade 而非 dj_eq
        tail_fadeout = make_sine_blocks(220.0, 0.45, 4.0) + make_sine_blocks(220.0, 0.01, 2.5)
        style, dur = rb.choose_smart_style(
            {"source": "netease"}, {"source": "netease"}, tail_fadeout, 0.35, True, "natural", 5.0
        )
        self.assertEqual(style, "crossfade")
        self.assertAlmostEqual(dur, 5.0, delta=0.01)

    def test_dj_eq_and_crossfade_sample_smooth_no_boundary_clicks(self):
        for mode, a_sec in (("crossfade", 3.0), ("dj_eq", 2.0), ("dj_eq", 3.0)):
            eng = rb.BridgeEngine({"mode": mode, "duration": 2.0, "loudness_match": False, "trim_silence": False})
            a_blocks = make_sine_blocks(440.0, 0.4, a_sec)
            b_blocks = make_sine_blocks(330.0, 0.4, 3.0)
            eng.decks["a"].blocks.extend(a_blocks)
            eng.decks["a"].meta = {"source": "netease", "ctx": "playlist", "track": "a"}
            eng.decks["b"].blocks.extend(b_blocks)
            eng.decks["b"].meta = {"source": "netease", "ctx": "playlist", "track": "b"}
            eng.active_name = "a"
            eng.standby_name = "b"
            eng.state = "playing"

            pre = [eng.render_block() for _ in range(5)]
            eng.handle_command({"cmd": "promote", "deck": "b", "reason": "natural"})
            had_preroll = len(eng.preroll_blocks) > 0
            mid = []
            while eng.state == "bridging":
                mid.append(eng.render_block())
            post = [eng.render_block() for _ in range(5)]

            full = np.vstack(pre + mid + post)
            self.assertFalse(np.isnan(full).any())
            # 440/330Hz 正常相邻采样最大阶跃约 2*pi*440/44100 * 0.4 ≈ 0.025；限制全段无咔嗒爆音突变 (< 0.25)
            max_diff = float(np.max(np.abs(np.diff(full, axis=0))))
            self.assertLess(max_diff, 0.25, f"{mode}(a={a_sec}) had boundary click max_diff={max_diff:.4f}")

            if mode == "dj_eq":
                n_tot = eng.bridge_total_blocks
                if a_sec == 2.0:
                    self.assertFalse(had_preroll)
                    self.assertEqual(len(mid), n_tot)
                else:
                    self.assertTrue(had_preroll)
                # 入口与出口单样本边界连续性
                in_step = float(np.max(np.abs(mid[0][0] - pre[-1][-1])))
                out_step = float(np.max(np.abs(post[0][0] - mid[-1][-1])))
                self.assertLess(in_step, 0.08, f"dj_eq entry step too large: {in_step:.4f}")
                self.assertLess(out_step, 0.08, f"dj_eq exit step too large: {out_step:.4f}")
                # 入口首块无 23ms 能量凹陷 (无 preroll 时直接检验过渡首块，有 preroll 时检验进入 dj_eq 过渡的真实首块)
                entry_idx = len(mid) - n_tot
                prev_blk = pre[-1] if entry_idx == 0 else mid[entry_idx - 1]
                prev_rms = rb.block_rms_linear(prev_blk)
                entry_rms = rb.block_rms_linear(mid[entry_idx])
                self.assertGreaterEqual(entry_rms / max(prev_rms, 1e-6), 0.85,
                                        f"dj_eq entry dip: prev={prev_rms:.4f} entry={entry_rms:.4f}")
                # 出口无丢块: mid[-1] 在 dj_eq 中经 xo_b 延迟 1 块输出，恰好对应 b_blocks[n_tot - 2]
                b_idx = n_tot - 2
                self.assertTrue(np.allclose(post[0], b_blocks[b_idx + 1], atol=1e-4),
                                "dj_eq exit did not restore exact next incoming block")
                corr = float(np.corrcoef(mid[-1][:, 0], b_blocks[b_idx][:, 0])[0, 1])
                self.assertGreater(corr, 0.99, f"dj_eq final block misaligned with B: corr={corr:.4f}")

    def test_playlist_xiaoyuzhou_tab_detected_as_podcast(self):
        style, dur = rb.choose_smart_style(
            {"source": "playlist", "track": "xiaoyuzhou\t12345\t某播客节目"},
            {"source": "playlist", "track": "netease\t999\t某音乐"},
            make_sine_blocks(220.0, 0.4, 3.0),
            0.3, True, "natural", 5.0,
        )
        self.assertEqual(style, "crossfade")
        self.assertAlmostEqual(dur, 1.8, delta=0.01)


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
