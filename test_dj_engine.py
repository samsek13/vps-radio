#!/usr/bin/env python3
"""test_dj_engine.py — 方案 1+2 全链路单元测试：MIR分析、Loop评分、过渡导演、Spool、RubberBand/WSOLA、3段Isolator、自循环、精准提升、SQLite排歌与管理API。"""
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
dj = SourceFileLoader("radio_dj_test_mod", os.path.join(ROOT, "radio-dj")).load_module()
rb = SourceFileLoader("radio_bridge_dj_test_mod", os.path.join(ROOT, "radio-bridge")).load_module()
ra = SourceFileLoader("radio_admin_dj_test_mod", os.path.join(ROOT, "radio-admin")).load_module()

SR = dj.SAMPLE_RATE


def _synth_kick(length: int, sr: int = SR) -> np.ndarray:
    t = np.arange(length, dtype=np.float32) / sr
    freq = 145.0 * np.exp(-t * 28.0) + 48.0
    phase = 2.0 * np.pi * np.cumsum(freq) / sr
    env = np.exp(-t * 14.0)
    return (0.85 * env * np.sin(phase)).astype(np.float32)


def _synth_snare(length: int, rng: np.random.Generator, sr: int = SR) -> np.ndarray:
    t = np.arange(length, dtype=np.float32) / sr
    noise = rng.standard_normal(length).astype(np.float32)
    env = np.exp(-t * 22.0)
    tone = np.sin(2.0 * np.pi * 210.0 * t).astype(np.float32) * np.exp(-t * 30.0)
    return (0.35 * noise * env + 0.25 * tone).astype(np.float32)


def _synth_hat(length: int, rng: np.random.Generator, sr: int = SR) -> np.ndarray:
    t = np.arange(length, dtype=np.float32) / sr
    noise = rng.standard_normal(length).astype(np.float32)
    hp = np.diff(noise, prepend=noise[0])
    return (0.14 * hp * np.exp(-t * 55.0)).astype(np.float32)


def make_house_track_pcm(
    bpm: float = 124.0,
    intro_beatless_sec: float = 12.0,
    drum_bars: int = 8,
    vocal_bars: int = 8,
    break_bars: int = 8,
    outro_bars: int = 4,
    key_root_hz: float = 220.0,  # A minor feel
) -> np.ndarray:
    """合成真实感多段立体声 House 曲目:
    [无鼓宽立体声氛围前奏] -> [强鼓进场] -> [中置人声主歌] -> [纯鼓+贝斯杀手级 Groove Break] -> [尾奏]
    """
    rng = np.random.default_rng(42)
    beat_sec = 60.0 / bpm
    bar_sec = 4.0 * beat_sec
    intro_n = int(round(intro_beatless_sec * SR))
    body_bars = drum_bars + vocal_bars + break_bars + outro_bars
    total_n = intro_n + int(round(body_bars * bar_sec * SR))
    out = np.zeros((total_n, 2), dtype=np.float32)

    # 1) 无鼓宽立体声氛围 Pad 前奏 (L/R 相位差大，低瞬态)
    if intro_n > 0:
        t = np.arange(intro_n, dtype=np.float32) / SR
        pad_l = 0.14 * (np.sin(2 * np.pi * key_root_hz * t) + 0.6 * np.sin(2 * np.pi * key_root_hz * 1.189 * t))
        pad_r = 0.14 * (np.sin(2 * np.pi * key_root_hz * t + 1.2) + 0.6 * np.sin(2 * np.pi * key_root_hz * 1.498 * t + 0.9))
        fade = np.minimum(1.0, t / 0.8)
        out[:intro_n, 0] += pad_l * fade
        out[:intro_n, 1] += pad_r * fade

    kick_w = _synth_kick(int(0.28 * SR))
    snare_w = _synth_snare(int(0.18 * SR), rng)
    hat_w = _synth_hat(int(0.08 * SR), rng)

    # 2) 主体段落
    for bi in range(body_bars):
        b_start = intro_n + int(round(bi * bar_sec * SR))
        b_end = min(total_n, intro_n + int(round((bi + 1) * bar_sec * SR)))
        if b_end <= b_start:
            continue
        seg_len = b_end - b_start
        t = np.arange(seg_len, dtype=np.float32) / SR
        is_drum = bi < drum_bars
        is_vocal = drum_bars <= bi < (drum_bars + vocal_bars)
        is_break = (drum_bars + vocal_bars) <= bi < (drum_bars + vocal_bars + break_bars)

        # 四四拍底鼓 + 反拍军鼓 + 八分踩镲
        for beat in range(4):
            pos = b_start + int(round(beat * beat_sec * SR))
            kl = min(len(kick_w), total_n - pos)
            if kl > 0:
                out[pos:pos + kl, 0] += kick_w[:kl]
                out[pos:pos + kl, 1] += kick_w[:kl]
            if beat in (1, 3):
                sl = min(len(snare_w), total_n - pos)
                if sl > 0:
                    out[pos:pos + sl, 0] += snare_w[:sl]
                    out[pos:pos + sl, 1] += snare_w[:sl]
            for sub in (0.0, 0.5):
                hp = b_start + int(round((beat + sub) * beat_sec * SR))
                hl = min(len(hat_w), total_n - hp)
                if hl > 0:
                    gain_h = 1.0 if (is_break or sub == 0.5) else 0.7
                    out[hp:hp + hl, 0] += hat_w[:hl] * gain_h
                    out[hp:hp + hl, 1] += hat_w[:hl] * gain_h

        # 轻微律动贝斯 (保持统一小调和声)
        bass = 0.16 * np.sin(2 * np.pi * (key_root_hz * 0.25) * t) * (0.55 + 0.45 * np.sin(2 * np.pi * (bpm / 60.0) * t))
        out[b_start:b_end, 0] += bass
        out[b_start:b_end, 1] += bass

        # 主歌段加入强中置模拟人声 (音节起伏 4.5Hz, 450-1600Hz)
        if is_vocal:
            syl = 0.5 + 0.5 * np.sin(2 * np.pi * 4.5 * t + bi * 0.7)
            vox = 0.34 * syl * (
                np.sin(2 * np.pi * 520.0 * t)
                + 0.7 * np.sin(2 * np.pi * 1040.0 * t)
                + 0.4 * np.sin(2 * np.pi * 1560.0 * t)
            )
            out[b_start:b_end, 0] += vox
            out[b_start:b_end, 1] += vox
        elif is_break:
            # 杀手级 Groove Break: 干净无主唱、清脆立体声切分打击乐和微弱 Stab
            stab = 0.08 * np.sin(2 * np.pi * key_root_hz * t) * np.exp(-((t % (beat_sec * 0.75)) * 12.0))
            out[b_start:b_end, 0] += stab
            out[b_start:b_end, 1] += stab * 0.9
        elif is_drum:
            # 稳定纯鼓进场
            pass

    return np.clip(out, -0.95, 0.95).astype(np.float32)


