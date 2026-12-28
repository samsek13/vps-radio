#!/usr/bin/env python3
"""
test_spotify_helper.py — Unit test for spotify-helper
"""
import os
import sys
import json
import threading
import time
import unittest
from unittest.mock import patch, MagicMock
import urllib.error
import importlib.util

# 动态加载 spotify-helper 模块 (无 .py 后缀)
from importlib.machinery import SourceFileLoader

helper_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "spotify-helper"))
loader = SourceFileLoader("spotify_helper", helper_path)
sp = loader.load_module()


class TestSpotifyHelper(unittest.TestCase):
    def setUp(self):
        self.test_cfg_path = os.path.abspath(f"test_spotify_auth_{os.getpid()}.json")
        self.test_resume_path = os.path.abspath(f"test_spotify_resume_{os.getpid()}.json")
        self.test_idle_flag_path = os.path.abspath(f"test_idle_on_{os.getpid()}")
        self.test_idle_lock_path = os.path.abspath(f"test_idle_lock_{os.getpid()}")
        self.test_pos_file_path = os.path.abspath(f"test_spotify_pos_{os.getpid()}.json")
        self._orig_settle = sp.PAUSE_SETTLE_SEC
        self._orig_verify = sp.PLAY_VERIFY_SEC
        sp.CONFIG_PATH = self.test_cfg_path
        sp.RESUME_STATE_PATH = self.test_resume_path
        sp.IDLE_FLAG_PATH = self.test_idle_flag_path
        sp.IDLE_LOCK_PATH = self.test_idle_lock_path
        sp.SPOTIFY_POS_FILE = self.test_pos_file_path
        sp.PAUSE_SETTLE_SEC = 0.1
        sp.PLAY_VERIFY_SEC = 0.1

    def tearDown(self):
        sp.PAUSE_SETTLE_SEC = self._orig_settle
        sp.PLAY_VERIFY_SEC = self._orig_verify
        for p in (
            self.test_cfg_path,
            self.test_resume_path,
            self.test_idle_flag_path,
            self.test_idle_lock_path,
            self.test_pos_file_path,
        ):
            if os.path.exists(p):
                os.remove(p)

    def _touch_idle_flag(self):
        with open(self.test_idle_flag_path, "w", encoding="utf-8") as f:
            f.write("")

    def _write_local_pos(self, playing: bool, ts: float | None = None, track_id: str = "tr1"):
        with open(self.test_pos_file_path, "w", encoding="utf-8") as f:
            json.dump({
                "track_id": track_id,
                "pos_ms": 10000,
                "duration_ms": 200000,
                "playing": playing,
                "ts": time.time() if ts is None else ts,
            }, f)

    def _write_valid_cfg(self):
        sp.save_config({
            "client_id": "cid",
            "client_secret": "sec",
            "refresh_token": "ref",
            "access_token": "valid_token",
            "expires_at": int(time.time()) + 3600,
        })

    def test_save_and_load_config(self):
        sample = {
            "client_id": "test_cid",
            "client_secret": "test_sec",
            "refresh_token": "test_ref",
            "access_token": "test_acc",
            "expires_at": int(time.time()) + 3600
        }
        sp.save_config(sample)
        loaded = sp.load_config()
        self.assertEqual(loaded["client_id"], "test_cid")
        self.assertEqual(loaded["access_token"], "test_acc")

    def test_get_access_token_cached(self):
        sample = {
            "client_id": "cid",
            "client_secret": "sec",
            "refresh_token": "ref",
            "access_token": "cached_valid_token",
            "expires_at": int(time.time()) + 1000
        }
        sp.save_config(sample)
        token = sp.get_access_token(force_refresh=False)
        self.assertEqual(token, "cached_valid_token")

    @patch("urllib.request.urlopen")
    def test_token_auto_refresh(self, mock_urlopen):
        sample = {
            "client_id": "cid",
            "client_secret": "sec",
            "refresh_token": "ref",
            "access_token": "old_token",
            "expires_at": int(time.time()) - 100 # expired
        }
        sp.save_config(sample)

        mock_resp = MagicMock()
        mock_resp.read.return_value = json.dumps({
            "access_token": "fresh_new_token",
            "expires_in": 3600
        }).encode("utf-8")
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        token = sp.get_access_token()
        self.assertEqual(token, "fresh_new_token")

        # 检查是否回写配置文件
        cfg = sp.load_config()
        self.assertEqual(cfg["access_token"], "fresh_new_token")
        self.assertGreater(cfg["expires_at"], time.time())

    @patch("urllib.request.urlopen")
    def test_call_spotify_api_204_success(self, mock_urlopen):
        sample = {
            "client_id": "cid",
            "client_secret": "sec",
            "refresh_token": "ref",
            "access_token": "valid_token",
            "expires_at": int(time.time()) + 3600
        }
        sp.save_config(sample)

        mock_resp = MagicMock()
        mock_resp.status = 204
        mock_urlopen.return_value.__enter__.return_value = mock_resp

        res = sp.call_spotify_api("POST", "/me/player/next")
        self.assertEqual(res, {})

    @patch("urllib.request.urlopen")
    def test_call_spotify_api_404_device_not_found(self, mock_urlopen):
        sample = {
            "client_id": "cid",
            "client_secret": "sec",
            "refresh_token": "ref",
            "access_token": "valid_token",
            "expires_at": int(time.time()) + 3600
        }
        sp.save_config(sample)

        err_fp = MagicMock()
        err_fp.read.return_value = json.dumps({"error": {"message": "NO_ACTIVE_DEVICE"}}).encode("utf-8")
        http_err = urllib.error.HTTPError("https://api.spotify.com/v1/me/player/next", 404, "Not Found", {}, err_fp)
        mock_urlopen.side_effect = http_err

        with self.assertRaises(SystemExit) as cm:
            sp.call_spotify_api("POST", "/me/player/next")
        self.assertEqual(cm.exception.code, 22)

    @patch("urllib.request.urlopen")
    def test_call_spotify_api_401_retry_success(self, mock_urlopen):
        sample = {
            "client_id": "cid",
            "client_secret": "sec",
            "refresh_token": "ref",
            "access_token": "expired_token",
            "expires_at": int(time.time()) + 3600
        }
        sp.save_config(sample)

        # 模拟第 1 次 401，第 2 次 refresh_token 成功返回，第 3 次 API 请求 204
        err_fp = MagicMock()
        err_fp.read.return_value = json.dumps({"error": {"message": "The access token expired"}}).encode("utf-8")
        err_401 = urllib.error.HTTPError("https://api.spotify.com/v1/me/player/next", 401, "Unauthorized", {}, err_fp)

        mock_refresh_resp = MagicMock()
        mock_refresh_resp.read.return_value = json.dumps({
            "access_token": "new_refreshed_token",
            "expires_in": 3600
        }).encode("utf-8")

        mock_ok_resp = MagicMock()
        mock_ok_resp.status = 204

        mock_urlopen.side_effect = [
            err_401,
            MagicMock(__enter__=MagicMock(return_value=mock_refresh_resp)),
            MagicMock(__enter__=MagicMock(return_value=mock_ok_resp)),
        ]

        res = sp.call_spotify_api("POST", "/me/player/next")
        self.assertEqual(res, {})
        cfg = sp.load_config()
        self.assertEqual(cfg["access_token"], "new_refreshed_token")

    @patch("urllib.request.urlopen")
    def test_cmd_auth_set(self, mock_urlopen):
        mock_refresh_resp = MagicMock()
        mock_refresh_resp.read.return_value = json.dumps({
            "access_token": "initial_access_token",
            "expires_in": 3600
        }).encode("utf-8")
        mock_urlopen.return_value.__enter__.return_value = mock_refresh_resp

        with self.assertRaises(SystemExit) as cm:
            sp.cmd_auth_set("my_cid", "my_csec", "my_refresh")
        self.assertEqual(cm.exception.code, 0)

        cfg = sp.load_config()
        self.assertEqual(cfg["client_id"], "my_cid")
        self.assertEqual(cfg["client_secret"], "my_csec")
        self.assertEqual(cfg["refresh_token"], "my_refresh")
        self.assertEqual(cfg["access_token"], "initial_access_token")

    @patch("spotify_helper.call_spotify_api")
    def test_cmd_forward_success(self, mock_api):
        mock_api.side_effect = [
            {"is_playing": True, "progress_ms": 15000, "item": {"duration_ms": 200000}},
            {}
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_forward(30)
        self.assertEqual(cm.exception.code, 0)
        mock_api.assert_any_call("PUT", "/me/player/seek?position_ms=45000")

    @patch("spotify_helper.cmd_next")
    @patch("spotify_helper.call_spotify_api")
    def test_cmd_forward_past_end(self, mock_api, mock_next):
        mock_api.return_value = {"is_playing": True, "progress_ms": 180000, "item": {"duration_ms": 200000}}
        sp.cmd_forward(30)
        mock_next.assert_called_once()

    @patch("spotify_helper._spotify_request")
    def test_idle_pause_on_vps_radio_saves_snapshot_and_pauses(self, mock_req):
        self._touch_idle_flag()
        mock_req.side_effect = [
            {
                "is_playing": True,
                "progress_ms": 123456,
                "shuffle_state": True,
                "repeat_state": "context",
                "device": {"id": "vps_dev_1", "name": "VPS Radio", "is_active": True},
                "context": {"uri": "spotify:playlist:37i9dQZF1EIcsbNiUZ9qV7"},
                "item": {"uri": "spotify:track:0KeSPafjXtQ43hQe9E5FOQ", "name": "Water Wave Stone 水波石"},
            },
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_pause(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)

        snap = sp.load_resume_state()
        self.assertTrue(snap["paused_by_idle"])
        self.assertEqual(snap["device_id"], "vps_dev_1")
        self.assertEqual(snap["context_uri"], "spotify:playlist:37i9dQZF1EIcsbNiUZ9qV7")
        self.assertEqual(snap["track_uri"], "spotify:track:0KeSPafjXtQ43hQe9E5FOQ")
        self.assertEqual(snap["position_ms"], 123456)
        self.assertTrue(snap["shuffle_state"])
        mock_req.assert_any_call("PUT", "/me/player/pause", params={"device_id": "vps_dev_1"})

    @patch("spotify_helper._spotify_request")
    def test_idle_pause_other_device_does_not_pause_or_overwrite_snapshot(self, mock_req):
        self._touch_idle_flag()
        existing = {
            "device_id": "vps_dev_1",
            "context_uri": "spotify:playlist:abc",
            "track_uri": "spotify:track:xyz",
            "position_ms": 50000,
            "paused_by_idle": True,
        }
        sp.save_resume_state(existing)
        mock_req.return_value = {
            "is_playing": True,
            "device": {"id": "phone_1", "name": "iPhone", "is_active": True},
            "item": {"uri": "spotify:track:other", "name": "Other"},
        }
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_pause(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        self.assertEqual(mock_req.call_count, 1)
        self.assertEqual(sp.load_resume_state(), existing)

    @patch("spotify_helper._spotify_request")
    def test_idle_pause_skips_when_idle_flag_absent(self, mock_req):
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_pause(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        mock_req.assert_not_called()

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_fast_path_when_vps_radio_active(self, mock_req):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "context_uri": "spotify:playlist:abc",
            "track_uri": "spotify:track:xyz",
            "position_ms": 42000,
            "paused_by_idle": True,
        })
        mock_req.side_effect = [
            {
                "is_playing": False,
                "device": {"id": "vps_dev_1", "name": "VPS Radio", "is_active": True},
            },
            {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": True}]},
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        mock_req.assert_any_call("PUT", "/me/player/play", params={"device_id": "vps_dev_1"}, body=None)
        self.assertFalse(sp.load_resume_state()["paused_by_idle"])

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_after_session_deleted_replays_snapshot(self, mock_req):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "context_uri": "spotify:playlist:37i9dQZF1EIcsbNiUZ9qV7",
            "track_uri": "spotify:track:0KeSPafjXtQ43hQe9E5FOQ",
            "track_name": "Water Wave Stone 水波石",
            "position_ms": 91000,
            "shuffle_state": True,
            "paused_by_idle": True,
        })
        mock_req.side_effect = [
            sp.SpotifyAPIError(404, "No active session"),
            {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": False}]},
            {},
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        mock_req.assert_any_call(
            "PUT",
            "/me/player/play",
            params={"device_id": "vps_dev_1"},
            body={
                "context_uri": "spotify:playlist:37i9dQZF1EIcsbNiUZ9qV7",
                "offset": {"uri": "spotify:track:0KeSPafjXtQ43hQe9E5FOQ"},
                "position_ms": 91000,
            },
        )
        mock_req.assert_any_call(
            "PUT",
            "/me/player/shuffle",
            params={"state": "true", "device_id": "vps_dev_1"},
        )
        self.assertFalse(sp.load_resume_state()["paused_by_idle"])

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_fallback_chain_context_to_uris(self, mock_req):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "context_uri": "spotify:playlist:pl1",
            "track_uri": "spotify:track:tr1",
            "position_ms": 15000,
            "paused_by_idle": True,
        })
        mock_req.side_effect = [
            {},
            {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": False}]},
            sp.SpotifyAPIError(400, "Invalid offset"),
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        # 当 context+offset 报 400（如 Smart Shuffle 推荐曲不在歌单内），应优先命中带精确 position_ms 的 uris，而非回退到无进度的 context_uri
        play_calls = [c for c in mock_req.call_args_list if c.args[:2] == ("PUT", "/me/player/play")]
        self.assertEqual(len(play_calls), 2)
        self.assertEqual(
            play_calls[1].kwargs["body"],
            {"uris": ["spotify:track:tr1"], "position_ms": 15000},
        )
        self.assertFalse(sp.load_resume_state()["paused_by_idle"])

    @patch("spotify_helper._spotify_request")
    def test_non_idle_pause_does_not_arm_paused_by_idle(self, mock_req):
        mock_req.side_effect = [
            {
                "is_playing": True,
                "progress_ms": 35000,
                "device": {"id": "vps_dev_1", "name": "VPS Radio", "is_active": True},
                "context": {"uri": "spotify:playlist:pl_switch"},
                "item": {"uri": "spotify:track:tr_switch", "name": "Switch Away"},
            },
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_pause(idle_mode=False)
        self.assertEqual(cm.exception.code, 0)
        snap = sp.load_resume_state()
        self.assertFalse(snap["paused_by_idle"])
        self.assertEqual(snap["position_ms"], 35000)

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_skips_collection_context_uri(self, mock_req):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "context_uri": "spotify:user:samse:collection",
            "track_uri": "spotify:track:liked1",
            "position_ms": 33000,
            "paused_by_idle": True,
        })
        mock_req.side_effect = [
            {},
            {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": False}]},
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        mock_req.assert_any_call(
            "PUT",
            "/me/player/play",
            params={"device_id": "vps_dev_1"},
            body={"uris": ["spotify:track:liked1"], "position_ms": 33000},
        )

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_does_not_hijack_other_active_device(self, mock_req):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "track_uri": "spotify:track:tr1",
            "paused_by_idle": True,
        })
        mock_req.return_value = {
            "is_playing": True,
            "device": {"id": "mac_1", "name": "MacBook", "is_active": True},
        }
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        self.assertEqual(mock_req.call_count, 1)
        self.assertFalse(sp.load_resume_state()["paused_by_idle"])

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_exits_25_when_vps_radio_missing_and_keeps_snapshot(self, mock_req):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "track_uri": "spotify:track:tr1",
            "paused_by_idle": True,
        })
        mock_req.side_effect = [
            {},
            {"devices": [{"id": "phone_1", "name": "iPhone", "is_active": False}]},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 25)
        self.assertTrue(sp.load_resume_state()["paused_by_idle"])

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_noops_when_paused_by_idle_false(self, mock_req):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "track_uri": "spotify:track:tr1",
            "paused_by_idle": False,
        })
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        mock_req.assert_not_called()

    @patch("spotify_helper._spotify_request")
    def test_legacy_play_recovers_from_snapshot_after_session_deleted(self, mock_req):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "context_uri": "spotify:album:alb1",
            "track_uri": "spotify:track:tr9",
            "position_ms": 5000,
            "paused_by_idle": True,
        })
        mock_req.side_effect = [
            {},
            {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": False}]},
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=False)
        self.assertEqual(cm.exception.code, 0)
        mock_req.assert_any_call(
            "PUT",
            "/me/player/play",
            params={"device_id": "vps_dev_1"},
            body={
                "context_uri": "spotify:album:alb1",
                "offset": {"uri": "spotify:track:tr9"},
                "position_ms": 5000,
            },
        )
        self.assertFalse(sp.load_resume_state()["paused_by_idle"])

    @patch("urllib.request.urlopen")
    def test_non_json_200_response_on_play(self, mock_urlopen):
        self._write_valid_cfg()
        mock_resp = MagicMock()
        mock_resp.status = 200
        mock_resp.read.return_value = b"OK"
        mock_urlopen.return_value.__enter__.return_value = mock_resp
        res = sp._spotify_request("PUT", "/me/player/play", params={"device_id": "vps_dev_1"})
        self.assertEqual(res, {})

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_force_snapshot_after_spirc_crash(self, mock_req):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "context_uri": "spotify:playlist:pl_recover",
            "track_uri": "spotify:track:tr_recover",
            "track_name": "惜愛",
            "position_ms": 31802,
            "shuffle_state": True,
            "paused_by_idle": True,
        })
        # 1. Normal idle-resume hits active fast-path, sets paused_by_idle=False and resumed_at
        mock_req.side_effect = [
            {
                "is_playing": False,
                "device": {"id": "vps_dev_1", "name": "VPS Radio", "is_active": True},
            },
            {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": True}]},
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        snap = sp.load_resume_state()
        self.assertFalse(snap["paused_by_idle"])
        self.assertIn("resumed_at", snap)

        # 2. Spirc crashed after empty-body play; force_snapshot within 60s bypasses empty-body even if is_active=True
        mock_req.reset_mock()
        mock_req.side_effect = [
            {},
            {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": True}]},
            {},
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True, force_snapshot=True)
        self.assertEqual(cm.exception.code, 0)
        mock_req.assert_any_call(
            "PUT",
            "/me/player/play",
            params={"device_id": "vps_dev_1"},
            body={
                "context_uri": "spotify:playlist:pl_recover",
                "offset": {"uri": "spotify:track:tr_recover"},
                "position_ms": 31802,
            },
        )
        mock_req.assert_any_call(
            "PUT",
            "/me/player/shuffle",
            params={"state": "true", "device_id": "vps_dev_1"},
        )

        # 3. Stale snapshot (resumed_at > 60s ago) safely no-ops
        snap = sp.load_resume_state()
        snap["resumed_at"] = int(time.time()) - 120
        sp.save_resume_state(snap)
        mock_req.reset_mock()
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True, force_snapshot=True)
        self.assertEqual(cm.exception.code, 0)
        mock_req.assert_not_called()

    @patch("spotify_helper._spotify_request")
    def test_check_device_online_offline_and_api_error(self, mock_req):
        self._write_valid_cfg()

        # 1. 找到 VPS Radio → 退出码 0
        mock_req.return_value = {
            "devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": False}]
        }
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_check_device()
        self.assertEqual(cm.exception.code, 0)

        # 2. 未找到 VPS Radio → 退出码 25
        mock_req.return_value = {
            "devices": [{"id": "phone_1", "name": "iPhone", "is_active": True}]
        }
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_check_device()
        self.assertEqual(cm.exception.code, 25)

        # 3. API 异常 → 退出码 23
        mock_req.side_effect = sp.SpotifyAPIError(502, "Bad Gateway")
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_check_device()
        self.assertEqual(cm.exception.code, 23)

    @patch("spotify_helper._spotify_request")
    def test_idle_pause_aborts_if_idle_flag_removed_during_get_player(self, mock_req):
        self._touch_idle_flag()

        def fake_req(method, path, params=None, body=None):
            if method == "GET" and path == "/me/player":
                os.remove(self.test_idle_flag_path)
                return {
                    "is_playing": True,
                    "progress_ms": 5000,
                    "device": {"id": "vps_dev_1", "name": "VPS Radio", "is_active": True},
                    "item": {"uri": "spotify:track:t1", "name": "Track 1"},
                }
            raise AssertionError(f"unexpected call: {method} {path}")

        mock_req.side_effect = fake_req
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_pause(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        self.assertEqual(mock_req.call_count, 1)
        self.assertFalse(os.path.exists(self.test_resume_path))

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_does_not_trust_stale_playing_when_local_pos_paused(self, mock_req):
        now = time.time()
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "context_uri": "spotify:playlist:pl1",
            "track_uri": "spotify:track:tr1",
            "track_name": "某種老朋友",
            "position_ms": 147461,
            "paused_by_idle": True,
            "paused_at": int(now),
            "paused_at_ts": now,
        })
        self._write_local_pos(playing=False, ts=now + 0.1)

        def fake_req(method, path, params=None, body=None):
            if method == "GET" and path == "/me/player":
                return {
                    "is_playing": True,
                    "device": {"id": "vps_dev_1", "name": "VPS Radio", "is_active": True},
                }
            if method == "GET" and path == "/me/player/devices":
                return {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": True}]}
            if method == "PUT" and path == "/me/player/play":
                self._write_local_pos(playing=True, ts=time.time())
                return {}
            raise AssertionError(f"unexpected call: {method} {path}")

        mock_req.side_effect = fake_req
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        play_calls = [c for c in mock_req.call_args_list if c.args[:2] == ("PUT", "/me/player/play")]
        self.assertEqual(len(play_calls), 1)
        self.assertFalse(sp.load_resume_state()["paused_by_idle"])

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_waits_for_inflight_pause_to_land_and_resumes(self, mock_req):
        sp.PAUSE_SETTLE_SEC = 1.0
        sp.PLAY_VERIFY_SEC = 0.05
        now = time.time()
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "track_uri": "spotify:track:tr1",
            "position_ms": 50000,
            "paused_by_idle": True,
            "paused_at": int(now),
            "paused_at_ts": now,
        })
        self._write_local_pos(playing=True, ts=now - 5.0)

        def delayed_pause():
            time.sleep(0.15)
            self._write_local_pos(playing=False, ts=time.time())

        t = threading.Thread(target=delayed_pause)
        t.start()
        try:
            mock_req.side_effect = [
                {"is_playing": True, "device": {"id": "vps_dev_1", "name": "VPS Radio", "is_active": True}},
                {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": True}]},
                {},
                {},
            ]
            with self.assertRaises(SystemExit) as cm:
                sp.cmd_play(idle_mode=True)
            self.assertEqual(cm.exception.code, 0)
        finally:
            t.join(timeout=2.0)

        play_calls = [c for c in mock_req.call_args_list if c.args[:2] == ("PUT", "/me/player/play")]
        self.assertGreaterEqual(len(play_calls), 1)
        self.assertFalse(sp.load_resume_state()["paused_by_idle"])

    @patch("time.sleep")
    @patch("spotify_helper._spotify_request")
    def test_idle_resume_fast_path_retries_403_and_falls_back_to_snapshot_when_silent(self, mock_req, mock_sleep):
        sp.PLAY_VERIFY_SEC = 0.05
        now = time.time()
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "context_uri": "spotify:playlist:pl_fb",
            "track_uri": "spotify:track:tr_fb",
            "track_name": "Fallback Track",
            "position_ms": 66000,
            "paused_by_idle": True,
            "paused_at": int(now),
            "paused_at_ts": now,
        })
        self._write_local_pos(playing=False, ts=now)

        mock_req.side_effect = [
            {"is_playing": False, "device": {"id": "vps_dev_1", "name": "VPS Radio", "is_active": True}},
            {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": True}]},
            sp.SpotifyAPIError(403, "Restriction violated"),
            {},
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)

        play_calls = [c for c in mock_req.call_args_list if c.args[:2] == ("PUT", "/me/player/play")]
        self.assertEqual(len(play_calls), 3)
        self.assertIsNone(play_calls[0].kwargs.get("body"))
        self.assertIsNone(play_calls[1].kwargs.get("body"))
        self.assertEqual(
            play_calls[2].kwargs.get("body"),
            {
                "context_uri": "spotify:playlist:pl_fb",
                "offset": {"uri": "spotify:track:tr_fb"},
                "position_ms": 66000,
            },
        )
        self.assertFalse(sp.load_resume_state()["paused_by_idle"])

    @patch("spotify_helper._spotify_request")
    def test_idle_resume_aborts_before_play_if_idle_flag_returns(self, mock_req):
        sp.PAUSE_SETTLE_SEC = 0.5
        now = time.time()
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "track_uri": "spotify:track:tr1",
            "paused_by_idle": True,
            "paused_at": int(now),
            "paused_at_ts": now,
        })

        def fake_req(method, path, params=None, body=None):
            if method == "GET" and path == "/me/player":
                self._touch_idle_flag()
                return {
                    "is_playing": True,
                    "device": {"id": "vps_dev_1", "name": "VPS Radio", "is_active": True},
                }
            raise AssertionError(f"unexpected call: {method} {path}")

        mock_req.side_effect = fake_req
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_play(idle_mode=True)
        self.assertEqual(cm.exception.code, 0)
        play_calls = [c for c in mock_req.call_args_list if c.args[:2] == ("PUT", "/me/player/play")]
        self.assertEqual(play_calls, [])
        self.assertTrue(sp.load_resume_state()["paused_by_idle"])

    @patch("time.sleep")
    @patch("spotify_helper._spotify_request")
    def test_cmd_next_revives_expired_session_from_snapshot_on_404(self, mock_req, mock_sleep):
        sp.save_resume_state({
            "device_id": "vps_dev_1",
            "context_uri": "spotify:playlist:pl_next",
            "track_uri": "spotify:track:tr_old",
            "position_ms": 147000,
            "shuffle_state": True,
            "paused_by_idle": False,
        })
        mock_req.side_effect = [
            sp.SpotifyAPIError(404, "Player command failed: No active device found"),
            {"devices": [{"id": "vps_dev_1", "name": "VPS Radio", "is_active": False}]},
            {},
            {},
            {},
            {},
        ]
        with self.assertRaises(SystemExit) as cm:
            sp.cmd_next()
        self.assertEqual(cm.exception.code, 0)
        mock_req.assert_any_call(
            "PUT",
            "/me/player/play",
            params={"device_id": "vps_dev_1"},
            body={
                "context_uri": "spotify:playlist:pl_next",
                "offset": {"uri": "spotify:track:tr_old"},
                "position_ms": 147000,
            },
        )
        mock_req.assert_any_call(
            "PUT",
            "/me/player/shuffle",
            params={"state": "true", "device_id": "vps_dev_1"},
        )
        mock_req.assert_any_call(
            "POST",
            "/me/player/next",
            params={"device_id": "vps_dev_1"},
        )
        self.assertFalse(sp.load_resume_state()["paused_by_idle"])


if __name__ == "__main__":
    unittest.main()
