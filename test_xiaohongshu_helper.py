#!/usr/bin/env python3
"""Offline unit & integration tests for Xiaohongshu (RedNote) source support (silent, zero live traffic)."""
import importlib.machinery
import importlib.util
import io
import json
import os
import struct
import subprocess
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent


def load_module(name: str, path: Path):
    loader = importlib.machinery.SourceFileLoader(name, str(path))
    spec = importlib.util.spec_from_loader(name, loader)
    mod = importlib.util.module_from_spec(spec)
    loader.exec_module(mod)
    return mod


SAMPLE_NID = "6ae9e253000000001b01cd75"
SAMPLE_UID = "6556fc45000000000802f86c"


def make_mobile_html(note_data: dict) -> str:
    payload = (
        '{"global":{},"noteData":{"data":{"noteData":'
        + json.dumps(note_data, ensure_ascii=False)
        + '}},"extra":new Map([]),"setObj":new Set([]),"empty":undefined}'
    )
    return f"<html><head></head><body><script>window.__INITIAL_STATE__={payload}</script></body></html>"


def make_desktop_html(note_id: str, note_data: dict) -> str:
    payload = (
        '{"note":{"noteDetailMap":{"'
        + note_id
        + '":{"note":'
        + json.dumps(note_data, ensure_ascii=False)
        + '}}},"foo":new Set([]),"bar":undefined}'
    )
    return f"<html><body><script>window.__INITIAL_STATE__ = {payload}</script></body></html>"