def make_podcast_like_pcm(duration_sec: float = 20.0) -> np.ndarray:
    """模拟无固定节拍的播客/口播语音。"""
    rng = np.random.default_rng(7)
    n = int(round(duration_sec * SR))
    t = np.arange(n, dtype=np.float32) / SR
    # 不规则停顿和起伏的中置共振峰音调
    env = np.zeros(n, dtype=np.float32)
    pos = 0
    while pos < n:
        on_len = int(rng.uniform(0.18, 0.85) * SR)
        off_len = int(rng.uniform(0.08, 0.45) * SR)
        e = min(n, pos + on_len)
        env[pos:e] = 0.5 + 0.5 * np.sin(np.linspace(0, np.pi, e - pos, dtype=np.float32))
        pos = e + off_len
    f0 = 185.0 + 35.0 * np.sin(2 * np.pi * 0.6 * t)
    sig = env * 0.30 * (np.sin(2 * np.pi * f0 * t) + 0.5 * np.sin(2 * np.pi * 2.4 * f0 * t))
    sig += rng.standard_normal(n).astype(np.float32) * 0.01 * env
    return np.column_stack((sig, sig)).astype(np.float32)


def band_energy(sig: np.ndarray, lo_hz: float, hi_hz: float) -> float:
    mono = np.mean(sig, axis=1)
    spec = np.abs(np.fft.rfft(mono))
    freqs = np.fft.rfftfreq(len(mono), d=1.0 / SR)
    mask = (freqs >= lo_hz) & (freqs <= hi_hz)
    return float(np.sqrt(np.mean(np.square(spec[mask])))) if np.any(mask) else 0.0


