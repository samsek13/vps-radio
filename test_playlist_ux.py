#!/usr/bin/env python3
"""Offline unit & integration tests for playlist UX overhaul (silent, isolated)."""
import importlib.machinery
import importlib.util
import json
import os
import re
import subprocess
import sys
import tempfile
import threading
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


class TestJamPlaylistHelper(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp.name)
        self.pl_dir = self.tmp_path / "playlists"
        self.media_dir = self.tmp_path / "media"
        self.media_dir.mkdir(parents=True)
        self.yt_cache = self.tmp_path / "yt_cache"
        self.yt_cache.mkdir(parents=True)
        self.qqm_cache = self.tmp_path / "qqm_meta.json"
        self.xyz_cache = self.tmp_path / "xyz_meta.json"

        self.qqm_cache.write_text(
            json.dumps({"0039MnYb0qxYhV": {"duration": 295.4, "singer": "周杰伦"}}),
            encoding="utf-8",
        )
        self.xyz_cache.write_text(
            json.dumps({"64f0a1b2c3d4e5f60718293a": {"duration": 1845}}),
            encoding="utf-8",
        )
        (self.yt_cache / "dQw4w9WgXcQ.json").write_text(
            json.dumps({"duration": 213}), encoding="utf-8"
        )
        (self.media_dir / "a.mp3").write_bytes(b"fake")
        (self.media_dir / "b.flac").write_bytes(b"fake")

        self.env = os.environ.copy()
        self.env.update({
            "JAM_PLAYLIST_DIR": str(self.pl_dir),
            "JAM_MEDIA_DIR": str(self.media_dir),
            "JAM_QQM_CACHE_RUN": str(self.qqm_cache),
            "JAM_QQM_CACHE_LIB": str(self.tmp_path / "missing_qqm.json"),
            "JAM_XYZ_CACHE_RUN": str(self.xyz_cache),
            "JAM_XYZ_CACHE_LIB": str(self.tmp_path / "missing_xyz.json"),
            "JAM_YT_CACHE_DIR": str(self.yt_cache),
        })

    def tearDown(self):
        self.tmp.cleanup()

    def run_helper(self, *args: str, stdin_obj=None, extra_env=None):
        env = dict(self.env)
        if extra_env:
            env.update(extra_env)
        res = subprocess.run(
            [sys.executable, str(ROOT / "jam-playlist-helper"), *args],
            input=json.dumps(stdin_obj, ensure_ascii=False) if stdin_obj is not None else None,
            capture_output=True,
            text=True,
            env=env,
            timeout=15,
        )
        self.assertEqual(res.returncode, 0, f"stderr={res.stderr}\nstdout={res.stdout}")
        return json.loads(res.stdout)

    def test_enrich_tracks_and_ffprobe_guard(self):
        with mock.patch.dict(os.environ, self.env):
            mod = load_module("jam_pl_helper_test", ROOT / "jam-playlist-helper")
        tracks = [
            {"source": "qqmusic", "id": "0039MnYb0qxYhV", "title": "晴天"},
            {"source": "xiaoyuzhou", "id": "64F0A1B2C3D4E5F60718293A", "title": "播客单集"},
            {"source": "youtube", "id": "dQw4w9WgXcQ", "title": "Never Gonna Give You Up"},
            {"source": "youtube", "id": "../escape", "title": "Bad"},
            {"source": "file", "id": str(self.media_dir / "a.mp3"), "title": "a.mp3"},
        ]
        with mock.patch.object(mod, "_probe_local_duration", return_value=123.4) as m_probe:
            out = mod.enrich_tracks_from_cache(tracks, probe_local_limit=5)
            m_probe.assert_called_once()
        self.assertEqual(out[0]["duration"], 295.4)
        self.assertEqual(out[0]["artist"], "周杰伦")
        self.assertEqual(out[1]["duration"], 1845.0)
        self.assertEqual(out[2]["duration"], 213.0)
        self.assertNotIn("duration", out[3])
        self.assertEqual(out[4]["duration"], 123.4)

        # Exceeding probe_local_limit skips ffprobe
        with mock.patch.object(mod, "_probe_local_duration", return_value=99.0) as m_probe2:
            mod.enrich_tracks_from_cache([tracks[4], tracks[4]], probe_local_limit=1)
            m_probe2.assert_not_called()

    def test_preview_does_not_write_playlist(self):
        prev = self.run_helper("preview", "file", "folder")
        self.assertEqual(prev["count"], 2)
        self.assertEqual([t["title"] for t in prev["tracks"]], ["a.mp3", "b.flac"])
        # Confirm default.json was NOT created by preview
        self.assertFalse((self.pl_dir / "default.json").exists())

    def test_add_json_position_move_remove(self):
        r1 = self.run_helper(
            "add-json",
            "default",
            stdin_obj=[
                {"source": "qqmusic", "id": "0039MnYb0qxYhV", "title": "晴天"},
                {"source": "youtube", "id": "dQw4w9WgXcQ", "title": "Rick"},
            ],
        )
        self.assertEqual(r1["added_index"], 0)
        self.assertEqual(r1["added_count"], 2)
        self.assertEqual(r1["tracks"][0]["duration"], 295.4)
        self.assertEqual(r1["tracks"][1]["duration"], 213.0)

        # Insert at position 1 (undo restore scenario)
        r2 = self.run_helper(
            "add-json",
            "default",
            stdin_obj=[{"source": "xiaoyuzhou", "id": "64f0a1b2c3d4e5f60718293a", "title": "Middle"}],
            extra_env={"JAM_ADD_POS": "1"},
        )
        self.assertEqual(r2["added_index"], 1)
        self.assertEqual([t["title"] for t in r2["tracks"]], ["晴天", "Middle", "Rick"])

        # Move index 2 -> 0
        r3 = self.run_helper("move", "default", "2", "0")
        self.assertEqual([t["title"] for t in r3["tracks"]], ["Rick", "晴天", "Middle"])

        # Remove index 1
        r4 = self.run_helper("remove", "default", "1")
        self.assertEqual(r4["removed"]["title"], "晴天")
        self.assertEqual([t["title"] for t in r4["playlist"]["tracks"]], ["Rick", "Middle"])

        # Get enriches without touching file mtime/content
        got = self.run_helper("get", "default")
        self.assertEqual(got["tracks"][0]["duration"], 213.0)
        self.assertEqual(got["tracks"][1]["duration"], 1845.0)


