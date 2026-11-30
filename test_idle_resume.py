#!/usr/bin/env python3
"""
test_idle_resume.py — 断点续播与 radio-admin 并发/暂停态单元测试
"""
import io
import json
import os
import re
import shutil
import tempfile
import threading
import time
import unittest
from importlib.machinery import SourceFileLoader
from pathlib import Path
from unittest.mock import patch

admin_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "radio-admin"))
loader = SourceFileLoader("radio_admin_mod", admin_path)
ra = loader.load_module()


class TestRadioAdminIdleResume(unittest.TestCase):
    def setUp(self):
        self.tmpdir = Path(tempfile.mkdtemp(prefix="test_ra_idle_"))
        self.orig = {
            "LISTENERS_FILE": ra.LISTENERS_FILE,
            "LISTENERS_JSON": ra.LISTENERS_JSON,
            "IDLE_FLAG": ra.IDLE_FLAG,
            "CMD_FIFO": ra.CMD_FIFO,
            "STATE_FILE": ra.STATE_FILE,
            "SEEK_OFFSET_FILE": ra.SEEK_OFFSET_FILE,
            "SPEED_FILE": ra.SPEED_FILE,
            "RUN_SPEED_FILE": ra.RUN_SPEED_FILE,
            "VOL_FILE": ra.VOL_FILE,
            "NETEASE_COOKIE": ra.NETEASE_COOKIE,
            "SPOTIFY_AUTH_FILE": ra.SPOTIFY_AUTH_FILE,
            "CMD_RESULT_FILE": ra.CMD_RESULT_FILE,
            "FFMPEG_PROGRESS_FILE": ra.FFMPEG_PROGRESS_FILE,
            "FFMPEG_DURATION_FILE": ra.FFMPEG_DURATION_FILE,
            "FFMPEG_RELAY_OFFSET_FILE": ra.FFMPEG_RELAY_OFFSET_FILE,
            "SPOTIFY_POS_FILE": ra.SPOTIFY_POS_FILE,
            "SPOTIFY_RESUME_FILE": ra.SPOTIFY_RESUME_FILE,
            "XYZ_META_CACHE_FILE": ra.XYZ_META_CACHE_FILE,
            "YT_CACHE_DIR": ra.YT_CACHE_DIR,
        }
        ra.LISTENERS_FILE = self.tmpdir / "listeners"
        ra.LISTENERS_JSON = self.tmpdir / "listeners.json"
        ra.IDLE_FLAG = self.tmpdir / "idle.on"
        ra.CMD_FIFO = self.tmpdir / "cmd.fifo"
        ra.STATE_FILE = self.tmpdir / "source.state"
        ra.SEEK_OFFSET_FILE = self.tmpdir / "seek_offset"
        ra.SPEED_FILE = self.tmpdir / "play_speed"
        ra.RUN_SPEED_FILE = self.tmpdir / "run_play_speed"
        ra.VOL_FILE = self.tmpdir / "bus_volume"
        ra.NETEASE_COOKIE = self.tmpdir / "netease_cookie"
        ra.SPOTIFY_AUTH_FILE = self.tmpdir / "spotify_auth.json"
        ra.CMD_RESULT_FILE = self.tmpdir / "cmd.result"
        ra.FFMPEG_PROGRESS_FILE = self.tmpdir / "ffmpeg.progress"
        ra.FFMPEG_DURATION_FILE = self.tmpdir / "ffmpeg.duration"
        ra.FFMPEG_RELAY_OFFSET_FILE = self.tmpdir / "ffmpeg.relay_offset"
        ra.SPOTIFY_POS_FILE = self.tmpdir / "spotify_pos.json"
        ra.SPOTIFY_RESUME_FILE = self.tmpdir / "spotify_resume.json"
        ra.XYZ_META_CACHE_FILE = self.tmpdir / "xiaoyuzhou_meta_cache.json"
        ra.YT_CACHE_DIR = self.tmpdir / "yt_cache"
        ra._local_dur_cache.clear()
        ra._net_dur_cache.clear()
        with ra._listeners_lock:
            ra._listeners.clear()
        ra._last_written_count = None
        ra._last_idle_cmd = None

    def tearDown(self):
        for k, v in self.orig.items():
            setattr(ra, k, v)
        with ra._listeners_lock:
            ra._listeners.clear()
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def test_concurrent_listeners_and_json_no_corruption(self):
        """50 线程 × 100 次并发写 listeners 与 listeners.json，严禁互相污染临时文件。"""
        errors = []

        def worker(tid: int):
            try:
                for i in range(100):
                    now = time.time()
                    with ra._listeners_lock:
                        ra._listeners[f"cid_user_{tid % 5}"] = (now, f"10.0.0.{tid % 250}")
                        ra._save_listeners_unlocked()
                    ra._last_written_count = None
                    with patch.object(ra, "_send_fifo_cmd_nonblock", return_value=True):
                        ra.sync_listener_state()
                    try:
                        if ra.LISTENERS_FILE.exists():
                            txt = ra.LISTENERS_FILE.read_text().strip()
                            if not re.fullmatch(r"\d+", txt):
                                errors.append(f"corrupted listeners: {txt!r}")
                    except PermissionError:
                        # Windows NTFS 不支持并发读+ReplaceFile，Linux POSIX rename 原子无此问题
                        pass
                    try:
                        if ra.LISTENERS_JSON.exists():
                            jtxt = ra.LISTENERS_JSON.read_text()
                            parsed = json.loads(jtxt)
                            if not isinstance(parsed, dict):
                                errors.append(f"non-dict json: {parsed!r}")
                    except PermissionError:
                        pass
            except Exception as e:
                errors.append(f"thread {tid} err: {e!r}")

        threads = [threading.Thread(target=worker, args=(t,)) for t in range(50)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()

        self.assertEqual(errors, [], f"Concurrent errors detected: {errors[:5]}")
        self.assertRegex(ra.LISTENERS_FILE.read_text().strip(), r"^\d+$")
        self.assertIsInstance(json.loads(ra.LISTENERS_JSON.read_text()), dict)

    def _invoke_np_get(self, path: str, ip: str = "1.2.3.4"):
        h = object.__new__(ra.Handler)
        h.path = path
        h.headers = {"X-Forwarded-For": ip}
        h.client_address = (ip, 12345)
        captured = {}

        def fake_json(code, obj, extra_headers=None):
            captured["code"] = code
            captured["body"] = obj

        h._json = fake_json
        with patch.object(ra, "service_active", return_value=True), \
             patch.object(ra, "np_cover", return_value=None), \
             patch.object(ra, "_send_fifo_cmd_nonblock", return_value=True) as mock_fifo:
            h.do_GET()
            captured["fifo_calls"] = [c.args[0] for c in mock_fifo.call_args_list]
        return captured

    def test_np_listening_0_vs_1_and_paused_sec(self):
        ra.STATE_FILE.write_text("xiaoyuzhou|episode:ep1|ep1 Test Episode|0|1|repeat|1700000000\n")
        ra.SEEK_OFFSET_FILE.write_text(json.dumps({
            "track": "ep1 Test Episode",
            "base_sec": 758,
            "base_ts": 1700000000,
            "speed": 1.0,
            "paused": True,
            "state_ts": 1700000000,
        }))
        ra.IDLE_FLAG.write_text("")

        # 1. listening=0 轮询不唤醒电台，不计入听众，返回 paused=True & paused_sec=758
        res0 = self._invoke_np_get("/np?cid=u1&listening=0")
        self.assertEqual(res0["code"], 200)
        self.assertEqual(res0["body"]["listeners"], 0)
        self.assertTrue(res0["body"]["paused"])
        self.assertEqual(res0["body"]["paused_sec"], 758)
        self.assertFalse(res0["body"]["resumed"])
        self.assertNotIn("idle-resume", res0["fifo_calls"])

        # 2. listening=1 立即唤醒电台并发送 idle-resume
        res1 = self._invoke_np_get("/np?cid=u1&listening=1")
        self.assertEqual(res1["code"], 200)
        self.assertEqual(res1["body"]["listeners"], 1)
        self.assertTrue(res1["body"]["resumed"])
        self.assertIn("idle-resume", res1["fifo_calls"])
        ra.IDLE_FLAG.unlink(missing_ok=True)

        # 3. 同一用户点击暂停后上报 listening=0 -> 将时间戳收敛到 4 秒宽限窗口
        before_ts = ra._listeners["cid_u1"][0]
        res2 = self._invoke_np_get("/np?cid=u1&listening=0")
        self.assertEqual(res2["code"], 200)
        after_ts = ra._listeners["cid_u1"][0]
        self.assertLess(after_ts, before_ts - 50.0)

    def test_execute_forward_same_track_after_mode_change_state_ts(self):
        """中途切换播放模式更新了 source.state 的 ts (track_ts >> base_ts + 10)，依靠 state_ts 仍正确累加进度。"""
        now = int(time.time())
        ra.STATE_FILE.write_text(f"xiaoyuzhou|episode:ep1|ep1 Test Episode|0|1|loop|{now}\n")
        ra.SEEK_OFFSET_FILE.write_text(json.dumps({
            "track": "ep1 Test Episode",
            "base_sec": 100,
            "base_ts": now - 300,
            "speed": 1.0,
            "paused": False,
            "state_ts": now,
        }))
        ra.CMD_FIFO.write_text("")
        with patch.object(ra, "service_active", return_value=True):
            ok, msg = ra.execute_forward(30)
        self.assertTrue(ok, msg)
        # 100 + 300 + 30 = 430s = 00:07:10 (±1s)
        written = ra.CMD_FIFO.read_text().strip()
        self.assertRegex(written, r"^seek 00:07:1[01]$")

    def test_progress_ffmpeg_active_with_offset_speed_and_fifo_lead(self):
        """FFmpeg 真实解码进度: base_sec=600, speed=1.5x, out_time_us=12.972s (含2.972s FIFO缓冲) -> 精确 615.0s。"""
        now = 1796050000.0
        src = {"name": "xiaoyuzhou", "dir": "episode:ep1", "file": "ep1 Podcast", "ts": int(now - 20)}
        ra.SEEK_OFFSET_FILE.write_text(json.dumps({
            "track": "ep1 Podcast",
            "base_sec": 600,
            "base_ts": int(now - 20),
            "speed": 1.5,
            "paused": False,
            "state_ts": int(now - 20),
        }))
        ra.FFMPEG_DURATION_FILE.write_text(json.dumps({"key": "ep1", "duration": 3600.0}))
        out_us = int((10.0 + ra.FIFO_BUF_SEC) * 1_000_000)
        ra.FFMPEG_PROGRESS_FILE.write_text(
            f"out_time_us={out_us}\nprogress=continue\n", encoding="utf-8"
        )
        os.utime(ra.FFMPEG_PROGRESS_FILE, (now, now))

        prog = ra.compute_track_progress(src, is_paused=False, speed=1.5, now=now)
        self.assertEqual(prog["source_type"], "ffmpeg")
        self.assertTrue(prog["playing"])
        self.assertFalse(prog["buffering"])
        self.assertAlmostEqual(prog["pos_sec"], 615.0, delta=0.2)
        self.assertEqual(prog["duration_sec"], 3600.0)
        self.assertEqual(prog["speed"], 1.5)

    def test_progress_buffering_does_not_fake_elapsed_wall_time(self):
        """切歌/解析直链尚未产出音频时 (out_time_us=0 或进度文件未生成)，绝不按墙钟虚走时钟。"""
        now = 1796050100.0
        src = {"name": "youtube", "dir": "video:abc", "file": "abc Some Video", "ts": int(now - 7)}
        ra.SEEK_OFFSET_FILE.write_text(json.dumps({
            "track": "abc Some Video",
            "base_sec": 120,
            "base_ts": int(now - 7),
            "speed": 1.0,
            "paused": False,
            "state_ts": int(now - 7),
        }))

        # 1. ffmpeg.progress 尚不存在 (yt-dlp 正在解析 URL，已耗时 7s)
        prog1 = ra.compute_track_progress(src, is_paused=False, speed=1.0, now=now)
        self.assertEqual(prog1["source_type"], "buffering")
        self.assertEqual(prog1["pos_sec"], 120.0)
        self.assertFalse(prog1["playing"])
        self.assertTrue(prog1["buffering"])

        # 2. ffmpeg 已启动但 out_time_us=0 (仍在建连缓冲)
        ra.FFMPEG_PROGRESS_FILE.write_text("out_time_us=0\nprogress=continue\n", encoding="utf-8")
        os.utime(ra.FFMPEG_PROGRESS_FILE, (now, now))
        prog2 = ra.compute_track_progress(src, is_paused=False, speed=1.0, now=now)
        self.assertEqual(prog2["source_type"], "buffering")
        self.assertEqual(prog2["pos_sec"], 120.0)
        self.assertFalse(prog2["playing"])
        self.assertTrue(prog2["buffering"])

    def test_progress_midstream_cdn_stall_freezes_at_decoded_frame(self):
        """中途 CDN 卡顿 8s (> FIFO 2.97s)，进度应停在已解码帧上限并标 buffering=True。"""
        now = 1796050200.0
        src = {"name": "netease", "dir": "song:123", "file": "123 Song", "ts": int(now - 30)}
        ra.SEEK_OFFSET_FILE.write_text(json.dumps({
            "track": "123 Song",
            "base_sec": 0,
            "base_ts": int(now - 30),
            "speed": 1.0,
            "paused": False,
            "state_ts": int(now - 30),
        }))
        ra.FFMPEG_PROGRESS_FILE.write_text("out_time_us=22970000\nprogress=continue\n", encoding="utf-8")
        os.utime(ra.FFMPEG_PROGRESS_FILE, (now - 8.0, now - 8.0))

        prog = ra.compute_track_progress(src, is_paused=False, speed=1.0, now=now)
        self.assertEqual(prog["source_type"], "ffmpeg")
        self.assertAlmostEqual(prog["pos_sec"], 23.0, delta=0.2)
        self.assertFalse(prog["playing"])
        self.assertTrue(prog["buffering"])

    def test_progress_idle_paused_and_stale_duration_ignored(self):
        """0听众待机暂停冻结于 base_sec，且忽略不匹配曲目的旧 ffmpeg.duration。"""
        now = 1796050300.0
        src = {"name": "file", "dir": "", "file": "/nonexistent/trackA.mp3", "ts": int(now - 60)}
        ra.SEEK_OFFSET_FILE.write_text(json.dumps({
            "track": "/nonexistent/trackA.mp3",
            "base_sec": 1145,
            "base_ts": int(now - 60),
            "speed": 1.0,
            "paused": True,
            "state_ts": int(now - 60),
        }))
        ra.FFMPEG_DURATION_FILE.write_text(json.dumps({"key": "other_track_id", "duration": 999.0}))

        prog = ra.compute_track_progress(src, is_paused=True, speed=1.0, now=now)
        self.assertEqual(prog["source_type"], "paused")
        self.assertEqual(prog["pos_sec"], 1145.0)
        self.assertIsNone(prog["duration_sec"])
        self.assertFalse(prog["playing"])
        self.assertFalse(prog["buffering"])

    def test_progress_spotify_events_and_resume_fallback(self):
        """Spotify 事件文件支持 playing/paused/seeked，以及缺失事件文件时回退到 spotify_resume.json。"""
        now = 1796050400.0
        src = {"name": "spotify", "dir": "", "file": "3qEVTOKoLG5eQYuDUg8K1v SongName - Artist", "ts": int(now - 50)}

        # 1. playing 事件 (5s 前上报 pos_ms=40000, duration_ms=262000 -> 45.0s / 262.0s)
        ra.SPOTIFY_POS_FILE.write_text(json.dumps({
            "track_id": "3qEVTOKoLG5eQYuDUg8K1v",
            "pos_ms": 40000,
            "duration_ms": 262000,
            "playing": True,
            "ts": now - 5.0,
        }))
        p1 = ra.compute_track_progress(src, is_paused=False, speed=1.0, now=now)
        self.assertEqual(p1["source_type"], "spotify")
        self.assertTrue(p1["playing"])
        self.assertAlmostEqual(p1["pos_sec"], 45.0, delta=0.1)
        self.assertAlmostEqual(p1["duration_sec"], 262.0, delta=0.1)

        # 2. 手机暂停 (playing=False -> 冻结于 40.0s 不累加)
        ra.SPOTIFY_POS_FILE.write_text(json.dumps({
            "track_id": "3qEVTOKoLG5eQYuDUg8K1v",
            "pos_ms": 40000,
            "duration_ms": 262000,
            "playing": False,
            "ts": now - 20.0,
        }))
        p2 = ra.compute_track_progress(src, is_paused=False, speed=1.0, now=now)
        self.assertFalse(p2["playing"])
        self.assertAlmostEqual(p2["pos_sec"], 40.0, delta=0.1)

        # 3. 无 spotify_pos.json 时回退 spotify_resume.json (191000ms -> 191.0s)
        ra.SPOTIFY_POS_FILE.unlink()
        ra.SPOTIFY_RESUME_FILE.write_text(json.dumps({
            "track_uri": "spotify:track:3qEVTOKoLG5eQYuDUg8K1v",
            "position_ms": 191000,
            "paused_by_idle": True,
        }))
        p3 = ra.compute_track_progress(src, is_paused=True, speed=1.0, now=now)
        self.assertEqual(p3["source_type"], "spotify")
        self.assertFalse(p3["playing"])
        self.assertAlmostEqual(p3["pos_sec"], 191.0, delta=0.1)


if __name__ == "__main__":
    unittest.main()