class TestRadioDJMIR(unittest.TestCase):
    def test_analyze_house_track_detects_bpm_intro_key_and_vocal_free_loop(self):
        pcm = make_house_track_pcm(bpm=124.0, intro_beatless_sec=12.0, drum_bars=8, vocal_bars=8, break_bars=8, outro_bars=4)
        prof = dj.analyze_pcm_array(pcm, SR, track_key="test:house124", source="netease", title="House 124")
        self.assertTrue(prof["rhythmic"])
        self.assertAlmostEqual(prof["bpm"], 124.0, delta=1.5)
        self.assertGreater(prof["beat_conf"], 0.45)
        self.assertTrue(prof["camelot"].endswith(("A", "B")))
        # 应准确检测到 ~12s 无鼓前奏
        self.assertIn(prof["intro_type"], ("beatless_ambient", "beatless_melodic"))
        self.assertAlmostEqual(prof["first_kick_sec"], 12.0, delta=2.2)
        # LUFS 应在合理响度范围
        self.assertGreater(prof["lufs"], -30.0)
        self.assertLess(prof["lufs"], 0.0)
        # 至少应给出 intro/outro loop 之一
        self.assertTrue(prof["outro_loop"] is not None or prof["intro_loop"] is not None)
        # 若检测到曲中杀手级鼓点自循环，必须避开高人声段 (约 27.5s~43s)
        for lp in prof["mid_groove_loops"]:
            self.assertGreaterEqual(lp["score"], 0.72)
            self.assertGreaterEqual(lp["vocal_free"], 0.45)

    def test_podcast_rejected_as_non_rhythmic(self):
        pcm = make_podcast_like_pcm(20.0)
        prof = dj.analyze_pcm_array(pcm, SR, track_key="xiaoyuzhou:ep1", source="xiaoyuzhou", title="Talk Show")
        self.assertTrue(prof["is_podcast"])
        self.assertFalse(prof["rhythmic"])
        self.assertEqual(prof["mid_groove_loops"], [])

    def test_transition_director_all_branches(self):
        base_a = {
            "source": "netease", "duration_sec": 180.0, "sample_rate": SR, "total_samples": 180 * SR,
            "is_podcast": False, "rhythmic": True, "bpm": 124.0, "camelot": "8A",
            "intro_type": "drum_intro", "outro_type": "drum_outro",
            "first_audio_sec": 0.0, "first_kick_sec": 0.0, "first_kick_sample": 0,
            "mix_out_sec": 168.0, "mix_out_sample": 168 * SR,
            "outro_loop": {"start_sample": 160 * SR, "end_sample": 168 * SR, "duration_sec": 8.0, "bars": 4},
            "bars": [{"s": 160, "e": 176, "v": 0.1}],
        }
        # 1) B 为长氛围无鼓前奏 (中度兼容调性, 不适合叠和弦) -> skip_to_drum
        b_ambient = dict(
            base_a, bpm=126.0, camelot="6A", intro_type="beatless_ambient",
            first_audio_sec=0.0, first_kick_sec=22.0, first_kick_sample=22 * SR,
        )
        p_skip = dj.plan_transition(base_a, b_ambient, {"intro_skip": "auto", "beatmatch": True, "duration": 8.0})
        self.assertEqual(p_skip["style"], "dj_beatmatch")
        self.assertEqual(p_skip["intro_action"], "skip_to_drum")
        self.assertEqual(p_skip["in_cue_sample"], 22 * SR)

        # 2) B 为短调性兼容无鼓前奏 -> layer_intro 保留前奏叠轨 Drop-in
        b_layer = dict(
            base_a, bpm=124.5, camelot="9A", intro_type="beatless_melodic",
            first_audio_sec=0.0, first_kick_sec=10.0, first_kick_sample=10 * SR,
        )
        p_layer = dj.plan_transition(base_a, b_layer, {"intro_skip": "auto", "beatmatch": True, "duration": 8.0})
        self.assertEqual(p_layer["style"], "dj_beatmatch")
        self.assertEqual(p_layer["intro_action"], "layer_intro")
        self.assertGreater(p_layer["bass_swap_pos"], 0.8)

        # 3) 跨速 B 为无鼓前奏 -> 保留前奏走 BPM 同步 echo
        b_far = dict(
            base_a, bpm=92.0, camelot="2B", intro_type="beatless_ambient",
            first_audio_sec=0.0, first_kick_sec=12.0, first_kick_sample=12 * SR,
        )
        p_echo = dj.plan_transition(base_a, b_far, {"intro_skip": "auto", "beatmatch": True, "duration": 8.0})
        self.assertEqual(p_echo["style"], "echo")
        self.assertEqual(p_echo["intro_action"], "keep_intro")

        # 4) 倍频匹配 70 BPM <-> 140 BPM
        a_140 = dict(base_a, bpm=140.0)
        b_70 = dict(base_a, bpm=70.0, intro_type="drum_intro", first_kick_sec=0.0)
        p_half = dj.plan_transition(a_140, b_70, {"beatmatch": True, "duration": 8.0})
        self.assertEqual(p_half["style"], "dj_beatmatch")
        self.assertEqual(p_half["bpm_b_mult"], 2.0)

        # 5) 尾奏剩余不足 -> 自动挂载 A outro_loop 当跑道
        a_short_tail = dict(base_a, mix_out_sample=178 * SR, total_samples=180 * SR)
        b_norm = dict(base_a, bpm=124.0, intro_type="drum_intro", first_kick_sec=0.0)
        p_runway = dj.plan_transition(a_short_tail, b_norm, {"self_loop": "auto", "beatmatch": True, "duration": 8.0})
        self.assertTrue(p_runway["use_outro_loop_a"])
        self.assertIsNotNone(p_runway["outro_loop_a"])

        # 6) 播客 -> 1.8s 短淡
        pod_b = dict(base_a, is_podcast=True, source="xiaoyuzhou")
        p_pod = dj.plan_transition(base_a, pod_b, {"duration": 10.0})
        self.assertEqual(p_pod["style"], "crossfade")
        self.assertAlmostEqual(p_pod["overlap_samples"] / SR, 1.8, delta=0.05)

    def test_sqlite_cache_and_pick_next(self):
        with tempfile.TemporaryDirectory(prefix="dj_cache_test_") as td:
            db = Path(td) / "dj.sqlite"
            cache = dj.DJCache(db)
            cache.put("a:1", {"version": dj.PROFILE_VERSION, "bpm": 124.0, "camelot": "8A", "energy_db": -10.0, "rhythmic": True})
            cache.put("b:far", {"version": dj.PROFILE_VERSION, "bpm": 90.0, "camelot": "2B", "energy_db": -18.0, "rhythmic": True})
            cache.put("b:best", {"version": dj.PROFILE_VERSION, "bpm": 125.0, "camelot": "9A", "energy_db": -10.5, "rhythmic": True})
            cache.put("b:half", {"version": dj.PROFILE_VERSION, "bpm": 63.5, "camelot": "10A", "energy_db": -11.0, "rhythmic": True})
            self.assertEqual(cache.stats()["total"], 4)

            pick = cache.pick_next("a:1", ["b:far", "b:best", "b:half"])
            self.assertTrue(pick["matched"])
            self.assertEqual(pick["index"], 1)  # b:best 原速+相邻调+相近能量最优

            # 只含半速曲仍可倍频匹配
            pick2 = cache.pick_next("a:1", ["b:far", "b:half"])
            self.assertEqual(pick2["index"], 1)

    def test_fractional_bpm_accuracy_no_123_quantization(self):
        # 根治旧版整数帧中位数把 120.2~126 BPM 全量化成 123.05 BPM 的问题
        for true_bpm in (121.3, 124.7, 126.4):
            pcm = make_house_track_pcm(bpm=true_bpm, intro_beatless_sec=0.0, drum_bars=12, vocal_bars=4, break_bars=8, outro_bars=4)
            prof = dj.analyze_pcm_array(pcm, SR, track_key=f"test:bpm_{true_bpm}", source="netease")
            self.assertTrue(prof["rhythmic"])
            self.assertAlmostEqual(prof["bpm"], true_bpm, delta=0.25, msg=f"expected {true_bpm}, got {prof['bpm']}")

    def test_two_thirds_subharmonic_correction(self):
        # 构造 121 BPM 带强反拍与 3 拍切分律动，验证不被误判成 ~80.7 BPM
        true_bpm = 121.0
        beat_sec = 60.0 / true_bpm
        dur_sec = 32.0
        n = int(dur_sec * SR)
        sig = np.zeros((n, 2), dtype=np.float32)
        kick_w = _synth_kick(int(0.22 * SR))
        rng = np.random.default_rng(99)
        hat_w = _synth_hat(int(0.06 * SR), rng)
        n_beats = int(dur_sec / beat_sec)
        for bi in range(n_beats):
            pos = int(round(bi * beat_sec * SR))
            kl = min(len(kick_w), n - pos)
            if kl > 0:
                # 强调 3 拍分组诱发 2/3 次谐波陷阱
                g = 1.0 if (bi % 3 == 0) else 0.72
                sig[pos:pos + kl, 0] += kick_w[:kl] * g
                sig[pos:pos + kl, 1] += kick_w[:kl] * g
            hpos = pos + int(round(0.5 * beat_sec * SR))
            hl = min(len(hat_w), n - hpos)
            if hl > 0:
                sig[hpos:hpos + hl, 0] += hat_w[:hl]
                sig[hpos:hpos + hl, 1] += hat_w[:hl]
        prof = dj.analyze_pcm_array(np.clip(sig, -0.95, 0.95), SR, track_key="test:subharm")
        self.assertTrue(prof["rhythmic"])
        self.assertAlmostEqual(prof["bpm"], true_bpm, delta=0.5, msg=f"got subharmonic bpm={prof['bpm']}")

    def test_long_track_dual_window_head_tail_analysis(self):
        # 构造 315s PCM 文件: 前 295s 124.2 BPM 强鼓，最后 20s 静音氛围尾奏
        with tempfile.TemporaryDirectory(prefix="dj_dual_win_") as td:
            pcm_path = Path(td) / "long_mix.pcm"
            bpm = 124.2
            beat_sec = 60.0 / bpm
            kick_w = _synth_kick(int(0.24 * SR))
            # 分块写入 315s s16le 立体声 (控制测试自身内存)
            total_sec = 315
            drum_end_sec = 295
            with open(pcm_path, "wb") as f:
                beat_period_s = int(round(beat_sec * SR))
                cursor = 0
                for sec in range(total_sec):
                    blk = np.zeros((SR, 2), dtype=np.float32)
                    if sec < drum_end_sec:
                        local_p = (-cursor) % beat_period_s
                        while local_p < SR:
                            kl = min(len(kick_w), SR - local_p)
                            blk[local_p:local_p + kl, 0] += kick_w[:kl]
                            blk[local_p:local_p + kl, 1] += kick_w[:kl]
                            local_p += beat_period_s
                    else:
                        t = np.arange(SR, dtype=np.float32) / SR
                        pad = 0.06 * np.sin(2 * np.pi * 220.0 * (sec + t))
                        blk[:, 0] = pad
                        blk[:, 1] = pad
                    pcm_i16 = (np.clip(blk, -0.99, 0.99) * 32767.0).astype("<i2")
                    f.write(pcm_i16.tobytes())
                    cursor += SR

            prof = dj.analyze_pcm_file(pcm_path, track_key="test:long315")
            self.assertTrue(prof.get("dual_window"))
            self.assertEqual(prof["version"], dj.PROFILE_VERSION)
            self.assertAlmostEqual(prof["duration_sec"], 315.0, delta=0.5)
            self.assertAlmostEqual(prof["bpm"], 124.2, delta=0.4)
            # 尾部鼓点退出应在 ~295s 附近
            self.assertGreater(prof["drum_exit_sec"], 288.0)
            self.assertLess(prof["drum_exit_sec"], 302.0)
            self.assertGreater(prof["mix_out_sec"], 275.0)
            self.assertLess(prof["mix_out_sec"], 298.0)

    def test_old_profile_version_cache_invalidated(self):
        with tempfile.TemporaryDirectory(prefix="dj_ver_test_") as td:
            cache = dj.DJCache(Path(td) / "dj.sqlite")
            cache.put("old:1", {"version": 1, "bpm": 123.05, "camelot": "7A", "rhythmic": True})
            self.assertIsNone(cache.get("old:1"))
            cache.put("old:2", {"version": 2, "bpm": 166.67, "camelot": "4A", "rhythmic": True})
            self.assertIsNone(cache.get("old:2"))
            self.assertEqual(dj.PROFILE_VERSION, 3)
            cache.put("new:2", {"version": dj.PROFILE_VERSION, "bpm": 124.73, "camelot": "8A", "rhythmic": True})
            hit = cache.get("new:2")
            self.assertIsNotNone(hit)
            self.assertEqual(hit["bpm"], 124.73)

    def test_beatless_outro_skipped_in_echo_fallback(self):
        # 复现线上 Jukebox: A 有 30s 无鼓尾奏, B 跨速 -> Echo 切点必须落在鼓点退出前，绝不放完尾奏
        sr = SR
        bars = [{"s": 4.0 * i * 0.484, "e": 4.0 * (i + 1) * 0.484, "v": 0.1, "db": -12.0 if i < 15 else -50.0} for i in range(30)]
        pa = {
            "source": "netease", "duration_sec": 60.0, "sample_rate": sr, "total_samples": 60 * sr,
            "is_podcast": False, "rhythmic": True, "bpm": 123.0, "camelot": "6A",
            "intro_type": "drum_intro", "outro_type": "beatless_outro",
            "first_audio_sec": 0.0, "first_kick_sec": 0.0, "first_kick_sample": 0,
            "drum_exit_sec": 30.0, "mix_out_sec": 22.0, "mix_out_sample": 22 * sr,
            "outro_loop": None, "bars": bars,
        }
        pb = dict(
            pa, bpm=160.0, camelot="8B", intro_type="beatless_ambient",
            first_audio_sec=0.0, first_kick_sec=20.0, first_kick_sample=20 * sr, outro_type="drum_outro",
        )
        plan = dj.plan_transition(pa, pb, {"mode": "dj", "duration": 8.0, "intro_skip": "auto", "beatmatch": True})
        self.assertEqual(plan["style"], "echo")
        self.assertLessEqual(plan["out_cue_sample"] / sr, 29.0, plan)
        self.assertGreaterEqual(plan["out_cue_sample"] / sr, 20.0, plan)
        self.assertIn("无鼓尾奏", plan["reason_text"])
        # B 自带 20s 无鼓前奏 + 跨速: 保留前奏走 Echo (设计内行为), 但 A 的尾奏已被跳过
        self.assertEqual(plan["intro_action"], "keep_intro")

        # A 尾部有静音: 即使是 drum_outro 也不在静音里做 Echo; B 带鼓开场直接落在首个鼓点
        pa2 = dict(pa, outro_type="drum_outro", drum_exit_sec=54.0, mix_out_sec=46.0, mix_out_sample=46 * sr)
        pb2 = dict(pb, intro_type="drum_intro", first_audio_sec=0.0, first_kick_sec=0.3, first_kick_sample=int(0.3 * sr))
        plan2 = dj.plan_transition(pa2, pb2, {"mode": "dj", "duration": 8.0, "beatmatch": True})
        self.assertEqual(plan2["style"], "echo")
        self.assertLessEqual(plan2["out_cue_sample"] / sr, 54.0)
        self.assertEqual(plan2["in_cue_sample"], int(0.3 * sr))

    def _make_pattern_track(self, bpm: float, dur_sec: float, kick_steps, snare_steps, hat_every: int = 2) -> np.ndarray:
        rng = np.random.default_rng(7)
        n = int(dur_sec * SR)
        sig = np.zeros((n, 2), dtype=np.float32)
        step_sec = 60.0 / bpm / 4.0
        kick_w = _synth_kick(int(0.20 * SR))
        snare_w = _synth_snare(int(0.15 * SR), rng)
        hat_w = _synth_hat(int(0.05 * SR), rng)
        n_steps = int(dur_sec / step_sec)
        for si in range(n_steps):
            pos = int(round(si * step_sec * SR))
            s16 = si % 16
            if s16 in kick_steps:
                kl = min(len(kick_w), n - pos)
                if kl > 0:
                    sig[pos:pos + kl] += kick_w[:kl, None]
            if s16 in snare_steps:
                sl = min(len(snare_w), n - pos)
                if sl > 0:
                    sig[pos:pos + sl] += snare_w[:sl, None]
            if hat_every > 0 and si % hat_every == 0:
                hl = min(len(hat_w), n - pos)
                if hl > 0:
                    sig[pos:pos + hl] += hat_w[:hl, None]
        return np.clip(sig, -0.95, 0.95)

    def test_broken_beat_332_125bpm_and_real_170bpm_dnb(self):
        # 3-3-2 破碎节拍 125 BPM 不得被误判成 166.67 / 83.33
        pcm_bb = self._make_pattern_track(125.0, 40.0, kick_steps={0, 3, 6, 10, 12}, snare_steps={4, 12}, hat_every=2)
        prof_bb = dj.analyze_pcm_array(pcm_bb, SR, track_key="test:bb125")
        self.assertTrue(prof_bb["rhythmic"])
        self.assertAlmostEqual(prof_bb["bpm"], 125.0, delta=0.8, msg=f"broken-beat misdetected as {prof_bb['bpm']}")
        # 真实 170 BPM DnB: 4/3 防护不得把它误纠正到 127.5 (或 ~125); 仅允许真速度及其谐波 (170 / 113.33 / 85)
        pcm_dnb = self._make_pattern_track(170.0, 40.0, kick_steps={0, 10}, snare_steps={4, 12}, hat_every=2)
        prof_dnb = dj.analyze_pcm_array(pcm_dnb, SR, track_key="test:dnb170")
        self.assertTrue(prof_dnb["rhythmic"])
        self.assertTrue(
            any(abs(prof_dnb["bpm"] - c) <= 1.2 for c in (170.0, 113.33, 85.0)),
            f"DnB misdetected as {prof_dnb['bpm']}",
        )