class TestXiaohongshuHelper(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp.name)
        self.mod = load_module("xhs_helper_test", ROOT / "xiaohongshu-helper")
        self.mod.COOKIE_FILE = str(self.tmp_path / "xiaohongshu_cookie")
        self.mod.PROXY_FILE = str(self.tmp_path / "youtube_proxy")
        self.mod.META_CACHE_CANDIDATES = [
            str(self.tmp_path / "lib_meta.json"),
            str(self.tmp_path / "run_meta.json"),
        ]
        self.mod.YT_DLP = str(self.tmp_path / "missing-yt-dlp")

    def tearDown(self):
        self.tmp.cleanup()

    def test_extract_url_from_share_text(self):
        cases = [
            (
                "34 复制打开小红书，看【测试视频】 https://xhslink.com/o/7TExNPA5QDJ，快来一起看！",
                "https://xhslink.com/o/7TExNPA5QDJ",
            ),
            (
                "看这个 http://xhslink.cn/o/85G7D1EwMwr”",
                "http://xhslink.cn/o/85G7D1EwMwr",
            ),
            (
                "www.rednote.com/explore/6ae9e253000000001b01cd75?xsec_token=ABC123&xsec_source=pc_share）",
                "https://www.rednote.com/explore/6ae9e253000000001b01cd75?xsec_token=ABC123&xsec_source=pc_share",
            ),
            (
                "https://www.xiaohongshu.com/user/profile/6556fc45000000000802f86c/6ae9e253000000001b01cd75?xsec_token=TOK",
                "https://www.xiaohongshu.com/user/profile/6556fc45000000000802f86c/6ae9e253000000001b01cd75?xsec_token=TOK",
            ),
        ]
        for raw, expected in cases:
            self.assertEqual(self.mod.extract_xhs_url_from_text(raw), expected)

    def test_parse_xhs_input_variants(self):
        # explore
        k, cid, u = self.mod.parse_xhs_input(
            f"https://www.xiaohongshu.com/explore/{SAMPLE_NID}?xsec_token=TOK1&xsec_source=pc_share"
        )
        self.assertEqual((k, cid), ("video", SAMPLE_NID))
        self.assertIn("xsec_token=TOK1", u)

        # discovery/item on rednote
        k, cid, u = self.mod.parse_xhs_input(
            f"https://www.rednote.com/discovery/item/{SAMPLE_NID}?xsec_token=TOK2"
        )
        self.assertEqual((k, cid), ("video", SAMPLE_NID))
        self.assertIn("xsec_token=TOK2", u)

        # user/profile/<uid>/<nid> must parse as video
        k, cid, _ = self.mod.parse_xhs_input(
            f"https://www.xiaohongshu.com/user/profile/{SAMPLE_UID}/{SAMPLE_NID}?xsec_token=TOK3"
        )
        self.assertEqual((k, cid), ("video", SAMPLE_NID))

        # user/profile/<uid> parses as user
        k, cid, _ = self.mod.parse_xhs_input(
            f"https://www.xiaohongshu.com/user/profile/{SAMPLE_UID}"
        )
        self.assertEqual((k, cid), ("user", SAMPLE_UID))

        # xhslink shortlink expansion preserves xsec_token and caches source_url
        expanded = f"https://www.rednote.com/discovery/item/{SAMPLE_NID}?xsec_token=SHORTTOK&xsec_source=app_share"
        with mock.patch.object(self.mod, "http_fetch", return_value=(200, expanded, "<html></html>")):
            k, cid, src_u = self.mod.parse_xhs_input("分享文案 https://xhslink.com/o/AbCdEf123，快来看")
        self.assertEqual((k, cid), ("video", SAMPLE_NID))
        self.assertIn("xsec_token=SHORTTOK", src_u)
        cached = self.mod.load_meta_cache()
        self.assertIn("xsec_token=SHORTTOK", cached[SAMPLE_NID]["source_url"])

        # Pure 24-hex uses prefer_kind
        k, cid, _ = self.mod.parse_xhs_input(SAMPLE_NID.upper())
        self.assertEqual((k, cid), ("video", SAMPLE_NID))
        k, cid, _ = self.mod.parse_xhs_input(SAMPLE_UID, prefer_kind="user")
        self.assertEqual((k, cid), ("user", SAMPLE_UID))

    def test_parse_initial_state_and_dual_structures(self):
        note_obj = {
            "noteId": SAMPLE_NID,
            "type": "video",
            "title": "现场弹唱 | 夜曲",
            "user": {"nickName": "小乐手"},
            "imageList": [{"urlDefault": "http://sns-web-i10.rednotecdn.com/cover.jpg"}],
            "video": {
                "consumer": {"originVideoKey": "pre_post/abc123"},
                "capa": {"duration": 95},
                "media": {
                    "stream": {
                        "h264": [
                            {
                                "audioBitrate": 64000,
                                "videoBitrate": 1500000,
                                "audioCodec": "aac",
                                "duration": 95200,
                                "masterUrl": "http://sns-v28.rednotecdn.com/hd.mp4",
                                "backupUrls": ["http://sns-bak.rednotecdn.com/hd.mp4"],
                            },
                            {
                                "audioBitrate": 128000,
                                "videoBitrate": 2500000,
                                "audioCodec": "aac",
                                "duration": 95200,
                                "masterUrl": "http://sns-v28.rednotecdn.com/uhd.mp4",
                            },
                        ]
                    }
                },
            },
        }
        # Mobile SSR
        st_mob = self.mod.parse_initial_state(make_mobile_html(note_obj))
        extracted_mob = self.mod.extract_note_from_state(st_mob, SAMPLE_NID)
        media = self.mod.extract_media_candidates(extracted_mob, SAMPLE_NID)
        self.assertIsNotNone(media)
        self.assertEqual(media["title"], "小乐手 - 现场弹唱 ／ 夜曲")
        self.assertEqual(media["author"], "小乐手")
        self.assertEqual(media["duration"], 95.2)
        self.assertEqual(media["cover"], "https://sns-web-i10.rednotecdn.com/cover.jpg")
        # originVideoKey takes top priority (sns-v28 CloudFront first), then higher audioBitrate stream (128k before 64k)
        self.assertEqual(media["video_urls"][0], "https://sns-v28.rednotecdn.com/pre_post/abc123")
        self.assertIn("http://sns-v28.rednotecdn.com/uhd.mp4", media["video_urls"])
        self.assertLess(
            media["video_urls"].index("http://sns-v28.rednotecdn.com/uhd.mp4"),
            media["video_urls"].index("http://sns-v28.rednotecdn.com/hd.mp4"),
        )

        # Desktop SSR
        st_pc = self.mod.parse_initial_state(make_desktop_html(SAMPLE_NID, note_obj))
        extracted_pc = self.mod.extract_note_from_state(st_pc, SAMPLE_NID)
        self.assertEqual(extracted_pc["noteId"], SAMPLE_NID)

    def test_pick_playable_url_fallbacks_from_origin(self):
        cands = [
            "https://sns-video-bd.xhscdn.com/pre_post/bad",
            "http://sns-v28.rednotecdn.com/ok.mp4",
        ]
        with mock.patch.object(self.mod, "probe_url_playable", side_effect=[False, True]):
            self.assertEqual(self.mod.pick_playable_url(cands), cands[1])

    def test_live_photo_supported_and_normal_note_rejected(self):
        live_note = {
            "noteId": SAMPLE_NID,
            "type": "normal",
            "title": "实况图合集",
            "desc": "海边风声 #海边[话题]#",
            "user": {"nickname": "旅人"},
            "imageList": [
                {
                    "livePhoto": True,
                    "url": "http://sns-web.rednotecdn.com/live.jpg",
                    "stream": {
                        "h264": [
                            {
                                "audioBitrate": 64000,
                                "audioCodec": "aac",
                                "duration": 3100,
                                "masterUrl": "http://sns-v28.rednotecdn.com/live.mp4",
                            }
                        ]
                    },
                }
            ],
        }
        media = self.mod.extract_media_candidates(live_note, SAMPLE_NID)
        self.assertIsNotNone(media)
        self.assertEqual(media["video_urls"], ["http://sns-v28.rednotecdn.com/live.mp4"])
        self.assertEqual(media["duration"], 3.1)

        normal_note = {
            "noteId": SAMPLE_NID,
            "type": "normal",
            "title": "纯图文",
            "user": {"nickName": "测试号"},
            "imageList": [{"url": "http://sns-web.rednotecdn.com/img.jpg"}],
        }
        self.assertIsNone(self.mod.extract_media_candidates(normal_note, SAMPLE_NID))
        with mock.patch.object(
            self.mod,
            "http_fetch",
            return_value=(200, f"https://www.rednote.com/discovery/item/{SAMPLE_NID}", make_mobile_html(normal_note)),
        ):
            with self.assertRaises(SystemExit) as cm:
                self.mod.fetch_note_info(SAMPLE_NID)
            self.assertEqual(cm.exception.code, 22)

    def test_fetch_user_videos_rejects_obfuscated_and_accepts_valid_24hex(self):
        obf_state = {
            "profile": {
                "userInfo": {"nickname": "测试博主"},
                "noteData": [
                    {"id": "fc8f29c9ba664fcc819ce52cd0996a3f", "type": "video", "title": "混淆视频"}
                ],
            }
        }
        obf_html = f"<script>window.__INITIAL_STATE__={json.dumps(obf_state, ensure_ascii=False)}</script>"
        with mock.patch.object(self.mod, "http_fetch", return_value=(200, f"https://www.rednote.com/user/profile/{SAMPLE_UID}", obf_html)):
            with self.assertRaises(SystemExit) as cm:
                self.mod.fetch_user_videos(SAMPLE_UID)
            self.assertEqual(cm.exception.code, 22)

        valid_state = {
            "user": {
                "userPageData": {"basicInfo": {"nickname": "真实博主"}},
                "notes": [
                    [
                        {
                            "id": SAMPLE_NID,
                            "xsecToken": "USERTOK1",
                            "noteCard": {
                                "type": "video",
                                "displayTitle": "吉他即兴",
                                "cover": {"urlDefault": "http://sns-web.rednotecdn.com/c.jpg"},
                            },
                        },
                        {
                            "id": "6ae9e253000000001b01cd76",
                            "noteCard": {"type": "normal", "displayTitle": "忽略图文"},
                        },
                    ]
                ],
            }
        }
        valid_html = f"<script>window.__INITIAL_STATE__={json.dumps(valid_state, ensure_ascii=False)}</script>"
        with mock.patch.object(self.mod, "http_fetch", return_value=(200, f"https://www.xiaohongshu.com/user/profile/{SAMPLE_UID}", valid_html)):
            vids = self.mod.fetch_user_videos(SAMPLE_UID)
        self.assertEqual(len(vids), 1)
        self.assertEqual(vids[0]["id"], SAMPLE_NID)
        self.assertIn("xsec_token=USERTOK1", vids[0]["source_url"])
        self.assertEqual(vids[0]["cover"], "https://sns-web.rednotecdn.com/c.jpg")

    def test_cookie_commands(self):
        out = io.StringIO()
        with mock.patch("sys.stdout", out):
            self.mod.cmd_status()
        self.assertIn("免登录", out.getvalue())

        out2 = io.StringIO()
        with mock.patch("sys.stdout", out2):
            self.mod.cmd_cookie_set(["a1=abcdef123456; web_session=secret_value_999"])
        self.assertNotIn("secret_value_999", out2.getvalue())
        self.assertTrue(Path(self.mod.COOKIE_FILE).is_file())

        out3 = io.StringIO()
        with mock.patch("sys.stdout", out3):
            self.mod.cmd_status()
        self.assertIn("已配置", out3.getvalue())
        self.assertNotIn("secret_value_999", out3.getvalue())

        out4 = io.StringIO()
        with mock.patch("sys.stdout", out4):
            self.mod.cmd_cookie_clear()
        self.assertFalse(Path(self.mod.COOKIE_FILE).exists())

    def _make_synthetic_audio_trak(
        self,
        codec: bytes,
        timescale: int,
        sample_sizes: list[int],
        sample_durs: list[int],
        chunk_offsets: list[int],
        use_co64: bool = False,
        samples_per_chunk: int = 1,
    ) -> bytes:
        b = self.mod._mp4_box
        mdhd = b(b"mdhd", struct.pack(">BBHIIIIHH", 0, 0, 0, 0, 0, timescale, sum(sample_durs), 0x55C4, 0))
        hdlr = b(b"hdlr", struct.pack(">I4s4sIII", 0, b"\x00" * 4, b"soun", 0, 0, 0) + b"SoundHandler\x00")
        sample_entry = b(codec, b"\x00" * 28)
        stsd = b(b"stsd", struct.pack(">II", 0, 1) + sample_entry)
        stts_entries = b"".join(struct.pack(">II", 1, d) for d in sample_durs)
        stts = b(b"stts", struct.pack(">II", 0, len(sample_durs)) + stts_entries)
        stsc = b(b"stsc", struct.pack(">IIIII", 0, 1, 1, samples_per_chunk, 1))
        stsz = b(b"stsz", struct.pack(">III", 0, 0, len(sample_sizes)) + b"".join(struct.pack(">I", s) for s in sample_sizes))
        if use_co64:
            stco = b(b"co64", struct.pack(">II", 0, len(chunk_offsets)) + b"".join(struct.pack(">Q", o) for o in chunk_offsets))
        else:
            stco = b(b"stco", struct.pack(">II", 0, len(chunk_offsets)) + b"".join(struct.pack(">I", o) for o in chunk_offsets))
        stbl = b(b"stbl", stsd + stts + stsc + stsz + stco)
        minf = b(b"minf", stbl)
        mdia = b(b"mdia", mdhd + hdlr + minf)
        return b(b"trak", mdia)

    def test_prioritize_stream_candidates_reorders_cached_bd_first(self):
        old_origins = [
            "https://sns-video-bd.xhscdn.com/pre_post/abc",
            "https://sns-video-qc.xhscdn.com/pre_post/abc",
            "https://sns-v28.rednotecdn.com/pre_post/abc",
        ]
        old_cands = old_origins + [
            "http://sns-v11.rednotecdn.com/stream/1/259/clip.mp4",
            "http://sns-video-default.rednotecdn.com/stream/1/259/clip.mp4",
        ]
        origins, streams = self.mod.prioritize_stream_candidates(old_cands, old_origins)
        self.assertEqual(
            origins,
            [
                "https://sns-v28.rednotecdn.com/pre_post/abc",
                "https://sns-video-bd.xhscdn.com/pre_post/abc",
                "https://sns-video-qc.xhscdn.com/pre_post/abc",
            ],
        )
        self.assertEqual(
            streams,
            [
                "http://sns-video-default.rednotecdn.com/stream/1/259/clip.mp4",
                "http://sns-v11.rednotecdn.com/stream/1/259/clip.mp4",
            ],
        )

    def test_parse_mp4_audio_tracks_skips_apac_and_handles_co64(self):
        big_off_1 = 5_000_000_000
        big_off_2 = 5_000_100_000
        trak_apac = self._make_synthetic_audio_trak(
            b"apac", 48000, [200, 200], [1024, 1024], [1000, 2000], use_co64=False
        )
        trak_mp4a = self._make_synthetic_audio_trak(
            b"mp4a", 48000, [100, 120, 80, 90], [1024, 1024, 1024, 1024], [big_off_1, big_off_2], use_co64=True, samples_per_chunk=2
        )
        moov = trak_apac + trak_mp4a
        tracks = self.mod.parse_mp4_audio_tracks(moov)
        self.assertEqual(len(tracks), 1)
        tr = tracks[0]
        self.assertEqual(tr["codec"], "mp4a")
        self.assertEqual(tr["audio_idx"], 1)
        self.assertEqual(tr["chunks"][0][0], big_off_1)
        self.assertEqual(tr["chunks"][1][0], big_off_2)
        self.assertEqual(tr["total_bytes"], 390)
        self.assertAlmostEqual(tr["duration_s"], 4096 / 48000.0, places=5)

    def test_parse_mp4_audio_tracks_rejects_fragmented_mvex(self):
        trak_mp4a = self._make_synthetic_audio_trak(
            b"mp4a", 48000, [100], [1024], [1000]
        )
        mvex = self.mod._mp4_box(b"mvex", self.mod._mp4_box(b"trex", struct.pack(">IIIIII", 0, 1, 1, 0, 0, 0)))
        self.assertEqual(self.mod.parse_mp4_audio_tracks(trak_mp4a + mvex), [])

    def test_build_fmp4_init_and_fragment_valid_boxes(self):
        trak_mp4a = self._make_synthetic_audio_trak(
            b"mp4a", 48000, [10, 12], [1024, 1024], [100, 200]
        )
        tr = self.mod.parse_mp4_audio_tracks(trak_mp4a)[0]
        init_seg = self.mod.build_fmp4_init_segment(tr)
        top_boxes = list(self.mod.iter_mp4_boxes(init_seg))
        self.assertEqual([x[0] for x in top_boxes], ["ftyp", "moov"])
        self.assertEqual(top_boxes[-1][3], len(init_seg))

        moov_s, moov_e = top_boxes[1][2], top_boxes[1][3]
        moov_children = {t: (e - s) for t, s, _, e in self.mod.iter_mp4_boxes(init_seg, moov_s, moov_e)}
        self.assertEqual(moov_children["mvhd"], 108)
        mvex_range = self.mod.find_mp4_boxes(init_seg, ["mvex"], moov_s, moov_e)[0]
        trex_box = list(self.mod.iter_mp4_boxes(init_seg, mvex_range[0], mvex_range[1]))[0]
        self.assertEqual(trex_box[0], "trex")
        self.assertEqual(trex_box[3] - trex_box[1], 32)

        payload = b"A" * 22
        frag = self.mod.build_fmp4_fragment(1, 0, [1024, 1024], [10, 12], payload)
        f_boxes = list(self.mod.iter_mp4_boxes(frag))
        self.assertEqual([x[0] for x in f_boxes], ["moof", "mdat"])
        self.assertEqual(f_boxes[-1][3], len(frag))
        moof_len = f_boxes[0][3] - f_boxes[0][1]
        trun_s, trun_e = self.mod.find_mp4_boxes(frag, ["traf", "trun"], f_boxes[0][2], f_boxes[0][3])[0]
        data_offset = struct.unpack(">i", frag[trun_s + 8:trun_s + 12])[0]
        self.assertEqual(data_offset, moof_len + 8)
        self.assertEqual(frag[f_boxes[1][2]:f_boxes[1][3]], payload)

    def test_group_audio_chunks_coalesces_small_gaps_and_splits_non_monotonic(self):
        chunks = [
            (100, 10, 0, [1024], [10]),
            (160, 12, 1024, [1024], [12]),     # gap = 50 <= 4096 -> merge range
            (20000, 8, 2048, [1024], [8]),     # gap > 4096 -> second range in same batch
            (500, 6, 3072, [1024], [6]),       # non-monotonic -> new batch
        ]
        batches = self.mod.group_audio_chunks_into_batches(chunks, max_ranges=40, max_bytes=262144, merge_gap=4096)
        self.assertEqual(len(batches), 2)
        self.assertEqual(batches[0]["ranges"], [(100, 72), (20000, 8)])
        self.assertEqual(batches[0]["slices"], [(0, 0, 10), (0, 60, 12), (1, 0, 8)])
        self.assertEqual(batches[1]["ranges"], [(500, 6)])

        # Verify fetch_audio_batch slices out gap bytes cleanly
        range_0_data = b"0" * 10 + b"X" * 50 + b"1" * 12
        range_1_data = b"2" * 8
        multipart_body = (
            b"--bnd\r\nContent-Range: bytes 100-171/99999\r\n\r\n"
            + range_0_data
            + b"\r\n--bnd\r\nContent-Range: bytes 20000-20007/99999\r\n\r\n"
            + range_1_data
            + b"\r\n--bnd--\r\n"
        )
        fake_resp = mock.MagicMock()
        fake_resp.status = 206
        fake_resp.getheader.return_value = 'multipart/byteranges; boundary="bnd"'
        fake_resp.read.return_value = multipart_body
        fake_conn = mock.MagicMock()
        fake_conn.getresponse.return_value = fake_resp
        fake_pool = mock.MagicMock()
        fake_pool.get.return_value = (("https", "sns-v28.rednotecdn.com", 443), mock.MagicMock(path="/k", query=""), fake_conn)
        payload = self.mod.fetch_audio_batch(
            ["https://sns-v28.rednotecdn.com/k"],
            batches[0],
            fake_pool,
            threading.Event(),
        )
        self.assertEqual(payload, b"0" * 10 + b"1" * 12 + b"2" * 8)

    def test_parse_multipart_byteranges_quoted_and_unquoted(self):
        expected = [(0, 4), (10, 5)]
        quoted_body = (
            b"--CloudFront:ABC\r\nContent-Type: video/mp4\r\nContent-Range: bytes 0-3/100\r\n\r\nabcd"
            b"\r\n--CloudFront:ABC\r\nContent-Type: video/mp4\r\nContent-Range: bytes 10-14/100\r\n\r\nefghi"
            b"\r\n--CloudFront:ABC--\r\n"
        )
        self.assertEqual(
            self.mod.parse_multipart_byteranges(quoted_body, 'multipart/byteranges; boundary="CloudFront:ABC"', expected),
            [b"abcd", b"efghi"],
        )
        nginx_body = (
            b"--0adf3717\r\nContent-Range: bytes 0-3/100\r\n\r\n1234"
            b"\r\n--0adf3717\r\nContent-Range: bytes 10-14/100\r\n\r\n56789"
            b"\r\n--0adf3717--\r\n"
        )
        self.assertEqual(
            self.mod.parse_multipart_byteranges(nginx_body, "multipart/byteranges; boundary=0adf3717", expected),
            [b"1234", b"56789"],
        )
        # Length mismatch must return None
        self.assertIsNone(
            self.mod.parse_multipart_byteranges(nginx_body, "multipart/byteranges; boundary=0adf3717", [(0, 4), (10, 6)])
        )

    def test_stream_mp4_audio_only_seek_and_fallback(self):
        # Fallback when moov unavailable
        with mock.patch.object(self.mod, "race_fetch_mp4_moov", return_value=None):
            handled, rc = self.mod.stream_mp4_audio_only(
                SAMPLE_NID,
                "https://www.xiaohongshu.com/discovery/item/" + SAMPLE_NID,
                ["https://sns-v28.rednotecdn.com/key"],
                "/dev/null",
                str(self.tmp_path / "prog"),
                str(self.tmp_path / "dur"),
            )
        self.assertEqual((handled, rc), (False, 0))

        # Seek filters earlier chunks and normalizes first tfdt base_dts to 0
        trak = self._make_synthetic_audio_trak(
            b"mp4a", 1000, [5, 5, 5], [1000, 1000, 1000], [100, 20000, 40000]
        )
        written = io.BytesIO()
        fake_proc = mock.MagicMock()
        fake_proc.stdin = mock.MagicMock()
        fake_proc.stdin.write.side_effect = lambda data: written.write(data)
        fake_proc.wait.return_value = 0
        fake_proc.poll.return_value = 0

        with (
            mock.patch.object(self.mod, "race_fetch_mp4_moov", return_value=("https://sns-v28.rednotecdn.com/k", 100000, trak)),
            mock.patch.object(self.mod, "fetch_audio_batch", return_value=b"Z" * 10),
            mock.patch.object(self.mod.subprocess, "Popen", return_value=fake_proc),
        ):
            handled, rc = self.mod.stream_mp4_audio_only(
                SAMPLE_NID,
                "https://www.xiaohongshu.com/discovery/item/" + SAMPLE_NID,
                ["https://sns-v28.rednotecdn.com/k"],
                "/dev/null",
                str(self.tmp_path / "prog"),
                str(self.tmp_path / "dur"),
                ss="00:01",
            )
        self.assertEqual((handled, rc), (True, 0))
        buf = written.getvalue()
        boxes = list(self.mod.iter_mp4_boxes(buf))
        self.assertEqual([x[0] for x in boxes], ["ftyp", "moov", "moof", "mdat"])
        tfdt_s, _ = self.mod.find_mp4_boxes(buf, ["traf", "tfdt"], boxes[2][2], boxes[2][3])[0]
        base_dts = struct.unpack(">Q", buf[tfdt_s + 4:tfdt_s + 12])[0]
        self.assertEqual(base_dts, 0)