class TestRadioAdminDetectionAndAPI(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ra = load_module("radio_admin_test", ROOT / "radio-admin")

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp.name)
        self.pl_dir = self.tmp_path / "playlists"
        self.media_dir = self.tmp_path / "media"
        self.media_dir.mkdir(parents=True)
        (self.media_dir / "demo_track.mp3").write_bytes(b"fake")
        sub = self.media_dir / "nested"
        sub.mkdir()
        (sub / "unique_clip.flac").write_bytes(b"fake")

        self.orig_media = self.ra.MEDIA_DIR
        self.ra.MEDIA_DIR = self.media_dir
        self.ra._playlist_preview_cache.clear()

    def tearDown(self):
        self.ra.MEDIA_DIR = self.orig_media
        self.tmp.cleanup()

    def test_detect_playlist_source_urls_and_ids(self):
        cases = [
            ("https://music.163.com/#/song?id=186016", "netease"),
            ("分享歌单：https://163cn.tv/xyz123 (@网易云音乐)", "netease"),
            ("music.163.com/playlist?id=3778678", "netease"),
            ("https://y.qq.com/n/ryqq/playlist/7289182765", "qqmusic"),
            ("https://c6.y.qq.com/base/fcgi-bin/u?__=abc", "qqmusic"),
            ("0039MnYb0qxYhV", "qqmusic"),
            ("https://www.bilibili.com/video/BV1xx411c7mD?p=2", "bilibili"),
            ("https://b23.tv/abc123", "bilibili"),
            ("https://space.bilibili.com/151440561/lists?sid=4174394", "bilibili"),
            ("BV1xx411c7mD", "bilibili"),
            ("ml12345678", "bilibili"),
            ("https://youtu.be/dQw4w9WgXcQ", "youtube"),
            ("https://music.youtube.com/watch?v=abc&list=PL1234567890ab", "youtube"),
            ("PL1234567890abcdef", "youtube"),
            ("https://soundcloud.com/gabrielananda/likes", "soundcloud"),
            ("https://on.soundcloud.com/xyz", "soundcloud"),
            ("soundcloud://playlists:123456", "soundcloud"),
            ("https://aphextwin.bandcamp.com/album/selected-ambient-works", "bandcamp"),
            ("https://www.xiaoyuzhoufm.com/episode/64f0a1b2c3d4e5f60718293a", "xiaoyuzhou"),
            ("https://xyzfm.link/abcde", "xiaoyuzhou"),
            ("64f0a1b2c3d4e5f60718293a", "xiaoyuzhou"),
            ("https://www.xiaohongshu.com/explore/6ae9e253000000001b01cd75", "xiaohongshu"),
            ("https://www.rednote.com/discovery/item/6ae9e253000000001b01cd75?xsec_token=T", "xiaohongshu"),
            ("https://xhslink.com/o/7TExNPA5QDJ", "xiaohongshu"),
            (str(self.media_dir / "demo_track.mp3"), "file"),
            ("demo_track.mp3", "file"),
            ("unique_clip.flac", "file"),
        ]
        for raw, expected in cases:
            with self.subTest(raw=raw):
                src, cands, _ = self.ra.detect_playlist_source(raw)
                self.assertEqual(src, expected)
                self.assertEqual(cands, [])

    def test_detect_generic_shortlink_and_unsupported(self):
        with mock.patch.object(self.ra, "_expand_short_url", return_value="https://music.163.com/song?id=12345"):
            src, cands, _ = self.ra.detect_playlist_source("https://t.cn/A6xxxx")
            self.assertEqual(src, "netease")
            self.assertEqual(cands, [])

        with self.assertRaises(ValueError):
            self.ra.detect_playlist_source("https://example.com/not-supported")

    def test_detect_ambiguous_inputs(self):
        src, cands, _ = self.ra.detect_playlist_source("3778678")
        self.assertIsNone(src)
        self.assertEqual(cands, ["netease", "qqmusic", "soundcloud", "bilibili"])

        src2, cands2, _ = self.ra.detect_playlist_source("dQw4w9WgXcQ")
        self.assertIsNone(src2)
        self.assertEqual(cands2, ["youtube", "netease", "qqmusic", "bilibili"])

        src3, cands3, _ = self.ra.detect_playlist_source("周杰伦 晴天")
        self.assertIsNone(src3)
        self.assertIn("netease", cands3)
        self.assertIn("qqmusic", cands3)
        self.assertEqual(len(cands3), 8)

    def test_resolve_smart_playlist_input_bugfixes(self):
        dummy = self.ra.Handler.__new__(self.ra.Handler)
        # Bilibili space lists url must NOT capture mid 151440561 as season id
        kind, cid, _, ctx = dummy._resolve_smart_playlist_input(
            "bilibili", "https://space.bilibili.com/151440561/lists?sid=4174394"
        )
        self.assertEqual((kind, ctx), ("season", "season"))
        self.assertIn("sid=4174394", cid)

        # Bilibili b23.tv redirect to BV with ?p=2
        with mock.patch.object(
            self.ra,
            "_expand_short_url",
            return_value="https://www.bilibili.com/video/BV1xx411c7mD?p=2",
        ):
            kind, cid, _, ctx = dummy._resolve_smart_playlist_input("bilibili", "https://b23.tv/mock123")
            self.assertEqual((kind, ctx), ("track", "video"))
            self.assertIn("BV1xx411c7mD", cid)
            self.assertIn("p=2", cid)

        # Netease program routes to helper_ctx='program', not 'song'
        kind, cid, _, ctx = dummy._resolve_smart_playlist_input(
            "netease", "https://music.163.com/#/program?id=2064123456"
        )
        self.assertEqual((kind, cid, ctx), ("track", "2064123456", "program"))

        # Netease numeric ID defaults to 'song' instead of ''
        kind, cid, _, ctx = dummy._resolve_smart_playlist_input("netease", "186016")
        self.assertEqual((kind, cid, ctx), ("track", "186016", "song"))

    def test_http_resolve_preview_add_undo_flow(self):
        # Create a small mock helper launcher that writes to real jam-playlist-helper with isolated env
        mock_pl_shim = self.tmp_path / "pl_shim.py"
        mock_src_helper = self.tmp_path / "fake_qqm.py"
        mock_src_helper.write_text(
            "import sys\n"
            "for i in range(1, 7):\n"
            "    print(f'mid{i:02d} Song Title {i}')\n",
            encoding="utf-8",
        )
        mock_pl_shim.write_text(
            f"import os, sys, runpy\n"
            f"os.environ['JAM_PLAYLIST_DIR'] = {str(self.pl_dir)!r}\n"
            f"os.environ['JAM_MEDIA_DIR'] = {str(self.media_dir)!r}\n"
            f"sys.argv[0] = {str(ROOT / 'jam-playlist-helper')!r}\n"
            f"ns = runpy.run_path({str(ROOT / 'jam-playlist-helper')!r})\n",
            encoding="utf-8",
        )
        # Instead of runpy (which runs main via __main__ only if run_name='__main__'), wrap subprocess call
        # by testing Handler against patched _playlist_run & jam-playlist-helper via JAM_PLAYLIST_DIR env.
        orig_pl_run = self.ra.Handler._playlist_run
        orig_get_dur = self.ra._get_local_duration

        def isolated_pl_run(handler_self, helper_args, stdin_data=None, timeout=45, extra_env=None):
            if helper_args and helper_args[0] == "preview" and helper_args[1] == "qqmusic":
                tracks = [
                    {
                        "source": "qqmusic",
                        "id": f"mid{i:02d}",
                        "title": f"Song {i}",
                        "duration": 180.0 + i,
                    }
                    for i in range(1, 7)
                ]
                return {"source": "qqmusic", "ctx": helper_args[2], "cid": helper_args[3] if len(helper_args) > 3 else "", "count": 6, "tracks": tracks}, None
            cmd = [sys.executable, str(ROOT / "jam-playlist-helper"), *helper_args]
            env = os.environ.copy()
            env["JAM_PLAYLIST_DIR"] = str(self.pl_dir)
            env["JAM_MEDIA_DIR"] = str(self.media_dir)
            if extra_env:
                env.update({str(k): str(v) for k, v in extra_env.items()})
            r = subprocess.run(
                cmd,
                input=json.dumps(stdin_data, ensure_ascii=False) if stdin_data is not None else None,
                capture_output=True,
                text=True,
                timeout=timeout,
                env=env,
            )
            if r.returncode != 0:
                return None, r.stderr.strip() or "err"
            return json.loads(r.stdout), None

        token = "test-secret-token"
        token_file = self.tmp_path / "token"
        token_file.write_text(token, encoding="utf-8")

        with (
            mock.patch.object(self.ra, "TOKEN_FILE", token_file),
            mock.patch.object(self.ra.Handler, "_playlist_run", isolated_pl_run),
            mock.patch.object(self.ra, "_get_local_duration", return_value=210.5),
            mock.patch.object(self.ra, "resolve_qqmusic_input", return_value=("7289182765", "playlist")),
        ):
            srv = self.ra.RadioHTTPServer(("127.0.0.1", 0), self.ra.Handler)
            port = srv.server_address[1]
            th = threading.Thread(target=srv.serve_forever, daemon=True)
            th.start()
            try:
                def call_api(method, path, body=None):
                    req = urllib.request.Request(
                        f"http://127.0.0.1:{port}{path}",
                        data=json.dumps(body).encode("utf-8") if body is not None else None,
                        method=method,
                        headers={
                            "Authorization": f"Bearer {token}",
                            "Content-Type": "application/json",
                        },
                    )
                    try:
                        with urllib.request.urlopen(req, timeout=10) as resp:
                            return resp.status, json.loads(resp.read().decode("utf-8"))
                    except urllib.error.HTTPError as e:
                        return e.code, json.loads(e.read().decode("utf-8"))

                # 1. Ambiguous bare ID
                st, d1 = call_api("POST", "/api/playlists/resolve", {"name": "default", "input": "3778678", "source": "auto"})
                self.assertEqual(st, 200)
                self.assertEqual(d1["status"], "ambiguous")
                self.assertIn("netease", d1["candidates"])

                # 2. Single local file with commit_single=True -> immediate added + duration
                st, d2 = call_api("POST", "/api/playlists/resolve", {
                    "name": "default", "input": "demo_track.mp3", "source": "auto", "commit_single": True
                })
                self.assertEqual(st, 200)
                self.assertEqual(d2["status"], "added")
                self.assertEqual(d2["added_index"], 0)
                self.assertEqual(d2["playlist"]["tracks"][0]["duration"], 210.5)

                # 3. Collection URL -> confirm preview without mutating playlist
                st, d3 = call_api("POST", "/api/playlists/resolve", {
                    "name": "default",
                    "input": "https://y.qq.com/n/ryqq/playlist/7289182765",
                    "source": "auto",
                    "commit_single": True,
                })
                self.assertEqual(st, 200)
                self.assertEqual(d3["status"], "confirm")
                self.assertEqual(d3["count"], 6)
                self.assertEqual(len(d3["sample"]), 5)
                self.assertAlmostEqual(d3["total_duration"], sum(180.0 + i for i in range(1, 7)), places=1)
                _, cur_before = call_api("GET", "/api/playlists/get?name=default")
                self.assertEqual(len(cur_before["tracks"]), 1)

                # 4. Confirm import via preview_token
                tok = d3["preview_token"]
                st, d4 = call_api("POST", "/api/playlists/add", {"name": "default", "preview_token": tok})
                self.assertEqual(st, 200)
                self.assertEqual(d4["imported"], 6)
                self.assertEqual(d4["added_index"], 1)
                self.assertEqual(len(d4["playlist"]["tracks"]), 7)

                # Reusing expired/consumed token fails cleanly
                st, d4_dup = call_api("POST", "/api/playlists/add", {"name": "default", "preview_token": tok})
                self.assertEqual(st, 400)

                # 5. Remove index 3 and undo with position=3
                st, d5 = call_api("POST", "/api/playlists/remove", {"name": "default", "index": 3})
                self.assertEqual(st, 200)
                removed = d5["removed"]
                self.assertEqual(removed["id"], "mid03")
                st, d6 = call_api("POST", "/api/playlists/add", {
                    "name": "default", "tracks": [removed], "position": 3
                })
                self.assertEqual(st, 200)
                self.assertEqual(d6["added_index"], 3)
                self.assertEqual([t["id"] for t in d6["tracks"][1:]], [f"mid{i:02d}" for i in range(1, 7)])
            finally:
                srv.shutdown()
                srv.server_close()


