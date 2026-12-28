#!/usr/bin/env python3
"""Offline unit & HTTP integration tests for audit logging and /api/logs endpoints."""
import importlib.machinery
import importlib.util
import json
import os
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


class TestAuditLogAPI(unittest.TestCase):
    def setUp(self):
        self.ra = load_module("radio_admin_audit_test", ROOT / "radio-admin")
        self.tmpdir = Path(tempfile.mkdtemp(prefix="test_audit_log_"))
        self.audit_file = self.tmpdir / "audit.jsonl"
        self.state_file = self.tmpdir / "source.state"
        self.cmd_fifo = self.tmpdir / "cmd.fifo"
        self.cmd_fifo.write_text("", encoding="utf-8")
        self.token = "audit-test-secret-token"
        self.token_file = self.tmpdir / "admin_token"
        self.token_file.write_text(self.token, encoding="utf-8")
        self.media_dir = self.tmpdir / "media"
        self.media_dir.mkdir(parents=True)

        self.patches = [
            mock.patch.object(self.ra, "AUDIT_LOG_FILE", self.audit_file),
            mock.patch.object(self.ra, "STATE_FILE", self.state_file),
            mock.patch.object(self.ra, "CMD_FIFO", self.cmd_fifo),
            mock.patch.object(self.ra, "TOKEN_FILE", self.token_file),
            mock.patch.object(self.ra, "MEDIA_DIR", self.media_dir),
            mock.patch.object(self.ra, "VOL_FILE", self.tmpdir / "bus_volume"),
            mock.patch.object(self.ra, "SPEED_FILE", self.tmpdir / "play_speed"),
            mock.patch.object(self.ra, "RUN_SPEED_FILE", self.tmpdir / "run_play_speed"),
            mock.patch.object(self.ra, "SEEK_OFFSET_FILE", self.tmpdir / "seek_offset"),
            mock.patch.object(self.ra, "FFMPEG_PROGRESS_FILE", self.tmpdir / "ffmpeg.progress"),
            mock.patch.object(self.ra, "FFMPEG_DURATION_FILE", self.tmpdir / "ffmpeg.duration"),
            mock.patch.object(self.ra, "FFMPEG_RELAY_OFFSET_FILE", self.tmpdir / "ffmpeg.relay_offset"),
            mock.patch.object(self.ra, "IDLE_FLAG", self.tmpdir / "idle.on"),
            mock.patch.object(self.ra, "_np_cmd_ts", 0.0),
            mock.patch.object(self.ra, "_np_forward_ts", 0.0),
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

    def _req(self, method: str, path: str, body=None, auth: bool = True, headers: dict | None = None):
        hdrs = {}
        if auth:
            hdrs["Authorization"] = f"Bearer {self.token}"
        if body is not None:
            hdrs["Content-Type"] = "application/json"
            data = json.dumps(body).encode("utf-8")
        else:
            data = None
        if headers:
            hdrs.update(headers)
        req = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}",
            data=data,
            method=method,
            headers=hdrs,
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                raw = resp.read().decode("utf-8")
                ctype = resp.headers.get("Content-Type", "")
                return resp.status, ctype, raw
        except urllib.error.HTTPError as e:
            raw = e.read().decode("utf-8")
            ctype = e.headers.get("Content-Type", "")
            return e.code, ctype, raw

    def _json_req(self, method: str, path: str, body=None, auth: bool = True, headers: dict | None = None):
        status, ctype, raw = self._req(method, path, body=body, auth=auth, headers=headers)
        return status, json.loads(raw)

    def test_unauthorized_logs_endpoints(self):
        st1, d1 = self._json_req("GET", "/api/logs", auth=False)
        self.assertEqual(st1, 401)
        self.assertEqual(d1["error"], "unauthorized")

        st2, d2 = self._json_req("GET", "/api/logs/summary", auth=False, headers={"Authorization": "Bearer wrong"})
        self.assertEqual(st2, 401)
        self.assertEqual(d2["error"], "unauthorized")

    def test_public_endpoints_audit_and_spoof_protection(self):
        self.state_file.write_text("netease|daily|186016 晴天 - 周杰伦|0|30|loop|1700000000", encoding="utf-8")

        # 1. Public skip with query cid and spoofed X-Remote-User (must be ignored!)
        st, d = self._json_req(
            "POST",
            "/np/skip?cid=abc12345-6789-4000-8000-000000000001",
            auth=False,
            headers={"X-Forwarded-For": "203.0.113.10, 10.0.0.1", "X-Remote-User": "superadmin"},
        )
        self.assertEqual(st, 200)
        self.assertEqual(d["sent"], "skip")

        # 2. Immediate second skip triggers 429 cooldown and logs rejected status
        st2, _ = self._json_req(
            "POST",
            "/np/skip",
            auth=False,
            headers={"X-Client-Id": "def99999-0000", "X-Forwarded-For": "203.0.113.20"},
        )
        self.assertEqual(st2, 429)

        # 3. Preset switch with cid in JSON body
        self.ra._np_cmd_ts = 0.0
        st3, d3 = self._json_req(
            "POST",
            "/np/preset",
            body={"id": "fm", "cid": "preset-cid-001"},
            auth=False,
            headers={"X-Forwarded-For": "203.0.113.30"},
        )
        self.assertEqual(st3, 200)
        self.assertEqual(d3["sent"], "switch-to-netease fm")

        # 4. Public forward with X-Client-Id header
        self.ra._np_forward_ts = 0.0
        st4, _ = self._json_req(
            "POST",
            "/np/forward",
            auth=False,
            headers={"X-Client-Id": "fwd-cid-99", "X-Forwarded-For": "203.0.113.40"},
        )
        self.assertEqual(st4, 200)

        _, logs = self._json_req("GET", "/api/logs?order=asc")
        self.assertEqual(logs["total"], 4)
        e0, e1, e2, e3 = logs["entries"]

        self.assertEqual(e0["channel"], "public")
        self.assertEqual(e0["action"], "skip")
        self.assertEqual(e0["actor"], "listener:abc12345")
        self.assertEqual(e0["actor_detail"]["user"], "")
        self.assertEqual(e0["actor_detail"]["cid"], "abc12345-6789-4000-8000-000000000001")
        self.assertEqual(e0["actor_detail"]["ip"], "203.0.113.10")
        self.assertEqual(e0["before"], {"source": "netease", "dir": "daily", "track": "186016 晴天 - 周杰伦"})

        self.assertEqual(e1["status"], "rejected")
        self.assertEqual(e1["http_status"], 429)
        self.assertEqual(e1["actor"], "listener:def99999")

        self.assertEqual(e2["action"], "switch_preset")
        self.assertEqual(e2["category"], "source")
        self.assertEqual(e2["target"], "fm")
        self.assertEqual(e2["actor"], "listener:preset-c")

        self.assertEqual(e3["action"], "forward")
        self.assertEqual(e3["target"], "+30s")
        self.assertEqual(e3["actor"], "listener:fwd-cid-")

    def test_admin_commands_volume_speed_library_playlist_and_before_snapshot(self):
        self.state_file.write_text("youtube|playlist:PL123|vid1 LoFi Beat|0|10|loop|1700000100", encoding="utf-8")

        st, _ = self._json_req(
            "POST",
            "/api/command",
            body={"cmd": "skip", "args": []},
            headers={"X-Remote-User": "alice", "X-Actor": "panel", "X-Forwarded-For": "198.51.100.7"},
        )
        self.assertEqual(st, 200)

        for body, hdrs in [
            ({"cmd": "netease-fm", "args": []}, {"X-Remote-User": "bob"}),
            ({"cmd": "spotify", "args": []}, {"X-Remote-User": "bob"}),
            ({"cmd": "mode", "args": ["shuffle"]}, {"X-Remote-User": "alice"}),
            ({"cmd": "seek", "args": ["90"]}, {"X-Remote-User": "alice"}),
            ({"cmd": "forward", "args": ["45"]}, {"X-Remote-User": "alice"}),
            ({"cmd": "speed", "args": ["1.5"]}, {"X-Remote-User": "alice"}),
        ]:
            code, _ = self._json_req("POST", "/api/command", body=body, headers=hdrs)
            self.assertEqual(code, 200)

        with mock.patch.object(self.ra, "send_zmq_volume", return_value=(True, "ok")):
            code, _ = self._json_req("POST", "/api/volume", body={"volume": 1.25}, headers={"X-Remote-User": "carol"})
            self.assertEqual(code, 200)

        code, _ = self._json_req("POST", "/api/speed", body={"speed": 1.25}, headers={"X-Remote-User": "carol"})
        self.assertEqual(code, 200)

        demo_mp3 = self.media_dir / "demo.mp3"
        demo_mp3.write_bytes(b"mp3data")
        code, _ = self._json_req("POST", "/api/library/delete", body={"path": str(demo_mp3)}, headers={"X-Remote-User": "alice"})
        self.assertEqual(code, 200)

        def fake_pl_run(handler_self, helper_args, stdin_data=None, timeout=45, extra_env=None):
            if helper_args[0] == "create":
                return {"name": helper_args[1], "tracks": []}, None
            if helper_args[0] == "get":
                return {"name": helper_args[1], "tracks": [{"source": "netease", "id": "1", "title": "Song 1"}]}, None
            return {"ok": True}, None

        with mock.patch.object(self.ra.Handler, "_playlist_run", fake_pl_run):
            c1, _ = self._json_req("POST", "/api/playlists/create", body={"name": "mix"}, headers={"X-Remote-User": "alice"})
            c2, _ = self._json_req("POST", "/api/playlists/play", body={"name": "mix", "index": 0, "order": "loop"}, headers={"X-Remote-User": "alice"})
            self.assertEqual((c1, c2), (200, 200))

        _, logs = self._json_req("GET", "/api/logs?order=asc&limit=50")
        entries = logs["entries"]
        self.assertEqual(len(entries), 12)

        self.assertEqual(entries[0]["actor"], "alice(panel)")
        self.assertEqual(entries[0]["actor_detail"]["user"], "alice")
        self.assertEqual(entries[0]["actor_detail"]["ip"], "198.51.100.7")
        self.assertEqual(entries[0]["action"], "skip")
        self.assertEqual(entries[0]["before"], {"source": "youtube", "dir": "playlist:PL123", "track": "vid1 LoFi Beat"})

        self.assertEqual((entries[1]["action"], entries[1]["target"], entries[1]["actor"]), ("switch_source", "netease-fm", "bob"))
        self.assertEqual((entries[2]["action"], entries[2]["target"]), ("switch_source", "spotify"))
        self.assertEqual((entries[3]["action"], entries[3]["target"]), ("mode", "shuffle"))
        self.assertEqual((entries[4]["action"], entries[4]["target"]), ("seek", "00:01:30"))
        self.assertEqual((entries[5]["action"], entries[5]["target"]), ("forward", "+45s"))
        self.assertEqual((entries[6]["action"], entries[6]["target"]), ("speed", "1.5x"))
        self.assertEqual((entries[7]["action"], entries[7]["target"], entries[7]["actor"]), ("volume", "1.25x", "carol"))
        self.assertEqual((entries[8]["action"], entries[8]["target"]), ("speed", "1.25x"))
        self.assertEqual((entries[9]["action"], entries[9]["category"], entries[9]["target"]), ("library_delete", "library", "demo.mp3"))
        self.assertEqual((entries[10]["action"], entries[10]["category"], entries[10]["target"]), ("playlist_create", "playlist", "mix"))
        self.assertEqual((entries[11]["action"], entries[11]["category"], entries[11]["target"]), ("switch_source", "source", "playlist:mix[0]"))

    def test_auth_secret_redaction(self):
        secrets_to_hide = [
            "MY_SUPER_SECRET_QQ_COOKIE_123",
            "SECRET_CLIENT_SECRET_XYZ",
            "SECRET_REFRESH_TOKEN_ABC",
            "OAUTH_CODE_SECRET_999",
        ]

        def fake_subproc(cmd, capture_output=True, text=True, timeout=15):
            if "login-cookie" in cmd:
                return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")
            if "login-check" in cmd:
                return subprocess.CompletedProcess(cmd, 0, stdout="803", stderr="")
            if "auth-set" in cmd or "auth-exchange" in cmd or "logout" in cmd:
                return subprocess.CompletedProcess(cmd, 0, stdout="ok", stderr="")
            return subprocess.CompletedProcess(cmd, 0, stdout="", stderr="")

        with mock.patch.object(self.ra.subprocess, "run", side_effect=fake_subproc):
            s1, _ = self._json_req("POST", "/api/qqmusic-login-cookie", body={"cookie": secrets_to_hide[0]}, headers={"X-Remote-User": "secadmin"})
            s2, _ = self._json_req("GET", "/api/netease-login-check?key=unikey123", headers={"X-Remote-User": "secadmin"})
            s3, _ = self._json_req(
                "POST",
                "/api/spotify-auth",
                body={"action": "set", "client_id": "cid123", "client_secret": secrets_to_hide[1], "refresh_token": secrets_to_hide[2]},
                headers={"X-Remote-User": "secadmin"},
            )
            s4, _ = self._json_req(
                "POST",
                "/api/spotify-auth",
                body={"action": "exchange", "code": secrets_to_hide[3], "client_id": "cid123", "client_secret": secrets_to_hide[1]},
                headers={"X-Remote-User": "secadmin"},
            )
            s5, _ = self._json_req("POST", "/api/qqmusic-logout", body={}, headers={"X-Remote-User": "secadmin"})
            self.assertEqual((s1, s2, s3, s4, s5), (200, 200, 200, 200, 200))

        raw_log = self.audit_file.read_text(encoding="utf-8")
        for sec in secrets_to_hide:
            self.assertNotIn(sec, raw_log)

        _, logs = self._json_req("GET", "/api/logs?category=auth&order=asc")
        self.assertEqual([e["action"] for e in logs["entries"]], [
            "qqmusic_login", "netease_login", "spotify_auth", "spotify_auth", "qqmusic_logout"
        ])

    def test_query_logs_filters_pagination_jsonl_and_validation(self):
        now = time.time()
        samples = [
            {
                "id": "1", "ts": now - 7200, "iso": "2026-12-09T08:00:00Z", "channel": "public",
                "actor": "listener:abc123", "actor_detail": {"user": "", "actor_header": "", "cid": "abc123-full", "ip": "203.0.113.5", "user_agent": "UA"},
                "action": "skip", "category": "playback", "target": "", "command": "skip", "args": [], "sent": "skip",
                "status": "ok", "http_status": 200, "detail": "", "before": {"source": "netease", "dir": "daily", "track": "晴天 - 周杰伦"},
            },
            {
                "id": "2", "ts": now - 1800, "iso": "2026-12-09T09:30:00Z", "channel": "admin",
                "actor": "alice", "actor_detail": {"user": "alice", "actor_header": "", "cid": "", "ip": "198.51.100.9", "user_agent": "UA"},
                "action": "switch_source", "category": "source", "target": "youtube-video:abc", "command": "youtube-video", "args": ["abc"], "sent": "switch-to-youtube video abc repeat",
                "status": "ok", "http_status": 200, "detail": "", "before": {"source": "netease", "dir": "daily", "track": "稻香"},
            },
            {
                "id": "3", "ts": now - 300, "iso": "2026-12-09T09:55:00Z", "channel": "public",
                "actor": "listener:abc123", "actor_detail": {"user": "", "actor_header": "", "cid": "abc123-full", "ip": "203.0.113.5", "user_agent": "UA"},
                "action": "skip", "category": "playback", "target": "", "command": "skip", "args": [], "sent": "skip",
                "status": "rejected", "http_status": 429, "detail": "cooldown 11.2s", "before": {"source": "youtube", "dir": "video:abc", "track": "Chill"},
            },
            {
                "id": "4", "ts": now - 60, "iso": "2026-12-09T09:59:00Z", "channel": "cli",
                "actor": "cli:ubuntu", "actor_detail": {"user": "ubuntu", "actor_header": "", "cid": "", "ip": "local", "user_agent": "radioctl"},
                "action": "volume", "category": "audio", "target": "1.5x", "command": "volume", "args": ["1.5"], "sent": "volume 1.5",
                "status": "ok", "http_status": 200, "detail": "", "before": {"source": "youtube", "dir": "video:abc", "track": "Chill"},
            },
        ]
        self.audit_file.write_text("\n".join(json.dumps(s, ensure_ascii=False) for s in samples) + "\n", encoding="utf-8")

        # Multi-value action + channel + status
        _, r1 = self._json_req("GET", "/api/logs?action=skip,volume&channel=public,cli&status=ok")
        self.assertEqual([e["id"] for e in r1["entries"]], ["4", "1"])

        # Prefix IP & cid filters
        _, r2 = self._json_req("GET", "/api/logs?ip=203.0.113.&cid=abc123")
        self.assertEqual([e["id"] for e in r2["entries"]], ["3", "1"])

        # Relative since & keyword q (including before.track)
        _, r3 = self._json_req("GET", "/api/logs?since=1h")
        self.assertEqual([e["id"] for e in r3["entries"]], ["4", "3", "2"])

        _, r4 = self._json_req("GET", "/api/logs?q=%E6%99%B4%E5%A4%A9")
        self.assertEqual([e["id"] for e in r4["entries"]], ["1"])

        # ISO-8601 since/until
        _, r_iso = self._json_req("GET", f"/api/logs?since={int(now - 2000)}&until={int(now - 200)}")
        self.assertEqual([e["id"] for e in r_iso["entries"]], ["3", "2"])

        # Pagination + asc
        _, r_page = self._json_req("GET", "/api/logs?order=asc&limit=2&offset=1")
        self.assertEqual(r_page["total"], 4)
        self.assertTrue(r_page["has_more"])
        self.assertEqual([e["id"] for e in r_page["entries"]], ["2", "3"])

        # JSONL format
        st_jl, ctype_jl, raw_jl = self._req("GET", "/api/logs?limit=2&format=jsonl")
        self.assertEqual(st_jl, 200)
        self.assertTrue(ctype_jl.startswith("application/x-ndjson"))
        jl_items = [json.loads(ln) for ln in raw_jl.strip().splitlines()]
        self.assertEqual([x["id"] for x in jl_items], ["4", "3"])

        # Invalid params -> 400
        for bad_qs in [
            "order=sideways",
            "limit=0",
            "limit=abc",
            "offset=-1",
            "format=xml",
            "since=not-a-time",
        ]:
            st_bad, _ = self._json_req("GET", f"/api/logs?{bad_qs}")
            self.assertEqual(st_bad, 400, f"expected 400 for {bad_qs}")

    def test_logs_summary(self):
        now = time.time()
        samples = [
            {"id": "1", "ts": now - 100, "iso": "t1", "channel": "public", "actor": "listener:a1", "actor_detail": {}, "action": "skip", "category": "playback", "status": "ok"},
            {"id": "2", "ts": now - 90,  "iso": "t2", "channel": "public", "actor": "listener:a1", "actor_detail": {}, "action": "skip", "category": "playback", "status": "rejected"},
            {"id": "3", "ts": now - 80,  "iso": "t3", "channel": "public", "actor": "listener:a1", "actor_detail": {}, "action": "switch_preset", "category": "source", "status": "ok"},
            {"id": "4", "ts": now - 70,  "iso": "t4", "channel": "admin",  "actor": "alice", "actor_detail": {}, "action": "switch_source", "category": "source", "status": "ok"},
            {"id": "5", "ts": now - 60,  "iso": "t5", "channel": "admin",  "actor": "alice", "actor_detail": {}, "action": "skip", "category": "playback", "status": "ok"},
            {"id": "6", "ts": now - 50,  "iso": "t6", "channel": "cli",    "actor": "cli:ubuntu", "actor_detail": {}, "action": "volume", "category": "audio", "status": "ok"},
        ]
        self.audit_file.write_text("\n".join(json.dumps(s) for s in samples) + "\n", encoding="utf-8")

        st, summ = self._json_req("GET", "/api/logs/summary?top=2")
        self.assertEqual(st, 200)
        self.assertEqual(summ["total"], 6)
        self.assertEqual(summ["by_action"], {"skip": 3, "switch_preset": 1, "switch_source": 1, "volume": 1})
        self.assertEqual(summ["by_channel"], {"public": 3, "admin": 2, "cli": 1})
        self.assertEqual(summ["by_status"], {"ok": 5, "rejected": 1})
        self.assertEqual(len(summ["by_actor"]), 2)
        self.assertEqual(summ["by_actor"][0]["actor"], "listener:a1")
        self.assertEqual(summ["by_actor"][0]["count"], 3)
        self.assertEqual(summ["by_actor"][1]["actor"], "alice")
        self.assertEqual(summ["by_actor"][1]["count"], 2)

        st_bad, _ = self._json_req("GET", "/api/logs/summary?top=0")
        self.assertEqual(st_bad, 400)

    def test_rotation_concurrency_and_missing_parent_dir_guard(self):
        # 1. Rotation trims to AUDIT_KEEP_ENTRIES
        with (
            mock.patch.object(self.ra, "AUDIT_MAX_BYTES", 512),
            mock.patch.object(self.ra, "AUDIT_KEEP_ENTRIES", 5),
        ):
            for i in range(20):
                self.ra.record_audit_event("admin", "tester", {}, action="skip", category="playback", target=f"t{i}")
        entries = self.ra.read_audit_entries()
        self.assertEqual(len(entries), 5)
        self.assertEqual([e["target"] for e in entries], ["t15", "t16", "t17", "t18", "t19"])

        # 2. Concurrent multi-thread writes produce zero corrupted lines
        self.audit_file.unlink(missing_ok=True)
        errs = []

        def worker(tid: int):
            try:
                for j in range(20):
                    self.ra.record_audit_event("admin", f"u{tid}", {}, action="skip", category="playback", target=f"{tid}-{j}")
            except Exception as ex:
                errs.append(repr(ex))

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(10)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(errs, [])
        all_entries = self.ra.read_audit_entries()
        self.assertEqual(len(all_entries), 200)

        # 3. Missing parent dir guard must not fail or create directories
        missing_parent = self.tmpdir / "does_not_exist"
        with mock.patch.object(self.ra, "AUDIT_LOG_FILE", missing_parent / "audit.jsonl"):
            res = self.ra.record_audit_event("admin", "tester", {}, action="skip", category="playback")
            self.assertIsNotNone(res)
            self.assertFalse(missing_parent.exists())

    def test_server_radio_admin_in_sync(self):
        self.assertEqual(
            (ROOT / "radio-admin").read_bytes(),
            (ROOT / "server" / "radio-admin").read_bytes(),
        )

    def test_history_archive_merge_dedup_and_origin_filter(self):
        hist_file = self.audit_file.with_name("audit.history.jsonl")
        hist_entries = [
            {
                "id": "hist-1000-aaaa1111",
                "ts": 1000.0,
                "iso": "2026-10-01T00:00:00Z",
                "channel": "admin",
                "actor": "admin(history)",
                "actor_detail": {},
                "action": "skip",
                "category": "playback",
                "target": "",
                "command": "skip",
                "args": [],
                "sent": "skip",
                "status": "ok",
                "http_status": 200,
                "detail": "backfilled from journald",
                "before": None,
                "historical": True,
            },
            {
                "id": "shared-dup-id",
                "ts": 1500.0,
                "iso": "2026-10-01T00:08:20Z",
                "channel": "public",
                "actor": "listener(history)",
                "actor_detail": {},
                "action": "skip",
                "category": "playback",
                "target": "",
                "command": "skip",
                "args": [],
                "sent": "skip",
                "status": "ok",
                "http_status": 200,
                "detail": "old history copy",
                "before": None,
                "historical": True,
            },
        ]
        live_entries = [
            {
                "id": "shared-dup-id",
                "ts": 1500.0,
                "iso": "2026-10-01T00:08:20Z",
                "channel": "public",
                "actor": "listener:livecid1",
                "actor_detail": {"cid": "livecid1"},
                "action": "skip",
                "category": "playback",
                "target": "",
                "command": "skip",
                "args": [],
                "sent": "skip",
                "status": "ok",
                "http_status": 200,
                "detail": "authoritative live copy",
                "before": None,
            },
            {
                "id": "live-2000-bbbb2222",
                "ts": 2000.0,
                "iso": "2026-10-01T00:16:40Z",
                "channel": "admin",
                "actor": "samse",
                "actor_detail": {"user": "samse"},
                "action": "volume",
                "category": "audio",
                "target": "1.2x",
                "command": "volume",
                "args": ["1.2"],
                "sent": "volume 1.2",
                "status": "ok",
                "http_status": 200,
                "detail": "",
                "before": None,
            },
        ]
        hist_file.write_text("\n".join(json.dumps(x) for x in hist_entries) + "\n", encoding="utf-8")
        self.audit_file.write_text("\n".join(json.dumps(x) for x in live_entries) + "\n", encoding="utf-8")

        # 1. Default origin=all merges history + live and deduplicates by id (live wins)
        st, all_res = self._json_req("GET", "/api/logs?order=asc")
        self.assertEqual(st, 200)
        self.assertEqual(all_res["total"], 3)
        self.assertEqual([e["id"] for e in all_res["entries"]], ["hist-1000-aaaa1111", "shared-dup-id", "live-2000-bbbb2222"])
        self.assertEqual(all_res["entries"][1]["actor"], "listener:livecid1")

        # 2. origin=history and origin=live filter both /api/logs and /api/logs/summary
        _, h_res = self._json_req("GET", "/api/logs?origin=history")
        self.assertEqual([e["id"] for e in h_res["entries"]], ["hist-1000-aaaa1111"])
        _, l_res = self._json_req("GET", "/api/logs?origin=live&order=asc")
        self.assertEqual([e["id"] for e in l_res["entries"]], ["shared-dup-id", "live-2000-bbbb2222"])
        _, h_sum = self._json_req("GET", "/api/logs/summary?origin=history")
        self.assertEqual(h_sum["total"], 1)
        self.assertEqual(h_sum["filters"].get("origin"), "history")
        _, l_sum = self._json_req("GET", "/api/logs/summary?origin=live")
        self.assertEqual(l_sum["total"], 2)

        # 3. Invalid origin returns 400
        st_bad, _ = self._json_req("GET", "/api/logs?origin=bogus")
        self.assertEqual(st_bad, 400)

        # 4. Live log rotation never trims audit.history.jsonl
        hist_before = hist_file.read_bytes()
        with (
            mock.patch.object(self.ra, "AUDIT_MAX_BYTES", 256),
            mock.patch.object(self.ra, "AUDIT_KEEP_ENTRIES", 2),
        ):
            for i in range(10):
                self.ra.record_audit_event("admin", "tester", {}, action="skip", category="playback", target=f"r{i}")
        self.assertEqual(hist_file.read_bytes(), hist_before)
        _, after_h = self._json_req("GET", "/api/logs?origin=history")
        self.assertEqual(after_h["total"], 2)
        _, after_l = self._json_req("GET", "/api/logs?origin=live&order=asc")
        self.assertEqual(after_l["total"], 2)
        self.assertEqual([e["target"] for e in after_l["entries"]], ["r8", "r9"])

    def test_audit_backfill_parser_and_idempotency(self):
        ab = load_module("audit_backfill_test", ROOT / "audit-backfill")
        ra_log = self.tmpdir / "radio-admin.journal"
        rd_log = self.tmpdir / "radiod.journal"
        out_hist = self.tmpdir / "audit.history.jsonl"

        rd_lines = [
            "2026-12-09T18:00:00.100000+08:00 VM radiod.sh[100]: radiod: netease[daily/loop] 1/30: 晴天 - 周杰伦 (id=186016) pid=101",
            "2026-12-09T18:10:00.200000+08:00 VM radiod.sh[100]: radiod: youtube[playlist:PL1/shuffle] 2/10: LoFi Beat (id=yt123)",
            "2026-12-09T18:15:00.300000+08:00 VM radiod.sh[100]: radiod: 检测到 Spotify Connect (VPS Radio) 开始播放, 自动切换至 Spotify 音源",
            "2026-12-09T18:15:01.000000+08:00 VM radiod.sh[100]: radiod: source=spotify (router_pid=102)",
            "2026-12-09T18:15:05.000000+08:00 VM radiod.sh[100]: radiod: spotify: 605Qt7 Song X",
            "2026-12-09T18:20:00.000000+08:00 VM radiod.sh[100]: radiod: folder[shuffle] 1/5: demo.mp3 pid=103",
            "2026-12-09T18:25:00.000000+08:00 VM radiod.sh[100]: radiod: source=file(solo.mp3) [0听众待机, 听众接入后即播]",
        ]
        ra_lines = [
            '2026-12-09T17:59:00.000000+08:00 VM python3[200]: [17:59:00] 127.0.0.1 "GET /np?cid=poll1 HTTP/1.1" 200 -',
            '2026-12-09T17:59:05.000000+08:00 VM python3[200]: [17:59:05] 127.0.0.1 "GET /api/netease-login-check?key=SECRET_KEY_123 HTTP/1.1" 200 -',
            '2026-12-09T17:59:10.000000+08:00 VM python3[200]: [17:59:10] 127.0.0.1 "POST /api/netease-search HTTP/1.1" 200 -',
            "2026-12-09T18:01:00.100000+08:00 VM python3[200]: public switch: switch-to-netease fm",
            '2026-12-09T18:01:00.120000+08:00 VM python3[200]: [18:01:00] 127.0.0.1 "POST /np/preset?cid=abc12345-999 HTTP/1.1" 200 -',
            "2026-12-09T18:02:00.100000+08:00 VM python3[200]: public switch: skip",
            '2026-12-09T18:02:00.120000+08:00 VM python3[200]: [18:02:00] 127.0.0.1 "POST /np/skip HTTP/1.1" 200 -',
            "2026-12-09T18:02:05.100000+08:00 VM python3[200]: [18:02:05] 127.0.0.1 \"POST /np/skip HTTP/1.1\" 429 -",
            "2026-12-09T18:03:00.100000+08:00 VM python3[200]: public forward: 已快进 30 秒至 02:21:38",
            '2026-12-09T18:03:00.120000+08:00 VM python3[200]: [18:03:00] 127.0.0.1 "POST /np/forward HTTP/1.1" 200 -',
            "2026-12-09T18:04:00.100000+08:00 VM python3[200]: command ok: netease-daily []",
            '2026-12-09T18:04:00.120000+08:00 VM python3[200]: [18:04:00] 127.0.0.1 "POST /api/command HTTP/1.1" 200 -',
            "2026-12-09T18:05:00.100000+08:00 VM python3[200]: command ok: forward 45 -> 已快进 45 秒至 00:01:30",
            '2026-12-09T18:05:00.120000+08:00 VM python3[200]: [18:05:00] 127.0.0.1 "POST /api/command HTTP/1.1" 200 -',
            "2026-12-09T18:06:00.100000+08:00 VM python3[200]: command ok: speed 1.5 -> 播放倍速已调整为 1.5x",
            '2026-12-09T18:06:00.120000+08:00 VM python3[200]: [18:06:00] 127.0.0.1 "POST /api/command HTTP/1.1" 200 -',
            '2026-12-09T18:07:00.100000+08:00 VM python3[200]: [18:07:00] 127.0.0.1 "POST /api/command HTTP/1.1" 400 -',
            '2026-12-09T18:08:00.100000+08:00 VM python3[200]: [18:08:00] 127.0.0.1 "POST /api/volume HTTP/1.1" 200 -',
            '2026-12-09T18:09:00.100000+08:00 VM python3[200]: [18:09:00] 127.0.0.1 "POST /api/speed HTTP/1.1" 200 -',
            "2026-12-09T18:11:00.100000+08:00 VM python3[200]: library upload ok: 测试.mp3 (123 bytes, codec=mp3)",
            '2026-12-09T18:11:00.120000+08:00 VM python3[200]: [18:11:00] 127.0.0.1 "POST /api/library/upload?filename=%E6%B5%8B%E8%AF%95.mp3 HTTP/1.1" 200 -',
            '2026-12-09T18:12:00.100000+08:00 VM python3[200]: [18:12:00] 127.0.0.1 "POST /api/library/upload?filename=bad.mp3 HTTP/1.1" 400 -',
            "2026-12-09T18:13:00.100000+08:00 VM python3[200]: library delete ok: 测试.mp3",
            '2026-12-09T18:13:00.120000+08:00 VM python3[200]: [18:13:00] 127.0.0.1 "POST /api/library/delete HTTP/1.1" 200 -',
            '2026-12-09T18:14:00.100000+08:00 VM python3[200]: [18:14:00] 127.0.0.1 "POST /api/playlists/create HTTP/1.1" 200 -',
            '2026-12-09T18:14:30.100000+08:00 VM python3[200]: [18:14:30] 127.0.0.1 "POST /api/playlists/play HTTP/1.1" 200 -',
            '2026-12-09T18:16:00.100000+08:00 VM python3[200]: [18:16:00] 127.0.0.1 "POST /api/spotify-auth HTTP/1.1" 200 -',
            '2026-12-09T18:35:00.100000+08:00 VM python3[200]: [18:35:00] 127.0.0.1 "POST /api/volume HTTP/1.1" 200 -',
        ]
        rd_log.write_text("\n".join(rd_lines) + "\n", encoding="utf-8")
        ra_log.write_text("\n".join(ra_lines) + "\n", encoding="utf-8")

        summary = ab.run_backfill(
            output=out_hist,
            live_log=self.audit_file,
            until_raw="2026-12-09T18:30:00+08:00",
            radio_admin_file=ra_log,
            radiod_file=rd_log,
        )
        self.assertEqual(summary["total"], 17)
        raw_out = out_hist.read_text(encoding="utf-8")
        self.assertNotIn("SECRET_KEY_123", raw_out)

        rows = [json.loads(ln) for ln in raw_out.splitlines() if ln.strip()]
        self.assertTrue(all(r.get("historical") is True for r in rows))
        self.assertEqual(rows[0]["action"], "switch_preset")
        self.assertEqual(rows[0]["actor"], "listener:abc12345")
        self.assertEqual(rows[0]["target"], "fm")
        self.assertEqual(rows[0]["before"], {"source": "netease", "dir": "daily", "track": "186016 晴天 - 周杰伦"})

        takeover = next(r for r in rows if r["channel"] == "system")
        self.assertEqual(takeover["actor"], "spotify-connect")
        self.assertEqual(takeover["before"], {"source": "youtube", "dir": "playlist:PL1", "track": "yt123 LoFi Beat"})

        bad_up = next(r for r in rows if r["action"] == "library_upload" and r["http_status"] == 400)
        self.assertEqual(bad_up["target"], "bad.mp3")
        self.assertEqual(bad_up["status"], "rejected")

        # Idempotent re-run produces identical file bytes
        first_bytes = out_hist.read_bytes()
        ab.run_backfill(
            output=out_hist,
            live_log=self.audit_file,
            until_raw="2026-12-09T18:30:00+08:00",
            radio_admin_file=ra_log,
            radiod_file=rd_log,
        )
        self.assertEqual(out_hist.read_bytes(), first_bytes)


if __name__ == "__main__":
    unittest.main()
