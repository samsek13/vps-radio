#!/usr/bin/env python3
"""Offline unit & HTTP integration tests for personal collections API and helpers (silent, isolated)."""
import base64
import importlib.machinery
import importlib.util
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
import zlib
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent


def load_module(name: str, path: Path):
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    spec = importlib.util.spec_from_loader(name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


class TestHelperCollectionsUnits(unittest.TestCase):
    def setUp(self):
        self.tmpdir = Path(tempfile.mkdtemp(prefix="test_helper_col_"))

    def tearDown(self):
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def test_qqmusic_collections_zlib_b64_and_items(self):
        qqm = load_module("qqm_col_test", ROOT / "qqmusic-helper")
        cred_file = self.tmpdir / "qqmusic_cred.json"
        meta_cache = self.tmpdir / "qqmusic_meta_cache.json"

        # 1. Unauthenticated -> exit 22 with not_logged_in JSON
        with mock.patch.object(qqm, "CRED_FILE", str(cred_file)), \
             mock.patch.object(qqm, "META_CACHE_CANDIDATES", [str(meta_cache)]):
            buf = io.StringIO()
            with mock.patch("sys.stdout", buf):
                with self.assertRaises(SystemExit) as cm:
                    qqm.cmd_collections(["playlists"])
            self.assertEqual(cm.exception.code, 22)
            err_obj = json.loads(buf.getvalue())
            self.assertEqual(err_obj["code"], "not_logged_in")
            self.assertFalse(err_obj["logged_in"])

        cred = {
            "musicid": 123456,
            "str_musicid": "123456",
            "musickey": "Q_H_L_TESTKEY",
            "loginType": 2,
            "nick": "测试号",
        }
        cred_file.write_text(json.dumps(cred), encoding="utf-8")

        def fake_post_musicu(modules, **kwargs):
            if "uinfo" in modules:
                return {"uinfo": {"code": 0, "data": {"nickname": "测试号"}}, "vip": {"code": 0, "data": {"is_vip": True}}}
            if "created" in modules:
                return {
                    "created": {
                        "code": 0,
                        "data": {
                            "v_delTid": ["999"],
                            "v_playlist": [
                                {"dirId": 201, "tid": 111, "dirName": "我喜欢", "songNum": 292, "picUrl": "http://img/like.jpg"},
                                {"dirId": 6, "tid": 222, "dirName": "工作歌单", "songNum": 15, "bigpicUrl": "http://img/work.jpg"},
                                {"dirId": 7, "tid": 0, "dirName": "空歌单", "songNum": 0},
                                {"dirId": 8, "tid": 999, "dirName": "已删除", "songNum": 5},
                            ],
                        },
                    }
                }
            if "req_0" in modules and modules["req_0"].get("method") == "uniform_get_Dissinfo":
                return {
                    "req_0": {
                        "code": 0,
                        "data": {
                            "total_song_num": 1,
                            "songlist": [{
                                "mid": "0039MnYb0qxYhV",
                                "name": "晴天",
                                "interval": 269,
                                "singer": [{"name": "周杰伦"}],
                                "album": {"name": "叶惠美", "mid": "000MkjYN19m0yN"},
                            }],
                        },
                    }
                }
            return {}

        def fake_http_request(url, **kwargs):
            if "reqtype=3" in url:
                payload = {
                    "code": 0,
                    "data": {
                        "has_more": 0,
                        "cdlist": [{
                            "dissid": 8513956839,
                            "dissname": base64.b64encode("Soul Train 70s 收藏".encode("utf-8")).decode("ascii"),
                            "nickname": base64.b64encode("收藏作者".encode("utf-8")).decode("ascii"),
                            "uin": 98765,
                            "songnum": 417,
                            "listennum": 8984,
                            "logo": "http://img.y.qq.com/sub.jpg",
                        }],
                    },
                }
                raw = b"\x00\x00\x00\x00\x00" + zlib.compress(json.dumps(payload).encode("utf-8"))
                return 200, {}, [], raw, url
            if "reqtype=2" in url:
                payload = {
                    "code": 0,
                    "data": {
                        "has_more": 0,
                        "albumlist": [{
                            "albummid": "000MkjYN19m0yN",
                            "albumid": 8220,
                            "albumname": "叶惠美",
                            "singername": "周杰伦",
                            "songnum": 11,
                        }],
                    },
                }
                return 200, {}, [], json.dumps(payload).encode("utf-8"), url
            return 404, {}, [], b"{}", url

        with mock.patch.object(qqm, "CRED_FILE", str(cred_file)), \
             mock.patch.object(qqm, "META_CACHE_CANDIDATES", [str(meta_cache)]), \
             mock.patch.object(qqm, "post_musicu", side_effect=fake_post_musicu), \
             mock.patch.object(qqm, "http_request", side_effect=fake_http_request):
            buf = io.StringIO()
            with mock.patch("sys.stdout", buf):
                qqm.cmd_collections(["all"])
            data = json.loads(buf.getvalue())
            self.assertTrue(data["ok"])
            self.assertEqual(data["account"]["nickname"], "测试号")
            pls = data["playlists"]
            self.assertEqual(len(pls), 3)
            self.assertEqual([p["kind"] for p in pls], ["liked", "created", "subscribed"])
            self.assertTrue(pls[0]["is_liked"])
            self.assertEqual(pls[0]["cover"], "https://img/like.jpg")
            self.assertEqual(pls[2]["name"], "Soul Train 70s 收藏")
            self.assertEqual(pls[2]["creator"]["nickname"], "收藏作者")
            self.assertEqual(pls[2]["play_cmd"], {"cmd": "qqmusic-playlist", "args": ["8513956839", "loop"]})
            self.assertEqual(len(data["albums"]), 1)
            self.assertEqual(data["albums"][0]["play_cmd"], {"cmd": "qqmusic-album", "args": ["000MkjYN19m0yN", "loop"]})

            buf_items = io.StringIO()
            with mock.patch("sys.stdout", buf_items):
                qqm.cmd_collection_items(["playlist", "8513956839"])
            items_res = json.loads(buf_items.getvalue())
            self.assertEqual(items_res["total"], 1)
            self.assertEqual(items_res["items"][0]["title"], "晴天")
            self.assertEqual(items_res["items"][0]["album"], "叶惠美")
            self.assertEqual(items_res["items"][0]["play_cmd"], {"cmd": "qqmusic-song", "args": ["0039MnYb0qxYhV", "repeat"]})

    def test_spotify_collections_2026_items_field_and_scope_degrade(self):
        sp = load_module("sp_col_test", ROOT / "spotify-helper")
        auth_file = self.tmpdir / "spotify_auth.json"

        with mock.patch.object(sp, "CONFIG_PATH", str(auth_file)):
            buf = io.StringIO()
            with mock.patch("sys.stdout", buf):
                with self.assertRaises(SystemExit) as cm:
                    sp.cmd_collections(["playlists"])
            self.assertEqual(cm.exception.code, 22)
            self.assertEqual(json.loads(buf.getvalue())["code"], "not_logged_in")

        auth_file.write_text(json.dumps({
            "client_id": "cid", "client_secret": "csec", "refresh_token": "rt",
            "access_token": "at", "expires_at": 9999999999,
        }), encoding="utf-8")

        def fake_sp_req(method, path, params=None, body=None, raise_on_auth_error=False):
            if path == "/me":
                return {"id": "me123", "display_name": "plusdrei"}
            if path == "/me/playlists":
                return {
                    "items": [
                        {
                            "id": "pl_own",
                            "name": "My Mix",
                            "owner": {"id": "me123", "display_name": "plusdrei"},
                            "items": {"total": 40},  # 2026 Spotify API format
                            "images": [{"url": "https://img/own.jpg"}],
                            "uri": "spotify:playlist:pl_own",
                            "external_urls": {"spotify": "https://open.spotify.com/playlist/pl_own"},
                        },
                        {
                            "id": "pl_sub",
                            "name": "Curated House",
                            "owner": {"id": "other99", "display_name": "dj_other"},
                            "tracks": {"total": 18},  # legacy format
                            "images": [],
                            "uri": "spotify:playlist:pl_sub",
                            "external_urls": {"spotify": "https://open.spotify.com/playlist/pl_sub"},
                        },
                    ],
                    "next": None,
                }
            if path in ("/me/tracks", "/me/albums"):
                raise sp.SpotifyAPIError(403, "Insufficient client scope")
            if path == "/playlists/pl_own":
                return {"id": "pl_own", "name": "My Mix", "owner": {"id": "me123", "display_name": "plusdrei"}}
            if path == "/playlists/pl_own/items":
                raise sp.SpotifyAPIError(404, "Not found")
            if path == "/playlists/pl_own/tracks":
                return {
                    "items": [{
                        "item": {
                            "id": "tr1", "name": "Track One", "duration_ms": 180000,
                            "artists": [{"name": "Artist A"}],
                            "album": {"name": "Album X", "images": [{"url": "https://img/al.jpg"}]},
                            "uri": "spotify:track:tr1",
                            "external_urls": {"spotify": "https://open.spotify.com/track/tr1"},
                        }
                    }],
                    "next": None,
                }
            return {}

        with mock.patch.object(sp, "CONFIG_PATH", str(auth_file)), \
             mock.patch.object(sp, "_spotify_request", side_effect=fake_sp_req):
            buf = io.StringIO()
            with mock.patch("sys.stdout", buf):
                with self.assertRaises(SystemExit) as cm:
                    sp.cmd_collections(["all"])
            self.assertEqual(cm.exception.code, 0)
            res = json.loads(buf.getvalue())
            pls = res["playlists"]
            self.assertEqual(len(pls), 2)
            self.assertEqual(pls[0]["track_count"], 40)
            self.assertFalse(pls[0]["subscribed"])
            self.assertEqual(pls[1]["track_count"], 18)
            self.assertTrue(pls[1]["subscribed"])
            self.assertEqual(res["liked_tracks"], [])
            self.assertEqual(len(res["warnings"]), 2)
            self.assertEqual(res["warnings"][0]["scope_required"], "user-library-read")

            buf_items = io.StringIO()
            with mock.patch("sys.stdout", buf_items):
                with self.assertRaises(SystemExit) as cm2:
                    sp.cmd_collection_items(["playlist", "pl_own"])
            self.assertEqual(cm2.exception.code, 0)
            ires = json.loads(buf_items.getvalue())
            self.assertEqual(ires["total"], 1)
            self.assertEqual(ires["items"][0]["title"], "Track One")
            self.assertEqual(ires["items"][0]["artists"], ["Artist A"])

    def test_bilibili_cookie_and_collections(self):
        bili = load_module("bili_col_test", ROOT / "bilibili-helper")
        cookie_file = self.tmpdir / "bilibili_cookie"

        with mock.patch.object(bili, "COOKIE_FILE", str(cookie_file)):
            with self.assertRaises(SystemExit) as cm:
                bili.cmd_cookie_set(["buvid3=abc"])
            self.assertEqual(cm.exception.code, 24)

            with mock.patch.object(bili, "_bili_nav", return_value={"isLogin": True, "mid": 888, "uname": "B站UP", "face": "http://img/f.jpg"}):
                buf = io.StringIO()
                with mock.patch("sys.stdout", buf):
                    bili.cmd_cookie_set(["SESSDATA=secret_val; bili_jct=xyz"])
                self.assertIn("已登录: B站UP (mid=888)", buf.getvalue())
                self.assertTrue(cookie_file.exists())

            def fake_http_req(url, **kwargs):
                if "created/list-all" in url:
                    return json.dumps({
                        "code": 0,
                        "data": {
                            "list": [
                                {"id": 1001, "title": "公开收藏夹", "media_count": 12, "attr": 0, "cover": "http://i0.hdslb.com/a.jpg"},
                                {"id": 1002, "title": "私密收藏夹", "media_count": 5, "attr": 2, "cover": "http://i0.hdslb.com/b.jpg"},
                            ]
                        },
                    }).encode("utf-8")
                if "collected/list" in url:
                    return json.dumps({
                        "code": 0,
                        "data": {
                            "has_more": False,
                            "list": [
                                {"id": 2001, "type": 11, "title": "他人收藏夹", "media_count": 30, "upper": {"mid": 555, "name": "作者A"}},
                                {"id": 3001, "type": 21, "title": "Tiny Desk 合集", "media_count": 117, "upper": {"mid": 151440561, "name": "搬运UP"}},
                            ],
                        },
                    }).encode("utf-8")
                if "resource/list" in url:
                    return json.dumps({
                        "code": 0,
                        "data": {
                            "info": {"title": "公开收藏夹", "media_count": 1, "cover": "http://i0.hdslb.com/a.jpg"},
                            "has_more": False,
                            "medias": [{"bvid": "BV1xx411c7mD", "title": "Live Set", "duration": 310, "upper": {"name": "DJ"}, "cover": "http://i0.hdslb.com/v.jpg"}],
                        },
                    }).encode("utf-8")
                return b"{}"

            with mock.patch.object(bili, "_bili_nav", return_value={"isLogin": True, "mid": 888, "uname": "B站UP", "face": "http://img/f.jpg"}), \
                 mock.patch.object(bili, "http_request", side_effect=fake_http_req):
                buf = io.StringIO()
                with mock.patch("sys.stdout", buf):
                    bili.cmd_collections(["favs"])
                col = json.loads(buf.getvalue())
                favs = col["favs"]
                self.assertEqual(len(favs), 4)
                self.assertFalse(favs[0]["is_private"])
                self.assertTrue(favs[1]["is_private"])
                self.assertEqual(favs[2]["item_kind"], "fav")
                self.assertTrue(favs[2]["subscribed"])
                self.assertEqual(favs[3]["item_kind"], "season")
                self.assertEqual(favs[3]["play_cmd"], {"cmd": "bilibili-season", "args": ["https://space.bilibili.com/151440561/lists?sid=3001", "loop"]})

                buf_it = io.StringIO()
                with mock.patch("sys.stdout", buf_it):
                    bili.cmd_collection_items(["fav", "1001"])
                it_res = json.loads(buf_it.getvalue())
                self.assertEqual(it_res["items"][0]["id"], "BV1xx411c7mD")
                self.assertEqual(it_res["items"][0]["play_cmd"], {"cmd": "bilibili-video", "args": ["BV1xx411c7mD", "repeat"]})

            bili.cmd_cookie_clear()
            self.assertEqual(cookie_file.read_text(encoding="utf-8"), "")


class TestRadioAdminCollectionsAPI(unittest.TestCase):
    def setUp(self):
        self.ra = load_module("radio_admin_col_test", ROOT / "radio-admin")
        self.tmpdir = Path(tempfile.mkdtemp(prefix="test_ra_col_"))
        self.audit_file = self.tmpdir / "audit.jsonl"
        self.state_file = self.tmpdir / "source.state"
        self.cmd_fifo = self.tmpdir / "cmd.fifo"
        self.cmd_fifo.write_text("", encoding="utf-8")
        self.token = "col-test-secret-token"
        self.token_file = self.tmpdir / "admin_token"
        self.token_file.write_text(self.token, encoding="utf-8")

        self.ne_cookie = self.tmpdir / "netease_cookie"
        self.qqm_cred = self.tmpdir / "qqmusic_cred.json"
        self.sp_auth = self.tmpdir / "spotify_auth.json"
        self.bili_cookie = self.tmpdir / "bilibili_cookie"
        self.xhs_cookie = self.tmpdir / "xiaohongshu_cookie"

        self.ra._collections_cache.clear()
        self.patches = [
            mock.patch.object(self.ra, "AUDIT_LOG_FILE", self.audit_file),
            mock.patch.object(self.ra, "STATE_FILE", self.state_file),
            mock.patch.object(self.ra, "CMD_FIFO", self.cmd_fifo),
            mock.patch.object(self.ra, "TOKEN_FILE", self.token_file),
            mock.patch.object(self.ra, "NETEASE_COOKIE", self.ne_cookie),
            mock.patch.object(self.ra, "QQM_CRED_FILE", self.qqm_cred),
            mock.patch.object(self.ra, "SPOTIFY_AUTH_FILE", self.sp_auth),
            mock.patch.object(self.ra, "BILI_COOKIE_FILE", self.bili_cookie),
            mock.patch.object(self.ra, "XHS_COOKIE_FILE", self.xhs_cookie),
            mock.patch.object(self.ra, "IDLE_FLAG", self.tmpdir / "idle.on"),
        ]
        for p in self.patches:
            p.start()

        self.srv = self.ra.RadioHTTPServer(("127.0.0.1", 0), self.ra.Handler)
        self.port = self.srv.server_address[1]
        self.thread = threading.Thread(target=self.srv.serve_forever, daemon=True)
        self.thread.start()

    def tearDown(self):
        self.srv.shutdown()
        self.srv.server_close()
        for p in reversed(self.patches):
            p.stop()
        shutil.rmtree(self.tmpdir, ignore_errors=True)

    def _req(self, method: str, path: str, body=None, auth: bool = True):
        hdrs = {}
        if auth:
            hdrs["Authorization"] = f"Bearer {self.token}"
        data = None
        if body is not None:
            hdrs["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=data,
            method=method,
            headers=hdrs,
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return resp.status, json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            return e.code, json.loads(e.read().decode("utf-8"))

    def test_auth_required_for_all_new_endpoints(self):
        for method, path, body in (
            ("GET", "/api/collections", None),
            ("GET", "/api/collections/netease", None),
            ("GET", "/api/collections/netease/items?type=playlist&id=1", None),
            ("GET", "/api/bilibili-status", None),
            ("POST", "/api/netease-login-cookie", {"cookie": "MUSIC_U=x"}),
            ("POST", "/api/netease-logout", {}),
            ("POST", "/api/bilibili-cookie", {"cookie": "SESSDATA=x"}),
            ("POST", "/api/bilibili-logout", {}),
        ):
            st, d = self._req(method, path, body=body, auth=False)
            self.assertEqual(st, 401, f"{method} {path} must require Bearer auth")
            self.assertEqual(d["error"], "unauthorized")

    def test_overview_and_validation_errors(self):
        self.ne_cookie.write_text("MUSIC_U=demo_token; __csrf=abc", encoding="utf-8")
        self.qqm_cred.write_text(json.dumps({"musickey": "mk", "musicid": 1}), encoding="utf-8")
        st, d = self._req("GET", "/api/collections")
        self.assertEqual(st, 200)
        self.assertTrue(d["platforms"]["netease"]["cookie_configured"])
        self.assertTrue(d["platforms"]["qqmusic"]["cookie_configured"])
        self.assertFalse(d["platforms"]["spotify"]["cookie_configured"])
        self.assertFalse(d["platforms"]["bilibili"]["cookie_configured"])

        st404, _ = self._req("GET", "/api/collections/unknown")
        self.assertEqual(st404, 404)
        st400, _ = self._req("GET", "/api/collections/netease?scope=badscope")
        self.assertEqual(st400, 400)
        st400_2, _ = self._req("GET", "/api/collections/netease?limit=999")
        self.assertEqual(st400_2, 400)
        st400_3, _ = self._req("GET", "/api/collections/netease/items?type=playlist")
        self.assertEqual(st400_3, 400)

    def test_netease_collections_items_cache_and_cookie_audit_redaction(self):
        # 1. Missing cookie -> 412 (NOT 401)
        st412, d412 = self._req("GET", "/api/collections/netease")
        self.assertEqual(st412, 412)
        self.assertEqual(d412["code"], "not_logged_in")

        api_calls: list[str] = []

        def fake_ne_api(path, cookie="", timeout=10):
            api_calls.append(path)
            if path.startswith("/api/nuser/account/get"):
                if "valid_music_u" not in cookie:
                    return {"code": 200}
                return {"code": 200, "account": {"id": 1001}, "profile": {"userId": 1001, "nickname": "samsek", "vipType": 3}}
            if path.startswith("/api/user/playlist"):
                return {
                    "code": 200,
                    "more": False,
                    "playlist": [
                        {"id": 10, "name": "我喜欢的音乐", "specialType": 5, "subscribed": False, "trackCount": 1050, "coverImgUrl": "http://img/like.jpg", "creator": {"userId": 1001, "nickname": "samsek"}},
                        {"id": 20, "name": "自建House", "specialType": 0, "subscribed": False, "trackCount": 15, "coverImgUrl": "http://img/c.jpg", "creator": {"userId": 1001, "nickname": "samsek"}},
                        {"id": 30, "name": "收藏：Its my house", "specialType": 0, "subscribed": True, "trackCount": 423, "coverImgUrl": "http://img/s.jpg", "creator": {"userId": 2002, "nickname": "dada"}},
                    ],
                }
            if path.startswith("/api/v1/discovery/recommend/resource"):
                return {"code": 200, "recommend": [{"id": 31, "name": "私人雷达", "trackCount": 55, "playcount": 999, "picUrl": "http://img/r.jpg", "creator": {"nickname": "网易"}}]}
            if path.startswith("/api/v3/discovery/recommend/songs"):
                return {"code": 200, "data": {"dailySongs": [{"id": 501, "name": "日推歌1", "dt": 200000, "fee": 8, "ar": [{"name": "歌手A"}], "al": {"name": "专辑A", "picUrl": "http://img/a.jpg"}}]}}
            if path.startswith("/api/djradio/get/subed"):
                raise RuntimeError("direct blocked")  # Force ncm fallback
            if path.startswith("/api/album/sublist"):
                return {"code": 200, "hasMore": False, "data": [{"id": 601, "name": "收藏专辑1", "size": 10, "picUrl": "http://img/al.jpg", "artists": [{"name": "艺人1"}]}]}
            if path.startswith("/api/artist/sublist"):
                return {"code": 200, "hasMore": False, "data": [{"id": 701, "name": "关注歌手1", "albumSize": 5, "mvSize": 1, "picUrl": "http://img/ar.jpg"}]}
            if path.startswith("/api/subcount"):
                return {"code": 200, "subPlaylistCount": 1}
            if path.startswith("/api/v6/playlist/detail?id=10"):
                tids = [{"id": 10000 + i} for i in range(1050)]
                emb = [{"id": 10000 + i, "name": f"Song {i}", "dt": 180000, "fee": 0, "ar": [{"name": "A"}], "al": {"name": "AL"}} for i in range(100)]
                return {"code": 200, "playlist": {"id": 10, "name": "我喜欢的音乐", "trackCount": 1050, "tracks": emb, "trackIds": tids, "creator": {"userId": 1001, "nickname": "samsek"}}}
            if path.startswith("/api/song/detail/"):
                return {
                    "code": 200,
                    "songs": [
                        {"id": 11000, "name": "Deep Track 1000", "dt": 210000, "fee": 8, "ar": [{"name": "DeepArtist"}], "al": {"name": "DeepAlbum", "picUrl": "http://img/d.jpg"}},
                        {"id": 11001, "name": "Deep Track 1001", "dt": 220000, "fee": 1, "ar": [{"name": "DeepArtist"}], "al": {"name": "DeepAlbum", "picUrl": "http://img/d.jpg"}},
                    ],
                }
            return {"code": 404}

        def fake_ne_ncm(path, cookie="", timeout=10):
            if path.startswith("/dj/sublist"):
                return {"code": 200, "hasMore": False, "djRadios": [{"id": 801, "name": "播客1", "programCount": 12, "category": "电音", "picUrl": "http://img/dj.jpg", "dj": {"nickname": "主播"}}]}
            raise ConnectionRefusedError("ncm-api offline")

        with mock.patch.object(self.ra, "_netease_api_get", side_effect=fake_ne_api), \
             mock.patch.object(self.ra, "_netease_ncm_get", side_effect=fake_ne_ncm):
            # Invalid cookie via POST -> 400
            st_bad, _ = self._req("POST", "/api/netease-login-cookie", body={"cookie": "MUSIC_U=expired_tok"})
            self.assertEqual(st_bad, 400)

            # Valid cookie with Set-Cookie attributes & ;; delimiters -> 200
            raw_cookie = "MUSIC_U=valid_music_u; Max-Age=1296000; Path=/;; __csrf=csrf999; HttpOnly"
            st_ok, d_ok = self._req("POST", "/api/netease-login-cookie", body={"cookie": raw_cookie})
            self.assertEqual(st_ok, 200)
            self.assertEqual(d_ok["account"]["nickname"], "samsek")
            saved_cookie = self.ne_cookie.read_text(encoding="utf-8").strip()
            self.assertEqual(saved_cookie, "MUSIC_U=valid_music_u; __csrf=csrf999")

            # Verify audit log redacted cookie plaintext
            audit_raw = self.audit_file.read_text(encoding="utf-8")
            self.assertNotIn("valid_music_u", audit_raw)
            self.assertNotIn("csrf999", audit_raw)

            # Subscribed playlists filter
            st_sub, d_sub = self._req("GET", "/api/collections/netease?scope=subscribed")
            self.assertEqual(st_sub, 200)
            self.assertEqual(d_sub["counts"], {"total": 3, "created": 2, "subscribed": 1, "liked": 1})
            self.assertEqual(d_sub["total"], 1)
            self.assertEqual(d_sub["items"][0]["id"], "30")
            self.assertEqual(d_sub["items"][0]["cover"], "https://img/s.jpg")

            # Cache hit on repeat call with different scope/q
            calls_before = len(api_calls)
            st_q, d_q = self._req("GET", "/api/collections/netease?scope=all&q=house")
            self.assertEqual(st_q, 200)
            self.assertEqual(d_q["total"], 2)
            self.assertEqual(len(api_calls), calls_before)

            # refresh=1 bypasses cache
            self._req("GET", "/api/collections/netease?refresh=1")
            self.assertGreater(len(api_calls), calls_before)

            # Podcasts fallback to ncm-api
            st_pod, d_pod = self._req("GET", "/api/collections/netease?type=podcasts")
            self.assertEqual(st_pod, 200)
            self.assertEqual(d_pod["items"][0]["name"], "播客1")

            # Recent when ncm-api offline -> 200 with warning
            st_rec, d_rec = self._req("GET", "/api/collections/netease?type=recent")
            self.assertEqual(st_rec, 200)
            self.assertEqual(d_rec["items"], [])
            self.assertIn("warning", d_rec)

            # Deep pagination (>1000 songs) via v6 + /api/song/detail/
            st_deep, d_deep = self._req("GET", "/api/collections/netease/items?type=playlist&id=10&offset=1000&limit=2")
            self.assertEqual(st_deep, 200)
            self.assertEqual(d_deep["total"], 1050)
            self.assertTrue(d_deep["has_more"])
            self.assertEqual([t["title"] for t in d_deep["items"]], ["Deep Track 1000", "Deep Track 1001"])
            self.assertTrue(d_deep["items"][1]["vip_only"])

            # Logout clears cookie file & invalidates cache
            st_out, _ = self._req("POST", "/api/netease-logout", body={})
            self.assertEqual(st_out, 200)
            self.assertEqual(self.ne_cookie.read_text(encoding="utf-8"), "")
            st_after, _ = self._req("GET", "/api/collections/netease")
            self.assertEqual(st_after, 412)

    def test_bilibili_and_helper_bridged_endpoints(self):
        # Mock bilibili helper execution through /api/bilibili-cookie, /api/collections/bilibili, /api/bilibili-logout
        def fake_subproc(cmd, **kwargs):
            prog = Path(cmd[0]).name
            if prog == "bilibili-helper":
                sub = cmd[1]
                if sub == "cookie-set":
                    self.bili_cookie.write_text(cmd[2], encoding="utf-8")
                    return subprocess.CompletedProcess(cmd, 0, "已登录: B站测试 (mid=888)\n", "")
                if sub == "login-status":
                    return subprocess.CompletedProcess(cmd, 0, "已登录: B站测试 (mid=888)\n", "")
                if sub == "cookie-clear":
                    self.bili_cookie.write_text("", encoding="utf-8")
                    return subprocess.CompletedProcess(cmd, 0, "已清除 Bilibili Cookie\n", "")
                if sub == "collections":
                    return subprocess.CompletedProcess(cmd, 0, json.dumps({
                        "ok": True, "platform": "bilibili", "logged_in": True,
                        "account": {"mid": "888", "nickname": "B站测试"},
                        "favs": [
                            {"id": "1001", "name": "自建收藏", "subscribed": False, "is_liked": False, "kind": "created", "track_count": 3},
                            {"id": "2001", "name": "他人合集", "subscribed": True, "is_liked": False, "kind": "subscribed", "item_kind": "season", "track_count": 20},
                        ],
                    }), "")
                if sub == "collection-items":
                    return subprocess.CompletedProcess(cmd, 0, json.dumps({
                        "ok": True, "platform": "bilibili", "type": "fav", "id": "1001",
                        "meta": {"id": "1001", "name": "自建收藏"},
                        "items": [{"index": 0, "id": "BV1xx411c7mD", "title": "测试视频", "artists": ["UP"], "duration_sec": 60}],
                    }), "")
            if prog == "qqmusic-helper" and cmd[1] == "collections":
                return subprocess.CompletedProcess(cmd, 22, json.dumps({
                    "ok": False, "logged_in": False, "platform": "qqmusic", "code": "not_logged_in", "error": "未登录",
                }), "")
            return subprocess.CompletedProcess(cmd, 1, "", "unexpected")

        with mock.patch("subprocess.run", side_effect=fake_subproc):
            st_c, d_c = self._req("POST", "/api/bilibili-cookie", body={"cookie": "SESSDATA=secret_bili_sess"})
            self.assertEqual(st_c, 200)
            self.assertIn("B站测试", d_c["message"])
            self.assertNotIn("secret_bili_sess", self.audit_file.read_text(encoding="utf-8"))

            st_col, d_col = self._req("GET", "/api/collections/bilibili?scope=subscribed")
            self.assertEqual(st_col, 200)
            self.assertEqual(d_col["total"], 1)
            self.assertEqual(d_col["items"][0]["id"], "2001")

            st_it, d_it = self._req("GET", "/api/collections/bilibili/items?type=fav&id=1001")
            self.assertEqual(st_it, 200)
            self.assertEqual(d_it["items"][0]["id"], "BV1xx411c7mD")

            st_qq, d_qq = self._req("GET", "/api/collections/qqmusic")
            self.assertEqual(st_qq, 412)
            self.assertEqual(d_qq["code"], "not_logged_in")

            st_lout, _ = self._req("POST", "/api/bilibili-logout", body={})
            self.assertEqual(st_lout, 200)


if __name__ == "__main__":
    unittest.main()