class TestBridgeDJComponents(unittest.TestCase):
    def test_deck_spool_seek_and_seamless_loop(self):
        with tempfile.TemporaryDirectory(prefix="spool_test_") as td:
            sp = rb.DeckSpool("a", 1, max_bytes=10 * 1024 * 1024, spool_dir=td)
            self.assertTrue(sp.open_file())
            n_sec = 4
            t = np.arange(n_sec * SR, dtype=np.float64) / SR
            wave = (0.4 * np.sin(2.0 * np.pi * 440.0 * t)).astype(np.float32)
            stereo = np.column_stack((wave, wave))
            for i in range(0, len(stereo) - rb.BLOCK_SAMPLES, rb.BLOCK_SAMPLES):
                self.assertTrue(sp.append_block(stereo[i:i + rb.BLOCK_SAMPLES]))

            # 随机 seek
            sp.seek_sample(SR * 2)
            self.assertAlmostEqual(sp.pos_sec(), 2.0, delta=0.01)

            # 无缝 loop 回跳零爆音
            ls = int(SR * 1.0)
            le = int(SR * 1.5)
            sp.seek_sample(le - 1500)
            b1, w1 = sp.read_looped(ls, le, rb.BLOCK_SAMPLES)
            b2, w2 = sp.read_looped(ls, le, rb.BLOCK_SAMPLES)
            self.assertTrue(w1 or w2)
            full = np.vstack([b1, b2])
            self.assertFalse(np.isnan(full).any())
            self.assertLess(float(np.max(np.abs(np.diff(full, axis=0)))), 0.25)
            sp_path = sp.path
            sp.close_and_unlink()
            self.assertFalse(os.path.exists(sp_path))

    def test_stretcher_changes_tempo_cleanly(self):
        stretcher = rb.create_stretcher(SR, rb.BLOCK_SAMPLES)
        try:
            # 构造 4s 440Hz 输入
            t = np.arange(4 * SR, dtype=np.float64) / SR
            src = np.column_stack((0.4 * np.sin(2 * np.pi * 440.0 * t), 0.4 * np.sin(2 * np.pi * 440.0 * t))).astype(np.float32)
            idx = {"p": 0}

            def feed():
                if idx["p"] + rb.BLOCK_SAMPLES > len(src):
                    return None
                blk = src[idx["p"]:idx["p"] + rb.BLOCK_SAMPLES]
                idx["p"] += rb.BLOCK_SAMPLES
                return blk

            outs = [stretcher.pull_block(feed, time_ratio=1.05) for _ in range(40)]
            full = np.vstack(outs)
            self.assertFalse(np.isnan(full).any())
            self.assertGreater(rb.block_rms_linear(full[len(full) // 2:]), 0.1)
        finally:
            stretcher.close()

    def test_3band_isolator_and_bpm_echo(self):
        iso = rb.FFT3BandIsolator()
        t = np.arange(rb.BLOCK_SAMPLES * 20, dtype=np.float64) / SR
        # 80Hz (low) + 1000Hz (mid) + 6000Hz (high)
        mix = (
            0.35 * np.sin(2 * np.pi * 80.0 * t)
            + 0.35 * np.sin(2 * np.pi * 1000.0 * t)
            + 0.35 * np.sin(2 * np.pi * 6000.0 * t)
        ).astype(np.float32)
        stereo = np.column_stack((mix, mix))
        # 只保留低频段
        outs = []
        for i in range(20):
            blk = stereo[i * rb.BLOCK_SAMPLES:(i + 1) * rb.BLOCK_SAMPLES]
            outs.append(iso.process_weighted(blk, low_gain=1.0, mid_gain=0.0, high_gain=0.0))
        low_only = np.vstack(outs[4:])
        self.assertGreater(band_energy(low_only, 70, 90), band_energy(low_only, 950, 1050) * 5.0)
        self.assertGreater(band_energy(low_only, 70, 90), band_energy(low_only, 5900, 6100) * 5.0)

        # BPM 同步回声延迟验证 (100 BPM => beat=0.6s => L=0.45s, R=0.60s)
        echo = rb.StereoDubEcho()
        echo.set_bpm(100.0)
        self.assertAlmostEqual(echo.delay_l / SR, 0.45, delta=0.01)
        self.assertAlmostEqual(echo.delay_r / SR, 0.60, delta=0.01)

    def test_auto_promote_and_mid_groove_self_loop_execution(self):
        with tempfile.TemporaryDirectory(prefix="dj_eng_e2e_") as td:
            eng = rb.BridgeEngine({"mode": "dj", "duration": 6.0, "intro_skip": "auto", "self_loop": "auto", "beatmatch": True, "loudness_match": False})
            # 准备 A (12s 音频, 4s~6s 自循环 1 遍, 9s 精确自动提升) & B (12s 音频, 3s 跳过无鼓前奏)
            t = np.arange(12 * SR, dtype=np.float64) / SR
            wa = np.column_stack((0.35 * np.sin(2 * np.pi * 220 * t), 0.35 * np.sin(2 * np.pi * 220 * t))).astype(np.float32)
            wb = np.column_stack((0.35 * np.sin(2 * np.pi * 440 * t), 0.35 * np.sin(2 * np.pi * 440 * t))).astype(np.float32)

            da, db = eng.decks["a"], eng.decks["b"]
            da.gen = 10
            db.gen = 11
            da.spool = rb.DeckSpool("a", 10, max_bytes=10 * 1024 * 1024, spool_dir=td)
            db.spool = rb.DeckSpool("b", 11, max_bytes=10 * 1024 * 1024, spool_dir=td)
            da.spool.open_file()
            db.spool.open_file()
            for i in range(0, len(wa) - rb.BLOCK_SAMPLES, rb.BLOCK_SAMPLES):
                da.spool.append_block(wa[i:i + rb.BLOCK_SAMPLES])
                db.spool.append_block(wb[i:i + rb.BLOCK_SAMPLES])
            da.eof = True
            db.eof = True
            da.meta = {"source": "netease", "ctx": "playlist", "track": "10 A"}
            db.meta = {"source": "netease", "ctx": "playlist", "track": "11 B"}
            da.profile = {
                "rhythmic": True, "is_podcast": False, "duration_sec": 12.0, "bpm": 120.0, "camelot": "8A",
                "mid_groove_loops": [{
                    "start_sample": int(2.0 * SR), "end_sample": int(3.0 * SR),
                    "start_sec": 2.0, "end_sec": 3.0, "bars": 2, "score": 0.85, "recommended_repeats": 1,
                }],
            }
            eng.active_name = "a"
            eng.standby_name = "b"
            eng.state = "playing"
            eng.planned_pair = (10, 11)
            eng.planned_transition = {
                "style": "dj_beatmatch", "intro_action": "skip_to_drum",
                "out_cue_sample": int(14.5 * SR),  # 先让自循环跑完再测试提升
                "in_cue_sample": int(3.0 * SR),
                "overlap_samples": int(2.0 * SR), "overlap_beats": 4,
                "stretch_ratio_b_start": 1.0, "bass_swap_pos": 0.5,
                "vocal_duck_a": False, "vocal_duck_b": False,
                "bpm_a": 120.0, "bpm_b": 120.0, "reason_text": "test skip_to_drum",
            }

            saw_loop = False
            for _ in range(int(5.5 / rb.BLOCK_SEC)):
                blk = eng.render_block()
                self.assertFalse(np.isnan(blk).any())
                if da.loop_state is not None:
                    saw_loop = True
            self.assertTrue(saw_loop)
            self.assertTrue(da.mid_loop_done)

            # 调整 out_cue_sample 到当前游标，验证样本级精准自动提升与 promote_ack 幂等性
            eng.planned_transition["out_cue_sample"] = da.spool.read_cursor
            eng.render_block()
            self.assertEqual(eng.active_name, "b")
            self.assertEqual(eng.auto_promoted_deck, "b")
            self.assertEqual(eng.auto_promoted_gen, 11)
            self.assertEqual(eng.state, "bridging")
            self.assertAlmostEqual(db.spool.pos_sec(), 3.0, delta=0.1)

            # promote_ack 应清空标记但不打断正在进行的混音
            eng.handle_command({"cmd": "promote_ack", "deck": "b", "gen": 11})
            self.assertEqual(eng.auto_promoted_gen, 0)
            self.assertEqual(eng.state, "bridging")
            while eng.state == "bridging":
                eng.render_block()
            self.assertEqual(eng.bridges_count, 1)
            self.assertEqual(eng.last_bridge["intro_action"], "skip_to_drum")
            da.reset()
            db.reset()

    def test_replan_on_full_analysis_mix_out_state_and_late_cue_guard(self):
        def fill(deck, name, gen, sec, td):
            deck.gen = gen
            deck.spool = rb.DeckSpool(name, gen, max_bytes=20 * 1024 * 1024, spool_dir=td)
            deck.spool.open_file()
            t = np.arange(sec * SR, dtype=np.float64) / SR
            w = (0.2 * np.sin(2 * np.pi * 220.0 * t)).astype(np.float32)
            st = np.column_stack((w, w))
            for i in range(0, len(st) - rb.BLOCK_SAMPLES, rb.BLOCK_SAMPLES):
                deck.spool.append_block(st[i:i + rb.BLOCK_SAMPLES])
            deck.eof = True
            deck.analysis_attempts = 2

        pa = {
            "source": "netease", "duration_sec": 30.0, "sample_rate": SR, "total_samples": 30 * SR,
            "is_podcast": False, "rhythmic": True, "bpm": 124.0, "camelot": "8A", "lufs": -14.0,
            "intro_type": "drum_intro", "outro_type": "drum_outro",
            "first_audio_sec": 0.0, "first_kick_sec": 0.0, "first_kick_sample": 0,
            "drum_exit_sec": 29.0, "mix_out_sec": 10.0, "mix_out_sample": 10 * SR,
            "outro_loop": None,
            "bars": [{"s": 18.0, "e": 22.0, "v": 0.1, "db": -12.0}, {"s": 22.0, "e": 26.0, "v": 0.1, "db": -12.0}, {"s": 26.0, "e": 30.0, "v": 0.1, "db": -12.0}],
        }
        pb = dict(pa, bpm=125.0, camelot="9A", mix_out_sec=20.0, mix_out_sample=20 * SR)
        with tempfile.TemporaryDirectory(prefix="dj_replan_") as td:
            eng = rb.BridgeEngine({"mode": "dj", "duration": 6.0, "beatmatch": True, "loudness_match": False})
            da, db = eng.decks["a"], eng.decks["b"]
            fill(da, "a", 31, 30, td)
            fill(db, "b", 32, 30, td)
            da.meta = {"source": "netease", "ctx": "playlist", "track": "31 A"}
            db.meta = {"source": "netease", "ctx": "playlist", "track": "32 B"}
            da.profile = dict(pa)
            db.profile = dict(pb)
            da.analyzed_full = False
            db.analyzed_full = True
            eng.active_name, eng.standby_name, eng.state = "a", "b", "playing"

            # mix_out 遥测: 未全曲分析时不暴露
            self.assertIsNone(eng.get_state_dict()["active_to_mix_out_sec"])

            # 首次规划 + 全曲分析升级后重规划
            eng._tick_dj_analysis()
            self.assertEqual(eng.planned_pair, (31, 32))
            self.assertEqual(eng.planned_full_flags, (False, True))
            self.assertEqual(eng.planned_transition["out_cue_sample"], 10 * SR)
            eng.planned_transition = {"style": "stale", "out_cue_sample": 10 * SR}
            eng._tick_dj_analysis()
            self.assertEqual(eng.planned_transition["style"], "stale")  # 无状态变化不重规划
            da.analyzed_full = True
            eng._tick_dj_analysis()
            self.assertEqual(eng.planned_full_flags, (True, True))
            self.assertEqual(eng.planned_transition["style"], "dj_beatmatch")

            st0 = eng.get_state_dict()
            self.assertAlmostEqual(st0["active_mix_out_sec"], 10.0, delta=0.01)
            self.assertAlmostEqual(st0["active_to_mix_out_sec"], 10.0, delta=0.05)

            # 晚到保护 1: 游标已过 out_cue (20s) 但仍在鼓点段 -> 前推到下一小节首拍 (22s)
            da.spool.seek_sample(20 * SR)
            eng.planned_pair = (0, 0)
            eng._tick_dj_analysis()
            self.assertEqual(eng.planned_transition["out_cue_sample"], 22 * SR)
            # 晚到保护 2: 游标已进入鼓点退出区 (27s >= 29s-4s=25s) -> 立即干净过渡
            da.spool.seek_sample(27 * SR)
            eng.planned_pair = (0, 0)
            eng._tick_dj_analysis()
            self.assertEqual(eng.planned_transition["out_cue_sample"], da.spool.read_cursor)

            # delta_a 补偿仅限亚块级: 游标晚于 out_cue 5s 时绝不把 B 入点平移 5s
            eng.planned_transition = {
                "style": "dj_beatmatch", "intro_action": "normal",
                "out_cue_sample": 22 * SR, "in_cue_sample": 3 * SR,
                "overlap_samples": int(2.0 * SR), "overlap_beats": 4,
                "stretch_ratio_b_start": 1.0, "bass_swap_pos": 0.5,
                "vocal_duck_a": False, "vocal_duck_b": False,
                "bpm_a": 124.0, "bpm_b": 124.0, "reason_text": "late delta guard",
            }
            eng.planned_pair = (31, 32)
            self.assertTrue(eng._maybe_trigger_auto_promote())
            self.assertEqual(eng.bridge_plan["in_cue_sample"], 3 * SR)
            da.reset()
            db.reset()

    def test_spool_capped_zero_frame_drop(self):
        # 模拟超过 max_bytes 上限的长曲: capped=True 后绝不丢弃/破坏中间帧
        with tempfile.TemporaryDirectory(prefix="spool_cap_") as td:
            eng = rb.BridgeEngine({"mode": "dj", "duration": 8.0, "loudness_match": False})
            dk = eng.decks["a"]
            dk.gen = 5
            # 上限 200KB (~50 blocks)
            dk.spool = rb.DeckSpool("a", 5, max_bytes=200 * 1024, spool_dir=td)
            dk.spool.open_file()
            n_blocks = 140
            expected = []
            for bi in range(n_blocks):
                # 每块填入单调递增特征值便于逐块核验连续性
                val = float((bi + 1) / (n_blocks + 10)) * 0.5
                blk = np.full((rb.BLOCK_SAMPLES, 2), val, dtype=np.float32)
                expected.append(val)
                raw = rb.block_to_pcm_bytes(blk)
                if dk.spool.capped or not dk.spool.append_pcm_bytes(raw):
                    dk.blocks.append(rb.pcm_bytes_to_block(raw))
            self.assertTrue(dk.spool.capped)
            self.assertTrue(dk.using_spool())
            self.assertGreater(len(dk.blocks), 0)
            dk.eof = True
            got = []
            while True:
                b = dk.pop_block()
                if b is None:
                    break
                got.append(float(np.mean(b)))
            self.assertEqual(len(got), n_blocks)
            for idx, (g, e) in enumerate(zip(got, expected)):
                self.assertAlmostEqual(g, e, delta=1e-3, msg=f"drop/mismatch at block {idx}")
            dk.reset()

    def test_dj_beatmatch_phase_lock_and_lufs_clamp(self):
        # 合成 122.0 BPM (A, 左声道脉冲) 与 125.0 BPM (B, 右声道脉冲)，验证混音段内相位锁与 LUFS 限幅
        def make_pulse_track(bpm: float, dur_sec: float, amp: float, ch_idx: int) -> np.ndarray:
            n = int(round(dur_sec * SR))
            arr = np.zeros((n, 2), dtype=np.float32)
            beat_s = 60.0 / bpm
            pw = int(0.015 * SR)
            t = np.arange(pw, dtype=np.float32) / SR
            pulse = amp * np.sin(2 * np.pi * 80.0 * t) * np.exp(-t * 100.0)
            bi = 0
            while True:
                p = int(round(bi * beat_s * SR))
                if p + pw >= n:
                    break
                arr[p:p + pw, ch_idx] = pulse
                bi += 1
            return arr

        with tempfile.TemporaryDirectory(prefix="dj_phase_") as td:
            eng = rb.BridgeEngine({"mode": "dj", "duration": 6.0, "beatmatch": True, "loudness_match": True})
            wa = make_pulse_track(122.0, 12.0, 0.7, 0)
            wb = make_pulse_track(125.0, 12.0, 0.25, 1)  # 故意大幅不同音量测 LUFS [0.78, 1.28] 限幅
            da, db = eng.decks["a"], eng.decks["b"]
            da.gen, db.gen = 21, 22
            da.spool = rb.DeckSpool("a", 21, max_bytes=10 * 1024 * 1024, spool_dir=td)
            db.spool = rb.DeckSpool("b", 22, max_bytes=10 * 1024 * 1024, spool_dir=td)
            da.spool.open_file()
            db.spool.open_file()
            for i in range(0, len(wa) - rb.BLOCK_SAMPLES, rb.BLOCK_SAMPLES):
                da.spool.append_block(wa[i:i + rb.BLOCK_SAMPLES])
                db.spool.append_block(wb[i:i + rb.BLOCK_SAMPLES])
            da.eof = True
            db.eof = True
            # 构造相差 12 dB 的 LUFS -> 应安全钳制至 1.28 (+2.2dB)，绝不爆冲
            da.profile = {"rhythmic": True, "is_podcast": False, "lufs": -10.0, "bpm": 122.0, "duration_sec": 12.0}
            db.profile = {"rhythmic": True, "is_podcast": False, "lufs": -22.0, "bpm": 125.0, "duration_sec": 12.0}
            # 选 A 第 4 拍与 B 第 2 拍作为精确对齐锚点
            out_cue = int(round(4 * (60.0 / 122.0) * SR))
            in_cue = int(round(2 * (60.0 / 125.0) * SR))
            eng.active_name = "a"
            eng.standby_name = "b"
            eng.state = "playing"
            eng.planned_pair = (21, 22)
            eng.planned_transition = {
                "style": "dj_beatmatch", "intro_action": "normal",
                "out_cue_sample": out_cue, "in_cue_sample": in_cue,
                "overlap_samples": int(4.0 * SR), "overlap_beats": 8,
                "stretch_ratio_b_start": round(125.0 / 122.0, 4),
                "bass_swap_pos": 0.50, "vocal_duck_a": False, "vocal_duck_b": False,
                "bpm_a": 122.0, "bpm_b": 125.0, "reason_text": "phase test",
            }
            while eng.state == "playing":
                eng.render_block()
            self.assertEqual(eng.state, "bridging")
            self.assertAlmostEqual(eng.current_gain, 1.28, delta=0.005)
            mix_blocks = []
            while eng.state == "bridging":
                mix_blocks.append(eng.render_block())
            mix = np.vstack(mix_blocks)
            self.assertFalse(np.isnan(mix).any())
            # 检验第 1 个拍点窗 (0.45s~0.55s) 左右声道底鼓峰值时间差 <= 15ms
            s0, s1 = int(0.42 * SR), int(0.58 * SR)
            pk_l = int(np.argmax(np.abs(mix[s0:s1, 0])))
            pk_r = int(np.argmax(np.abs(mix[s0:s1, 1])))
            err_ms = abs(pk_l - pk_r) * 1000.0 / SR
            self.assertLessEqual(err_ms, 15.0, f"beatmatch phase error too large: {err_ms:.2f}ms (L={pk_l}, R={pk_r})")
            da.reset()
            db.reset()


class TestRadioAdminDJAPI(unittest.TestCase):
    def setUp(self):
        self.tmpdir = Path(tempfile.mkdtemp(prefix="test_ra_dj_"))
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
        ra.TOKEN_FILE.write_text("dj-token", encoding="utf-8")
        ra.FFMPEG_PROGRESS_FILE = self.tmpdir / "ffmpeg.progress"
        ra.SEEK_OFFSET_FILE = self.tmpdir / "seek_offset"
        ra.IDLE_FLAG = self.tmpdir / "idle.on"
        ra.STATE_FILE.write_text(f"folder|/media|/media/a.mp3|0|2|shuffle|{int(time.time())}\n", encoding="utf-8")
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
            headers["Authorization"] = "Bearer dj-token"
        req = urllib.request.Request(f"http://127.0.0.1:{self.port}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8"))

    def test_dj_bridge_api_and_spool_progress(self):
        with patch.object(ra, "service_active", return_value=True):
            code, data = self._req("POST", "/api/bridge", {
                "mode": "dj", "duration": 14.0, "intro_skip": "always",
                "self_loop": "runway", "beatmatch": True, "dj_order": True,
            })
            self.assertEqual(code, 200)
            self.assertEqual(data["bridge"]["mode"], "dj")
            self.assertEqual(data["bridge"]["duration"], 14.0)
            self.assertEqual(data["bridge"]["intro_skip"], "always")
            self.assertEqual(data["bridge"]["self_loop"], "runway")
            self.assertTrue(data["bridge"]["dj_order"])

            code, _ = self._req("POST", "/api/bridge", {"intro_skip": "invalid"})
            self.assertEqual(code, 400)

            now = time.time()
            ra.BRIDGE_STATE_FILE.write_text(json.dumps({
                "state": "playing", "bridging": False,
                "active_deck": "a", "active_source_pos_sec": 42.3, "active_source_dur_sec": 210.0,
                "active_bpm": 124.0, "active_key": "8A", "rubberband_ok": True,
                "dj_loop_active": True, "dj_loop_info": "4小节 ×2",
                "ts": now,
            }), encoding="utf-8")

            code, st = self._req("GET", "/api/status")
            self.assertEqual(code, 200)
            self.assertEqual(st["bridge"]["active_bpm"], 124.0)
            self.assertEqual(st["bridge"]["active_key"], "8A")
            self.assertEqual(st["progress"]["source_type"], "dj_spool")
            self.assertAlmostEqual(st["progress"]["pos_sec"], 42.3, delta=0.2)

            code, np_d = self._req("GET", "/np", auth=False)
            self.assertEqual(code, 200)
            self.assertEqual(np_d["dj"]["active_bpm"], 124.0)
            self.assertTrue(np_d["dj"]["dj_loop_active"])

        # 确认 server/radio-admin 逐字节同步
        self.assertEqual((Path(ROOT) / "radio-admin").read_bytes(), (Path(ROOT) / "server" / "radio-admin").read_bytes())


if __name__ == "__main__":
    unittest.main()