class TestFrontendAdminPanelJS(unittest.TestCase):
    def test_js_syntax_and_pure_helpers(self):
        html = (ROOT / "admin-panel.html").read_text(encoding="utf-8")
        # Verify old selectors/dropdowns removed and new elements present
        self.assertNotIn('id="plAddSource"', html)
        self.assertNotIn('id="plPlayOrderSelect"', html)
        for must_have in (
            'id="plPlayAllBtn"',
            'id="plOrderMenuBtn"',
            'id="plOrderMenu"',
            'id="plAddBtn"',
            'id="plAddPlayBtn"',
            'id="plSourcePicker"',
            'id="plImportModal"',
            'id="plFilterInput"',
        ):
            self.assertIn(must_have, html)

        scripts = re.findall(r"<script[^>]*>([\s\S]*?)</script>", html)
        self.assertGreaterEqual(len(scripts), 1)
        main_script = scripts[-1]

        with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
            tf.write(main_script)
            js_path = tf.name
        try:
            chk = subprocess.run(["node", "--check", js_path], capture_output=True, text=True, timeout=10)
            self.assertEqual(chk.returncode, 0, f"node --check failed:\n{chk.stderr}")
        finally:
            os.unlink(js_path)

        # Extract the three pure helper functions from admin-panel.html and assert them in Node
        m_helpers = re.search(
            r"(function sniffSourceClient\(raw\)[\s\S]*?^function calcVirtualRange[\s\S]*?^\})",
            main_script,
            re.M,
        )
        self.assertIsNotNone(m_helpers, "Could not locate pure helper functions in admin-panel.html")
        test_js = m_helpers.group(1) + """
const assert = require('assert');

// 1. Test calcDropTargetIndex exhaustively for n = 1..6
for (let n = 1; n <= 6; n++) {
  for (let from = 0; from < n; from++) {
    for (let row = 0; row < n; row++) {
      for (const isTop of [true, false]) {
        const to = calcDropTargetIndex(from, row, isTop, n);
        assert.ok(to >= 0 && to < n, `out of bounds: ${to}`);
        const arr = Array.from({ length: n }, (_, k) => k);
        const [item] = arr.splice(from, 1);
        arr.splice(to, 0, item);
        if (from !== row) {
          const newFromPos = arr.indexOf(from);
          const newRowPos = arr.indexOf(row);
          if (isTop) assert.strictEqual(newFromPos, newRowPos - 1, `n=${n} from=${from} row=${row} top`);
          else assert.strictEqual(newFromPos, newRowPos + 1, `n=${n} from=${from} row=${row} bottom`);
        } else {
          assert.strictEqual(to, from);
        }
      }
    }
  }
}

// 2. Test sniffSourceClient
assert.strictEqual(sniffSourceClient('https://music.163.com/#/playlist?id=3778678').source, 'netease');
assert.strictEqual(sniffSourceClient('https://music.163.com/#/playlist?id=3778678').isCollectionHint, true);
assert.strictEqual(sniffSourceClient('https://y.qq.com/n/ryqq/songDetail/0039MnYb0qxYhV').source, 'qqmusic');
assert.strictEqual(sniffSourceClient('BV1xx411c7mD').source, 'bilibili');
assert.strictEqual(sniffSourceClient('https://youtu.be/dQw4w9WgXcQ').source, 'youtube');
assert.strictEqual(sniffSourceClient('https://soundcloud.com/user/track').source, 'soundcloud');
assert.strictEqual(sniffSourceClient('https://artist.bandcamp.com/album/test').source, 'bandcamp');
assert.strictEqual(sniffSourceClient('https://www.xiaoyuzhoufm.com/episode/64f0a1b2c3d4e5f60718293a').source, 'xiaoyuzhou');
assert.strictEqual(sniffSourceClient('64f0a1b2c3d4e5f60718293a').source, 'xiaoyuzhou');
assert.strictEqual(sniffSourceClient('https://www.xiaohongshu.com/explore/6ae9e253000000001b01cd75').source, 'xiaohongshu');
assert.strictEqual(sniffSourceClient('https://xhslink.com/o/7TExNPA5QDJ').source, 'xiaohongshu');
assert.strictEqual(sniffSourceClient('https://www.rednote.com/user/profile/6556fc45000000000802f86c').isCollectionHint, true);
assert.strictEqual(sniffSourceClient('3778678'), null);
assert.strictEqual(sniffSourceClient('晴天 周杰伦'), null);

// 3. Test calcVirtualRange bounds
assert.deepStrictEqual(calcVirtualRange(0, 480, 0, 50, 8), { start: 0, end: -1, offsetY: 0, totalHeight: 0 });
const rSmall = calcVirtualRange(0, 480, 5, 50, 8);
assert.strictEqual(rSmall.start, 0);
assert.strictEqual(rSmall.end, 4);
assert.strictEqual(rSmall.totalHeight, 250);
const rLarge = calcVirtualRange(10000, 480, 5235, 50, 8);
assert.ok(rLarge.start >= 0 && rLarge.end < 5235 && rLarge.start < rLarge.end);
assert.strictEqual(rLarge.totalHeight, 5235 * 50);
console.log('ALL_JS_TESTS_OK');
"""
        run_js = subprocess.run(["node", "-e", test_js], capture_output=True, text=True, timeout=10)
        self.assertEqual(run_js.returncode, 0, f"node helper tests failed:\n{run_js.stderr}\n{run_js.stdout}")
        self.assertIn("ALL_JS_TESTS_OK", run_js.stdout)


if __name__ == "__main__":
    unittest.main()