class TestRadioAdminXiaohongshuIntegration(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.ra = load_module("radio_admin_xhs_test", ROOT / "radio-admin")

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.tmp_path = Path(self.tmp.name)
        self._orig_cache = self.ra.XHS_META_CACHE_FILE
        self._orig_lib = self.ra.XHS_META_CACHE_LIB
        self._orig_cookie = self.ra.XHS_COOKIE_FILE
        self._orig_fifo = self.ra.CMD_FIFO
        self.ra.XHS_META_CACHE_FILE = self.tmp_path / "xiaohongshu_meta_cache.json"
        self.ra.XHS_META_CACHE_LIB = self.tmp_path / "missing_lib.json"
        self.ra.XHS_COOKIE_FILE = self.tmp_path / "xiaohongshu_cookie"
        self.ra.CMD_FIFO = self.tmp_path / "cmd.fifo"

    def tearDown(self):
        self.ra.XHS_META_CACHE_FILE = self._orig_cache
        self.ra.XHS_META_CACHE_LIB = self._orig_lib
        self.ra.XHS_COOKIE_FILE = self._orig_cookie
        self.ra.CMD_FIFO = self._orig_fifo
        self.tmp.cleanup()

    def test_detect_and_resolve_smart_playlist(self):
        for url in (
            f"https://www.xiaohongshu.com/explore/{SAMPLE_NID}",
            f"https://www.rednote.com/discovery/item/{SAMPLE_NID}?xsec_token=T",
            "https://xhslink.com/o/7TExNPA5QDJ",
            "http://xhslink.cn/o/85G7D1EwMwr",
            f"www.xiaohongshu.com/explore/{SAMPLE_NID}",
        ):
            src, cands, _ = self.ra.detect_playlist_source(url)
            self.assertEqual(src, "xiaohongshu", url)
            self.assertEqual(cands, [])

        # Bare 24-hex remains xiaoyuzhou
        src_hex, _, _ = self.ra.detect_playlist_source(SAMPLE_NID)
        self.assertEqual(src_hex, "xiaoyuzhou")

        h = object.__new__(self.ra.Handler)
        with mock.patch.object(self.ra, "resolve_xiaohongshu_input", return_value=(SAMPLE_NID, "video")):
            self.assertEqual(
                h._resolve_smart_playlist_input("xiaohongshu", f"https://www.xiaohongshu.com/explore/{SAMPLE_NID}"),
                ("track", SAMPLE_NID, "", "video"),
            )
        with mock.patch.object(self.ra, "resolve_xiaohongshu_input", return_value=(SAMPLE_UID, "user")):
            self.assertEqual(
                h._resolve_smart_playlist_input("xiaohongshu", f"https://www.xiaohongshu.com/user/profile/{SAMPLE_UID}"),
                ("user", SAMPLE_UID, "", "user"),
            )

    def test_cover_and_duration_from_cache(self):
        self.ra.XHS_META_CACHE_FILE.write_text(
            json.dumps({
                SAMPLE_NID: {
                    "cover": "http://sns-web.rednotecdn.com/pic.jpg",
                    "duration": 47.6,
                }
            }),
            encoding="utf-8",
        )
        self.assertEqual(
            self.ra.np_cover({"name": "xiaohongshu", "file": f"{SAMPLE_NID} 测试视频"}),
            "https://sns-web.rednotecdn.com/pic.jpg",
        )
        self.assertEqual(
            self.ra.resolve_track_duration({"name": "xiaohongshu", "file": f"{SAMPLE_NID} 测试视频"}),
            47.6,
        )

    def test_api_command_precheck_blocks_image_note_without_touching_fifo(self):
        self.ra.CMD_FIFO.write_text("", encoding="utf-8")

        def make_handler(body: dict):
            h = object.__new__(self.ra.Handler)
            captured = {}
            h._read_json = lambda: body
            h._json = lambda code, obj, *a, **kw: captured.update({"code": code, "obj": obj})
            h._audit = lambda *a, **kw: captured.setdefault("audit", (a, kw))
            h.headers = {}
            h.client_address = ("127.0.0.1", 12345)
            return h, captured

        # Rejected normal note (exit 22)
        h1, cap1 = make_handler({"cmd": "xiaohongshu-smart", "args": [f"https://www.xiaohongshu.com/explore/{SAMPLE_NID}", "repeat"]})
        fake_fail = subprocess.CompletedProcess([], 22, "", "xiaohongshu-helper: 错误: 该小红书笔记为纯图文笔记，不含视频/音频轨道\n")
        with (
            mock.patch.object(self.ra, "resolve_xiaohongshu_input", return_value=(SAMPLE_NID, "video")),
            mock.patch.object(self.ra.subprocess, "run", return_value=fake_fail),
        ):
            h1.api_command()
        self.assertEqual(cap1["code"], 400)
        self.assertIn("图文", cap1["obj"]["error"])
        self.assertEqual(self.ra.CMD_FIFO.read_text(encoding="utf-8"), "")

        # Allowed video note writes switch-to-xiaohongshu to TEMP FIFO
        h2, cap2 = make_handler({"cmd": "xiaohongshu-smart", "args": [f"https://www.xiaohongshu.com/explore/{SAMPLE_NID}", "repeat"]})
        fake_ok = subprocess.CompletedProcess([], 0, f"{SAMPLE_NID} 作者 - 标题\n", "")
        with (
            mock.patch.object(self.ra, "resolve_xiaohongshu_input", return_value=(SAMPLE_NID, "video")),
            mock.patch.object(self.ra.subprocess, "run", return_value=fake_ok),
        ):
            h2.api_command()
        self.assertEqual(cap2["code"], 200)
        self.assertEqual(self.ra.CMD_FIFO.read_text(encoding="utf-8").strip(), f"switch-to-xiaohongshu video {SAMPLE_NID} repeat")

    def test_cookie_api_does_not_leak_cookie_to_audit(self):
        h = object.__new__(self.ra.Handler)
        captured = {}
        h._read_json = lambda: {"cookie": "a1=123; web_session=TOP_SECRET_TOKEN"}
        h._json = lambda code, obj, *a, **kw: captured.update({"code": code, "obj": obj})
        h._audit = lambda *a, **kw: captured.update({"audit_args": a, "audit_kw": kw})
        fake_ok = subprocess.CompletedProcess([], 0, "已保存小红书 Cookie (a1=1***EN, 36 字符)", "")
        with mock.patch.object(self.ra.subprocess, "run", return_value=fake_ok):
            h.api_xiaohongshu_cookie()
        self.assertEqual(captured["code"], 200)
        self.assertIsNone(captured["audit_kw"].get("req_body"))


if __name__ == "__main__":
    unittest.main()
