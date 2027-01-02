#!/usr/bin/env bash
# radiod.sh — VPS Radio: 常驻音频总线 + 可热切换音源
#   音源(librespot / 单文件 / 文件夹循环) →音频FIFO→ ffmpeg(-re→Opus) → MediaMTX /live
#
# 切换音源只是换 FIFO 上的写者, 总线与听众连接不动:
#   - 本脚本对音频 FIFO 持有 O_RDWR fd (exec 3) → 换源间隙 FIFO 永远有写者,
#     总线 ffmpeg 不会读到 EOF → 不会拆 RTSP → 听众不掉流, 只有短暂静音
#   - 曲目间隙同理: FIFO 64KB 缓冲 (~0.7s) 吸收换曲耗时, 听众无感
#
# 外部控制 (radioctl 往 /run/radiod/cmd.fifo 写命令行):
#   switch-to-spotify
#   switch-to-file <绝对路径>                    # 单曲无限循环
#   switch-to-folder <目录> [shuffle|seq]        # 文件夹循环: 随机(默认)/按名顺序
#   switch-to-netease <ctx> <cid> [shuffle|seq]  # 网易云: ctx=playlist|album(id在cid) |fm|daily|search(cid=起始下标)
#   switch-to-soundcloud <ctx> <cid> [shuffle|seq] # SoundCloud: ctx=likes(permalink在cid)|playlist(id在cid)|search(下标在cid)
#   skip                                         # folder/netease/soundcloud=下一首, file=重头播
# 状态: /run/radiod/source.state  7 字段: name|dir|file|idx|total|order|ts
#   netease 时: dir=playlist:<id>|album:<id>|fm|daily|search; file="<歌曲id> <歌名>"
#   soundcloud 时: dir=likes:<permalink>|playlist:<id>|search; file="<曲目id> <标题>"
# 记忆: /var/lib/radiod/last_source (netease/soundcloud 行 5 字段 name|dir|file|order|idx, 其余 4 字段, 重启后恢复)
#
# 手动前台运行:
#   sudo -u radiod /usr/local/bin/radiod.sh               # 调试
#   sudo -u radiod FORCE_LOGIN=1 .../radiod.sh           # 强制重新 OAuth 登录
#     → 终端打印 "Browse to: <授权链接>", 配合 `ssh -L 5588:127.0.0.1:5588`
#       隧道在本地浏览器完成授权; Ctrl+C 后凭据已在 /var/lib/radiod
set -uo pipefail

LIBRESPOT_NAME="VPS Radio"
SPOTIFY_BITRATE="320"       # Spotify→VPS 段码率 (320=最高音质)
OPUS_BITRATE="128k"         # WebRTC 主编码 (128k Opus 立体声)
AAC_BITRATE="160k"          # HLS 通用编码 (160k AAC-LC 立体声, 全平台含 iOS/macOS Safari 原生支持)
RTSP_IN="rtsp://127.0.0.1:8554/live"
RTSP_HLS_IN="rtsp://127.0.0.1:8554/live_hls"
CACHE_DIR="/var/lib/radiod"
MEDIA_DIR="/var/lib/radiod/media"
RUN_DIR="/run/radiod"                  # systemd RuntimeDirectory, radioctl 与本脚本共享
STATE_FILE="$RUN_DIR/source.state"
CMD_FIFO="$RUN_DIR/cmd.fifo"
CMD_RESULT="$RUN_DIR/cmd.result"       # 最近一条命令的处理结果 (ts|文本), 面板/radioctl 读
LAST_SOURCE="$CACHE_DIR/last_source"   # 上次音源; 链路重启/VPS 重启后按此恢复
NETEASE_HELPER="/usr/local/bin/netease-helper"
SEARCH_CACHE="$RUN_DIR/netease_search.cache"  # radioctl search 写 / list search-cache 读 (预建 666)
PODCAST_SEARCH_CACHE="$RUN_DIR/netease_podcast_search.cache"  # radioctl podcast-search 写 / list podcast-search-cache 读 (预建 666)
SOUNDCLOUD_HELPER="/usr/local/bin/soundcloud-helper"
SC_SEARCH_CACHE="$RUN_DIR/soundcloud_search.cache"  # radioctl search 写 / list search-cache 读 (预建 666)
BILIBILI_HELPER="/usr/local/bin/bilibili-helper"
BILI_SEARCH_CACHE="$RUN_DIR/bilibili_search.cache"  # radioctl search 写 / list search-cache 读 (预建 666)
YOUTUBE_HELPER="/usr/local/bin/youtube-helper"
YT_SEARCH_CACHE="$RUN_DIR/youtube_search.cache"  # radioctl search 写 / list search-cache 读 (预建 666)
BANDCAMP_HELPER="/usr/local/bin/bandcamp-helper"
BC_SEARCH_CACHE="$RUN_DIR/bandcamp_search.cache"  # radioctl search 写 / list search-cache 读 (预建 666)
XIAOYUZHOU_HELPER="/usr/local/bin/xiaoyuzhou-helper"
XYZ_SEARCH_CACHE="$RUN_DIR/xiaoyuzhou_search.cache"  # radioctl search 写 / list search-cache 读 (预建 666)
QQMUSIC_HELPER="/usr/local/bin/qqmusic-helper"
QQM_SEARCH_CACHE="$RUN_DIR/qqmusic_search.cache"  # radioctl search 写 / list search-cache 读 (预建 666)
XIAOHONGSHU_HELPER="/usr/local/bin/xiaohongshu-helper"
PLAYLIST_HELPER="/usr/local/bin/jam-playlist-helper"
JAM_PLAYLIST_NAME=""
SPOTIFY_EVENT_HELPER="/usr/local/bin/spotify-event"
SPOTIFY_HELPER="/usr/local/bin/spotify-helper"
# netease 音源运行态复用 folder 的 PLAYLIST/PLAY_IDX/PLAY_ORDER:
#   PLAYLIST 元素 = "<歌曲id> <歌名>" (id=首token; 歌名的 | / CR / LF 已由 helper 清洗)
#   PLAY_DIR = 上下文: playlist:<id> | album:<id> | podcast:<id> | program:<id> | fm | daily | search
NT_CTX=""                              # 当前上下文种类 (playlist/album/podcast/program/fm/daily/search)
# soundcloud 同构: PLAYLIST 元素 = "<曲目id> <标题>"; PLAY_DIR = likes:<permalink> | playlist:<id> | search
SC_CTX=""                              # 当前上下文种类 (likes/playlist/search)
# bilibili 同构: PLAYLIST 元素 = "<bvid[:cid]> <标题>"; PLAY_DIR = video:<bvid> | fav:<id> | season:<id> | search
BILI_CTX=""                            # 当前上下文种类 (video/fav/season/search)
# youtube 同构: PLAYLIST 元素 = "<video_id> <标题>"; PLAY_DIR = video:<id> | playlist:<id> | search
YT_CTX=""                              # 当前上下文种类 (video/playlist/search)
# bandcamp 同构: PLAYLIST 元素 = "<track_url> <标题>"; PLAY_DIR = track:<url> | album:<url> | artist:<url> | search:<idx>
BC_CTX=""                              # 当前上下文种类 (track/album/artist/search)
# xiaoyuzhou 同构: PLAYLIST 元素 = "<eid> <标题>"; PLAY_DIR = episode:<eid> | podcast:<pid> | search:<idx>
XYZ_CTX=""                             # 当前上下文种类 (episode/podcast/search)
# qqmusic 同构: PLAYLIST 元素 = "<songmid> <标题>"; PLAY_DIR = song:<mid> | playlist:<id> | album:<mid> | singer:<mid> | toplist:<id> | search
QQM_CTX=""                             # 当前上下文种类 (song/playlist/album/singer/toplist/search)
# xiaohongshu 同构: PLAYLIST 元素 = "<note_id> <作者 - 标题>"; PLAY_DIR = video:<note_id> | user:<user_id>
XHS_CTX=""                             # 当前上下文种类 (video/user)

log() { LOG_LAST="$*"; echo "radiod: $*"; }

# ---------- 命令结果反馈 (2026-09-15: 面板点播失败要"响"出来, 不再静默) ----------
# 失败路径统一走 fail: 打日志 + 记原因 (CMD_NOTE) + return 1。
# 主循环据 handle_cmd 返回值把 "<ts>|OK|<文本>" / "<ts>|FAIL|<原因>" 写进 cmd.result,
# 面板/radioctl 的 status 展示最近一次操作结果。
write_cmd_result() {  # write_cmd_result <OK|FAIL> <文本>
    printf '%s|%s|%s\n' "$(date +%s)" "$1" "${2:-无详情}" > "$CMD_RESULT" 2>/dev/null || true
}
fail() { log "$*"; CMD_NOTE="$*"; return 1; }
note() { CMD_NOTE="$*"; }

# ---------- 登录模式: 不接 ffmpeg, 让 OAuth 链接直接打到终端 ----------
if [ -n "${FORCE_LOGIN:-}" ]; then
    exec librespot \
        --name "$LIBRESPOT_NAME" \
        --backend pipe --bitrate "$SPOTIFY_BITRATE" \
        --disable-audio-cache --volume-ctrl fixed \
        --cache "$CACHE_DIR" \
        --enable-oauth
fi

# ---------- 音频总线: ffmpeg -re 从 FIFO 读 s16le/44.1k/立体声 裸PCM, 双路编 Opus(/live, WebRTC) + AAC-LC(/live_hls, 全平台 HLS) 推 RTSP ----------
# -re 至关重要: 按实时速率读 → 音源为 librespot 时播放进度 1:1 (librespot 按"已写字节"
#   算进度, 不限速则整首歌几秒内"播完"→ 疯狂切歌, librespot issue #521);
#   文件音源则靠 FIFO 背压自然限速 (写满 64KB → 写者阻塞, 无需 -re)
AUDIO_FIFO="$(mktemp -u /tmp/radiod.XXXXXX.fifo)"
mkfifo "$AUDIO_FIFO" || exit 1

VOL_FILE="$CACHE_DIR/bus_volume"
VOL_VAL="$(cat "$VOL_FILE" 2>/dev/null || echo "1.0")"
case "$VOL_VAL" in
    [0-9]|10|[0-9].[0-9]*|10.0*) ;;
    *) VOL_VAL="1.0" ;;
esac

EQ_FILE="$CACHE_DIR/bus_eq.json"
EQ_FILTER="$(python3 -c '
import json, math, sys
freqs = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
gains = [0.0] * 10
try:
    with open(sys.argv[1], "r", encoding="utf-8") as f:
        d = json.load(f)
    if isinstance(d, dict) and d.get("enabled", True):
        b = d.get("bands")
        if isinstance(b, list) and len(b) == 10:
            parsed = []
            for x in b:
                if isinstance(x, bool):
                    raise ValueError("bool")
                v = float(x)
                if not math.isfinite(v):
                    raise ValueError("non-finite")
                parsed.append(round(max(-12.0, min(12.0, v)), 1))
            gains = parsed
except Exception:
    pass
print(",".join(f"equalizer@eq{i}=f={freqs[i]}:t=o:w=1.0:g={gains[i]}" for i in range(10)))
' "$EQ_FILE" 2>/dev/null || echo "equalizer@eq0=f=31:t=o:w=1.0:g=0,equalizer@eq1=f=62:t=o:w=1.0:g=0,equalizer@eq2=f=125:t=o:w=1.0:g=0,equalizer@eq3=f=250:t=o:w=1.0:g=0,equalizer@eq4=f=500:t=o:w=1.0:g=0,equalizer@eq5=f=1000:t=o:w=1.0:g=0,equalizer@eq6=f=2000:t=o:w=1.0:g=0,equalizer@eq7=f=4000:t=o:w=1.0:g=0,equalizer@eq8=f=8000:t=o:w=1.0:g=0,equalizer@eq9=f=16000:t=o:w=1.0:g=0")"

ffmpeg \
    -hide_banner -loglevel warning \
    -re \
    -f s16le -ar 44100 -ch_layout stereo -i "$AUDIO_FIFO" \
    -filter_complex "[0:a]azmq,${EQ_FILTER},volume@vol=volume=${VOL_VAL}:eval=frame,alimiter=limit=0.98,asplit=2[a_opus][a_aac]" \
    -map "[a_opus]" -c:a libopus -b:a "$OPUS_BITRATE" -f rtsp -rtsp_transport tcp "$RTSP_IN" \
    -map "[a_aac]" -c:a aac -profile:a aac_low -ar 44100 -ac 2 -b:a "$AAC_BITRATE" -f rtsp -rtsp_transport tcp "$RTSP_HLS_IN" &
BUS_PID=$!

# O_RDWR 打开 FIFO 既不阻塞又常持读写两端 → 换源无缝的关键
exec 3<>"$AUDIO_FIFO"

GAP_FLAG="$RUN_DIR/gap.on"
IDLE_FLAG="$RUN_DIR/idle.on"
LISTENERS_FILE="$RUN_DIR/listeners"
RESUME_STATE_FILE="$RUN_DIR/resume_state"
RESUME_CHECKPOINT_FILE="$CACHE_DIR/resume_checkpoint"
SEEK_OFFSET_FILE="$RUN_DIR/seek_offset"
FFMPEG_PROGRESS_FILE="$RUN_DIR/ffmpeg.progress"
FFMPEG_DURATION_FILE="$RUN_DIR/ffmpeg.duration"
FFMPEG_RELAY_OFFSET_FILE="$RUN_DIR/ffmpeg.relay_offset"
SPOTIFY_POS_FILE="$RUN_DIR/spotify_pos.json"
export RADIOD_PROGRESS_FILE="$FFMPEG_PROGRESS_FILE"
export RADIOD_DURATION_FILE="$FFMPEG_DURATION_FILE"
export RADIOD_RELAY_OFFSET_FILE="$FFMPEG_RELAY_OFFSET_FILE"
export RADIOD_SPOTIFY_POS_FILE="$SPOTIFY_POS_FILE"

SPOTIFY_ACTIVE_FLAG="$RUN_DIR/spotify.active"
SPOTIFY_RESTART_FLAG="$RUN_DIR/spotify.restart"
SPOTIFY_STREAMING_FLAG="$RUN_DIR/spotify.streaming"
SPOTIFY_DEACT_FILE="$RUN_DIR/spotify.deactivated_ts"
SPOTIFY_LAST_TRACK_FILE="$RUN_DIR/spotify_last_track"
SKIP_SPOTIFY_PAUSE_ON_STOP=0
rm -f "$SPOTIFY_ACTIVE_FLAG" "$SPOTIFY_RESTART_FLAG" "$SPOTIFY_STREAMING_FLAG" 2>/dev/null || true

# ---------- 双卡座实时音频桥接 & AI DJ 引擎 (radio-bridge + radio-dj) ----------
BRIDGE_BIN="/usr/local/bin/radio-bridge"
DJ_BIN="/usr/local/bin/radio-dj"
DJ_CACHE_DB="$CACHE_DIR/dj_cache.sqlite"
BRIDGE_SOCK="$RUN_DIR/bridge.sock"
BRIDGE_STATE="$RUN_DIR/bridge.state"
BRIDGE_CONFIG="$CACHE_DIR/bridge_config.json"
BRIDGE_ENABLED=0
BRIDGE_PID=""
BRIDGE_MODE="smart"
BRIDGE_DUR="5.0"
BRIDGE_INTRO_SKIP="auto"
BRIDGE_SELF_LOOP="auto"
BRIDGE_BEATMATCH=1
BRIDGE_DJ_ORDER=0
ACTIVE_SPOOL_PLAYING=0
DECK_SP_FIFO=""
ACTIVE_DECK="a"
DECK_GEN=0
ACTIVE_FIFO=""
ACTIVE_GEN=0
# 预载 (Pre-Cueing) 槽位状态
NEXT_PID=""
NEXT_DECK=""
NEXT_GEN=0
NEXT_FIFO=""
NEXT_IDX=-1
NEXT_SRC=""
NEXT_ENTRY=""
NEXT_READY=0
NEXT_EOF=0
PRECUE_TRIED=0
PRECUE_SKIP_IDX=""

export RADIOD_BRIDGE_SOCK="$BRIDGE_SOCK"

if [ -x "$BRIDGE_BIN" ]; then
    BRIDGE_ENABLED=1
    DECK_SP_FIFO="$(mktemp -u /tmp/radiod.XXXXXX.deck_sp.fifo)"
    mkfifo "$DECK_SP_FIFO" || exit 1
    if [ ! -s "$BRIDGE_CONFIG" ]; then
        printf '%s\n' '{"mode": "smart", "duration": 5.0, "spotify_bridge": true, "trim_silence": true, "loudness_match": true}' > "$BRIDGE_CONFIG" 2>/dev/null || true
        chmod 666 "$BRIDGE_CONFIG" 2>/dev/null || true
    fi
fi

bridge_send() {
    [ "$BRIDGE_ENABLED" = 1 ] || return 0
    [ -S "$BRIDGE_SOCK" ] || return 0
    python3 -c '
import socket, sys
p, payload = sys.argv[1], sys.argv[2]
s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
s.settimeout(0.15)
try:
    s.sendto(payload.encode("utf-8"), p)
finally:
    s.close()
' "$BRIDGE_SOCK" "$1" 2>/dev/null || true
}

bridge_json_send() {
    [ "$BRIDGE_ENABLED" = 1 ] || return 0
    [ -S "$BRIDGE_SOCK" ] || return 0
    python3 -c '
import json, socket, sys
p = sys.argv[1]
kv = sys.argv[2:]
msg = {}
for item in kv:
    k, _, v = item.partition("=")
    if k in ("gen",):
        try: msg[k] = int(v)
        except ValueError: msg[k] = 0
    elif k in ("duration",):
        try: msg[k] = float(v)
        except ValueError: msg[k] = 5.0
    elif k in ("persist", "spotify_bridge", "trim_silence", "loudness_match"):
        msg[k] = v.lower() in ("1", "true", "on", "yes")
    else:
        msg[k] = v
s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
s.settimeout(0.15)
try:
    s.sendto(json.dumps(msg, ensure_ascii=False).encode("utf-8"), p)
finally:
    s.close()
' "$BRIDGE_SOCK" "$@" 2>/dev/null || true
}

get_bridge_settings() {
    BRIDGE_MODE="smart"
    BRIDGE_DUR="5.0"
    BRIDGE_INTRO_SKIP="auto"
    BRIDGE_SELF_LOOP="auto"
    BRIDGE_BEATMATCH=1
    BRIDGE_DJ_ORDER=0
    [ -r "$BRIDGE_CONFIG" ] || return 0
    local out m d isk slp bm djo
    out="$(python3 -c '
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8"))
    m = d.get("mode", "smart")
    du = d.get("duration", 5.0)
    isk = d.get("intro_skip", "auto")
    slp = d.get("self_loop", "auto")
    bm = 1 if d.get("beatmatch", True) else 0
    djo = 1 if d.get("dj_order", False) else 0
    print(f"{m}|{du}|{isk}|{slp}|{bm}|{djo}")
except Exception:
    print("smart|5.0|auto|auto|1|0")
' "$BRIDGE_CONFIG" 2>/dev/null || echo "smart|5.0|auto|auto|1|0")"
    IFS='|' read -r m d isk slp bm djo <<< "$out"
    case "$m" in
        dj|smart|crossfade|dj_eq|echo|vinyl|off) BRIDGE_MODE="$m" ;;
        *) BRIDGE_MODE="smart" ;;
    esac
    if awk -v v="$d" 'BEGIN { exit !(v >= 1.0 && v <= 16.0) }' 2>/dev/null; then
        BRIDGE_DUR="$d"
    fi
    case "$isk" in auto|always|off) BRIDGE_INTRO_SKIP="$isk" ;; esac
    case "$slp" in auto|runway|off) BRIDGE_SELF_LOOP="$slp" ;; esac
    [ "$bm" = "0" ] && BRIDGE_BEATMATCH=0 || BRIDGE_BEATMATCH=1
    [ "$djo" = "1" ] && BRIDGE_DJ_ORDER=1 || BRIDGE_DJ_ORDER=0
}

deck_other() {
    if [ "${1:-a}" = "a" ]; then
        echo "b"
    else
        echo "a"
    fi
}

deck_prog_file() { echo "$RUN_DIR/ffmpeg_${1}.progress"; }
deck_dur_file()  { echo "$RUN_DIR/ffmpeg_${1}.duration"; }
deck_relay_file(){ echo "$RUN_DIR/ffmpeg_${1}.relay_offset"; }

reset_deck_progress() {
    local dk="$1"
    rm -f "$(deck_prog_file "$dk")" "$(deck_dur_file "$dk")" "$(deck_relay_file "$dk")" 2>/dev/null || true
}

link_active_deck_progress() {
    local dk="$1"
    ln -sfn "$(deck_prog_file "$dk")" "$FFMPEG_PROGRESS_FILE" 2>/dev/null || true
    ln -sfn "$(deck_dur_file "$dk")" "$FFMPEG_DURATION_FILE" 2>/dev/null || true
    ln -sfn "$(deck_relay_file "$dk")" "$FFMPEG_RELAY_OFFSET_FILE" 2>/dev/null || true
}

alloc_deck_fifo() {
    local dk="$1"
    DECK_GEN=$((DECK_GEN + 1))
    local f
    f="$(mktemp -u /tmp/radiod.deck_${dk}_${DECK_GEN}.XXXXXX.fifo)"
    mkfifo "$f" || return 1
    ALLOC_FIFO="$f"
}

remove_fifo_silent() {
    local f="${1:-}"
    [ -n "$f" ] && rm -f "$f" 2>/dev/null || true
}

probe_local_duration_async() {
    local path="$1" dur_out="$2" key="$3"
    [ -r "$path" ] || return 0
    (
        d="$(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "$path" 2>/dev/null | head -n1 || true)"
        if [ -n "$d" ] && awk -v v="$d" 'BEGIN { exit !(v > 0) }' 2>/dev/null; then
            tmp="${dur_out}.tmp.$$"
            python3 -c 'import json, os, sys; k, v, t = sys.argv[1], float(sys.argv[2]), sys.argv[3]; open(t,"w").write(json.dumps({"key":k,"duration":round(v,1)})); os.chmod(t,0o644)' "$key" "$d" "$tmp" 2>/dev/null && mv -f "$tmp" "$dur_out" 2>/dev/null || rm -f "$tmp" 2>/dev/null || true
        fi
    ) 3>&- 4>&- &
}

start_bridge() {
    [ "$BRIDGE_ENABLED" = 1 ] || return 0
    get_bridge_settings
    rm -f "$BRIDGE_SOCK" "$BRIDGE_STATE" 2>/dev/null || true
    AUDIO_FIFO="$AUDIO_FIFO" \
    DECK_SP_FIFO="$DECK_SP_FIFO" \
    BRIDGE_CONFIG="$BRIDGE_CONFIG" \
    BRIDGE_SOCK="$BRIDGE_SOCK" \
    BRIDGE_STATE="$BRIDGE_STATE" \
    IDLE_FLAG="$IDLE_FLAG" \
    python3 "$BRIDGE_BIN" &   # 继承 fd 3 (AUDIO_FIFO)
    BRIDGE_PID=$!
    # 等待 Unix DGRAM 控制套接字就绪 (最多 1.5s)
    local _i=0
    while [ "$_i" -lt 30 ]; do
        [ -S "$BRIDGE_SOCK" ] && break
        sleep 0.05
        _i=$((_i + 1))
    done
    # 若 radio-bridge 在启动瞬间退出 (如缺失 numpy), 立即降级回旧静音垫保护
    if ! kill -0 "$BRIDGE_PID" 2>/dev/null; then
        log "警告: radio-bridge 启动失败, 降级回 512KB FIFO + radio-silence-fill"
        BRIDGE_ENABLED=0
        BRIDGE_PID=""
        if [ -z "${FILL_PID:-}" ] && [ -x /usr/local/bin/radio-silence-fill ]; then
            python3 /usr/local/bin/radio-silence-fill &
            FILL_PID=$!
        fi
    fi
}

# 旧路径 (仅当 radio-bridge 未部署时启用 512KB 缓冲 + radio-silence-fill 兜底)
FILL_PID=""
if [ "$BRIDGE_ENABLED" = 1 ]; then
    log "已启用 radio-bridge 双卡座实时音频桥接引擎 (AUDIO_FIFO 64KB 轻量总线)"
    start_bridge
else
    FIFO_CAPA="$(python3 -c 'import fcntl; fcntl.fcntl(3, fcntl.F_SETPIPE_SZ, 512*1024); print(f"{fcntl.fcntl(3, fcntl.F_GETPIPE_SZ)//1024}KB")' 2>/dev/null)" \
        && log "音频 FIFO 缓冲 ${FIFO_CAPA} (~2.9s)" \
        || log "警告: FIFO 扩容失败, 保持默认 64KB (~0.37s)"
    if [ -x /usr/local/bin/radio-silence-fill ]; then
        python3 /usr/local/bin/radio-silence-fill &   # 继承 fd 3 (音频 FIFO)
        FILL_PID=$!
    fi
fi

EQ_RESYNC_PID=""
resync_bus_eq_async() {
    [ -r "$EQ_FILE" ] || return 0
    if [ -n "${EQ_RESYNC_PID:-}" ] && kill -0 "$EQ_RESYNC_PID" 2>/dev/null; then
        kill "$EQ_RESYNC_PID" 2>/dev/null || true
    fi
    (
        python3 -c '
import json, math, os, sys, time
eq_file = sys.argv[1]
try:
    import zmq
except Exception:
    sys.exit(0)
ctx = zmq.Context.instance()
for delay in (0.3, 0.5, 1.0, 1.5, 2.0, 2.5):
    time.sleep(delay)
    if not os.path.exists(eq_file):
        sys.exit(0)
    try:
        with open(eq_file, "r", encoding="utf-8") as f:
            d = json.load(f)
    except Exception:
        continue
    enabled = bool(d.get("enabled", True)) if isinstance(d, dict) else True
    b = d.get("bands") if isinstance(d, dict) else None
    bands = [0.0] * 10
    if isinstance(b, list) and len(b) == 10:
        parsed = []
        ok_b = True
        for x in b:
            try:
                if isinstance(x, bool):
                    raise ValueError("bool")
                v = float(x)
                if not math.isfinite(v):
                    raise ValueError("non-finite")
                parsed.append(round(max(-12.0, min(12.0, v)), 1))
            except Exception:
                ok_b = False
                break
        if ok_b:
            bands = parsed
    eff = bands if enabled else [0.0] * 10
    sock = ctx.socket(zmq.REQ)
    sock.setsockopt(zmq.RCVTIMEO, 1500)
    sock.setsockopt(zmq.SNDTIMEO, 1500)
    sock.setsockopt(zmq.LINGER, 0)
    try:
        sock.connect("tcp://127.0.0.1:5555")
        ok = True
        for i, g in enumerate(eff):
            sock.send_string(f"equalizer@eq{i} g {g}")
            r = sock.recv_string()
            if "Success" not in r and not r.startswith("0"):
                ok = False
                break
        if ok:
            sys.exit(0)
    except Exception:
        pass
    finally:
        sock.close()
' "$EQ_FILE" >/dev/null 2>&1
    ) 3>&- 4>&- &
    EQ_RESYNC_PID=$!
}

SPOTIFY_ROUTER_PID=""
start_spotify_router() {
    if [ -x /usr/local/bin/radio-spotify-router ]; then
        local sp_target_fifo="$AUDIO_FIFO" sp_pipe_sz=""
        if [ "$BRIDGE_ENABLED" = 1 ] && [ -n "$DECK_SP_FIFO" ]; then
            sp_target_fifo="$DECK_SP_FIFO"
            sp_pipe_sz="32768"
        fi
        AUDIO_FIFO="$sp_target_fifo" \
        SPOTIFY_PIPE_SZ="$sp_pipe_sz" \
        LIBRESPOT_NAME="$LIBRESPOT_NAME" \
        SPOTIFY_BITRATE="$SPOTIFY_BITRATE" \
        CACHE_DIR="$CACHE_DIR" \
        SPOTIFY_EVENT_HELPER="$SPOTIFY_EVENT_HELPER" \
        SPOTIFY_HELPER="$SPOTIFY_HELPER" \
        python3 /usr/local/bin/radio-spotify-router 3>&- 4>&- &
        SPOTIFY_ROUTER_PID=$!
    fi
}
start_spotify_router

# 命令 FIFO (O_RDWR 同理); systemd 下 /run/radiod 由 RuntimeDirectory 保证存在,
# 手动前台调试时可能建不了 (radiod 无权写 /run) → 跳过, 只影响 radioctl 不影响音频
# chmod 666: radiod 建 FIFO 默认 644, radioctl (其他用户) 需要写权限才能发命令
HAVE_CMD=0
if mkdir -p "$RUN_DIR" 2>/dev/null && { rm -f "$CMD_FIFO"; mkfifo "$CMD_FIFO"; }; then
    chmod 666 "$CMD_FIFO"
    exec 4<>"$CMD_FIFO"
    HAVE_CMD=1
    touch "$SEARCH_CACHE" 2>/dev/null && chmod 666 "$SEARCH_CACHE" 2>/dev/null || true
    touch "$PODCAST_SEARCH_CACHE" 2>/dev/null && chmod 666 "$PODCAST_SEARCH_CACHE" 2>/dev/null || true
    touch "$SC_SEARCH_CACHE" 2>/dev/null && chmod 666 "$SC_SEARCH_CACHE" 2>/dev/null || true
    touch "$BILI_SEARCH_CACHE" 2>/dev/null && chmod 666 "$BILI_SEARCH_CACHE" 2>/dev/null || true
    touch "$YT_SEARCH_CACHE" 2>/dev/null && chmod 666 "$YT_SEARCH_CACHE" 2>/dev/null || true
    touch "$BC_SEARCH_CACHE" 2>/dev/null && chmod 666 "$BC_SEARCH_CACHE" 2>/dev/null || true
    touch "$XYZ_SEARCH_CACHE" 2>/dev/null && chmod 666 "$XYZ_SEARCH_CACHE" 2>/dev/null || true
    touch "$RUN_DIR/xiaoyuzhou_meta_cache.json" 2>/dev/null && chmod 666 "$RUN_DIR/xiaoyuzhou_meta_cache.json" 2>/dev/null || true
    touch "$QQM_SEARCH_CACHE" 2>/dev/null && chmod 666 "$QQM_SEARCH_CACHE" 2>/dev/null || true
    touch "$RUN_DIR/qqmusic_meta_cache.json" 2>/dev/null && chmod 666 "$RUN_DIR/qqmusic_meta_cache.json" 2>/dev/null || true
    touch "$RUN_DIR/xiaohongshu_meta_cache.json" 2>/dev/null && chmod 666 "$RUN_DIR/xiaohongshu_meta_cache.json" 2>/dev/null || true
    touch "$RUN_DIR/play_speed" 2>/dev/null && chmod 666 "$RUN_DIR/play_speed" 2>/dev/null || true
    touch "$CMD_RESULT" 2>/dev/null && chmod 666 "$CMD_RESULT" 2>/dev/null || true
else
    log "警告: 无法创建 $CMD_FIFO, radioctl 不可用 (音频不受影响)"
fi

SPEED_FILE="$CACHE_DIR/play_speed"
RUN_SPEED_FILE="$RUN_DIR/play_speed"
get_play_speed() {
    local sp="1.0" f
    for f in "$SPEED_FILE" "$RUN_SPEED_FILE"; do
        if [ -r "$f" ]; then
            sp=$(tr -d '[:space:]' < "$f" 2>/dev/null || echo "1.0")
            [ -n "$sp" ] && break
        fi
    done
    case "$sp" in
        0.[5-9]*|1|1.[0-9]*|2|2.[0-9]*|3|3.0|3.00) printf '%s' "$sp" ;;
        *) printf '1.0' ;;
    esac
}

get_speed_af() {
    local sp
    sp=$(get_play_speed)
    case "$sp" in
        ""|1|1.0|1.00) return 0 ;;
        0.[5-9]*|1.[0-9]*|2|2.0|2.00) printf 'atempo=%s' "$sp" ;;
        2.[0-9]*|3|3.0|3.00)
            awk -v v="$sp" 'BEGIN { if (v>=0.5 && v<=3.0) printf "atempo=2.0,atempo=%.4f", v/2.0 }' 2>/dev/null
            ;;
    esac
}

# ---------- 音源状态 ----------
SRC_PID=""                  # 当前音源进程
SRC_NAME="none"             # spotify | file | folder | netease | soundcloud | bilibili | youtube | bandcamp | xiaoyuzhou | qqmusic | xiaohongshu
SRC_FILE=""                 # 当前文件 (file=单曲; folder=当前曲目; netease/soundcloud/etc="id 标题")
PLAYLIST=()                 # folder 模式的曲目绝对路径数组
PLAY_IDX=0                  # 当前下标 (0 基)
PLAY_DIR=""                 # folder 模式的目录
PLAY_ORDER="shuffle"        # shuffle | seq
SKIP_PENDING=0              # skip 命令杀的音源不计入连败
TRACK_START_SS=0            # 当前曲目启动偏移量 (秒)
TRACK_START_TS=0            # 当前曲目启动时间戳 (秒)
PAUSED_BY_IDLE=0            # 1=因在线听众 0 人暂停待机; 0=正常播放
PAUSED_SS=0                 # 暂停待机时记录的当前曲目播放秒数
SPOTIFY_IDLE_PAUSED=0       # 1=Spotify 因 0 听众已由本脚本触发 pause
LAST_SPOTIFY_RECONNECT_TS=0 # 上次自动重连 librespot 的时间戳 (节流)
LAST_SPOTIFY_RESUME_TS=0    # 上次触发 Spotify idle-resume 的时间戳
SPOTIFY_RESUME_RETRIED=0    # 单次唤醒内 librespot 闪断自动重建标记
STARTUP_SS=""               # 重启/冷启续播时点 (hh:mm:ss)
STARTUP_RESUME_FILE=""      # 启动续播目标曲目标识 (匹配后才应用 STARTUP_SS)
STARTUP_SS_MATCHED=""       # consume_startup_ss 返回值 (避免子壳吞掉状态清空)
SEEK_RETRY_SS=""            # 最近一次 seek/idle-resume 时点 (瞬时失败重试一次)
SEEK_RETRIED_ONCE=0         # 单次 seek/idle-resume 是否已携带原断点重试过
INTERNAL_CMD=0              # 1=内部状态同步命令 (不覆写 cmd.result)

parse_ss_to_sec() {
    local raw="${1:-0}"
    raw="${raw//[[:space:]]/}"
    [ -z "$raw" ] && { echo 0; return; }
    local parts
    IFS=':' read -r -a parts <<< "$raw"
    local len="${#parts[@]}"
    local sec=0
    if [ "$len" -eq 1 ]; then
        sec="${parts[0]%.*}"
    elif [ "$len" -eq 2 ]; then
        sec=$(( 10#${parts[0]} * 60 + 10#${parts[1]%.*} ))
    elif [ "$len" -eq 3 ]; then
        sec=$(( 10#${parts[0]} * 3600 + 10#${parts[1]} * 60 + 10#${parts[2]%.*} ))
    fi
    echo "${sec:-0}"
}

format_hms() {
    local total_sec="${1:-0}"
    [ "$total_sec" -lt 0 ] 2>/dev/null && total_sec=0
    local h=$((total_sec / 3600))
    local m=$(((total_sec % 3600) / 60))
    local s=$((total_sec % 60))
    printf "%02d:%02d:%02d" "$h" "$m" "$s"
}

calc_live_pos_sec() {
    local now_ts elapsed=0 cur_sp base_ss="${TRACK_START_SS:-0}" scaled_elapsed cur_pos relay_ss=""
    now_ts=$(date +%s)
    if [ "${TRACK_START_TS:-0}" -gt 0 ]; then
        elapsed=$((now_ts - TRACK_START_TS))
        [ "$elapsed" -lt 0 ] && elapsed=0
    fi
    if [ -s "$FFMPEG_RELAY_OFFSET_FILE" ]; then
        relay_ss=$(tr -d '[:space:]' < "$FFMPEG_RELAY_OFFSET_FILE" 2>/dev/null || echo "")
        [[ "$relay_ss" =~ ^[0-9]+$ ]] && base_ss="$relay_ss"
    fi
    cur_sp=$(get_play_speed)
    if [ "$BRIDGE_ENABLED" = 1 ] && [ -s "$BRIDGE_STATE" ] && [ "${ACTIVE_GEN:-0}" -gt 0 ] 2>/dev/null; then
        local _dj_pos
        _dj_pos=$(python3 -c '
import json, sys, time
p, ag, bss, sp = sys.argv[1], int(sys.argv[2]), float(sys.argv[3] or 0), float(sys.argv[4] or 1.0)
try:
    st = json.load(open(p, encoding="utf-8"))
    ts = float(st.get("ts") or 0)
    if (time.time() - ts) > 3.5:
        sys.exit(1)
    if int(st.get("active_gen") or 0) != ag:
        sys.exit(1)
    pos = st.get("active_source_pos_sec")
    if pos is None:
        sys.exit(1)
    print(int(max(0.0, bss + float(pos) * sp)))
except Exception:
    sys.exit(1)
' "$BRIDGE_STATE" "$ACTIVE_GEN" "$base_ss" "$cur_sp" 2>/dev/null || true)
        if [[ "${_dj_pos:-}" =~ ^[0-9]+$ ]]; then
            echo "$_dj_pos"
            return
        fi
    fi
    if [ -s "$FFMPEG_PROGRESS_FILE" ]; then
        local _buf_sec="2.972"
        if [ "$BRIDGE_ENABLED" = 1 ] && [ -s "$BRIDGE_STATE" ]; then
            _buf_sec=$(python3 -c 'import json, sys; print(float(json.load(open(sys.argv[1])).get("active_buf_sec") or 0.0) + 0.14)' "$BRIDGE_STATE" 2>/dev/null || echo "0.14")
        fi
        cur_pos=$(python3 -c '
import os, re, sys, time
p, bss, sp, bcap = sys.argv[1], float(sys.argv[2] or 0), float(sys.argv[3] or 1.0), float(sys.argv[4] or 2.972)
try:
    st = os.stat(p)
    with open(p, "rb") as f:
        if st.st_size > 1024:
            f.seek(st.st_size - 1024)
        tail = f.read().decode("utf-8", "ignore")
    matches = re.findall(r"out_time_us=(-?\d+)", tail)
    if not matches:
        print(int(max(0.0, bss)))
        sys.exit(0)
    us = int(matches[-1])
    if us <= 0:
        print(int(max(0.0, bss)))
        sys.exit(0)
    decoded = us / 1_000_000.0
    age = max(0.0, time.time() - st.st_mtime)
    fifo_cap = min(decoded, max(0.0, bcap))
    played_out = max(0.0, decoded - max(0.0, fifo_cap - age))
    print(int(max(0.0, bss + played_out * sp)))
except Exception:
    sys.exit(1)
' "$FFMPEG_PROGRESS_FILE" "$base_ss" "$cur_sp" "$_buf_sec" 2>/dev/null || true)
        if [[ "${cur_pos:-}" =~ ^[0-9]+$ ]]; then
            echo "$cur_pos"
            return
        fi
    fi
    if [ "$elapsed" -le 12 ]; then
        [ "$base_ss" -lt 0 ] && base_ss=0
        echo "$base_ss"
        return
    fi
    scaled_elapsed=$(awk -v e="$elapsed" -v s="$cur_sp" 'BEGIN { printf "%d", int(e * s) }' 2>/dev/null || echo "$elapsed")
    cur_pos=$(( base_ss + scaled_elapsed ))
    [ "$cur_pos" -lt 0 ] && cur_pos=0
    echo "$cur_pos"
}

get_cur_pos_sec() {
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        echo "${PAUSED_SS:-0}"
        return
    fi
    calc_live_pos_sec
}

save_resume_checkpoint() {
    # save_resume_checkpoint <pos_sec> <paused_flag:0|1>
    local pos_sec="${1:-0}" paused_flag="${2:-0}"
    if [ -z "${SRC_NAME:-}" ] || [ "$SRC_NAME" = "none" ] || [ "$SRC_NAME" = "spotify" ]; then
        return 0
    fi
    local now_ts payload target tmp
    now_ts=$(date +%s)
    payload=$(printf '%s|%s|%s|%s|%s|%s|%s\n' \
        "$SRC_NAME" "${PLAY_DIR:-}" "${SRC_FILE:-}" "${PLAY_IDX:-0}" \
        "${pos_sec:-0}" "$now_ts" "$paused_flag")
    for target in "$RESUME_STATE_FILE" "$RESUME_CHECKPOINT_FILE"; do
        tmp="${target}.tmp.$$"
        if printf '%s\n' "$payload" > "$tmp" 2>/dev/null; then
            chmod 644 "$tmp" 2>/dev/null || true
            mv -f "$tmp" "$target" 2>/dev/null || rm -f "$tmp" 2>/dev/null || true
        fi
    done
}

clear_resume_checkpoint() {
    rm -f "$RESUME_STATE_FILE" "$RESUME_CHECKPOINT_FILE" 2>/dev/null || true
    STARTUP_SS=""
    STARTUP_RESUME_FILE=""
}

reset_ffmpeg_progress() {
    if [ "$BRIDGE_ENABLED" = 1 ]; then
        reset_deck_progress "$ACTIVE_DECK"
    else
        rm -f "$FFMPEG_PROGRESS_FILE" "$FFMPEG_DURATION_FILE" "$FFMPEG_RELAY_OFFSET_FILE" 2>/dev/null || true
    fi
}

consume_startup_ss() {
    local cur="${1:-}"
    STARTUP_SS_MATCHED=""
    if [ -n "${STARTUP_SS:-}" ]; then
        if [ -z "${STARTUP_RESUME_FILE:-}" ] || [ "$cur" = "$STARTUP_RESUME_FILE" ]; then
            STARTUP_SS_MATCHED="$STARTUP_SS"
        fi
    fi
    STARTUP_SS=""
    STARTUP_RESUME_FILE=""
}

apply_startup_resume_idx() {
    [ -n "${STARTUP_RESUME_FILE:-}" ] || return 0
    local _i
    for _i in "${!PLAYLIST[@]}"; do
        if [ "${PLAYLIST[$_i]}" = "$STARTUP_RESUME_FILE" ]; then
            PLAY_IDX="$_i"
            return 0
        fi
    done
    return 1
}

write_state() {
    local now_ts
    now_ts="$(date +%s)"
    printf '%s|%s|%s|%s|%s|%s|%s\n' \
        "$SRC_NAME" "$PLAY_DIR" "$SRC_FILE" "$PLAY_IDX" "${#PLAYLIST[@]}" "$PLAY_ORDER" \
        "$now_ts" > "$STATE_FILE"
    local cur_sp paused_json="false" base_sec="${TRACK_START_SS:-0}" base_ts="${TRACK_START_TS:-$now_ts}"
    cur_sp="$(get_play_speed)"
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        paused_json="true"
        base_sec="${PAUSED_SS:-0}"
        base_ts="$now_ts"
    elif [ "${base_ts:-0}" -le 0 ]; then
        base_ts="$now_ts"
    fi
    python3 -c '
import json, sys, os
p, track, bsec, bts, sp, paused, sts = sys.argv[1:8]
tmp = p + ".tmp." + str(os.getpid())
with open(tmp, "w") as f:
    json.dump({"track": track, "base_sec": int(bsec or 0), "base_ts": int(bts or 0), "speed": float(sp or 1.0), "paused": (paused == "true"), "state_ts": int(sts or 0)}, f)
try: os.chmod(tmp, 0o666)
except OSError: pass
os.replace(tmp, p)
' "$SEEK_OFFSET_FILE" "${SRC_FILE:-}" "$base_sec" "$base_ts" "$cur_sp" "$paused_json" "$now_ts" 2>/dev/null || true
}

write_last() {
    [ "$SRC_NAME" = "spotify" ] && return 0
    if [ "$SRC_NAME" = "netease" ] || [ "$SRC_NAME" = "soundcloud" ] || [ "$SRC_NAME" = "bilibili" ] || [ "$SRC_NAME" = "youtube" ] || [ "$SRC_NAME" = "bandcamp" ] || [ "$SRC_NAME" = "xiaoyuzhou" ] || [ "$SRC_NAME" = "qqmusic" ] || [ "$SRC_NAME" = "xiaohongshu" ] || [ "$SRC_NAME" = "playlist" ]; then
        # 第 5 字段 idx 仅 netease/soundcloud/bilibili/youtube/bandcamp/xiaoyuzhou/qqmusic/xiaohongshu 行有; 旧版 radiod 读到不认识的行不命中任何 case → 默认 spotify, 回滚安全
        printf '%s|%s|%s|%s|%s\n' "$SRC_NAME" "$PLAY_DIR" "${SRC_FILE:-}" "$PLAY_ORDER" "$PLAY_IDX" > "$LAST_SOURCE"
    else
        printf '%s|%s|%s|%s\n' "$SRC_NAME" "$PLAY_DIR" "${SRC_FILE:-}" "$PLAY_ORDER" > "$LAST_SOURCE"
    fi
}

term_kill() {
    # TERM → 1s 宽限 → KILL9 → 回收. ffmpeg 的信号处理带 SA_RESTART,
    # 阻塞在 FIFO read 时 TERM 会被吞掉, 必须靠 KILL 兜底; 同时清理直接子进程防孤儿写者
    local pid="$1"
    [ -n "$pid" ] || return 0
    local children
    children=$(pgrep -P "$pid" 2>/dev/null || true)
    kill "$pid" $children 2>/dev/null
    for _ in 1 2; do kill -0 "$pid" $children 2>/dev/null || break; sleep 0.5; done
    kill -9 "$pid" $children 2>/dev/null
    wait "$pid" 2>/dev/null
    return 0
}

drain_audio_fifo() {
    # 非阻塞排空 FIFO 中残留的旧音频与静音块, 让新时点的第一帧音频直达总线 (秒级跳跃核心)
    python3 -c '
import fcntl, os
try:
    fl = fcntl.fcntl(3, fcntl.F_GETFL)
    fcntl.fcntl(3, fcntl.F_SETFL, fl | os.O_NONBLOCK)
    while True:
        chunk = os.read(3, 65536)
        if not chunk: break
except Exception:
    pass
finally:
    try: fcntl.fcntl(3, fcntl.F_SETFL, fl)
    except Exception: pass
' 2>/dev/null || true
}

stop_source() {
    local _stop_reason="${1:-switch}"
    cancel_precue
    if [ "$SRC_NAME" = "spotify" ]; then
        if [ "$BRIDGE_ENABLED" = 1 ]; then
            bridge_json_send "cmd=deactivate_spotify"
        else
            touch "$GAP_FLAG" 2>/dev/null || true
        fi
        rm -f "$SPOTIFY_ACTIVE_FLAG" "$SPOTIFY_STREAMING_FLAG" 2>/dev/null || true
        date +%s > "$SPOTIFY_DEACT_FILE" 2>/dev/null || true
        if [ -n "$SRC_PID" ]; then
            term_kill "$SRC_PID"
        elif [ "${SKIP_SPOTIFY_PAUSE_ON_STOP:-0}" = 0 ] && [ -x "$SPOTIFY_HELPER" ]; then
            ( "$SPOTIFY_HELPER" pause >/dev/null 2>&1 || true ) 3>&- 4>&- &
        fi
    elif [ -n "$SRC_PID" ]; then
        if [ "$BRIDGE_ENABLED" = 1 ]; then
            bridge_json_send "cmd=eof" "deck=$ACTIVE_DECK" "gen=$ACTIVE_GEN" "reason=$_stop_reason"
        else
            touch "$GAP_FLAG" 2>/dev/null   # 静音垫: 换源空窗总线不断粮
        fi
        term_kill "$SRC_PID"
        remove_fifo_silent "$ACTIVE_FIFO"
        ACTIVE_FIFO=""
    fi
    SKIP_SPOTIFY_PAUSE_ON_STOP=0
    IN_SEEK=0; SEEK_RETRY_SS=""; SEEK_RETRIED_ONCE=0
    ACTIVE_SPOOL_PLAYING=0
    reset_ffmpeg_progress
    SRC_PID=""; SRC_NAME="none"; SRC_FILE=""
    PLAY_DIR=""; PLAYLIST=(); PLAY_IDX=0
    NT_CTX=""; SC_CTX=""; BILI_CTX=""; YT_CTX=""; BC_CTX=""; XYZ_CTX=""; QQM_CTX=""; XHS_CTX=""
    TRACK_START_SS=0; TRACK_START_TS=0; PAUSED_SS=0; SPOTIFY_IDLE_PAUSED=0
    LAST_SPOTIFY_RESUME_TS=0; SPOTIFY_RESUME_RETRIED=0
    PRECUE_TRIED=0; PRECUE_SKIP_IDX=""
}

# ---------- 统一双卡座曲目拉起与预载 (Pre-Cueing) ----------
format_entry_label() {
    local sname="$1" entry="$2"
    if [ "$sname" = "playlist" ]; then
        local _ss="" _si="" _st=""
        IFS=$'\t' read -r _ss _si _st <<< "$entry"
        [ -z "$_st" ] && _st="$_si"
        printf '[%s] %s' "$_ss" "$_st"
    elif [ "$sname" = "file" ] || [ "$sname" = "folder" ]; then
        basename "$entry"
    else
        printf '%s' "${entry#* }"
    fi
}

spawn_track_to_deck() {
    # spawn_track_to_deck <src_name> <entry> <deck> <role:active|standby> [ss] [reason]
    # 成功后设置全局变量: SPAWN_PID SPAWN_FIFO SPAWN_GEN
    local sname="$1" entry="$2" dk="$3" role="$4" ss="${5:-}" reason="${6:-natural}"
    local fifo gen prog_f dur_f relay_f helper="" id="" sub_src="" sub_id="" sub_title="" ctx=""
    local ss_args=() af_args=() af_str=""
    SPAWN_PID=""; SPAWN_FIFO=""; SPAWN_GEN=0

    alloc_deck_fifo "$dk" || return 1
    fifo="$ALLOC_FIFO"
    gen="$DECK_GEN"
    prog_f="$(deck_prog_file "$dk")"
    dur_f="$(deck_dur_file "$dk")"
    relay_f="$(deck_relay_file "$dk")"
    reset_deck_progress "$dk"

    case "$sname" in
        netease) ctx="${NT_CTX:-}" ;;
        soundcloud) ctx="${SC_CTX:-}" ;;
        bilibili) ctx="${BILI_CTX:-}" ;;
        youtube) ctx="${YT_CTX:-}" ;;
        bandcamp) ctx="${BC_CTX:-}" ;;
        xiaoyuzhou) ctx="${XYZ_CTX:-}" ;;
        qqmusic) ctx="${QQM_CTX:-}" ;;
        xiaohongshu) ctx="${XHS_CTX:-}" ;;
        playlist) ctx="${JAM_PLAYLIST_NAME:-}" ;;
    esac

    bridge_json_send "cmd=load" "deck=$dk" "gen=$gen" "fifo=$fifo" "role=$role" "reason=$reason" \
        "source=$sname" "ctx=$ctx" "track=$entry"

    if [ "$sname" = "file" ] || [ "$sname" = "folder" ]; then
        [ -n "$ss" ] && ss_args=(-ss "$ss")
        af_str=$(get_speed_af)
        [ -n "$af_str" ] && af_args=(-af "$af_str")
        probe_local_duration_async "$entry" "$dur_f" "$entry"
        ffmpeg \
            -hide_banner -loglevel warning -nostdin -y \
            -stats_period 0.5 -progress "$prog_f" \
            "${ss_args[@]}" \
            -i "$entry" \
            -vn -map 0:a:0 \
            "${af_args[@]}" \
            -ac 2 -ar 44100 -f s16le \
            "$fifo" &
        SPAWN_PID=$!
    elif [ "$sname" = "playlist" ]; then
        IFS=$'\t' read -r sub_src sub_id sub_title <<< "$entry"
        [ -z "$sub_title" ] && sub_title="$sub_id"
        if [ "$sub_src" = "file" ]; then
            if [ -r "$sub_id" ]; then
                [ -n "$ss" ] && ss_args=(-ss "$ss")
                af_str=$(get_speed_af)
                [ -n "$af_str" ] && af_args=(-af "$af_str")
                probe_local_duration_async "$sub_id" "$dur_f" "${sub_src}:${sub_id}"
                ffmpeg \
                    -hide_banner -loglevel warning -nostdin -y \
                    -stats_period 0.5 -progress "$prog_f" \
                    "${ss_args[@]}" \
                    -i "$sub_id" \
                    -vn -map 0:a:0 \
                    "${af_args[@]}" \
                    -ac 2 -ar 44100 -f s16le \
                    "$fifo" &
                SPAWN_PID=$!
            else
                log "playlist: 本地文件不可读 '$sub_id'"
                (sleep 1; exit 22) &
                SPAWN_PID=$!
            fi
        else
            case "$sub_src" in
                netease)     helper="$NETEASE_HELPER" ;;
                soundcloud)  helper="$SOUNDCLOUD_HELPER" ;;
                bilibili)    helper="$BILIBILI_HELPER" ;;
                youtube)     helper="$YOUTUBE_HELPER" ;;
                bandcamp)    helper="$BANDCAMP_HELPER" ;;
                xiaoyuzhou)  helper="$XIAOYUZHOU_HELPER" ;;
                qqmusic)     helper="$QQMUSIC_HELPER" ;;
                xiaohongshu) helper="$XIAOHONGSHU_HELPER" ;;
            esac
            if [ -n "$helper" ] && [ -x "$helper" ]; then
                local helper_cmd=("$helper" stream "$sub_id" "$fifo")
                [ -n "$ss" ] && helper_cmd+=("$ss")
                RADIOD_PROGRESS_FILE="$prog_f" \
                RADIOD_DURATION_FILE="$dur_f" \
                RADIOD_RELAY_OFFSET_FILE="$relay_f" \
                "${helper_cmd[@]}" &
                SPAWN_PID=$!
            else
                log "playlist: 不支持的音源 '$sub_src'"
                (sleep 1; exit 22) &
                SPAWN_PID=$!
            fi
        fi
    else
        id="${entry%% *}"
        case "$sname" in
            netease)     helper="$NETEASE_HELPER" ;;
            soundcloud)  helper="$SOUNDCLOUD_HELPER" ;;
            bilibili)    helper="$BILIBILI_HELPER" ;;
            youtube)     helper="$YOUTUBE_HELPER" ;;
            bandcamp)    helper="$BANDCAMP_HELPER" ;;
            xiaoyuzhou)  helper="$XIAOYUZHOU_HELPER" ;;
            qqmusic)     helper="$QQMUSIC_HELPER" ;;
            xiaohongshu) helper="$XIAOHONGSHU_HELPER" ;;
        esac
        local helper_cmd=("$helper" stream "$id" "$fifo")
        [ -n "$ss" ] && helper_cmd+=("$ss")
        RADIOD_PROGRESS_FILE="$prog_f" \
        RADIOD_DURATION_FILE="$dur_f" \
        RADIOD_RELAY_OFFSET_FILE="$relay_f" \
        "${helper_cmd[@]}" &
        SPAWN_PID=$!
    fi
    SPAWN_FIFO="$fifo"
    SPAWN_GEN="$gen"
    return 0
}

launch_active_track_cmd() {
    # launch_active_track_cmd <src_name> <entry> [ss] [reason]
    # 供所有 start_*_track 复用: 启用桥接时先清理旧预载防卡座碰撞，再轮换 A/B 卡座并分轨软链进度文件
    local sname="$1" entry="$2" ss="${3:-}" reason="${4:-natural}"
    if [ "$BRIDGE_ENABLED" = 1 ]; then
        if [ -n "${NEXT_PID:-}" ] || [ "${NEXT_READY:-0}" = 1 ]; then
            cancel_precue
        fi
        local old_dk="$ACTIVE_DECK" old_fifo="$ACTIVE_FIFO"
        ACTIVE_DECK="$(deck_other "$ACTIVE_DECK")"
        if spawn_track_to_deck "$sname" "$entry" "$ACTIVE_DECK" "active" "$ss" "$reason"; then
            SRC_PID="$SPAWN_PID"
            ACTIVE_FIFO="$SPAWN_FIFO"
            ACTIVE_GEN="$SPAWN_GEN"
            link_active_deck_progress "$ACTIVE_DECK"
            if [ -n "$old_fifo" ] && [ "$old_fifo" != "$ACTIVE_FIFO" ]; then
                remove_fifo_silent "$old_fifo"
            fi
            ACTIVE_SPOOL_PLAYING=0
            PRECUE_TRIED=0; PRECUE_SKIP_IDX=""
            return 0
        fi
        ACTIVE_DECK="$old_dk"
        return 1
    fi
    return 2
}

cancel_precue() {
    if [ -n "${NEXT_PID:-}" ]; then
        term_kill "$NEXT_PID"
    fi
    if [ "$BRIDGE_ENABLED" = 1 ] && [ -n "${NEXT_DECK:-}" ]; then
        bridge_json_send "cmd=cancel" "deck=$NEXT_DECK" "gen=$NEXT_GEN"
        reset_deck_progress "$NEXT_DECK"
    fi
    remove_fifo_silent "${NEXT_FIFO:-}"
    NEXT_PID=""; NEXT_DECK=""; NEXT_GEN=0; NEXT_FIFO=""
    NEXT_IDX=-1; NEXT_SRC=""; NEXT_ENTRY=""; NEXT_READY=0; NEXT_EOF=0
}

compute_next_candidate() {
    # 计算下一首候选, 填入 CAND_IDX CAND_ENTRY; 无合适预载目标则返回 1
    CAND_IDX=-1; CAND_ENTRY=""
    local total="${#PLAYLIST[@]}"
    if [ "$SRC_NAME" = "file" ]; then
        [ -n "$SRC_FILE" ] && [ -r "$SRC_FILE" ] || return 1
        CAND_IDX=0; CAND_ENTRY="$SRC_FILE"
        return 0
    fi
    [ "$total" -gt 0 ] || return 1
    if [ "$PLAY_ORDER" = "repeat" ]; then
        CAND_IDX="$PLAY_IDX"
        CAND_ENTRY="${PLAYLIST[$CAND_IDX]}"
        return 0
    fi
    local nxt=$((PLAY_IDX + 1))
    if [ -n "${PRECUE_SKIP_IDX:-}" ] && [ "$PRECUE_SKIP_IDX" -ge 0 ] 2>/dev/null; then
        nxt=$((PRECUE_SKIP_IDX + 1))
    fi
    if [ "$nxt" -ge "$total" ]; then
        # loop/shuffle 末首不预载，留待原逻辑重扫/重洗；seq 末首无下一首
        return 1
    fi
    CAND_IDX="$nxt"
    CAND_ENTRY="${PLAYLIST[$CAND_IDX]}"
    return 0
}

read_active_duration_sec() {
    local df="$FFMPEG_DURATION_FILE"
    if [ "$BRIDGE_ENABLED" = 1 ]; then
        df="$(deck_dur_file "$ACTIVE_DECK")"
    fi
    [ -s "$df" ] || { echo "0"; return; }
    python3 -c '
import json, sys
try:
    d = json.load(open(sys.argv[1], encoding="utf-8"))
    val = float(d.get("duration") or 0)
    print(f"{val:.1f}" if val > 0 else "0")
except Exception:
    print("0")
' "$df" 2>/dev/null || echo "0"
}

entry_to_track_key() {
    local sname="$1" entry="$2"
    if [ "$sname" = "playlist" ]; then
        local _ss="" _si="" _st=""
        IFS=$'\t' read -r _ss _si _st <<< "$entry"
        printf '%s:%s' "${_ss,,}" "$_si"
    elif [ "$sname" = "file" ] || [ "$sname" = "folder" ]; then
        printf 'file:%s' "$entry"
    else
        printf '%s:%s' "${sname,,}" "${entry%% *}"
    fi
}

maybe_reorder_next_dj() {
    [ "${BRIDGE_DJ_ORDER:-0}" = 1 ] || return 0
    [ "$PLAY_ORDER" = "shuffle" ] || return 0
    [ -x "$DJ_BIN" ] || [ -f "$DJ_BIN" ] || return 0
    local total="${#PLAYLIST[@]}"
    local next_pos=$((PLAY_IDX + 1))
    [ "$next_pos" -lt "$total" ] || return 0
    local span=$((total - next_pos))
    [ "$span" -gt 1 ] || return 0
    [ "$span" -gt 24 ] && span=24
    local cur_key tmp_c pick_json pick_idx swap_pos tmp_e
    cur_key="$(entry_to_track_key "$SRC_NAME" "${PLAYLIST[$PLAY_IDX]}")"
    tmp_c="$(mktemp /tmp/radiod.djcands.XXXXXX)" || return 0
    local i=0
    while [ "$i" -lt "$span" ]; do
        entry_to_track_key "$SRC_NAME" "${PLAYLIST[$((next_pos + i))]}" >> "$tmp_c"
        printf '\n' >> "$tmp_c"
        i=$((i + 1))
    done
    pick_json="$(python3 "$DJ_BIN" pick-next "$DJ_CACHE_DB" "$cur_key" "$tmp_c" 2>/dev/null || echo "")"
    rm -f "$tmp_c" 2>/dev/null || true
    pick_idx="$(python3 -c 'import json,sys; d=json.loads(sys.argv[1]); print(int(d["index"]) if d.get("matched") else -1)' "$pick_json" 2>/dev/null || echo -1)"
    if [ "$pick_idx" -gt 0 ] 2>/dev/null && [ "$pick_idx" -lt "$span" ]; then
        swap_pos=$((next_pos + pick_idx))
        tmp_e="${PLAYLIST[$next_pos]}"
        PLAYLIST[$next_pos]="${PLAYLIST[$swap_pos]}"
        PLAYLIST[$swap_pos]="$tmp_e"
        log "DJ 智能排歌: 将 $((swap_pos + 1)) 调至下一首 ($(format_entry_label "$SRC_NAME" "${PLAYLIST[$next_pos]}"))"
    fi
}

maybe_precue_next() {
    [ "$BRIDGE_ENABLED" = 1 ] || return 0
    [ "${PAUSED_BY_IDLE:-0}" = 0 ] || return 0
    [ ! -e "$IDLE_FLAG" ] || return 0
    if [ -z "${SRC_PID:-}" ] && [ "${ACTIVE_SPOOL_PLAYING:-0}" != 1 ]; then
        return 0
    fi
    if [ -n "${SRC_PID:-}" ] && ! kill -0 "$SRC_PID" 2>/dev/null && [ "${ACTIVE_SPOOL_PLAYING:-0}" != 1 ]; then
        return 0
    fi
    [ "$SRC_NAME" != "none" ] && [ "$SRC_NAME" != "spotify" ] || return 0
    [ -z "${NEXT_PID:-}" ] && [ "${NEXT_READY:-0}" = 0 ] || return 0
    [ "${PRECUE_TRIED:-0}" -lt 6 ] || return 0

    local dur_sec cur_pos rem_sec sp win_sec spool_rem="" spool_pair="" mix_rem="" trig_rem
    get_bridge_settings
    if [ "$BRIDGE_MODE" = "dj" ] && [ -s "$BRIDGE_STATE" ]; then
        spool_pair="$(python3 -c '
import json, sys, time
p, ag = sys.argv[1], int(sys.argv[2] or 0)
try:
    st = json.load(open(p, encoding="utf-8"))
    if (time.time() - float(st.get("ts") or 0)) <= 3.5 and int(st.get("active_gen") or 0) == ag:
        r = st.get("active_rem_sec")
        m = st.get("active_to_mix_out_sec")
        if r is not None:
            print(f"{float(r):.1f}|" + (f"{float(m):.1f}" if m is not None else ""))
except Exception:
    pass
' "$BRIDGE_STATE" "$ACTIVE_GEN" 2>/dev/null || echo "")"
        if [ -n "$spool_pair" ]; then
            spool_rem="${spool_pair%%|*}"
            mix_rem="${spool_pair#*|}"
        fi
    fi

    if [ -n "$spool_rem" ]; then
        rem_sec="$spool_rem"
    else
        dur_sec="$(read_active_duration_sec)"
        # 时长未知或太短 (<15s) 跳过预载，仍由前瞻尾缓冲兜底无缝衔接
        awk -v d="$dur_sec" 'BEGIN { exit !(d >= 15.0) }' 2>/dev/null || return 0
        cur_pos="$(calc_live_pos_sec)"
        sp="$(get_play_speed)"
        rem_sec="$(awk -v d="$dur_sec" -v c="$cur_pos" -v s="$sp" 'BEGIN { if (s <= 0) s = 1.0; printf "%.1f", (d - c) / s }' 2>/dev/null || echo "999")"
    fi

    if [ "$BRIDGE_MODE" = "dj" ]; then
        win_sec="40.0"
    else
        win_sec="$(awk -v b="$BRIDGE_DUR" 'BEGIN { printf "%.1f", b + 9.5 }' 2>/dev/null || echo "14.5")"
    fi
    # DJ 模式: 距推荐混出点 (mix_out) 与距曲末取较小者触发，确保带长无鼓尾奏的曲目提前切出
    trig_rem="$rem_sec"
    if [ -n "$mix_rem" ]; then
        trig_rem="$(awk -v r="$rem_sec" -v m="$mix_rem" 'BEGIN { printf "%.1f", (m < r ? m : r) }' 2>/dev/null || echo "$rem_sec")"
    fi
    awk -v r="$rem_sec" -v t="$trig_rem" -v w="$win_sec" 'BEGIN { exit !(t <= w && r >= 1.5) }' 2>/dev/null || return 0

    maybe_reorder_next_dj || true
    compute_next_candidate || return 0
    local standby_dk cand_lbl
    standby_dk="$(deck_other "$ACTIVE_DECK")"
    cand_lbl="$(format_entry_label "$SRC_NAME" "$CAND_ENTRY")"
    if spawn_track_to_deck "$SRC_NAME" "$CAND_ENTRY" "$standby_dk" "standby" "" "natural"; then
        NEXT_PID="$SPAWN_PID"
        NEXT_DECK="$standby_dk"
        NEXT_GEN="$SPAWN_GEN"
        NEXT_FIFO="$SPAWN_FIFO"
        NEXT_IDX="$CAND_IDX"
        NEXT_SRC="$SRC_NAME"
        NEXT_ENTRY="$CAND_ENTRY"
        NEXT_READY=1
        NEXT_EOF=0
        log "预载下一曲 -> Deck ${standby_dk^^} ($SRC_NAME #$((CAND_IDX + 1)): $cand_lbl, rem=${rem_sec}s$([ -n "$mix_rem" ] && echo ", to_mix_out=${mix_rem}s"), mode=${BRIDGE_MODE})"
    fi
}

promote_precue() {
    # promote_precue <reason:natural|skip> [mode:promote|ack]
    local reason="${1:-natural}" pmode="${2:-promote}"
    [ "$BRIDGE_ENABLED" = 1 ] && [ "${NEXT_READY:-0}" = 1 ] && [ "$NEXT_SRC" = "$SRC_NAME" ] || return 1
    if [ -n "${NEXT_PID:-}" ] && ! kill -0 "$NEXT_PID" 2>/dev/null && [ "${NEXT_EOF:-0}" = 0 ]; then
        return 1
    fi
    if [ "$pmode" = "ack" ] && [ -n "${SRC_PID:-}" ]; then
        term_kill "$SRC_PID"
        SRC_PID=""
    fi
    local old_fifo="$ACTIVE_FIFO"
    ACTIVE_DECK="$NEXT_DECK"
    ACTIVE_GEN="$NEXT_GEN"
    ACTIVE_FIFO="$NEXT_FIFO"
    ACTIVE_SPOOL_PLAYING=0
    SRC_PID="${NEXT_PID:-}"
    if [ -z "$SRC_PID" ] && [ "${NEXT_EOF:-0}" = 1 ]; then
        # 超短预载曲或已入卷 Spool 预载曲在备用卡座期已完整解码退出
        if [ "$BRIDGE_MODE" = "dj" ]; then
            ACTIVE_SPOOL_PLAYING=1
            SRC_PID=""
        else
            local _sb_wait=2
            if [ -s "$BRIDGE_STATE" ]; then
                _sb_wait=$(python3 -c 'import json, math, sys; d=json.load(open(sys.argv[1])); print(max(2, int(math.ceil(float(d.get("standby_buf_sec") or 0)))))' "$BRIDGE_STATE" 2>/dev/null || echo 2)
            fi
            ( sleep "$_sb_wait" ) 3>&- 4>&- &
            SRC_PID=$!
        fi
    fi
    if [ "$SRC_NAME" = "file" ]; then
        SRC_FILE="$NEXT_ENTRY"
    elif [ "$SRC_NAME" = "playlist" ]; then
        PLAY_IDX="$NEXT_IDX"
        local _ss="" _si="" _st=""
        IFS=$'\t' read -r _ss _si _st <<< "$NEXT_ENTRY"
        [ -z "$_st" ] && _st="$_si"
        SRC_FILE="${_ss}:${_si} ${_st}"
    else
        PLAY_IDX="$NEXT_IDX"
        SRC_FILE="$NEXT_ENTRY"
    fi
    TRACK_START_SS=0; TRACK_START_TS=$(date +%s); PAUSED_SS=0
    link_active_deck_progress "$ACTIVE_DECK"
    if [ "$pmode" = "ack" ]; then
        bridge_json_send "cmd=promote_ack" "deck=$ACTIVE_DECK" "gen=$ACTIVE_GEN"
    else
        bridge_json_send "cmd=promote" "deck=$ACTIVE_DECK" "gen=$ACTIVE_GEN" "reason=$reason"
    fi
    remove_fifo_silent "$old_fifo"
    local _plbl
    _plbl="$(format_entry_label "$SRC_NAME" "$NEXT_ENTRY")"
    NEXT_PID=""; NEXT_DECK=""; NEXT_GEN=0; NEXT_FIFO=""
    NEXT_IDX=-1; NEXT_SRC=""; NEXT_ENTRY=""; NEXT_READY=0; NEXT_EOF=0
    PRECUE_TRIED=0; PRECUE_SKIP_IDX=""
    clear_resume_checkpoint
    write_state; write_last
    log "无缝提升预载曲目 -> Deck ${ACTIVE_DECK^^} ($SRC_NAME #$((PLAY_IDX + 1)): $_plbl) [reason=$reason/$pmode]"
    return 0
}


# ---------- 文件夹扫描 ----------
scan_folder() {
    # 递归收集目录下音频文件 → PLAYLIST
    # seq=按名排序; 其他=随机洗牌. null 分隔全程, 兼容空格文件名
    local d="$1" order="${2:-shuffle}"
    if [ "$order" = "seq" ]; then
        mapfile -d '' PLAYLIST < <(find "$d" -type f \
            \( -iname '*.mp3' -o -iname '*.m4a' -o -iname '*.aac' -o -iname '*.flac' \
               -o -iname '*.wav' -o -iname '*.ogg' -o -iname '*.opus' -o -iname '*.wma' \) \
            -print0 | sort -z)
    else
        mapfile -d '' PLAYLIST < <(find "$d" -type f \
            \( -iname '*.mp3' -o -iname '*.m4a' -o -iname '*.aac' -o -iname '*.flac' \
               -o -iname '*.wav' -o -iname '*.ogg' -o -iname '*.opus' -o -iname '*.wma' \) \
            -print0 | shuf -z)
    fi
}

# ---------- 音源启动 ----------
start_spotify() {
    # Spotify Connect 接收端. pipe 后端输出固定 S16LE/44.1k/立体声, 与总线输入格式一致
    SRC_NAME="spotify"; SRC_FILE=""
    if [ -s "$SPOTIFY_LAST_TRACK_FILE" ]; then
        IFS= read -r SRC_FILE < "$SPOTIFY_LAST_TRACK_FILE" || SRC_FILE=""
    fi
    TRACK_START_SS=0; TRACK_START_TS=$(date +%s); PAUSED_SS=0
    rm -f "$SPOTIFY_DEACT_FILE" 2>/dev/null || true
    touch "$SPOTIFY_ACTIVE_FLAG" 2>/dev/null || true
    if [ "$BRIDGE_ENABLED" = 1 ]; then
        bridge_json_send "cmd=activate_spotify" "fifo=$DECK_SP_FIFO"
    fi
    if [ -n "${SPOTIFY_ROUTER_PID:-}" ] && kill -0 "$SPOTIFY_ROUTER_PID" 2>/dev/null; then
        SRC_PID=""
        write_state; write_last
        log "source=spotify (router_pid=$SPOTIFY_ROUTER_PID)"
        return 0
    fi
    local event_args=() sp_out_fifo="$AUDIO_FIFO"
    [ "$BRIDGE_ENABLED" = 1 ] && [ -n "$DECK_SP_FIFO" ] && sp_out_fifo="$DECK_SP_FIFO"
    [ -x "$SPOTIFY_EVENT_HELPER" ] && event_args=(--onevent "$SPOTIFY_EVENT_HELPER")
    librespot \
        --name "$LIBRESPOT_NAME" \
        --backend pipe --bitrate "$SPOTIFY_BITRATE" \
        --disable-audio-cache --volume-ctrl fixed \
        --cache "$CACHE_DIR" \
        "${event_args[@]}" \
        > "$sp_out_fifo" &
    SRC_PID=$!
    write_state; write_last
    log "source=spotify pid=$SRC_PID"
}

start_file() {
    # 单文件音源: 单遍播放, 播完由主循环无缝重启 (512KB FIFO 缓冲吸收 ~15ms 重启, 避免 -ss + -stream_loop -1 非单调 DTS 与进度溢出)
    # -y: FIFO 已存在, ffmpeg 对输出文件有"拒绝覆盖"保护, 不加会直接退出
    local f="$1" ss="${2:-}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$f"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="file"; SRC_FILE="$f"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "source=file($(basename "$f")) [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local ss_args=() af_args=() af_str
    local _lrc=0
    launch_active_track_cmd "file" "$f" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        [ -n "$ss" ] && ss_args=(-ss "$ss")
        af_str=$(get_speed_af)
        [ -n "$af_str" ] && af_args=(-af "$af_str")
        ffmpeg \
            -hide_banner -loglevel warning -nostdin -y \
            -stats_period 0.5 -progress "$FFMPEG_PROGRESS_FILE" \
            "${ss_args[@]}" \
            -i "$f" \
            -vn -map 0:a:0 \
            "${af_args[@]}" \
            -ac 2 -ar 44100 -f s16le \
            "$AUDIO_FIFO" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "source=file($(basename "$f")) pid=$SRC_PID"
}

start_track() {
    # folder 模式起当前下标的曲目 (无 -stream_loop: 播完退出 → 主循环前进到下一首)
    local ss="${1:-}"
    local f="${PLAYLIST[$PLAY_IDX]}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$f"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="folder"; SRC_FILE="$f"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "folder[$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: $(basename "$f") [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local ss_args=() af_args=() af_str
    local _lrc=0
    launch_active_track_cmd "folder" "$f" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        [ -n "$ss" ] && ss_args=(-ss "$ss")
        af_str=$(get_speed_af)
        [ -n "$af_str" ] && af_args=(-af "$af_str")
        ffmpeg \
            -hide_banner -loglevel warning -nostdin -y \
            -stats_period 0.5 -progress "$FFMPEG_PROGRESS_FILE" \
            "${ss_args[@]}" \
            -i "$f" \
            -vn -map 0:a:0 \
            "${af_args[@]}" \
            -ac 2 -ar 44100 -f s16le \
            "$AUDIO_FIFO" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "folder[$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: $(basename "$f") pid=$SRC_PID"
}

start_folder() {
    # 扫描目录并从头播放; 目录无音频文件 → 返回 1 (调用方决定回落)
    local d="$1" order="${2:-shuffle}"
    [ "$order" = "seq" ] || order="shuffle"
    scan_folder "$d" "$order"
    if [ "${#PLAYLIST[@]}" -eq 0 ]; then
        log "folder '$d' 没有音频文件 (mp3/m4a/aac/flac/wav/ogg/opus/wma)"
        return 1
    fi
    PLAY_DIR="$d"; PLAY_ORDER="$order"; PLAY_IDX=0
    apply_startup_resume_idx || true
    start_track
}

advance_folder() {
    clear_resume_checkpoint
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
        fi
        log "folder 单曲循环: 重播当前曲目"
        start_track
        return
    fi
    # 下一首; 一轮播完 → 重扫目录 (拾取新上传的文件) + 重洗牌; 目录已空 → 回落 spotify
    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "folder 顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "一轮播完, 重扫 '$PLAY_DIR' 并重新洗牌"
        scan_folder "$PLAY_DIR" "$PLAY_ORDER"
        if [ "${#PLAYLIST[@]}" -eq 0 ]; then
            log "目录已无音频文件, 回落 spotify"
            start_spotify
            return
        fi
        PLAY_IDX=0
    fi
    start_track
}

# ---------- netease 音源 ----------
nt_load_list() {
    # nt_load_list <ctx> [cid] → 填 PLAYLIST; 空 → return 1 (调用方决定回落)
    local ctx="$1" cid="${2:-}"
    local cmd=(list "$ctx")
    case "$ctx" in
        playlist|album|podcast|program|song) cmd+=("$cid") ;;
        search)          cmd[1]="search-cache" ;;   # helper 子命令名是 search-cache
        podcast-search)  cmd[1]="podcast-search-cache" ;;
    esac
    mapfile -t PLAYLIST < <("$NETEASE_HELPER" "${cmd[@]}" 2>/dev/null)
    [ "${#PLAYLIST[@]}" -gt 0 ] || return 1
    return 0
}

start_netease_track() {
    # 起当前下标曲目: helper 先 API 解析 URL 再 exec ffmpeg (PID 不变) → 与 file 源同构
    local ss="${1:-}"
    local entry="${PLAYLIST[$PLAY_IDX]}" id="${PLAYLIST[$PLAY_IDX]%% *}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$entry"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="netease"; SRC_FILE="$entry"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "netease[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local _lrc=0
    launch_active_track_cmd "netease" "$entry" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        local helper_cmd=("$NETEASE_HELPER" stream "$id" "$AUDIO_FIFO")
        [ -n "$ss" ] && helper_cmd+=("$ss")
        "${helper_cmd[@]}" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "netease[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) pid=$SRC_PID"
}

start_netease() {
    # start_netease <ctx> <cid> <order> [start_idx]; 列表取不到 → return 1 (调用方回落)
    local ctx="$1" cid="${2:-}" ord="$3" start="${4:-0}"
    case "$ctx" in
        search)
            [ -z "$ord" ] && ord="repeat"
            ;;
        song|program)
            [ -z "$ord" ] && ord="repeat"
            ;;
        fm|daily)
            ord="seq"
            ;;
    esac
    case "$ord" in
        repeat|loop|seq|shuffle) ;;
        *) ord="loop" ;;
    esac

    nt_load_list "$ctx" "$cid" || { log "netease: 取 '$ctx' 列表失败"; return 1; }

    if [ "$ord" = "shuffle" ]; then
        mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        start=0
    fi
    PLAY_DIR="$ctx"; case "$ctx" in playlist|album|podcast|program|song) PLAY_DIR="$ctx:$cid" ;; esac
    NT_CTX="$ctx"; PLAY_ORDER="$ord"; PLAY_IDX=0
    if [ "$start" -gt 0 ] 2>/dev/null && [ "$start" -lt "${#PLAYLIST[@]}" ]; then
        PLAY_IDX="$start"
    fi
    apply_startup_resume_idx || true
    start_netease_track
}

advance_netease() {
    clear_resume_checkpoint
    # 单曲循环: 重播当前曲目 (若收到 skip 信号则前进到下一首)
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            log "netease 跳曲: 切换至 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
        else
            if [ "${FAIL_COUNT:-0}" -ge 3 ]; then
                log "netease 单曲连续失败 3 次 (不可播/下架), 回落 spotify"
                FAIL_COUNT=0
                start_spotify
                return
            fi
            log "netease 单曲循环: 重播当前曲目"
        fi
        start_netease_track
        return
    fi

    # 非 repeat: 前进
    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "netease 列表顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "netease 一轮播完 ($PLAY_DIR), 重新取列表"
        local ctx="$NT_CTX" cid=""
        case "$ctx" in playlist|album|podcast|program|song) cid="${PLAY_DIR#*:}" ;; esac
        if ! nt_load_list "$ctx" "$cid"; then
            log "netease 重取列表失败, 回落 spotify"
            start_spotify
            return
        fi
        if [ "$PLAY_ORDER" = "shuffle" ]; then
            mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        fi
        PLAY_IDX=0
    fi
    start_netease_track
}

# ---------- soundcloud 音源 ----------
_SC_NEW_LIST=()
sc_load_list() {
    # sc_load_list <ctx> [cid] → 填 _SC_NEW_LIST; 空 → return 1 (调用方决定回落, 不污染原 PLAYLIST)
    # ctx: likes (cid=permalink) | playlist (cid=歌单id) | track (cid=单曲id) | search (cid 无用, 读缓存)
    local ctx="$1" cid="${2:-}"
    local cmd=(list "$ctx")
    case "$ctx" in
        likes|playlist|track) cmd+=("$cid") ;;
        search)         cmd[1]="search-cache" ;;   # helper 子命令名是 search-cache
    esac
    mapfile -t _SC_NEW_LIST < <("$SOUNDCLOUD_HELPER" "${cmd[@]}" 2>/dev/null)
    [ "${#_SC_NEW_LIST[@]}" -gt 0 ] || return 1
    return 0
}

start_soundcloud_track() {
    # 起当前下标曲目: helper 先 API 解析 URL 再 exec ffmpeg (PID 不变) → 与 file/netease 源同构
    local ss="${1:-}"
    local entry="${PLAYLIST[$PLAY_IDX]}" id="${PLAYLIST[$PLAY_IDX]%% *}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$entry"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="soundcloud"; SRC_FILE="$entry"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "soundcloud[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local _lrc=0
    launch_active_track_cmd "soundcloud" "$entry" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        local helper_cmd=("$SOUNDCLOUD_HELPER" stream "$id" "$AUDIO_FIFO")
        [ -n "$ss" ] && helper_cmd+=("$ss")
        "${helper_cmd[@]}" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "soundcloud[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) pid=$SRC_PID"
}

start_soundcloud() {
    # start_soundcloud <ctx> <cid> <order> [start_idx]; 列表取不到 → return 1 (不杀当前音源)
    local ctx="$1" cid="${2:-}" ord="$3" start="${4:-0}"
    case "$ctx" in
        search)
            [ -z "$ord" ] && ord="repeat"
            ;;
        track)
            [ -z "$ord" ] && ord="repeat"
            ;;
    esac
    case "$ord" in
        repeat|loop|seq|shuffle) ;;
        *) ord="loop" ;;
    esac

    sc_load_list "$ctx" "$cid" || { log "soundcloud: 取 '$ctx' 列表失败"; return 1; }

    stop_source "switch"
    FAIL_COUNT=0
    PLAYLIST=("${_SC_NEW_LIST[@]}")
    if [ "$ord" = "shuffle" ]; then
        mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        start=0
    fi
    PLAY_DIR="$ctx"; case "$ctx" in likes|playlist|track) PLAY_DIR="$ctx:$cid" ;; esac
    SC_CTX="$ctx"; PLAY_ORDER="$ord"; PLAY_IDX=0
    if [ "$start" -gt 0 ] 2>/dev/null && [ "$start" -lt "${#PLAYLIST[@]}" ]; then
        PLAY_IDX="$start"
    fi
    apply_startup_resume_idx || true
    LAUNCH_REASON="switch"
    start_soundcloud_track
    LAUNCH_REASON="natural"
}

advance_soundcloud() {
    clear_resume_checkpoint
    # 单曲循环: 重播当前曲目 (若收到 skip 信号则前进到下一首)
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            log "soundcloud 跳曲: 切换至 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
        else
            if [ "${FAIL_COUNT:-0}" -ge 3 ]; then
                if [ "${#PLAYLIST[@]}" -gt 1 ]; then
                    PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
                    FAIL_COUNT=0
                    log "soundcloud 当前单曲连续失败 3 次 (不可播/下架), 自动跳至下一首 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
                else
                    log "soundcloud 单曲连续失败 3 次 (不可播/下架), 延时 5 秒重试"
                    sleep 5
                fi
            else
                log "soundcloud 单曲循环: 重播当前曲目"
            fi
        fi
        start_soundcloud_track
        return
    fi

    # 非 repeat
    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "soundcloud 列表顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "soundcloud 一轮播完 ($PLAY_DIR), 重新取列表"
        local ctx="$SC_CTX" cid=""
        case "$ctx" in likes|playlist|track) cid="${PLAY_DIR#*:}" ;; esac
        if sc_load_list "$ctx" "$cid"; then
            PLAYLIST=("${_SC_NEW_LIST[@]}")
            if [ "$PLAY_ORDER" = "shuffle" ]; then
                mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
            fi
        else
            log "soundcloud 重取列表失败, 复用旧列表续播"
        fi
        PLAY_IDX=0
    fi
    start_soundcloud_track
}

# ---------- bilibili 音源 ----------
bili_load_list() {
    # bili_load_list <ctx> [cid]
    # ctx: video (cid=BV号/链接) | fav (cid=收藏夹id/链接) | season (cid=合集id) | search (cid无用, 读缓存)
    local ctx="$1" cid="${2:-}"
    local cmd=(list "$ctx")
    case "$ctx" in
        video|fav|season) cmd+=($cid) ;;
        search)           cmd[1]="search-cache" ;;
    esac
    mapfile -t PLAYLIST < <("$BILIBILI_HELPER" "${cmd[@]}" 2>/dev/null)
    [ "${#PLAYLIST[@]}" -gt 0 ] || return 1
    return 0
}

start_bilibili_track() {
    local ss="${1:-}"
    local entry="${PLAYLIST[$PLAY_IDX]}" id="${PLAYLIST[$PLAY_IDX]%% *}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$entry"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="bilibili"; SRC_FILE="$entry"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "bilibili[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local _lrc=0
    launch_active_track_cmd "bilibili" "$entry" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        local helper_cmd=("$BILIBILI_HELPER" stream "$id" "$AUDIO_FIFO")
        [ -n "$ss" ] && helper_cmd+=("$ss")
        "${helper_cmd[@]}" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "bilibili[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) pid=$SRC_PID"
}

start_bilibili() {
    local ctx="$1" cid="${2:-}" ord="$3" start="${4:-0}"
    case "$ctx" in
        video|search)
            [ -z "$ord" ] && ord="repeat"
            ;;
    esac
    case "$ord" in
        repeat|loop|seq|shuffle) ;;
        *) ord="loop" ;;
    esac

    bili_load_list "$ctx" "$cid" || { log "bilibili: 取 '$ctx' 列表失败"; return 1; }

    if [ "$ord" = "shuffle" ]; then
        mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        start=0
    fi
    PLAY_DIR="$ctx"; case "$ctx" in video|fav|season) PLAY_DIR="$ctx:$cid" ;; esac
    BILI_CTX="$ctx"; PLAY_ORDER="$ord"; PLAY_IDX=0
    if [ "$start" -gt 0 ] 2>/dev/null && [ "$start" -lt "${#PLAYLIST[@]}" ]; then
        PLAY_IDX="$start"
    fi
    apply_startup_resume_idx || true
    start_bilibili_track
}

advance_bilibili() {
    clear_resume_checkpoint
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            log "bilibili 跳曲: 切换至 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
        else
            if [ "${FAIL_COUNT:-0}" -ge 3 ]; then
                log "bilibili 单曲连续失败 3 次, 延时 5 秒重试"
                sleep 5
            fi
            log "bilibili 单曲循环: 重播当前曲目"
        fi
        start_bilibili_track
        return
    fi

    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "bilibili 列表顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "bilibili 一轮播完 ($PLAY_DIR), 重新取列表"
        local ctx="$BILI_CTX" cid=""
        case "$ctx" in video|fav|season) cid="${PLAY_DIR#*:}" ;; esac
        if bili_load_list "$ctx" "$cid"; then
            if [ "$PLAY_ORDER" = "shuffle" ]; then
                mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
            fi
        else
            log "bilibili 重取列表失败, 复用旧列表续播"
        fi
        PLAY_IDX=0
    fi
    start_bilibili_track
}

# ---------- youtube 音源 ----------
yt_load_list() {
    # yt_load_list <ctx> [cid]
    # ctx: video (cid=视频ID/链接) | playlist (cid=歌单ID/链接) | search (cid无用, 读缓存)
    local ctx="$1" cid="${2:-}"
    local cmd=(list "$ctx")
    case "$ctx" in
        video|playlist) cmd+=("$cid") ;;
        search) cmd=(list search-cache) ;;
        *) log "youtube: 未知上下文 '$ctx'"; return 1 ;;
    esac
    mapfile -t PLAYLIST < <("$YOUTUBE_HELPER" "${cmd[@]}" 2>/dev/null)
    [ "${#PLAYLIST[@]}" -gt 0 ] || return 1
    return 0
}

start_youtube_track() {
    local ss="${1:-}"
    local entry="${PLAYLIST[$PLAY_IDX]}" id="${PLAYLIST[$PLAY_IDX]%% *}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$entry"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="youtube"; SRC_FILE="$entry"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "youtube[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local _lrc=0
    launch_active_track_cmd "youtube" "$entry" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        local helper_cmd=("$YOUTUBE_HELPER" stream "$id" "$AUDIO_FIFO")
        [ -n "$ss" ] && helper_cmd+=("$ss")
        "${helper_cmd[@]}" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "youtube[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) pid=$SRC_PID"
}

start_youtube() {
    local ctx="$1" cid="${2:-}" ord="$3" start="${4:-0}"
    case "$ctx" in
        video|search)
            [ -z "$ord" ] && ord="repeat"
            ;;
    esac
    case "$ord" in
        repeat|loop|seq|shuffle) ;;
        *) ord="loop" ;;
    esac

    yt_load_list "$ctx" "$cid" || { log "youtube: 取 '$ctx' 列表失败"; return 1; }

    if [ "$ord" = "shuffle" ]; then
        mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        start=0
    fi
    PLAY_DIR="$ctx"; case "$ctx" in video|playlist) PLAY_DIR="$ctx:$cid" ;; esac
    YT_CTX="$ctx"; PLAY_ORDER="$ord"; PLAY_IDX=0
    if [ "$start" -gt 0 ] 2>/dev/null && [ "$start" -lt "${#PLAYLIST[@]}" ]; then
        PLAY_IDX="$start"
    fi
    apply_startup_resume_idx || true
    start_youtube_track
}

advance_youtube() {
    clear_resume_checkpoint
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            log "youtube 跳曲: 切换至 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
        else
            if [ "${FAIL_COUNT:-0}" -ge 3 ]; then
                log "youtube 单曲连续失败 3 次, 延时 5 秒重试"
                sleep 5
            fi
            log "youtube 单曲循环: 重播当前曲目"
        fi
        start_youtube_track
        return
    fi

    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "youtube 列表顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "youtube 一轮播完 ($PLAY_DIR), 重新取列表"
        local ctx="$YT_CTX" cid=""
        case "$ctx" in video|playlist) cid="${PLAY_DIR#*:}" ;; esac
        if yt_load_list "$ctx" "$cid"; then
            if [ "$PLAY_ORDER" = "shuffle" ]; then
                mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
            fi
        else
            log "youtube 重取列表失败, 复用旧列表续播"
        fi
        PLAY_IDX=0
    fi
    start_youtube_track
}

# ---------- bandcamp 音源 ----------
bc_load_list() {
    # bc_load_list <ctx> [cid]
    # ctx: track (cid=URL) | album (cid=URL) | artist (cid=URL) | search (cid=下标)
    local ctx="$1" cid="${2:-}"
    local cmd=(list "$ctx")
    case "$ctx" in
        track|album|artist) cmd+=("$cid") ;;
        search)
            cmd=(list search-cache)
            [ -n "$cid" ] && cmd+=("$cid")
            ;;
        *) log "bandcamp: 未知上下文 '$ctx'"; return 1 ;;
    esac
    mapfile -t PLAYLIST < <("$BANDCAMP_HELPER" "${cmd[@]}" 2>/dev/null)
    [ "${#PLAYLIST[@]}" -gt 0 ] || return 1
    return 0
}

start_bandcamp_track() {
    local ss="${1:-}"
    local entry="${PLAYLIST[$PLAY_IDX]}" id="${PLAYLIST[$PLAY_IDX]%% *}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$entry"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="bandcamp"; SRC_FILE="$entry"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "bandcamp[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local _lrc=0
    launch_active_track_cmd "bandcamp" "$entry" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        local helper_cmd=("$BANDCAMP_HELPER" stream "$id" "$AUDIO_FIFO")
        [ -n "$ss" ] && helper_cmd+=("$ss")
        "${helper_cmd[@]}" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "bandcamp[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) pid=$SRC_PID"
}

start_bandcamp() {
    local ctx="$1" cid="${2:-}" ord="$3" start="${4:-0}"
    case "$ctx" in
        track)
            [ -z "$ord" ] && ord="repeat"
            ;;
    esac
    case "$ord" in
        repeat|loop|seq|shuffle) ;;
        *) ord="loop" ;;
    esac

    bc_load_list "$ctx" "$cid" || { log "bandcamp: 取 '$ctx' 列表失败"; return 1; }

    if [ "$ord" = "shuffle" ]; then
        mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        start=0
    fi
    PLAY_DIR="$ctx"; case "$ctx" in track|album|artist) PLAY_DIR="$ctx:$cid" ;; search) PLAY_DIR="search:$cid" ;; esac
    BC_CTX="$ctx"; PLAY_ORDER="$ord"; PLAY_IDX=0
    if [ "$start" -gt 0 ] 2>/dev/null && [ "$start" -lt "${#PLAYLIST[@]}" ]; then
        PLAY_IDX="$start"
    fi
    apply_startup_resume_idx || true
    start_bandcamp_track
}

advance_bandcamp() {
    clear_resume_checkpoint
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            log "bandcamp 跳曲: 切换至 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
        else
            if [ "${FAIL_COUNT:-0}" -ge 3 ]; then
                log "bandcamp 单曲连续失败 3 次, 延时 5 秒重试"
                sleep 5
            fi
            log "bandcamp 单曲循环: 重播当前曲目"
        fi
        start_bandcamp_track
        return
    fi

    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "bandcamp 列表顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "bandcamp 一轮播完 ($PLAY_DIR), 重新取列表"
        local ctx="$BC_CTX" cid=""
        case "$ctx" in track|album|artist) cid="${PLAY_DIR#*:}" ;; search) cid="${PLAY_DIR#*:}" ;; esac
        if bc_load_list "$ctx" "$cid"; then
            if [ "$PLAY_ORDER" = "shuffle" ]; then
                mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
            fi
        else
            log "bandcamp 重取列表失败, 复用旧列表续播"
        fi
        PLAY_IDX=0
    fi
    start_bandcamp_track
}

# ---------- xiaoyuzhou 音源 ----------
xyz_load_list() {
    # xyz_load_list <ctx> [cid]
    # ctx: episode (cid=EID/URL) | podcast (cid=PID/URL) | search (cid=下标)
    local ctx="$1" cid="${2:-}"
    local cmd=(list "$ctx")
    case "$ctx" in
        episode|podcast) cmd+=("$cid") ;;
        search)
            cmd=(list search-cache)
            [ -n "$cid" ] && cmd+=("$cid")
            ;;
        *) log "xiaoyuzhou: 未知上下文 '$ctx'"; return 1 ;;
    esac
    mapfile -t PLAYLIST < <("$XIAOYUZHOU_HELPER" "${cmd[@]}" 2>/dev/null)
    [ "${#PLAYLIST[@]}" -gt 0 ] || return 1
    return 0
}

start_xiaoyuzhou_track() {
    local ss="${1:-}"
    local entry="${PLAYLIST[$PLAY_IDX]}" id="${PLAYLIST[$PLAY_IDX]%% *}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$entry"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="xiaoyuzhou"; SRC_FILE="$entry"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "xiaoyuzhou[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local _lrc=0
    launch_active_track_cmd "xiaoyuzhou" "$entry" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        local helper_cmd=("$XIAOYUZHOU_HELPER" stream "$id" "$AUDIO_FIFO")
        [ -n "$ss" ] && helper_cmd+=("$ss")
        "${helper_cmd[@]}" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "xiaoyuzhou[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) pid=$SRC_PID"
}

start_xiaoyuzhou() {
    local ctx="$1" cid="${2:-}" ord="$3" start="${4:-0}"
    case "$ctx" in
        episode)
            [ -z "$ord" ] && ord="repeat"
            ;;
    esac
    case "$ord" in
        repeat|loop|seq|shuffle) ;;
        *) ord="loop" ;;
    esac

    xyz_load_list "$ctx" "$cid" || { log "xiaoyuzhou: 取 '$ctx' 列表失败"; return 1; }

    if [ "$ord" = "shuffle" ]; then
        mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        start=0
    fi
    PLAY_DIR="$ctx"; case "$ctx" in episode|podcast) PLAY_DIR="$ctx:$cid" ;; search) PLAY_DIR="search:$cid" ;; esac
    XYZ_CTX="$ctx"; PLAY_ORDER="$ord"; PLAY_IDX=0
    if [ "$start" -gt 0 ] 2>/dev/null && [ "$start" -lt "${#PLAYLIST[@]}" ]; then
        PLAY_IDX="$start"
    fi
    apply_startup_resume_idx || true
    start_xiaoyuzhou_track
}

advance_xiaoyuzhou() {
    clear_resume_checkpoint
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            log "xiaoyuzhou 跳曲: 切换至 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
        else
            if [ "${FAIL_COUNT:-0}" -ge 3 ]; then
                log "xiaoyuzhou 单集连续失败 3 次, 延时 5 秒重试"
                sleep 5
            fi
            log "xiaoyuzhou 单曲循环: 重播当前单集"
        fi
        start_xiaoyuzhou_track
        return
    fi

    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "xiaoyuzhou 列表顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "xiaoyuzhou 一轮播完 ($PLAY_DIR), 重新取列表"
        local ctx="$XYZ_CTX" cid=""
        case "$ctx" in episode|podcast) cid="${PLAY_DIR#*:}" ;; search) cid="${PLAY_DIR#*:}" ;; esac
        if xyz_load_list "$ctx" "$cid"; then
            if [ "$PLAY_ORDER" = "shuffle" ]; then
                mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
            fi
        else
            log "xiaoyuzhou 重取列表失败, 复用旧列表续播"
        fi
        PLAY_IDX=0
    fi
    start_xiaoyuzhou_track
}

# ---------- qqmusic 音源 ----------
_QQM_NEW_LIST=()
qqm_load_list() {
    # qqm_load_list <ctx> [cid] → 填 _QQM_NEW_LIST; 空 → return 1 (不污染原 PLAYLIST)
    # ctx: song (cid=songmid) | playlist (cid=歌单id) | album (cid=专辑mid) | singer (cid=歌手mid) | toplist (cid=榜单id) | search (读缓存)
    local ctx="$1" cid="${2:-}"
    local cmd=(list "$ctx")
    case "$ctx" in
        song|playlist|album|singer|toplist) cmd+=("$cid") ;;
        search) cmd=(list search-cache) ;;
        *) log "qqmusic: 未知上下文 '$ctx'"; return 1 ;;
    esac
    mapfile -t _QQM_NEW_LIST < <("$QQMUSIC_HELPER" "${cmd[@]}" 2>/dev/null)
    [ "${#_QQM_NEW_LIST[@]}" -gt 0 ] || return 1
    return 0
}

start_qqmusic_track() {
    local ss="${1:-}"
    local entry="${PLAYLIST[$PLAY_IDX]}" id="${PLAYLIST[$PLAY_IDX]%% *}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$entry"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="qqmusic"; SRC_FILE="$entry"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "qqmusic[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local _lrc=0
    launch_active_track_cmd "qqmusic" "$entry" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        local helper_cmd=("$QQMUSIC_HELPER" stream "$id" "$AUDIO_FIFO")
        [ -n "$ss" ] && helper_cmd+=("$ss")
        "${helper_cmd[@]}" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "qqmusic[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) pid=$SRC_PID"
}

start_qqmusic() {
    local ctx="$1" cid="${2:-}" ord="$3" start="${4:-0}"
    case "$ctx" in
        song|search) [ -z "$ord" ] && ord="repeat" ;;
    esac
    case "$ord" in
        repeat|loop|seq|shuffle) ;;
        *) ord="loop" ;;
    esac

    qqm_load_list "$ctx" "$cid" || { log "qqmusic: 取 '$ctx' 列表失败"; return 1; }

    clear_resume_checkpoint
    stop_source "switch"
    FAIL_COUNT=0
    PLAYLIST=("${_QQM_NEW_LIST[@]}")
    if [ "$ord" = "shuffle" ]; then
        mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        start=0
    fi
    PLAY_DIR="$ctx"; case "$ctx" in song|playlist|album|singer|toplist) PLAY_DIR="$ctx:$cid" ;; esac
    QQM_CTX="$ctx"; PLAY_ORDER="$ord"; PLAY_IDX=0
    if [ "$start" -gt 0 ] 2>/dev/null && [ "$start" -lt "${#PLAYLIST[@]}" ]; then
        PLAY_IDX="$start"
    fi
    apply_startup_resume_idx || true
    LAUNCH_REASON="switch"
    start_qqmusic_track
    LAUNCH_REASON="natural"
}

advance_qqmusic() {
    clear_resume_checkpoint
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            log "qqmusic 跳曲: 切换至 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
        else
            if [ "${FAIL_COUNT:-0}" -ge 3 ]; then
                if [ "${#PLAYLIST[@]}" -gt 1 ]; then
                    PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
                    FAIL_COUNT=0
                    log "qqmusic 当前单曲连续失败 3 次 (不可播/受限), 自动跳至下一首 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
                else
                    log "qqmusic 单曲连续失败 3 次, 延时 5 秒重试"
                    sleep 5
                fi
            else
                log "qqmusic 单曲循环: 重播当前曲目"
            fi
        fi
        start_qqmusic_track
        return
    fi

    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "qqmusic 列表顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "qqmusic 一轮播完 ($PLAY_DIR), 重新取列表"
        local ctx="$QQM_CTX" cid=""
        case "$ctx" in song|playlist|album|singer|toplist) cid="${PLAY_DIR#*:}" ;; esac
        if qqm_load_list "$ctx" "$cid"; then
            PLAYLIST=("${_QQM_NEW_LIST[@]}")
            if [ "$PLAY_ORDER" = "shuffle" ]; then
                mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
            fi
        else
            log "qqmusic 重取列表失败, 复用旧列表续播"
        fi
        PLAY_IDX=0
    fi
    start_qqmusic_track
}

# ---------- xiaohongshu 音源 ----------
_XHS_NEW_LIST=()
xhs_load_list() {
    # xhs_load_list <ctx> <cid> → 填 _XHS_NEW_LIST; 空 → return 1 (不污染原 PLAYLIST)
    # ctx: video (cid=note_id/URL) | user (cid=user_id/URL)
    local ctx="$1" cid="${2:-}"
    local cmd=(list "$ctx")
    case "$ctx" in
        video|user) cmd+=("$cid") ;;
        *) log "xiaohongshu: 未知上下文 '$ctx'"; return 1 ;;
    esac
    mapfile -t _XHS_NEW_LIST < <("$XIAOHONGSHU_HELPER" "${cmd[@]}" 2>/dev/null)
    [ "${#_XHS_NEW_LIST[@]}" -gt 0 ] || return 1
    return 0
}

start_xiaohongshu_track() {
    local ss="${1:-}"
    local entry="${PLAYLIST[$PLAY_IDX]}" id="${PLAYLIST[$PLAY_IDX]%% *}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$entry"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="xiaohongshu"; SRC_FILE="$entry"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "xiaohongshu[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress
    local _lrc=0
    launch_active_track_cmd "xiaohongshu" "$entry" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        local helper_cmd=("$XIAOHONGSHU_HELPER" stream "$id" "$AUDIO_FIFO")
        [ -n "$ss" ] && helper_cmd+=("$ss")
        "${helper_cmd[@]}" &
        SRC_PID=$!
    fi
    write_state; write_last
    log "xiaohongshu[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${entry#* } (id=$id) pid=$SRC_PID"
}

start_xiaohongshu() {
    local ctx="$1" cid="${2:-}" ord="$3" start="${4:-0}"
    case "$ctx" in
        video) [ -z "$ord" ] && ord="repeat" ;;
    esac
    case "$ord" in
        repeat|loop|seq|shuffle) ;;
        *) ord="loop" ;;
    esac

    xhs_load_list "$ctx" "$cid" || { log "xiaohongshu: 取 '$ctx' 列表失败"; return 1; }

    clear_resume_checkpoint
    stop_source "switch"
    FAIL_COUNT=0
    PLAYLIST=("${_XHS_NEW_LIST[@]}")
    if [ "$ord" = "shuffle" ]; then
        mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        start=0
    fi
    PLAY_DIR="$ctx:$cid"
    XHS_CTX="$ctx"; PLAY_ORDER="$ord"; PLAY_IDX=0
    if [ "$start" -gt 0 ] 2>/dev/null && [ "$start" -lt "${#PLAYLIST[@]}" ]; then
        PLAY_IDX="$start"
    fi
    apply_startup_resume_idx || true
    LAUNCH_REASON="switch"
    start_xiaohongshu_track
    LAUNCH_REASON="natural"
}

advance_xiaohongshu() {
    clear_resume_checkpoint
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            log "xiaohongshu 跳曲: 切换至 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
        else
            if [ "${FAIL_COUNT:-0}" -ge 3 ]; then
                if [ "${#PLAYLIST[@]}" -gt 1 ]; then
                    PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
                    FAIL_COUNT=0
                    log "xiaohongshu 当前视频连续失败 3 次, 自动跳至下一个 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
                else
                    log "xiaohongshu 视频连续失败 3 次, 延时 5 秒重试"
                    sleep 5
                fi
            else
                log "xiaohongshu 单曲循环: 重播当前视频"
            fi
        fi
        start_xiaohongshu_track
        return
    fi

    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "xiaohongshu 列表顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "xiaohongshu 一轮播完 ($PLAY_DIR), 重新取列表"
        local ctx="$XHS_CTX" cid="${PLAY_DIR#*:}"
        if xhs_load_list "$ctx" "$cid"; then
            PLAYLIST=("${_XHS_NEW_LIST[@]}")
            if [ "$PLAY_ORDER" = "shuffle" ]; then
                mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
            fi
        else
            log "xiaohongshu 重取列表失败, 复用旧列表续播"
        fi
        PLAY_IDX=0
    fi
    start_xiaohongshu_track
}

# ---------- jam 跨源播放列表 (playlist) ----------
pl_load_list() {
    local name="${1:-default}"
    [ -x "$PLAYLIST_HELPER" ] || return 1
    mapfile -t PLAYLIST < <("$PLAYLIST_HELPER" list "$name" 2>/dev/null)
    [ "${#PLAYLIST[@]}" -gt 0 ] || return 1
    return 0
}

start_playlist_track() {
    local ss="${1:-}"
    local entry="${PLAYLIST[$PLAY_IDX]}"
    local sub_src="" sub_id="" sub_title=""
    IFS=$'\t' read -r sub_src sub_id sub_title <<< "$entry"
    [ -z "$sub_title" ] && sub_title="$sub_id"

    local state_entry="${sub_src}:${sub_id} ${sub_title}"
    if [ -z "$ss" ] && [ -n "${STARTUP_SS:-}" ]; then
        consume_startup_ss "$state_entry"
        ss="$STARTUP_SS_MATCHED"
    fi
    SRC_NAME="playlist"; SRC_FILE="$state_entry"
    TRACK_START_SS=$(parse_ss_to_sec "${ss:-0}")
    if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
        PAUSED_SS="$TRACK_START_SS"; TRACK_START_TS=0; SRC_PID=""
        reset_ffmpeg_progress
        touch "$IDLE_FLAG" 2>/dev/null || true
        write_state; write_last; save_resume_checkpoint "$PAUSED_SS" 1
        log "playlist[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: [$sub_src] $sub_title [0听众待机, 听众接入后即播]"
        return 0
    fi
    TRACK_START_TS=$(date +%s); PAUSED_SS=0
    reset_ffmpeg_progress

    local _lrc=0
    launch_active_track_cmd "playlist" "$entry" "$ss" "${LAUNCH_REASON:-natural}" || _lrc=$?
    if [ "$_lrc" -ne 0 ]; then
        if [ "$sub_src" = "file" ]; then
            if [ -r "$sub_id" ]; then
                local ss_args=() af_args=() af_str
                [ -n "$ss" ] && ss_args=(-ss "$ss")
                af_str=$(get_speed_af)
                [ -n "$af_str" ] && af_args=(-af "$af_str")
                ffmpeg \
                    -hide_banner -loglevel warning -nostdin -y \
                    -stats_period 0.5 -progress "$FFMPEG_PROGRESS_FILE" \
                    "${ss_args[@]}" \
                    -i "$sub_id" \
                    -vn -map 0:a:0 \
                    "${af_args[@]}" \
                    -ac 2 -ar 44100 -f s16le \
                    "$AUDIO_FIFO" &
                SRC_PID=$!
            else
                log "playlist: 本地文件不可读 '$sub_id'"
                (sleep 1; exit 22) &
                SRC_PID=$!
            fi
        else
            local helper=""
            case "$sub_src" in
                netease)    helper="$NETEASE_HELPER" ;;
                soundcloud) helper="$SOUNDCLOUD_HELPER" ;;
                bilibili)   helper="$BILIBILI_HELPER" ;;
                youtube)    helper="$YOUTUBE_HELPER" ;;
                bandcamp)   helper="$BANDCAMP_HELPER" ;;
                xiaoyuzhou) helper="$XIAOYUZHOU_HELPER" ;;
                qqmusic)    helper="$QQMUSIC_HELPER" ;;
                xiaohongshu) helper="$XIAOHONGSHU_HELPER" ;;
            esac
            if [ -n "$helper" ] && [ -x "$helper" ]; then
                local helper_cmd=("$helper" stream "$sub_id" "$AUDIO_FIFO")
                [ -n "$ss" ] && helper_cmd+=("$ss")
                "${helper_cmd[@]}" &
                SRC_PID=$!
            else
                log "playlist: 不支持的音源 '$sub_src'"
                (sleep 1; exit 22) &
                SRC_PID=$!
            fi
        fi
    fi
    write_state; write_last
    log "playlist[$PLAY_DIR/$PLAY_ORDER] $((PLAY_IDX + 1))/${#PLAYLIST[@]}: [$sub_src] $sub_title (id=$sub_id) pid=$SRC_PID"
}

start_playlist() {
    # start_playlist <name> [order] [start_idx]
    local name="${1:-default}" ord="${2:-loop}" start="${3:-0}"
    case "$ord" in
        repeat|loop|seq|shuffle) ;;
        *) ord="loop" ;;
    esac
    pl_load_list "$name" || { log "playlist: 播放列表 '$name' 为空或不存在"; return 1; }
    if [ "$ord" = "shuffle" ]; then
        mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        start=0
    fi
    PLAY_DIR="$name"
    JAM_PLAYLIST_NAME="$name"
    PLAY_ORDER="$ord"
    PLAY_IDX=0
    if [ "$start" -gt 0 ] 2>/dev/null && [ "$start" -lt "${#PLAYLIST[@]}" ]; then
        PLAY_IDX="$start"
    fi
    apply_startup_resume_idx || true
    start_playlist_track
}

advance_playlist() {
    clear_resume_checkpoint
    if [ "$PLAY_ORDER" = "repeat" ]; then
        if [ "$SKIP_PENDING" = 1 ]; then
            SKIP_PENDING=0
            PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            log "playlist 跳曲: 切换至 $((PLAY_IDX + 1))/${#PLAYLIST[@]}"
        else
            if [ "${FAIL_COUNT:-0}" -ge 3 ]; then
                log "playlist 单曲连续失败 3 次, 跳至下一首"
                FAIL_COUNT=0
                PLAY_IDX=$(( (PLAY_IDX + 1) % ${#PLAYLIST[@]} ))
            else
                log "playlist 单曲循环: 重播当前曲目"
            fi
        fi
        start_playlist_track
        return
    fi

    PLAY_IDX=$((PLAY_IDX + 1))
    if [ "$PLAY_IDX" -ge "${#PLAYLIST[@]}" ]; then
        if [ "$PLAY_ORDER" = "seq" ]; then
            log "playlist 顺序播放完毕 ($PLAY_DIR), 回落 spotify"
            start_spotify
            return
        fi
        log "playlist 一轮播完 ($PLAY_DIR), 重新加载列表"
        if ! pl_load_list "$JAM_PLAYLIST_NAME"; then
            log "playlist 重取列表失败/为空, 回落 spotify"
            start_spotify
            return
        fi
        if [ "$PLAY_ORDER" = "shuffle" ]; then
            mapfile -t PLAYLIST < <(printf '%s\n' "${PLAYLIST[@]}" | shuf)
        fi
        PLAY_IDX=0
    fi
    start_playlist_track
}

_sp_streaming_fresh() {
    [ -e "$SPOTIFY_STREAMING_FLAG" ] || return 1
    python3 -c 'import os, sys, time; sys.exit(0 if (time.time() - os.stat(sys.argv[1]).st_mtime) < 3.0 else 1)' "$SPOTIFY_STREAMING_FLAG" 2>/dev/null
}

# ---------- 命令处理 ----------
handle_cmd() {
    # 协议: <命令>[ <参数(可含空格)>]
    # 目录参数与可选 order 从行尾剥离, 兼容带空格的路径
    local line="$1" cmd rest d f ord
    cmd=${line%% *}
    rest=""
    [ "$cmd" != "$line" ] && rest=${line#* }
    case "$cmd" in
        switch-to-spotify)
            clear_resume_checkpoint
            if [ "$SRC_NAME" = "spotify" ] && [ -n "${SPOTIFY_ROUTER_PID:-}" ] && kill -0 "$SPOTIFY_ROUTER_PID" 2>/dev/null; then
                rm -f "$SPOTIFY_DEACT_FILE" 2>/dev/null || true
                touch "$SPOTIFY_ACTIVE_FLAG" 2>/dev/null || true
                if [ -z "$SRC_FILE" ] && [ -s "$SPOTIFY_LAST_TRACK_FILE" ]; then
                    IFS= read -r SRC_FILE < "$SPOTIFY_LAST_TRACK_FILE" || SRC_FILE=""
                fi
                write_state; write_last
                log "source=spotify (router_pid=$SPOTIFY_ROUTER_PID)"
            else
                [ "$SRC_NAME" = "spotify" ] && SKIP_SPOTIFY_PAUSE_ON_STOP=1
                stop_source
                start_spotify
            fi
            if [ "${PAUSED_BY_IDLE:-0}" = 0 ] && [ ! -e "$IDLE_FLAG" ] && [ -x "$SPOTIFY_HELPER" ]; then
                LAST_SPOTIFY_RESUME_TS=$(date +%s)
                SPOTIFY_RESUME_RETRIED=0
                (
                    out=$("$SPOTIFY_HELPER" play 2>&1)
                    rc=$?
                    [ -n "$out" ] && echo "radiod: [spotify-switch-play rc=$rc] $out"
                    if [ "$rc" -eq 25 ] && [ ! -e "$IDLE_FLAG" ] && [ -p "$CMD_FIFO" ]; then
                        printf 'spotify-reconnect\n' > "$CMD_FIFO" 2>/dev/null || true
                    fi
                ) 3>&- 4>&- &
            fi
            ;;
        spotify-track)
            INTERNAL_CMD=1
            printf '%s\n' "$rest" > "$SPOTIFY_LAST_TRACK_FILE" 2>/dev/null || true
            if [ "$SRC_NAME" = "spotify" ]; then
                SRC_FILE="$rest"
                write_state
                write_last
                log "spotify: $SRC_FILE"
            fi
            ;;
        spotify-playing)
            INTERNAL_CMD=1
            local _deact_ts=0 _now_sp
            if [ -s "$SPOTIFY_DEACT_FILE" ]; then
                _deact_ts=$(tr -d '[:space:]' < "$SPOTIFY_DEACT_FILE" 2>/dev/null || echo 0)
            fi
            _now_sp=$(date +%s)
            if [ "$SRC_NAME" != "spotify" ]; then
                if [ $((_now_sp - ${_deact_ts:-0})) -ge 5 ]; then
                    local _prev_src="${SRC_NAME:-}" _prev_dir="${PLAY_DIR:-}" _prev_file="${SRC_FILE:-}"
                    log "检测到 Spotify Connect (VPS Radio) 开始播放, 自动切换至 Spotify 音源"
                    stop_source
                    [ "$BRIDGE_ENABLED" = 1 ] || drain_audio_fifo
                    start_spotify
                    (
                        python3 -c '
import json, os, secrets, sys, time
from datetime import datetime, timezone
try:
    import fcntl
except ImportError:
    fcntl = None
audit_path, p_src, p_dir, p_file = sys.argv[1:5]
if not os.path.isdir(os.path.dirname(os.path.abspath(audit_path))):
    sys.exit(0)
ts = round(time.time(), 3)
iso = datetime.fromtimestamp(ts, tz=timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
entry = {
    "id": f"{int(ts * 1000)}-{secrets.token_hex(4)}",
    "ts": ts,
    "iso": iso,
    "channel": "system",
    "actor": "spotify-connect",
    "actor_detail": {"user": "", "actor_header": "", "cid": "", "ip": "", "user_agent": "librespot"},
    "action": "switch_source",
    "category": "source",
    "target": "spotify",
    "command": "spotify-playing",
    "args": [],
    "sent": "spotify-playing",
    "status": "ok",
    "http_status": 200,
    "detail": "auto takeover via Spotify Connect",
    "before": {"source": p_src[:32], "dir": p_dir[:160], "track": p_file[:240]} if p_src else None,
}
with open(audit_path, "a", encoding="utf-8") as f:
    if fcntl is not None:
        try: fcntl.flock(f.fileno(), fcntl.LOCK_EX)
        except OSError: pass
    try:
        f.write(json.dumps(entry, ensure_ascii=False) + "\n")
        f.flush()
    finally:
        if fcntl is not None:
            try: fcntl.flock(f.fileno(), fcntl.LOCK_UN)
            except OSError: pass
try: os.chmod(audit_path, 0o666)
except OSError: pass
' "${CACHE_DIR}/audit.jsonl" "$_prev_src" "$_prev_dir" "$_prev_file" 2>/dev/null || true
                    ) 3>&- 4>&- &
                fi
            else
                touch "$SPOTIFY_ACTIVE_FLAG" 2>/dev/null || true
                if [ -z "$SRC_FILE" ] && [ -s "$SPOTIFY_LAST_TRACK_FILE" ]; then
                    IFS= read -r SRC_FILE < "$SPOTIFY_LAST_TRACK_FILE" || SRC_FILE=""
                    [ -n "$SRC_FILE" ] && { write_state; write_last; }
                fi
            fi
            ;;
        spotify-stop)
            INTERNAL_CMD=1
            rm -f "$SPOTIFY_LAST_TRACK_FILE" 2>/dev/null || true
            if [ "$SRC_NAME" = "spotify" ]; then
                SRC_FILE=""
                write_state
                write_last
                log "spotify: stopped"
                local _stop_now
                _stop_now=$(date +%s)
                if [ "${PAUSED_BY_IDLE:-0}" = 0 ] && [ ! -e "$IDLE_FLAG" ] \
                   && [ "${SPOTIFY_RESUME_RETRIED:-0}" = 0 ] \
                   && [ $((_stop_now - ${LAST_SPOTIFY_RESUME_TS:-0})) -le 20 ]; then
                    SPOTIFY_RESUME_RETRIED=1
                    log "检测到唤醒后 librespot 会话闪断, 3s 后按快照重建播放..."
                    touch "$GAP_FLAG" 2>/dev/null || true
                    if [ -x "$SPOTIFY_HELPER" ]; then
                        (
                            sleep 3
                            if [ ! -e "$IDLE_FLAG" ]; then
                                out=$("$SPOTIFY_HELPER" idle-resume --force-snapshot 2>&1)
                                rc=$?
                                [ -n "$out" ] && echo "radiod: [spotify-spirc-recover rc=$rc] $out"
                                if [ "$rc" -eq 25 ] && [ ! -e "$IDLE_FLAG" ] && [ -p "$CMD_FIFO" ]; then
                                    printf 'spotify-reconnect\n' > "$CMD_FIFO" 2>/dev/null || true
                                fi
                            fi
                        ) 3>&- 4>&- &
                    fi
                fi
            fi
            ;;
        spotify-reconnect)
            INTERNAL_CMD=1
            local now_ts
            now_ts=$(date +%s)
            if [ "$SRC_NAME" = "spotify" ] && [ "${PAUSED_BY_IDLE:-0}" = 0 ] && ! _sp_streaming_fresh && [ $((now_ts - ${LAST_SPOTIFY_RECONNECT_TS:-0})) -ge 60 ]; then
                LAST_SPOTIFY_RECONNECT_TS="$now_ts"
                log "librespot 离线, 自动重连 Spotify Connect..."
                touch "$GAP_FLAG" 2>/dev/null || true
                if [ -n "${SPOTIFY_ROUTER_PID:-}" ] && kill -0 "$SPOTIFY_ROUTER_PID" 2>/dev/null; then
                    touch "$SPOTIFY_RESTART_FLAG" 2>/dev/null || true
                else
                    term_kill "$SRC_PID"
                    start_spotify
                fi
                if [ -x "$SPOTIFY_HELPER" ]; then
                    (
                        sleep 4
                        if [ ! -e "$IDLE_FLAG" ]; then
                            out=$("$SPOTIFY_HELPER" idle-resume --force-snapshot 2>&1)
                            rc=$?
                            [ -n "$out" ] && echo "radiod: [spotify-reconnect-resume rc=$rc] $out"
                        fi
                    ) 3>&- 4>&- &
                fi
            fi
            ;;
        spotify-prev)
            if [ "$SRC_NAME" = "spotify" ]; then
                if [ -x "$SPOTIFY_HELPER" ]; then
                    if out="$("$SPOTIFY_HELPER" prev 2>&1)"; then
                        note "spotify-prev: 已切到上一首"
                    else
                        fail "spotify-prev: 切歌失败 ($out)"
                    fi
                else
                    fail "spotify-prev: 未安装 spotify-helper"
                fi
            else
                fail "spotify-prev: 当前不是 Spotify 音源 ($SRC_NAME)"
            fi
            ;;
        switch-to-file)
            local f="$rest" ss=""
            if [ -n "$rest" ] && [ ! -r "$rest" ]; then
                local cand_f="${rest% *}" cand_ss="${rest##* }"
                if [ -r "$cand_f" ]; then
                    f="$cand_f"
                    ss="$cand_ss"
                fi
            fi
            if [ -z "$f" ] || [ ! -r "$f" ]; then
                fail "switch-to-file: 文件不可读 '$rest', 保持当前音源"
                return 1
            fi
            clear_resume_checkpoint
            stop_source "switch"
            LAUNCH_REASON="switch"
            start_file "$f" "$ss"
            LAUNCH_REASON="natural"
            ;;
        switch-to-folder)
            case "$rest" in
                *" repeat")  d="${rest% repeat}";  ord="repeat" ;;
                *" loop")    d="${rest% loop}";    ord="loop" ;;
                *" seq")     d="${rest% seq}";     ord="seq" ;;
                *" shuffle") d="${rest% shuffle}"; ord="shuffle" ;;
                *)          d="$rest";            ord="loop" ;;
            esac
            if [ -z "$d" ] || [ ! -d "$d" ]; then
                fail "switch-to-folder: 目录不存在 '$d', 保持当前音源"
                return 1
            fi
            clear_resume_checkpoint
            stop_source "switch"
            LAUNCH_REASON="switch"
            start_folder "$d" "$ord" || { LAUNCH_REASON="natural"; fail "目录无音频文件/启动失败, 回落 spotify"; start_spotify; }
            LAUNCH_REASON="natural"
            ;;
        switch-to-netease)
            # 协议: switch-to-netease <ctx> <cid> [repeat|loop|seq|shuffle]
            #   playlist|album|song: cid=数字id;  search: cid=起始下标(0基);  fm|daily: 无 cid
            local ord="loop" body="$rest" ctx cid="" start=0
            case "$rest" in
                *" repeat")  body="${rest% repeat}";  ord="repeat" ;;
                *" loop")    body="${rest% loop}";    ord="loop" ;;
                *" seq")     body="${rest% seq}";     ord="seq" ;;
                *" shuffle") body="${rest% shuffle}"; ord="shuffle" ;;
            esac
            ctx=${body%% *}
            [ "$ctx" != "$body" ] && cid=${body#* }
            case "$ctx" in
                playlist|album|podcast|program|song)
                    [ -n "$cid" ] || { fail "switch-to-netease: $ctx 缺 id, 忽略"; return 1; }
                    ;;
                search|podcast-search) start="$cid" ;;
                fm|daily) ;;
                *) fail "switch-to-netease: 未知上下文 '$ctx', 忽略"; return 1 ;;
            esac
            clear_resume_checkpoint
            stop_source "switch"
            LAUNCH_REASON="switch"
            start_netease "$ctx" "$([ "$ctx" = search ] && echo "" || echo "$cid")" "$ord" "$start" \
                || { LAUNCH_REASON="natural"; fail "取 '$ctx' 列表失败, 回落 spotify"; start_spotify; }
            LAUNCH_REASON="natural"
            ;;
        switch-to-soundcloud)
            # 协议: switch-to-soundcloud <ctx> <cid> [repeat|loop|seq|shuffle]
            #   likes: cid=用户permalink;  playlist|track: cid=数字id;  search: cid=起始下标(0基)
            local ord="loop" body="$rest" ctx cid="" start=0
            case "$rest" in
                *" repeat")  body="${rest% repeat}";  ord="repeat" ;;
                *" loop")    body="${rest% loop}";    ord="loop" ;;
                *" seq")     body="${rest% seq}";     ord="seq" ;;
                *" shuffle") body="${rest% shuffle}"; ord="shuffle" ;;
            esac
            ctx=${body%% *}
            [ "$ctx" != "$body" ] && cid=${body#* }
            case "$ctx" in
                likes)
                    case "$cid" in
                        ''|*[!A-Za-z0-9_-]*) fail "switch-to-soundcloud: likes permalink 非法 '$cid', 忽略"; return 1 ;;
                    esac ;;
                playlist|track)
                    case "$cid" in
                        ''|*[!0-9]*) fail "switch-to-soundcloud: $ctx id 需数字 '$cid', 忽略"; return 1 ;;
                    esac ;;
                search) start="$cid" ;;
                *) fail "switch-to-soundcloud: 未知上下文 '$ctx', 忽略"; return 1 ;;
            esac
            STARTUP_SS=""; STARTUP_RESUME_FILE=""
            start_soundcloud "$ctx" "$cid" "$ord" "$start" \
                || { fail "soundcloud 切换失败 (取列表失败), 保持之前的音源"; return 1; }
            [ "${PAUSED_BY_IDLE:-0}" = 0 ] && rm -f "$RESUME_STATE_FILE" "$RESUME_CHECKPOINT_FILE" 2>/dev/null || true
            ;;
        switch-to-bilibili)
            # 协议: switch-to-bilibili <ctx> <cid> [repeat|loop|seq|shuffle]
            #   video: cid=BV/URL; fav|season: cid=数字id/URL; search: cid=起始下标(0基)
            local ord="loop" body="$rest" ctx cid="" start=0
            case "$rest" in
                *" repeat")  body="${rest% repeat}";  ord="repeat" ;;
                *" loop")    body="${rest% loop}";    ord="loop" ;;
                *" seq")     body="${rest% seq}";     ord="seq" ;;
                *" shuffle") body="${rest% shuffle}"; ord="shuffle" ;;
            esac
            ctx=${body%% *}
            [ "$ctx" != "$body" ] && cid=${body#* }
            case "$ctx" in
                video) [ -z "$ord" ] && ord="repeat" ;;
                fav|season) [ -n "$cid" ] || { fail "switch-to-bilibili: $ctx 缺 id, 忽略"; return 1; } ;;
                search) start="$cid" ;;
                *) fail "switch-to-bilibili: 未知上下文 '$ctx', 忽略"; return 1 ;;
            esac
            clear_resume_checkpoint
            stop_source "switch"
            LAUNCH_REASON="switch"
            start_bilibili "$ctx" "$cid" "$ord" "$start" \
                || { LAUNCH_REASON="natural"; fail "bilibili 切换失败 (取列表失败), 保持之前的音源"; return 1; }
            LAUNCH_REASON="natural"
            ;;
        switch-to-youtube)
            # 协议: switch-to-youtube <ctx> <cid> [repeat|loop|seq|shuffle]
            #   video: cid=ID/URL; playlist: cid=ID/URL; search: cid=起始下标(0基)
            local ord="loop" body="$rest" ctx cid="" start=0
            case "$rest" in
                *" repeat")  body="${rest% repeat}";  ord="repeat" ;;
                *" loop")    body="${rest% loop}";    ord="loop" ;;
                *" seq")     body="${rest% seq}";     ord="seq" ;;
                *" shuffle") body="${rest% shuffle}"; ord="shuffle" ;;
            esac
            ctx=${body%% *}
            [ "$ctx" != "$body" ] && cid=${body#* }
            case "$ctx" in
                video) [ -z "$ord" ] && ord="repeat" ;;
                playlist) [ -n "$cid" ] || { fail "switch-to-youtube: playlist 缺 id, 忽略"; return 1; } ;;
                search) start="$cid" ;;
                *) fail "switch-to-youtube: 未知上下文 '$ctx', 忽略"; return 1 ;;
            esac
            clear_resume_checkpoint
            stop_source "switch"
            LAUNCH_REASON="switch"
            start_youtube "$ctx" "$cid" "$ord" "$start" \
                || { LAUNCH_REASON="natural"; fail "youtube 切换失败 (取列表失败), 保持之前的音源"; return 1; }
            LAUNCH_REASON="natural"
            ;;
        switch-to-bandcamp)
            # 协议: switch-to-bandcamp <ctx> <cid> [repeat|loop|seq|shuffle]
            #   track: cid=URL; album: cid=URL; artist: cid=URL; search: cid=起始下标(0基)
            local ord="loop" body="$rest" ctx cid="" start=0
            case "$rest" in
                *" repeat")  body="${rest% repeat}";  ord="repeat" ;;
                *" loop")    body="${rest% loop}";    ord="loop" ;;
                *" seq")     body="${rest% seq}";     ord="seq" ;;
                *" shuffle") body="${rest% shuffle}"; ord="shuffle" ;;
            esac
            ctx=${body%% *}
            [ "$ctx" != "$body" ] && cid=${body#* }
            case "$ctx" in
                track) [ -z "$ord" ] && ord="repeat" ;;
                album|artist) [ -n "$cid" ] || { fail "switch-to-bandcamp: $ctx 缺 URL, 忽略"; return 1; } ;;
                search) start=0 ;;
                *) fail "switch-to-bandcamp: 未知上下文 '$ctx', 忽略"; return 1 ;;
            esac
            clear_resume_checkpoint
            stop_source "switch"
            LAUNCH_REASON="switch"
            start_bandcamp "$ctx" "$cid" "$ord" "$start" \
                || { LAUNCH_REASON="natural"; fail "bandcamp 切换失败 (取列表失败), 保持之前的音源"; return 1; }
            LAUNCH_REASON="natural"
            ;;
        switch-to-xiaoyuzhou)
            # 协议: switch-to-xiaoyuzhou <ctx> <cid> [repeat|loop|seq|shuffle]
            #   episode: cid=EID/URL; podcast: cid=PID/URL; search: cid=起始下标(0基)
            local ord="loop" body="$rest" ctx cid="" start=0
            case "$rest" in
                *" repeat")  body="${rest% repeat}";  ord="repeat" ;;
                *" loop")    body="${rest% loop}";    ord="loop" ;;
                *" seq")     body="${rest% seq}";     ord="seq" ;;
                *" shuffle") body="${rest% shuffle}"; ord="shuffle" ;;
            esac
            ctx=${body%% *}
            [ "$ctx" != "$body" ] && cid=${body#* }
            case "$ctx" in
                episode) [ -z "$ord" ] && ord="repeat" ;;
                podcast) [ -n "$cid" ] || { fail "switch-to-xiaoyuzhou: podcast 缺 ID/URL, 忽略"; return 1; } ;;
                search) start=0 ;;
                *) fail "switch-to-xiaoyuzhou: 未知上下文 '$ctx', 忽略"; return 1 ;;
            esac
            clear_resume_checkpoint
            stop_source "switch"
            LAUNCH_REASON="switch"
            start_xiaoyuzhou "$ctx" "$cid" "$ord" "$start" \
                || { LAUNCH_REASON="natural"; fail "xiaoyuzhou 切换失败 (取列表失败或为付费内容), 保持之前的音源"; return 1; }
            LAUNCH_REASON="natural"
            ;;
        switch-to-qqmusic)
            # 协议: switch-to-qqmusic <ctx> <cid> [repeat|loop|seq|shuffle]
            #   song: cid=mid; playlist|toplist: cid=数字id; album|singer: cid=mid; search: cid=起始下标(0基)
            local ord="" body="$rest" ctx cid="" start=0
            case "$rest" in
                *" repeat")  body="${rest% repeat}";  ord="repeat" ;;
                *" loop")    body="${rest% loop}";    ord="loop" ;;
                *" seq")     body="${rest% seq}";     ord="seq" ;;
                *" shuffle") body="${rest% shuffle}"; ord="shuffle" ;;
            esac
            ctx=${body%% *}
            [ "$ctx" != "$body" ] && cid=${body#* }
            case "$ctx" in
                song|playlist|album|singer|toplist)
                    [ -n "$cid" ] || { fail "switch-to-qqmusic: $ctx 缺 ID, 忽略"; return 1; }
                    ;;
                search) start="$cid" ;;
                *) fail "switch-to-qqmusic: 未知上下文 '$ctx', 忽略"; return 1 ;;
            esac
            start_qqmusic "$ctx" "$([ "$ctx" = search ] && echo "" || echo "$cid")" "$ord" "$start" \
                || { fail "qqmusic 切换失败 (列表为空或均受 VIP/地区限制), 保持之前的音源"; return 1; }
            ;;
        switch-to-xiaohongshu)
            # 协议: switch-to-xiaohongshu <video|user> <cid> [repeat|loop|seq|shuffle]
            local ord="" body="$rest" ctx cid="" start=0
            case "$rest" in
                *" repeat")  body="${rest% repeat}";  ord="repeat" ;;
                *" loop")    body="${rest% loop}";    ord="loop" ;;
                *" seq")     body="${rest% seq}";     ord="seq" ;;
                *" shuffle") body="${rest% shuffle}"; ord="shuffle" ;;
            esac
            ctx=${body%% *}
            [ "$ctx" != "$body" ] && cid=${body#* }
            case "$ctx" in
                video|user)
                    [ -n "$cid" ] || { fail "switch-to-xiaohongshu: $ctx 缺 ID, 忽略"; return 1; }
                    ;;
                *) fail "switch-to-xiaohongshu: 未知上下文 '$ctx', 忽略"; return 1 ;;
            esac
            start_xiaohongshu "$ctx" "$cid" "$ord" "$start" \
                || { fail "xiaohongshu 切换失败 (纯图文笔记、失效、需 Cookie 或网络错误), 保持之前的音源"; return 1; }
            ;;
        switch-to-playlist)
            # 协议: switch-to-playlist <name> [start_idx] [repeat|loop|seq|shuffle]
            local ord="loop" body="$rest" pl_name="" start=0
            case "$rest" in
                *" repeat")  body="${rest% repeat}";  ord="repeat" ;;
                *" loop")    body="${rest% loop}";    ord="loop" ;;
                *" seq")     body="${rest% seq}";     ord="seq" ;;
                *" shuffle") body="${rest% shuffle}"; ord="shuffle" ;;
            esac
            pl_name="${body%% *}"
            [ "$pl_name" != "$body" ] && start="${body#* }"
            case "$pl_name" in
                ""|*[!A-Za-z0-9_-]*)
                    fail "switch-to-playlist: 播放列表名非法 '$pl_name', 忽略"
                    return 1
                    ;;
            esac
            case "$start" in
                ""|*[!0-9]*) start=0 ;;
            esac
            if ! "$PLAYLIST_HELPER" list "$pl_name" >/dev/null 2>&1 || [ -z "$("$PLAYLIST_HELPER" list "$pl_name" 2>/dev/null)" ]; then
                fail "switch-to-playlist: 播放列表 '$pl_name' 为空或不存在, 保持之前的音源"
                return 1
            fi
            clear_resume_checkpoint
            stop_source "switch"
            LAUNCH_REASON="switch"
            start_playlist "$pl_name" "$ord" "$start" \
                || { LAUNCH_REASON="natural"; fail "playlist 切换失败 ('$pl_name'), 保持之前的音源"; return 1; }
            LAUNCH_REASON="natural"
            note "已切换到播放列表: $pl_name ($ord)"
            ;;
        mode)
            # 协议: mode <repeat|loop|seq|shuffle>
            if [ "$SRC_NAME" = "spotify" ]; then
                fail "mode: Spotify 模式不支持播放模式切换 (请在手机 Spotify 客户端中设置)"
                return 1
            fi
            local new_ord="$rest"
            case "$new_ord" in
                repeat|loop|seq|shuffle)
                    cancel_precue
                    PLAY_ORDER="$new_ord"
                    write_state
                    write_last
                    note "播放模式已设为: $new_ord"
                    ;;
                *)
                    fail "mode: 参数需为 repeat | loop | seq | shuffle"
                    return 1
                    ;;
            esac
            ;;
        bridge)
            # 协议: bridge <mode> [duration] | bridge duration <sec> | bridge intro_skip <auto|always|off>
            #       bridge self_loop <auto|runway|off> | bridge beatmatch <on|off> | bridge dj_order <on|off>
            #       bridge spotify <on|off> | bridge trim <on|off> | bridge loudness <on|off> | bridge reload
            if [ "$BRIDGE_ENABLED" != 1 ]; then
                fail "bridge: 当前未安装 radio-bridge 守护进程"
                return 1
            fi
            local bsub="${rest%% *}" bval="" _bout="" _brc=0
            [ "$bsub" != "$rest" ] && bval="${rest#* }"
            bval="${bval#"${bval%%[![:space:]]*}"}"
            _bout="$(python3 -c '
import json, os, socket, sys
cfg_path, sock_path, sub, val = sys.argv[1:5]
VALID = ("dj", "smart", "crossfade", "dj_eq", "echo", "vinyl", "off")
try:
    cfg = json.load(open(cfg_path, encoding="utf-8"))
except Exception:
    cfg = {"mode": "smart", "duration": 5.0, "spotify_bridge": True, "trim_silence": True, "loudness_match": True, "intro_skip": "auto", "self_loop": "auto", "beatmatch": True, "dj_order": False}
def parse_bool(s):
    sl = s.strip().lower()
    if sl in ("1", "true", "on", "yes"): return True
    if sl in ("0", "false", "off", "no"): return False
    return None
sub_l = sub.strip().lower()
val_l = val.strip().lower()
if sub_l in VALID:
    cfg["mode"] = sub_l
    if val_l:
        d = float(val_l.rstrip("s"))
        if d < 1.0 or d > 16.0: raise ValueError("时长需在 1.0 ~ 16.0 秒之间")
        cfg["duration"] = round(d, 2)
elif sub_l == "duration":
    d = float(val_l.rstrip("s"))
    if d < 1.0 or d > 16.0: raise ValueError("时长需在 1.0 ~ 16.0 秒之间")
    cfg["duration"] = round(d, 2)
elif sub_l == "intro_skip":
    if val_l not in ("auto", "always", "off"): raise ValueError("intro_skip 需为 auto | always | off")
    cfg["intro_skip"] = val_l
elif sub_l == "self_loop":
    if val_l not in ("auto", "runway", "off"): raise ValueError("self_loop 需为 auto | runway | off")
    cfg["self_loop"] = val_l
elif sub_l in ("beatmatch", "dj_order"):
    b = parse_bool(val_l)
    if b is None: raise ValueError("参数需为 on 或 off")
    cfg[sub_l] = b
elif sub_l in ("spotify", "spotify_bridge"):
    b = parse_bool(val_l)
    if b is None: raise ValueError("参数需为 on 或 off")
    cfg["spotify_bridge"] = b
elif sub_l in ("trim", "trim_silence"):
    b = parse_bool(val_l)
    if b is None: raise ValueError("参数需为 on 或 off")
    cfg["trim_silence"] = b
elif sub_l in ("loudness", "loudness_match"):
    b = parse_bool(val_l)
    if b is None: raise ValueError("参数需为 on 或 off")
    cfg["loudness_match"] = b
elif sub_l == "reload":
    pass
else:
    raise ValueError(f"未知 bridge 子命令: {sub}")
if sub_l != "reload":
    tmp = f"{cfg_path}.tmp.{os.getpid()}"
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(cfg, f, ensure_ascii=False, indent=2)
    try: os.chmod(tmp, 0o666)
    except OSError: pass
    os.replace(tmp, cfg_path)
if os.path.exists(sock_path):
    s = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
    s.settimeout(0.2)
    try:
        s.sendto(json.dumps({"cmd": "config", "config": cfg}).encode("utf-8"), sock_path)
    finally:
        s.close()
bm = cfg["mode"]
bd = cfg["duration"]
print(f"{bm}|{bd}")
' "$BRIDGE_CONFIG" "$BRIDGE_SOCK" "$bsub" "$bval" 2>&1)" || _brc=$?
            if [ "$_brc" -eq 0 ]; then
                get_bridge_settings
                note "曲目桥接已设为: mode=$BRIDGE_MODE duration=${BRIDGE_DUR}s intro_skip=$BRIDGE_INTRO_SKIP self_loop=$BRIDGE_SELF_LOOP"
            else
                fail "bridge: ${_bout:-参数无效}"
                return 1
            fi
            ;;
        skip)
            local now_ts; now_ts=$(date +%s)
            if [ -n "${LAST_SKIP_TS:-}" ] && [ $((now_ts - LAST_SKIP_TS)) -lt 3 ]; then
                note "skip: 切歌进行中, 忽略重复请求"
                return 0
            fi
            case "$SRC_NAME" in
                folder|netease|soundcloud|bilibili|youtube|bandcamp|xiaoyuzhou|qqmusic|xiaohongshu|playlist)
                    if [ "${#PLAYLIST[@]}" -le 1 ] || { [ "$PLAY_ORDER" = "seq" ] && [ $((PLAY_IDX + 1)) -ge "${#PLAYLIST[@]}" ]; }; then
                        fail "skip: 当前音源已无下一首 ($SRC_NAME $((PLAY_IDX + 1))/${#PLAYLIST[@]})"
                        return 1
                    fi
                    LAST_SKIP_TS="$now_ts"
                    clear_resume_checkpoint
                    # 优先直接提升已预载卡座实现零等待桥接切歌
                    if [ "$BRIDGE_ENABLED" = 1 ] && [ "${NEXT_READY:-0}" = 1 ] && [ "$NEXT_SRC" = "$SRC_NAME" ] && [ "$NEXT_IDX" -ne "$PLAY_IDX" ]; then
                        bridge_json_send "cmd=eof" "deck=$ACTIVE_DECK" "gen=$ACTIVE_GEN" "reason=skip"
                        if [ -n "$SRC_PID" ]; then
                            term_kill "$SRC_PID"
                        fi
                        if promote_precue "skip"; then
                            LAST_START=$(date +%s)
                            note "skip: 已无缝桥接提升预载曲目 ($SRC_NAME $((PLAY_IDX + 1))/${#PLAYLIST[@]})"
                            return 0
                        fi
                    fi
                    cancel_precue
                    if [ "$BRIDGE_ENABLED" = 1 ]; then
                        bridge_json_send "cmd=eof" "deck=$ACTIVE_DECK" "gen=$ACTIVE_GEN" "reason=skip"
                    else
                        # 立即置位静音垫, 避免杀进程到主循环检测之间的空窗断流
                        touch "$GAP_FLAG" 2>/dev/null
                    fi
                    SKIP_PENDING=1
                    if [ -n "$SRC_PID" ]; then
                        term_kill "$SRC_PID"
                        note "skip: 已发送跳曲信号 (下一首由主循环衔接)"
                    else
                        LAUNCH_REASON="skip"
                        "advance_${SRC_NAME}"
                        LAUNCH_REASON="natural"
                        SKIP_PENDING=0
                        note "skip: 已切至下一首 ($SRC_NAME $((PLAY_IDX + 1))/${#PLAYLIST[@]})"
                    fi
                    ;;
                file)
                    fail "skip: 当前单文件音源无下一首"
                    return 1
                    ;;
                spotify)
                    LAST_SKIP_TS="$now_ts"
                    clear_resume_checkpoint
                    if [ -x "$SPOTIFY_HELPER" ]; then
                        if out="$("$SPOTIFY_HELPER" next 2>&1)"; then
                            note "skip: Spotify 已切到下一首"
                        else
                            fail "skip: Spotify 切歌失败 ($out)"
                        fi
                    else
                        fail "skip: 未安装 spotify-helper"
                    fi
                    ;;
                *)
                    fail "skip: 当前无可跳的音源 ($SRC_NAME)"
                    ;;
            esac
            ;;
        seek)
            # 协议: seek <时点> (支持 01:30, 00:01:30, 90 等)
            local ss="$rest"
            if [ -z "$ss" ]; then
                fail "seek: 缺少时点参数 (如 01:30 或 90)"
                return 1
            fi
            if [ "$SRC_NAME" = "spotify" ]; then
                fail "seek: Spotify 模式不支持指定时点 (请在手机 Spotify 中拖动进度条)"
                return 1
            fi
            if [ -z "$SRC_NAME" ] || [ "$SRC_NAME" = "none" ]; then
                fail "seek: 当前无正在播放的音源"
                return 1
            fi

            cancel_precue
            term_kill "$SRC_PID"
            if [ "$BRIDGE_ENABLED" = 1 ]; then
                bridge_json_send "cmd=seek_reset"
            else
                drain_audio_fifo
            fi
            LAUNCH_REASON="seek"
            IN_SEEK=1
            SEEK_TIME=$(date +%s)
            SEEK_RETRY_SS="$ss"
            SEEK_RETRIED_ONCE=0

            case "$SRC_NAME" in
                file)
                    f="$SRC_FILE"
                    [ -n "$f" ] && [ -r "$f" ] || { LAUNCH_REASON="natural"; fail "seek: 当前文件不可读"; return 1; }
                    start_file "$f" "$ss"
                    note "已从 $ss 开始播放当前文件: $(basename "$f")"
                    ;;
                folder)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前播放列表为空"; return 1; }
                    start_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 首: $(basename "${PLAYLIST[$PLAY_IDX]}")"
                    ;;
                netease)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前网易云列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_netease_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 首: ${entry#* }"
                    ;;
                soundcloud)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前 SoundCloud 列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_soundcloud_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 首: ${entry#* }"
                    ;;
                bilibili)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前哔哩哔哩列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_bilibili_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 首: ${entry#* }"
                    ;;
                youtube)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前 YouTube 列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_youtube_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 首: ${entry#* }"
                    ;;
                bandcamp)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前 Bandcamp 列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_bandcamp_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 首: ${entry#* }"
                    ;;
                xiaoyuzhou)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前小宇宙列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_xiaoyuzhou_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 集: ${entry#* }"
                    ;;
                qqmusic)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前 QQ音乐列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_qqmusic_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 首: ${entry#* }"
                    ;;
                xiaohongshu)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前小红书列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_xiaohongshu_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 个: ${entry#* }"
                    ;;
                playlist)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "seek: 当前播放列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}" sub_src sub_id sub_title
                    IFS=$'\t' read -r sub_src sub_id sub_title <<< "$entry"
                    start_playlist_track "$ss"
                    note "已从 $ss 开始播放第 $((PLAY_IDX + 1))/${#PLAYLIST[@]} 首: $sub_title"
                    ;;
                *)
                    LAUNCH_REASON="natural"
                    fail "seek: 当前音源 ($SRC_NAME) 不支持从指定时点播放"
                    return 1
                    ;;
            esac
            LAUNCH_REASON="natural"
            [ "${PAUSED_BY_IDLE:-0}" = 1 ] && save_resume_checkpoint "$PAUSED_SS" 1
            FAIL_COUNT=0
            LAST_START=$(date +%s)
            ;;
        forward|ffwd)
            # 协议: forward [秒数] (默认 30)
            local step="${rest:-30}"
            step="${step//[!0-9-]/}"
            [ -z "$step" ] && step=30
            if [ "$SRC_NAME" = "spotify" ]; then
                if [ -x "$SPOTIFY_HELPER" ]; then
                    if out="$("$SPOTIFY_HELPER" forward "$step" 2>&1)"; then
                        note "forward: $out"
                    else
                        fail "forward: Spotify 快进失败 ($out)"
                    fi
                else
                    fail "forward: 未安装 spotify-helper"
                fi
                return
            fi
            if [ -z "$SRC_NAME" ] || [ "$SRC_NAME" = "none" ]; then
                fail "forward: 当前无正在播放的音源"
                return 1
            fi

            local cur_pos
            cur_pos=$(get_cur_pos_sec)
            local target_sec=$((cur_pos + step))
            [ "$target_sec" -lt 0 ] && target_sec=0
            local ss
            ss=$(format_hms "$target_sec")

            cancel_precue
            term_kill "$SRC_PID"
            if [ "$BRIDGE_ENABLED" = 1 ]; then
                bridge_json_send "cmd=seek_reset"
            else
                drain_audio_fifo
            fi
            LAUNCH_REASON="seek"
            IN_SEEK=1
            SEEK_TIME=$(date +%s)
            SEEK_RETRY_SS="$ss"
            SEEK_RETRIED_ONCE=0

            case "$SRC_NAME" in
                file)
                    f="$SRC_FILE"
                    [ -n "$f" ] && [ -r "$f" ] || { LAUNCH_REASON="natural"; fail "forward: 当前文件不可读"; return 1; }
                    start_file "$f" "$ss"
                    note "已快进 $step 秒至 $ss: $(basename "$f")"
                    ;;
                folder)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前播放列表为空"; return 1; }
                    start_track "$ss"
                    note "已快进 $step 秒至 $ss: $(basename "${PLAYLIST[$PLAY_IDX]}")"
                    ;;
                netease)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前网易云列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_netease_track "$ss"
                    note "已快进 $step 秒至 $ss: ${entry#* }"
                    ;;
                soundcloud)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前 SoundCloud 列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_soundcloud_track "$ss"
                    note "已快进 $step 秒至 $ss: ${entry#* }"
                    ;;
                bilibili)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前哔哩哔哩列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_bilibili_track "$ss"
                    note "已快进 $step 秒至 $ss: ${entry#* }"
                    ;;
                youtube)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前 YouTube 列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_youtube_track "$ss"
                    note "已快进 $step 秒至 $ss: ${entry#* }"
                    ;;
                bandcamp)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前 Bandcamp 列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_bandcamp_track "$ss"
                    note "已快进 $step 秒至 $ss: ${entry#* }"
                    ;;
                xiaoyuzhou)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前小宇宙列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_xiaoyuzhou_track "$ss"
                    note "已快进 $step 秒至 $ss: ${entry#* }"
                    ;;
                qqmusic)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前 QQ音乐列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_qqmusic_track "$ss"
                    note "已快进 $step 秒至 $ss: ${entry#* }"
                    ;;
                xiaohongshu)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前小红书列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}"
                    start_xiaohongshu_track "$ss"
                    note "已快进 $step 秒至 $ss: ${entry#* }"
                    ;;
                playlist)
                    [ "${#PLAYLIST[@]}" -gt 0 ] || { LAUNCH_REASON="natural"; fail "forward: 当前播放列表为空"; return 1; }
                    local entry="${PLAYLIST[$PLAY_IDX]}" sub_src sub_id sub_title
                    IFS=$'\t' read -r sub_src sub_id sub_title <<< "$entry"
                    start_playlist_track "$ss"
                    note "已快进 $step 秒至 $ss: $sub_title"
                    ;;
                *)
                    LAUNCH_REASON="natural"
                    fail "forward: 当前音源 ($SRC_NAME) 不支持快进"
                    return 1
                    ;;
            esac
            LAUNCH_REASON="natural"
            [ "${PAUSED_BY_IDLE:-0}" = 1 ] && save_resume_checkpoint "$PAUSED_SS" 1
            FAIL_COUNT=0
            LAST_START=$(date +%s)
            ;;

        speed)
            # speed <float> (0.5 ~ 3.0)
            local sp="$rest"
            if ! awk -v v="$sp" 'BEGIN { exit !(v >= 0.5 && v <= 3.0) }' 2>/dev/null; then
                fail "speed: 倍速需在 0.5 ~ 3.0 之间 (如 1.25 或 1.5)"
                return 1
            fi
            local old_sp; old_sp=$(get_play_speed)
            echo "$sp" > "$SPEED_FILE" 2>/dev/null || true
            echo "$sp" > "$RUN_SPEED_FILE" 2>/dev/null || true
            chmod 666 "$RUN_SPEED_FILE" 2>/dev/null || true

            if [ -z "$SRC_NAME" ] || [ "$SRC_NAME" = "none" ] || [ "$SRC_NAME" = "spotify" ]; then
                note "播放倍速已存为 ${sp}x (对非 Spotify 音源生效)"
                return 0
            fi

            local cur_pos
            if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
                cur_pos="${PAUSED_SS:-0}"
            else
                local now_ts; now_ts=$(date +%s)
                local elapsed=0
                if [ "${TRACK_START_TS:-0}" -gt 0 ]; then
                    elapsed=$((now_ts - TRACK_START_TS))
                    [ "$elapsed" -lt 0 ] && elapsed=0
                fi
                local scaled_elapsed
                scaled_elapsed=$(awk -v e="$elapsed" -v s="$old_sp" 'BEGIN { printf "%d", int(e * s) }' 2>/dev/null || echo "$elapsed")
                cur_pos=$(( ${TRACK_START_SS:-0} + scaled_elapsed ))
            fi
            [ "$cur_pos" -lt 0 ] && cur_pos=0
            local ss
            ss=$(format_hms "$cur_pos")

            cancel_precue
            term_kill "$SRC_PID"
            if [ "$BRIDGE_ENABLED" = 1 ]; then
                bridge_json_send "cmd=seek_reset"
            else
                drain_audio_fifo
            fi
            LAUNCH_REASON="seek"
            IN_SEEK=1
            SEEK_TIME=$(date +%s)
            SEEK_RETRY_SS="$ss"
            SEEK_RETRIED_ONCE=0

            case "$SRC_NAME" in
                file)
                    f="$SRC_FILE"
                    [ -n "$f" ] && [ -r "$f" ] && start_file "$f" "$ss"
                    ;;
                folder)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_track "$ss"
                    ;;
                netease)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_netease_track "$ss"
                    ;;
                soundcloud)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_soundcloud_track "$ss"
                    ;;
                bilibili)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_bilibili_track "$ss"
                    ;;
                youtube)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_youtube_track "$ss"
                    ;;
                bandcamp)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_bandcamp_track "$ss"
                    ;;
                xiaoyuzhou)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_xiaoyuzhou_track "$ss"
                    ;;
                qqmusic)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_qqmusic_track "$ss"
                    ;;
                xiaohongshu)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_xiaohongshu_track "$ss"
                    ;;
                playlist)
                    [ "${#PLAYLIST[@]}" -gt 0 ] && start_playlist_track "$ss"
                    ;;
            esac
            LAUNCH_REASON="natural"
            [ "${PAUSED_BY_IDLE:-0}" = 1 ] && save_resume_checkpoint "$PAUSED_SS" 1
            note "播放倍速已调整为 ${sp}x (从 $ss 续播)"
            FAIL_COUNT=0
            LAST_START=$(date +%s)
            ;;

        volume)
            # volume <float>
            local v="$rest"
            if [[ "$v" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
                if python3 -c "import zmq, sys; ctx=zmq.Context(); s=ctx.socket(zmq.REQ); s.setsockopt(zmq.RCVTIMEO, 2000); s.connect('tcp://127.0.0.1:5555'); s.send_string('volume@vol volume ' + sys.argv[1]); r=s.recv_string(); sys.exit(0 if ('Success' in r or r.startswith('0')) else 1)" "$v" 2>/dev/null; then
                    echo "$v" > "$CACHE_DIR/bus_volume"
                    note "音量倍数已设为 ${v}x"
                else
                    echo "$v" > "$CACHE_DIR/bus_volume"
                    note "音量倍数已存为 ${v}x (总线未响应, 重启生效)"
                fi
            else
                fail "volume: 参数需为浮点数字 (如 1.5)"
                return 1
            fi
            ;;
        eq)
            # eq <apply|reset|on|off|preset <name>|bands <g0,g1,...,g9>|[band] <idx|freq> <gain>>
            local eq_out
            if eq_out=$(python3 -c '
import json, math, os, sys
eq_file, raw = sys.argv[1], sys.argv[2].strip()
idle_flag = sys.argv[4] if len(sys.argv) > 4 else "/run/radiod/idle.on"
is_idle = (len(sys.argv) > 3 and sys.argv[3] == "1") or os.path.exists(idle_flag)
FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000]
FREQ_ALIASES = {
    "31": 0, "31hz": 0, "62": 1, "62hz": 1, "125": 2, "125hz": 2,
    "250": 3, "250hz": 3, "500": 4, "500hz": 4,
    "1000": 5, "1k": 5, "1khz": 5, "2000": 6, "2k": 6, "2khz": 6,
    "4000": 7, "4k": 7, "4khz": 7, "8000": 8, "8k": 8, "8khz": 8,
    "16000": 9, "16k": 9, "16khz": 9,
}
PRESETS = {
    "flat":       [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    "bass":       [6.0, 5.0, 4.0, 2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
    "vocal":      [-2.0, -1.0, 0.0, 2.0, 4.0, 4.0, 3.0, 1.0, 0.0, -1.0],
    "electronic": [5.0, 4.0, 1.0, -1.0, -2.0, 0.0, 2.0, 3.0, 4.0, 4.0],
    "rock":       [4.0, 3.0, 1.0, -1.0, -2.0, 0.0, 2.0, 4.0, 4.0, 3.0],
    "jazz":       [3.0, 2.0, 1.0, 2.0, -1.0, -1.0, 0.0, 1.0, 2.0, 3.0],
    "classical":  [4.0, 3.0, 2.0, 1.0, -1.0, -1.0, 0.0, 2.0, 3.0, 4.0],
    "pop":        [-1.0, 1.0, 3.0, 4.0, 2.0, 0.0, -1.0, 1.0, 2.0, 2.0],
    "late_night": [-4.0, -2.0, 0.0, 2.0, 3.0, 2.0, 1.0, -1.0, -2.0, -4.0],
}
def detect_preset(bands):
    for k, v in PRESETS.items():
        if all(abs(a - b) < 0.05 for a, b in zip(bands, v)):
            return k
    return "custom"
def load_state():
    st = {"enabled": True, "preset": "flat", "freqs": FREQS, "bands": [0.0]*10}
    try:
        with open(eq_file, "r", encoding="utf-8") as f:
            d = json.load(f)
        if isinstance(d, dict):
            st["enabled"] = bool(d.get("enabled", True))
            b = d.get("bands")
            if isinstance(b, list) and len(b) == 10:
                parsed = []
                for x in b:
                    if isinstance(x, bool):
                        raise ValueError("bool")
                    v = float(x)
                    if not math.isfinite(v):
                        raise ValueError("non-finite")
                    parsed.append(round(max(-12.0, min(12.0, v)), 1))
                st["bands"] = parsed
            st["preset"] = detect_preset(st["bands"])
    except Exception:
        pass
    return st
def save_state(st):
    tmp = eq_file + ".tmp." + str(os.getpid())
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(st, f, ensure_ascii=False)
    try: os.chmod(tmp, 0o644)
    except OSError: pass
    os.replace(tmp, eq_file)

st = load_state()
toks = raw.split()
if not toks:
    sys.stderr.write("eq: 缺少参数 (支持 on|off|reset|preset <名>|bands <10值>|[band] <段> <dB>)\n")
    sys.exit(1)
action = toks[0].lower()
need_save = True
if action == "apply" and len(toks) == 1:
    need_save = False
elif action == "reset" and len(toks) == 1:
    st["enabled"] = True
    st["bands"] = [0.0] * 10
    st["preset"] = "flat"
elif action in ("on", "enable", "true", "1") and len(toks) == 1:
    st["enabled"] = True
elif action in ("off", "disable", "false", "0") and len(toks) == 1:
    st["enabled"] = False
elif action == "preset":
    if len(toks) != 2 or toks[1].lower() not in PRESETS:
        sys.stderr.write("eq: 未知预设 (可选: " + "/".join(PRESETS.keys()) + ")\n")
        sys.exit(1)
    pname = toks[1].lower()
    st["enabled"] = True
    st["bands"] = list(PRESETS[pname])
    st["preset"] = pname
elif action in PRESETS and len(toks) == 1:
    st["enabled"] = True
    st["bands"] = list(PRESETS[action])
    st["preset"] = action
elif action == "bands" or ("," in action and len(toks) == 1):
    b_raw = " ".join(toks[1:]) if action == "bands" else action
    vals = [x for x in b_raw.replace(",", " ").split() if x]
    if len(vals) != 10:
        sys.stderr.write(f"eq: bands 需要 10 个增益值 (-12 ~ +12 dB), 收到 {len(vals)} 个\n")
        sys.exit(1)
    try:
        parsed = [round(float(x), 1) for x in vals]
    except ValueError:
        sys.stderr.write("eq: bands 增益值需为数字\n")
        sys.exit(1)
    if any((not math.isfinite(v)) or not (-12.0 <= v <= 12.0) for v in parsed):
        sys.stderr.write("eq: 增益需在 -12.0 ~ +12.0 dB 之间\n")
        sys.exit(1)
    st["enabled"] = True
    st["bands"] = parsed
    st["preset"] = detect_preset(parsed)
elif action == "band" or len(toks) == 2:
    if action == "band":
        if len(toks) != 3:
            sys.stderr.write("eq: 用法 eq [band] <0-9或频率> <增益dB>\n")
            sys.exit(1)
        band_tok, gain_tok = toks[1], toks[2]
    else:
        band_tok, gain_tok = toks[0], toks[1]
    k = band_tok.lower()
    idx = None
    if k.isdigit() and 0 <= int(k) < 10:
        idx = int(k)
    elif k in FREQ_ALIASES:
        idx = FREQ_ALIASES[k]
    if idx is None:
        sys.stderr.write(f"eq: 无效频段 {band_tok} (支持 0~9 或 31/62/125/250/500/1k/2k/4k/8k/16k)\n")
        sys.exit(1)
    try:
        g = round(float(gain_tok), 1)
    except ValueError:
        sys.stderr.write("eq: 增益需为数字 (-12.0 ~ +12.0)\n")
        sys.exit(1)
    if (not math.isfinite(g)) or not (-12.0 <= g <= 12.0):
        sys.stderr.write("eq: 增益需在 -12.0 ~ +12.0 dB 之间\n")
        sys.exit(1)
    st["enabled"] = True
    st["bands"][idx] = g
    st["preset"] = detect_preset(st["bands"])
else:
    sys.stderr.write(f"eq: 未知子命令 {action}\n")
    sys.exit(1)

if need_save:
    save_state(st)

eff = st["bands"] if st["enabled"] else [0.0] * 10
zmq_ok = True
if not is_idle:
    try:
        import zmq
        ctx = zmq.Context.instance()
        s = ctx.socket(zmq.REQ)
        s.setsockopt(zmq.RCVTIMEO, 2000)
        s.setsockopt(zmq.SNDTIMEO, 2000)
        s.setsockopt(zmq.LINGER, 0)
        s.connect("tcp://127.0.0.1:5555")
        try:
            for i, g in enumerate(eff):
                s.send_string(f"equalizer@eq{i} g {g}")
                r = s.recv_string()
                if "Success" not in r and not r.startswith("0"):
                    zmq_ok = False
                    break
        finally:
            s.close()
    except Exception:
        zmq_ok = False

state_str = "开启" if st["enabled"] else "旁路"
preset_str = st["preset"]
status_txt = f"均衡器={state_str} ({preset_str})"
if is_idle:
    status_txt += " [待机中, 恢复播放自动生效]"
elif not zmq_ok:
    status_txt += " [总线未响应, 重启生效]"
print(status_txt)
' "$EQ_FILE" "$rest" "${PAUSED_BY_IDLE:-0}" "$IDLE_FLAG" 2>&1); then
                log "$eq_out"
                note "$eq_out"
            else
                fail "${eq_out:-eq 参数错误}"
                return 1
            fi
            ;;
        idle-pause)
            # 在线听众 0 人 → 停止播放并记录当前进度, 待 >0 人时立即恢复
            INTERNAL_CMD=1
            if [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
                touch "$IDLE_FLAG" 2>/dev/null || true
                return 0
            fi
            if [ "$SRC_NAME" = "spotify" ]; then
                PAUSED_BY_IDLE=1
                touch "$IDLE_FLAG" 2>/dev/null || true
                cancel_precue
                [ "$BRIDGE_ENABLED" = 1 ] && bridge_json_send "cmd=idle_pause"
                if [ -x "$SPOTIFY_HELPER" ]; then
                    (
                        out=$("$SPOTIFY_HELPER" idle-pause 2>&1)
                        rc=$?
                        [ -n "$out" ] && echo "radiod: [spotify-idle-pause rc=$rc] $out"
                    ) 3>&- 4>&- &
                    SPOTIFY_IDLE_PAUSED=1
                fi
                write_state
                log "在线听众 0 人, Spotify 已暂停待机"
                return 0
            fi
            if [ -n "$SRC_NAME" ] && [ "$SRC_NAME" != "none" ]; then
                local _live_sec _wall_elapsed=0 _rew
                _live_sec=$(calc_live_pos_sec)
                if [ "${TRACK_START_TS:-0}" -gt 0 ]; then
                    _wall_elapsed=$(( $(date +%s) - TRACK_START_TS ))
                    if [ "$_wall_elapsed" -ge 6 ]; then
                        _rew=$((_live_sec - 2))
                        [ "$_rew" -lt "${TRACK_START_SS:-0}" ] && _rew="${TRACK_START_SS:-0}"
                        [ "$_rew" -lt 0 ] && _rew=0
                        _live_sec="$_rew"
                    fi
                fi
                PAUSED_SS="$_live_sec"
                PAUSED_BY_IDLE=1
                TRACK_START_SS="$PAUSED_SS"
                TRACK_START_TS=0
                cancel_precue
                touch "$IDLE_FLAG" 2>/dev/null || true
                [ "$BRIDGE_ENABLED" = 1 ] && bridge_json_send "cmd=idle_pause"
                write_state
                save_resume_checkpoint "$PAUSED_SS" 1
                if [ -n "$SRC_PID" ]; then
                    term_kill "$SRC_PID"
                    SRC_PID=""
                fi
                remove_fifo_silent "$ACTIVE_FIFO"
                ACTIVE_FIFO=""
                reset_ffmpeg_progress
                log "在线听众 0 人, 停止播放并挂起于 $(format_hms "$PAUSED_SS") ($SRC_NAME: ${SRC_FILE:-无})"
            else
                PAUSED_BY_IDLE=1
                touch "$IDLE_FLAG" 2>/dev/null || true
                [ "$BRIDGE_ENABLED" = 1 ] && bridge_json_send "cmd=idle_pause"
            fi
            ;;
        idle-resume)
            # 在线听众 >0 人 → 立即从挂起进度恢复播放
            INTERNAL_CMD=1
            if [ "${PAUSED_BY_IDLE:-0}" = 0 ] && [ ! -e "$IDLE_FLAG" ]; then
                if { [ "$SRC_NAME" = "spotify" ] && [ -e "$SPOTIFY_ACTIVE_FLAG" ]; } || { [ -n "$SRC_PID" ] && kill -0 "$SRC_PID" 2>/dev/null; }; then
                    return 0
                fi
            fi
            PAUSED_BY_IDLE=0
            rm -f "$IDLE_FLAG" 2>/dev/null || true
            [ "$BRIDGE_ENABLED" = 1 ] && bridge_json_send "cmd=idle_resume"
            if [ "$SRC_NAME" != "spotify" ] || [ ! -e "$SPOTIFY_STREAMING_FLAG" ]; then
                [ "$BRIDGE_ENABLED" = 1 ] || touch "$GAP_FLAG" 2>/dev/null || true
            fi
            if [ "$SRC_NAME" = "spotify" ]; then
                touch "$SPOTIFY_ACTIVE_FLAG" 2>/dev/null || true
                [ "$BRIDGE_ENABLED" = 1 ] && bridge_json_send "cmd=activate_spotify" "fifo=$DECK_SP_FIFO"
                LAST_SPOTIFY_RESUME_TS=$(date +%s)
                SPOTIFY_RESUME_RETRIED=0
                if [ -x "$SPOTIFY_HELPER" ]; then
                    (
                        out=$("$SPOTIFY_HELPER" idle-resume 2>&1)
                        rc=$?
                        [ -n "$out" ] && echo "radiod: [spotify-idle-resume rc=$rc] $out"
                        if [ "$rc" -eq 25 ] && [ ! -e "$IDLE_FLAG" ] && [ -p "$CMD_FIFO" ]; then
                            printf 'spotify-reconnect\n' > "$CMD_FIFO" 2>/dev/null || true
                        fi
                    ) 3>&- 4>&- &
                    SPOTIFY_IDLE_PAUSED=0
                fi
                write_state
                resync_bus_eq_async
                log "在线听众 >0 人, Spotify 立即恢复播放"
                return 0
            fi
            if [ -n "$SRC_NAME" ] && [ "$SRC_NAME" != "none" ]; then
                if [ -z "$SRC_PID" ] || ! kill -0 "$SRC_PID" 2>/dev/null; then
                    local resume_sec="${PAUSED_SS:-${TRACK_START_SS:-0}}"
                    local ss=""
                    [ "${resume_sec:-0}" -gt 0 ] 2>/dev/null && ss=$(format_hms "$resume_sec")
                    if [ "$BRIDGE_ENABLED" = 1 ]; then
                        bridge_json_send "cmd=seek_reset"
                    else
                        drain_audio_fifo
                    fi
                    LAUNCH_REASON="seek"
                    IN_SEEK=1
                    SEEK_TIME=$(date +%s)
                    SEEK_RETRY_SS="$ss"
                    SEEK_RETRIED_ONCE=0
                    FAIL_COUNT=0
                    LAST_START=$(date +%s)
                    case "$SRC_NAME" in
                        file)       [ -n "$SRC_FILE" ] && [ -r "$SRC_FILE" ] && start_file "$SRC_FILE" "$ss" ;;
                        folder)     [ "${#PLAYLIST[@]}" -gt 0 ] && start_track "$ss" ;;
                        netease)    [ "${#PLAYLIST[@]}" -gt 0 ] && start_netease_track "$ss" ;;
                        soundcloud) [ "${#PLAYLIST[@]}" -gt 0 ] && start_soundcloud_track "$ss" ;;
                        bilibili)   [ "${#PLAYLIST[@]}" -gt 0 ] && start_bilibili_track "$ss" ;;
                        youtube)    [ "${#PLAYLIST[@]}" -gt 0 ] && start_youtube_track "$ss" ;;
                        bandcamp)   [ "${#PLAYLIST[@]}" -gt 0 ] && start_bandcamp_track "$ss" ;;
                        xiaoyuzhou) [ "${#PLAYLIST[@]}" -gt 0 ] && start_xiaoyuzhou_track "$ss" ;;
                        qqmusic)    [ "${#PLAYLIST[@]}" -gt 0 ] && start_qqmusic_track "$ss" ;;
                        xiaohongshu) [ "${#PLAYLIST[@]}" -gt 0 ] && start_xiaohongshu_track "$ss" ;;
                        playlist)   [ "${#PLAYLIST[@]}" -gt 0 ] && start_playlist_track "$ss" ;;
                    esac
                    LAUNCH_REASON="natural"
                    rm -f "$RESUME_STATE_FILE" "$RESUME_CHECKPOINT_FILE" 2>/dev/null || true
                    log "在线听众 >0 人, 立即从 $(format_hms "${resume_sec:-0}") 恢复播放 ($SRC_NAME: ${SRC_FILE:-无})"
                fi
                resync_bus_eq_async
            fi
            ;;
        *)
            fail "unknown command: $line"
            ;;
    esac
}

# ---------- 主循环 ----------
cleanup() {
    # 重启/停机前保存当前曲目播放进度, 以便服务重启时秒级无缝续播原位置
    if [ -n "$SRC_NAME" ] && [ "$SRC_NAME" != "none" ] && [ "$SRC_NAME" != "spotify" ]; then
        local _save_sec
        _save_sec=$(get_cur_pos_sec)
        save_resume_checkpoint "${_save_sec:-0}" "${PAUSED_BY_IDLE:-0}"
    fi
    cancel_precue
    reset_ffmpeg_progress
    SKIP_SPOTIFY_PAUSE_ON_STOP=1
    # 先杀静音垫 / 桥接守护与常驻 Spotify 路由守护 (它们持有或打开了音频 FIFO, 不杀会挡住下面"关 fd 3 → 总线读 EOF"的退出路径)
    [ -n "$FILL_PID" ] && term_kill "$FILL_PID"
    [ -n "${BRIDGE_PID:-}" ] && term_kill "$BRIDGE_PID"
    [ -n "${EQ_RESYNC_PID:-}" ] && kill "$EQ_RESYNC_PID" 2>/dev/null || true
    [ -n "${SPOTIFY_ROUTER_PID:-}" ] && term_kill "$SPOTIFY_ROUTER_PID"
    rm -f "$GAP_FLAG" "$IDLE_FLAG" "$SPOTIFY_ACTIVE_FLAG" "$SPOTIFY_RESTART_FLAG" "$SPOTIFY_STREAMING_FLAG"
    # 先关音频 FIFO fd: 这是唯一写者时, 总线 ffmpeg 立即读到 EOF 退出 (不关闭 fd 4 以免 SIGTERM 打断 read -u 4 时触发 Bash 5.2 释放 buffered_fds 崩溃)
    exec 3>&- 2>/dev/null || true
    stop_source
    term_kill "$BUS_PID"
    remove_fifo_silent "$ACTIVE_FIFO"
    remove_fifo_silent "$NEXT_FIFO"
    remove_fifo_silent "$DECK_SP_FIFO"
    rm -f "$AUDIO_FIFO" "$BRIDGE_SOCK"
}
trap cleanup EXIT
trap 'exit 143' TERM INT

# 启动时检查当前在线听众数及是否有保存的断点进度
if [ -r "$LISTENERS_FILE" ]; then
    _init_listeners=$(tr -d '[:space:]' < "$LISTENERS_FILE" 2>/dev/null || echo "")
    if [ "$_init_listeners" = "0" ]; then
        PAUSED_BY_IDLE=1
        touch "$IDLE_FLAG" 2>/dev/null || true
        log "启动检测: 当前在线听众 0 人, 进入待机暂停模式 (有人收听立即恢复)"
    fi
fi
_rsrc=""
if [ -s "$RESUME_STATE_FILE" ]; then
    _rsrc="$RESUME_STATE_FILE"
elif [ -s "$RESUME_CHECKPOINT_FILE" ]; then
    _rsrc="$RESUME_CHECKPOINT_FILE"
fi
if [ -n "$_rsrc" ]; then
    IFS='|' read -r _f1 _f2 _f3 _f4 _f5 _f6 _f7 < "$_rsrc"
    rm -f "$RESUME_STATE_FILE" "$RESUME_CHECKPOINT_FILE" 2>/dev/null || true
    _rname=""; _rfile=""; _rsec=0; _rts=0; _rpaused=0
    if [ -n "${_f5:-}" ]; then
        _rname="$_f1"; _rfile="$_f3"; _rsec="${_f5:-0}"; _rts="${_f6:-0}"; _rpaused="${_f7:-0}"
    else
        _rname="$_f1"; _rfile="$_f2"; _rsec="${_f3:-0}"; _rts="${_f4:-0}"; _rpaused=0
    fi
    _now_ts=$(date +%s)
    if [ -n "${_rsec:-}" ] && [ "${_rsec:-0}" -gt 0 ] 2>/dev/null; then
        if [ "$_rpaused" = "1" ] || [ $((_now_ts - ${_rts:-0})) -le 600 ] 2>/dev/null; then
            STARTUP_SS=$(format_hms "$_rsec")
            PAUSED_SS="$_rsec"
            STARTUP_RESUME_FILE="$_rfile"
            log "启动断点恢复: 检测到 ${_rname} 断点 $(format_hms "$_rsec") (paused=$_rpaused)"
        fi
    fi
fi

# 启动默认音源: 上次关机前的音源 (文件已不可读 / 首次运行 → spotify)
START_MODE="spotify"; START_ARG=""; START_ORDER="shuffle"; START_IDX=0
if [ -s "$LAST_SOURCE" ]; then
    IFS='|' read -r lname ldir lfile lorder lidx < "$LAST_SOURCE"
    case "$lname" in
        file)    [ -r "${lfile:-}" ] && { START_MODE="file"; START_ARG="$lfile"; } ;;
        folder)  [ -d "${ldir:-}" ]  && { START_MODE="folder"; START_ARG="$ldir"; START_ORDER="${lorder:-shuffle}"; } ;;
        netease) [ -n "${ldir:-}" ]  && { START_MODE="netease"; START_ARG="$ldir";
                                          START_ORDER="${lorder:-seq}"; START_IDX="${lidx:-0}"; } ;;
        soundcloud) [ -n "${ldir:-}" ] && { START_MODE="soundcloud"; START_ARG="$ldir";
                                            START_ORDER="${lorder:-seq}"; START_IDX="${lidx:-0}"; } ;;
        bilibili) [ -n "${ldir:-}" ] && { START_MODE="bilibili"; START_ARG="$ldir";
                                          START_ORDER="${lorder:-seq}"; START_IDX="${lidx:-0}"; } ;;
        youtube)  [ -n "${ldir:-}" ] && { START_MODE="youtube"; START_ARG="$ldir";
                                          START_ORDER="${lorder:-seq}"; START_IDX="${lidx:-0}"; } ;;
        bandcamp) [ -n "${ldir:-}" ] && { START_MODE="bandcamp"; START_ARG="$ldir";
                                          START_ORDER="${lorder:-loop}"; START_IDX="${lidx:-0}"; } ;;
        xiaoyuzhou) [ -n "${ldir:-}" ] && { START_MODE="xiaoyuzhou"; START_ARG="$ldir";
                                            START_ORDER="${lorder:-loop}"; START_IDX="${lidx:-0}"; } ;;
        qqmusic)    [ -n "${ldir:-}" ] && { START_MODE="qqmusic"; START_ARG="$ldir";
                                            START_ORDER="${lorder:-loop}"; START_IDX="${lidx:-0}"; } ;;
        xiaohongshu) [ -n "${ldir:-}" ] && { START_MODE="xiaohongshu"; START_ARG="$ldir";
                                             START_ORDER="${lorder:-repeat}"; START_IDX="${lidx:-0}"; } ;;
        playlist)   [ -n "${ldir:-}" ] && { START_MODE="playlist"; START_ARG="$ldir";
                                            START_ORDER="${lorder:-loop}"; START_IDX="${lidx:-0}"; } ;;
    esac
fi
case "$START_MODE" in
    spotify) start_spotify ;;
    file)    start_file "$START_ARG" ;;
    folder)  start_folder "$START_ARG" "$START_ORDER" || start_spotify ;;
    netease)
        ctx="${START_ARG%%:*}"; cid=""
        case "$ctx" in playlist|album|podcast|program|song) cid="${START_ARG#*:}" ;; esac
        idx="$START_IDX"
        [ "$START_ORDER" = "shuffle" ] && idx=0    # shuffle 重启重洗, 位置无意义 (与 folder 一致)
        [ "$ctx" = "fm" ] && idx=0                 # fm 列表一次性, 重取从头
        [ "$ctx" = "program" ] || [ "$ctx" = "song" ] && idx=0            # 单集/单曲重启从头
        start_netease "$ctx" "$cid" "$START_ORDER" "$idx" || start_spotify
        ;;   # search/podcast-search: 服务重启(/run 未丢)缓存仍在→正常恢复; VPS 重启缓存丢→取列表失败→spotify, 优雅降级
    soundcloud)
        ctx="${START_ARG%%:*}"; cid=""
        case "$ctx" in likes|playlist|track) cid="${START_ARG#*:}" ;; esac
        idx="$START_IDX"
        [ "$START_ORDER" = "shuffle" ] && idx=0    # shuffle 重启重洗, 位置无意义
        [ "$ctx" = "track" ] && idx=0              # 单曲重启从头
        # 启动时取不到列表 → 回落 spotify (此时无旧列表无从"连跳", 优雅降级同 netease 语义)
        start_soundcloud "$ctx" "$cid" "$START_ORDER" "$idx" || start_spotify
        ;;   # search: 同 netease — /run 缓存丢 → 取列表失败 → spotify
    bilibili)
        ctx="${START_ARG%%:*}"; cid=""
        case "$ctx" in video|fav|season) cid="${START_ARG#*:}" ;; esac
        idx="$START_IDX"
        [ "$START_ORDER" = "shuffle" ] && idx=0
        [ "$ctx" = "video" ] && idx=0
        start_bilibili "$ctx" "$cid" "$START_ORDER" "$idx" || start_spotify
        ;;
    youtube)
        ctx="${START_ARG%%:*}"; cid=""
        case "$ctx" in video|playlist) cid="${START_ARG#*:}" ;; esac
        idx="$START_IDX"
        [ "$START_ORDER" = "shuffle" ] && idx=0
        [ "$ctx" = "video" ] && idx=0
        start_youtube "$ctx" "$cid" "$START_ORDER" "$idx" || start_spotify
        ;;
    bandcamp)
        ctx="${START_ARG%%:*}"; cid=""
        case "$ctx" in track|album|artist|search) cid="${START_ARG#*:}" ;; esac
        idx="$START_IDX"
        [ "$START_ORDER" = "shuffle" ] && idx=0
        [ "$ctx" = "track" ] && idx=0
        start_bandcamp "$ctx" "$cid" "$START_ORDER" "$idx" || start_spotify
        ;;
    xiaoyuzhou)
        ctx="${START_ARG%%:*}"; cid=""
        case "$ctx" in episode|podcast|search) cid="${START_ARG#*:}" ;; esac
        idx="$START_IDX"
        [ "$START_ORDER" = "shuffle" ] && idx=0
        [ "$ctx" = "episode" ] && idx=0
        start_xiaoyuzhou "$ctx" "$cid" "$START_ORDER" "$idx" || start_spotify
        ;;
    qqmusic)
        ctx="${START_ARG%%:*}"; cid=""
        case "$ctx" in song|playlist|album|singer|toplist) cid="${START_ARG#*:}" ;; esac
        idx="$START_IDX"
        [ "$START_ORDER" = "shuffle" ] && idx=0
        [ "$ctx" = "song" ] && idx=0
        start_qqmusic "$ctx" "$cid" "$START_ORDER" "$idx" || start_spotify
        ;;
    xiaohongshu)
        ctx="${START_ARG%%:*}"; cid=""
        case "$ctx" in video|user) cid="${START_ARG#*:}" ;; esac
        idx="$START_IDX"
        [ "$START_ORDER" = "shuffle" ] && idx=0
        [ "$ctx" = "video" ] && idx=0
        start_xiaohongshu "$ctx" "$cid" "$START_ORDER" "$idx" || start_spotify
        ;;
    playlist)
        idx="$START_IDX"
        [ "$START_ORDER" = "shuffle" ] && idx=0
        start_playlist "$START_ARG" "$START_ORDER" "$idx" || start_spotify
        ;;
esac

# 音源死亡判定: 自然播完 (rc=0) 与被杀/崩溃 (rc!=0) 分开处理
FAIL_COUNT=0
LAST_START=$(date +%s)

while true; do
    # 总线死 → 整链退出 (空闲 300s 被 MediaMTX 断开也走此路, 同旧设计)
    kill -0 "$BUS_PID" 2>/dev/null || exit 0

    if [ "$BRIDGE_ENABLED" = 1 ]; then
        if [ -z "${BRIDGE_PID:-}" ] || ! kill -0 "$BRIDGE_PID" 2>/dev/null; then
            log "检测到 radio-bridge 意外退出, 正在重启..."
            start_bridge
            if [ "$SRC_NAME" = "spotify" ]; then
                bridge_json_send "cmd=activate_spotify" "fifo=$DECK_SP_FIFO"
            fi
        fi
    fi

    if [ -x /usr/local/bin/radio-spotify-router ]; then
        if [ -z "${SPOTIFY_ROUTER_PID:-}" ] || ! kill -0 "$SPOTIFY_ROUTER_PID" 2>/dev/null; then
            start_spotify_router
        fi
    fi

    # 监控备用卡座预载进程: 自然提前解码完则发 eof 保留缓冲待提升; 异常退出则静默跳过尝试再下一首
    if [ -n "${NEXT_PID:-}" ] && ! kill -0 "$NEXT_PID" 2>/dev/null; then
        wait "$NEXT_PID"; _nrc=$?
        NEXT_PID=""
        if [ "$_nrc" -eq 0 ]; then
            NEXT_EOF=1
            bridge_json_send "cmd=eof" "deck=$NEXT_DECK" "gen=$NEXT_GEN" "reason=natural"
        else
            log "预载曲目失败 (rc=$_nrc, $NEXT_SRC #$((NEXT_IDX + 1))), 静默取消并尝试跳过"
            _bad_idx="$NEXT_IDX"
            cancel_precue
            PRECUE_TRIED=$((PRECUE_TRIED + 1))
            PRECUE_SKIP_IDX="$_bad_idx"
        fi
    fi

    # 检查 radio-bridge 是否已在精确 Downbeat 样本点自动提升预载卡座
    if [ "$BRIDGE_ENABLED" = 1 ] && [ "${NEXT_READY:-0}" = 1 ] && [ "${NEXT_GEN:-0}" -gt 0 ] 2>/dev/null && [ -s "$BRIDGE_STATE" ]; then
        _ap_gen="$(python3 -c 'import json,sys; d=json.load(open(sys.argv[1],encoding="utf-8")); print(int(d.get("auto_promoted_gen") or 0))' "$BRIDGE_STATE" 2>/dev/null || echo 0)"
        if [ "$_ap_gen" = "$NEXT_GEN" ]; then
            if promote_precue "natural" "ack"; then
                FAIL_COUNT=0
                LAST_START=$(date +%s)
                SKIP_PENDING=0
                continue
            fi
        fi
    fi

    # 若当前曲目处于 DeckSpool 离线高速抽干后播放阶段: 播空后才推进下一首
    if [ "$BRIDGE_ENABLED" = 1 ] && [ "${ACTIVE_SPOOL_PLAYING:-0}" = 1 ] && [ -z "${SRC_PID:-}" ]; then
        _sp_drained="$(python3 -c '
import json, sys, time
p, ag = sys.argv[1], int(sys.argv[2] or 0)
try:
    st = json.load(open(p, encoding="utf-8"))
    if (time.time() - float(st.get("ts") or 0)) > 5.0:
        print("0"); sys.exit(0)
    cur_ag = int(st.get("active_gen") or 0)
    if cur_ag != ag:
        print("1"); sys.exit(0)
    print("1" if st.get("active_eof_drained") else "0")
except Exception:
    print("0")
' "$BRIDGE_STATE" "$ACTIVE_GEN" 2>/dev/null || echo 0)"
        if [ "$_sp_drained" = "1" ]; then
            ACTIVE_SPOOL_PLAYING=0
            if [ "${NEXT_READY:-0}" = 1 ] && [ "$NEXT_SRC" = "$SRC_NAME" ] && [ "${PAUSED_BY_IDLE:-0}" = 0 ]; then
                if promote_precue "natural"; then
                    FAIL_COUNT=0
                    LAST_START=$(date +%s)
                    SKIP_PENDING=0
                    continue
                fi
            fi
            FAIL_COUNT=0
            LAUNCH_REASON="natural"
            case "$SRC_NAME" in
                file) start_file "$SRC_FILE" ;;
                folder) advance_folder ;;
                netease) advance_netease ;;
                soundcloud) advance_soundcloud ;;
                bilibili) advance_bilibili ;;
                youtube) advance_youtube ;;
                bandcamp) advance_bandcamp ;;
                xiaoyuzhou) advance_xiaoyuzhou ;;
                qqmusic) advance_qqmusic ;;
                xiaohongshu) advance_xiaohongshu ;;
                playlist) advance_playlist ;;
            esac
            LAST_START=$(date +%s)
            SKIP_PENDING=0
            continue
        fi
    fi

    # 音源退出 → 若处于 DJ Spool 且仍有充足剩余时长则挂起等待样本级精准提升; 否则提升预载卡座/前进下一首
    if [ -n "$SRC_PID" ] && ! kill -0 "$SRC_PID" 2>/dev/null; then
        wait "$SRC_PID"; rc=$?
        SRC_PID=""
        if [ "$BRIDGE_ENABLED" = 1 ]; then
            bridge_json_send "cmd=eof" "deck=$ACTIVE_DECK" "gen=$ACTIVE_GEN" "reason=$([ "$SKIP_PENDING" = 1 ] && echo skip || echo natural)"
            if [ "$rc" -eq 0 ] && [ "$SKIP_PENDING" = 0 ] && [ "$BRIDGE_MODE" = "dj" ] && [ "${PAUSED_BY_IDLE:-0}" = 0 ]; then
                _sp_try=0
                _sp_hold="0"
                while [ "$_sp_try" -lt 5 ]; do
                    sleep 0.08
                    _sp_hold="$(python3 -c '
import json, sys, time
p, ag = sys.argv[1], int(sys.argv[2] or 0)
try:
    st = json.load(open(p, encoding="utf-8"))
    if int(st.get("active_gen") or 0) != ag:
        print("0"); sys.exit(0)
    if st.get("active_eof_drained"):
        print("0"); sys.exit(0)
    rem = st.get("active_rem_sec")
    buf = st.get("active_buf_sec")
    rem_v = float(rem) if rem is not None else 0.0
    buf_v = float(buf) if buf is not None else 0.0
    if rem_v > 2.0 or buf_v > 2.0:
        print("1")
    elif not st.get("active_eof"):
        print("WAIT")
    else:
        print("0")
except Exception:
    print("WAIT")
' "$BRIDGE_STATE" "$ACTIVE_GEN" 2>/dev/null || echo 0)"
                    [ "$_sp_hold" != "WAIT" ] && break
                    _sp_try=$((_sp_try + 1))
                done
                if [ "$_sp_hold" = "1" ]; then
                    ACTIVE_SPOOL_PLAYING=1
                    FAIL_COUNT=0
                    log "音源解码已完成入卷 ($SRC_NAME), 进入 DeckSpool 精准播控等待"
                    continue
                fi
            fi
        else
            touch "$GAP_FLAG" 2>/dev/null   # 静音垫: 自然播完/skip/崩溃的空窗也覆盖
        fi
        now=$(date +%s)
        if [ "$rc" -eq 0 ]; then
            # 自然播完: 无论时长都不算失败 (短曲目/jingle 合法)
            FAIL_COUNT=0
        elif [ "$SKIP_PENDING" = 1 ]; then
            # skip 杀的: 不计连败 (SKIP_PENDING 传递给 advance_* 以在 repeat 模式前进下一首)
            FAIL_COUNT=0
        elif [ $((now - LAST_START)) -lt 10 ]; then
            FAIL_COUNT=$((FAIL_COUNT + 1))
        else
            FAIL_COUNT=0
        fi

        # 仅 8s 内非自然异常退出保留 IN_SEEK 走断点重试；自然结束/切歌/超时一律先清零以便正常进入 promote_precue
        if [ "$rc" -eq 0 ] || [ "$SKIP_PENDING" = 1 ] || [ $((now - ${SEEK_TIME:-0})) -gt 8 ]; then
            IN_SEEK=0
            SEEK_RETRY_SS=""
            SEEK_RETRIED_ONCE=0
        fi

        # 若当前是自然结束或 skip 且预载卡座已就绪，直接无缝提升！
        if [ "$BRIDGE_ENABLED" = 1 ] && [ "${IN_SEEK:-0}" = 0 ] && [ "${PAUSED_BY_IDLE:-0}" = 0 ] && [ "${NEXT_READY:-0}" = 1 ] && [ "$NEXT_SRC" = "$SRC_NAME" ]; then
            if [ "$rc" -eq 0 ] || [ "$SKIP_PENDING" = 1 ]; then
                _pr="natural"
                [ "$SKIP_PENDING" = 1 ] && _pr="skip"
                if promote_precue "$_pr"; then
                    FAIL_COUNT=0
                    LAST_START=$(date +%s)
                    SKIP_PENDING=0
                    continue
                fi
            fi
        fi

        # 快进/断点续播保护: 仅当非自然播完(rc!=0)、非切歌(SKIP_PENDING=0)且非待机挂起、
        # 且在 8 秒内退出时触发; 优先携带原断点重试一次防瞬时网络抖动，二次仍失败再回退重头播当前曲目。
        if [ "${IN_SEEK:-0}" = 1 ] && [ "$SKIP_PENDING" = 0 ] && [ "${PAUSED_BY_IDLE:-0}" = 0 ] && [ "$rc" -ne 0 ] && [ $(( $(date +%s) - ${SEEK_TIME:-0} )) -le 8 ]; then
            _retry_ss=""
            if [ -n "${SEEK_RETRY_SS:-}" ] && [ "${SEEK_RETRIED_ONCE:-0}" = 0 ]; then
                SEEK_RETRIED_ONCE=1
                SEEK_TIME=$(date +%s)
                _retry_ss="$SEEK_RETRY_SS"
                log "音源 ($SRC_NAME) 断点/快进启动异常 (rc=$rc, <8s 退出), 0.5s 后携带原时点 $_retry_ss 重试一次"
                sleep 0.5
            else
                IN_SEEK=0
                SEEK_RETRY_SS=""
                SEEK_RETRIED_ONCE=0
                log "音源 ($SRC_NAME) 断点/快进重试仍失败 (rc=$rc), 回退从头播当前曲目而非跳曲"
            fi
            FAIL_COUNT=0
            LAST_START=$(date +%s)
            case "$SRC_NAME" in
                file) start_file "$SRC_FILE" "$_retry_ss" ;;
                folder) start_track "$_retry_ss" ;;
                netease) start_netease_track "$_retry_ss" ;;
                soundcloud) start_soundcloud_track "$_retry_ss" ;;
                bilibili) start_bilibili_track "$_retry_ss" ;;
                youtube) start_youtube_track "$_retry_ss" ;;
                bandcamp) start_bandcamp_track "$_retry_ss" ;;
                xiaoyuzhou) start_xiaoyuzhou_track "$_retry_ss" ;;
                qqmusic) start_qqmusic_track "$_retry_ss" ;;
                xiaohongshu) start_xiaohongshu_track "$_retry_ss" ;;
                playlist) start_playlist_track "$_retry_ss" ;;
            esac
            SKIP_PENDING=0
            continue
        fi
        IN_SEEK=0
        SEEK_RETRY_SS=""
        SEEK_RETRIED_ONCE=0

        if [ "$SKIP_PENDING" = 1 ]; then
            LAUNCH_REASON="skip"
        else
            LAUNCH_REASON="natural"
        fi
        if [ "$SRC_NAME" = "file" ]; then
            clear_resume_checkpoint
            if [ "$FAIL_COUNT" -ge 3 ]; then
                log "file 连续 3 次 <10s 崩溃 ($SRC_FILE), 回落 spotify"
                FAIL_COUNT=0
                LAST_START=$(date +%s)
                start_spotify
            else
                LAST_START=$(date +%s)
                start_file "$SRC_FILE"
            fi
        elif [ "$SRC_NAME" = "folder" ]; then
            if [ "$FAIL_COUNT" -ge 3 ]; then
                # 连续 3 首 <10s 崩溃: 目录内容疑似损坏, 回落 spotify (不动总线, 听众无感)
                log "folder 连续 3 首曲目 <10s 崩溃, 目录内容疑似损坏, 回落 spotify"
                FAIL_COUNT=0
                LAST_START=$(date +%s)
                start_spotify
            else
                LAST_START=$(date +%s)
                advance_folder
            fi
        elif [ "$SRC_NAME" = "netease" ]; then
            # 快速失败 (典型: VIP 曲无权 exit 22; 也含下架/试听/CDN 拒) 不回落 spotify (2026-09-13 需求):
            # 一律前进下一首保持 netease; cookie 失效的表现从"连跳后回落"改为"无限连跳",
            # 每 10 连败打一条诊断日志 (journalctl 可见), 平时不刷屏
            if [ "$FAIL_COUNT" -gt 0 ] && [ $((FAIL_COUNT % 10)) -eq 0 ]; then
                log "netease 已连续 $FAIL_COUNT 首曲目 <10s 失败 (疑似 cookie 失效/接口异常/歌全 VIP), 继续跳歌保持 netease 音源"
            fi
            LAST_START=$(date +%s)
            advance_netease
        elif [ "$SRC_NAME" = "soundcloud" ]; then
            # 与 netease 2026-09-13 设计对称 (2026-09-15 用户决策): 曲目级快速失败
            # (典型: SNIP 试听/BLOCK exit 22) 与系统级 API 失败 (exit 23) 都不回落 spotify,
            # 一律前进保持 soundcloud。区别: helper 的 API 失败路径自带 sleep 15 (自限速),
            # 运行时长 ≥10s → FAIL_COUNT 归零, 每 10 连败日志不会触发 — 系统级失败由 helper
            # 每次一条 journal 自报 (radioctl soundcloud status / 面板徽章可查), 这里不再刷屏
            if [ "$FAIL_COUNT" -gt 0 ] && [ $((FAIL_COUNT % 10)) -eq 0 ]; then
                log "soundcloud 已连续 $FAIL_COUNT 首曲目 <10s 失败 (SNIP/BLOCK 密集), 继续跳歌保持 soundcloud 音源"
            fi
            LAST_START=$(date +%s)
            advance_soundcloud
        elif [ "$SRC_NAME" = "bilibili" ]; then
            if [ "$FAIL_COUNT" -gt 0 ] && [ $((FAIL_COUNT % 10)) -eq 0 ]; then
                log "bilibili 已连续 $FAIL_COUNT 首曲目 <10s 失败, 继续跳歌保持 bilibili 音源"
            fi
            LAST_START=$(date +%s)
            advance_bilibili
        elif [ "$SRC_NAME" = "youtube" ]; then
            if [ "$FAIL_COUNT" -gt 0 ] && [ $((FAIL_COUNT % 10)) -eq 0 ]; then
                log "youtube 已连续 $FAIL_COUNT 首曲目 <10s 失败, 继续跳歌保持 youtube 音源"
            fi
            LAST_START=$(date +%s)
            advance_youtube
        elif [ "$SRC_NAME" = "bandcamp" ]; then
            if [ "$FAIL_COUNT" -gt 0 ] && [ $((FAIL_COUNT % 10)) -eq 0 ]; then
                log "bandcamp 已连续 $FAIL_COUNT 首曲目 <10s 失败, 继续跳歌保持 bandcamp 音源"
            fi
            LAST_START=$(date +%s)
            advance_bandcamp
        elif [ "$SRC_NAME" = "xiaoyuzhou" ]; then
            if [ "$FAIL_COUNT" -gt 0 ] && [ $((FAIL_COUNT % 10)) -eq 0 ]; then
                log "xiaoyuzhou 已连续 $FAIL_COUNT 集 <10s 失败, 继续跳曲保持 xiaoyuzhou 音源"
            fi
            LAST_START=$(date +%s)
            advance_xiaoyuzhou
        elif [ "$SRC_NAME" = "qqmusic" ]; then
            if [ "$FAIL_COUNT" -gt 0 ] && [ $((FAIL_COUNT % 10)) -eq 0 ]; then
                log "qqmusic 已连续 $FAIL_COUNT 首曲目 <10s 失败 (VIP/地区受限或凭据失效), 继续跳歌保持 qqmusic 音源"
            fi
            LAST_START=$(date +%s)
            advance_qqmusic
        elif [ "$SRC_NAME" = "xiaohongshu" ]; then
            if [ "$FAIL_COUNT" -gt 0 ] && [ $((FAIL_COUNT % 10)) -eq 0 ]; then
                log "xiaohongshu 已连续 $FAIL_COUNT 个视频 <10s 失败 (失效/受限或需 Cookie), 继续跳曲保持 xiaohongshu 音源"
            fi
            LAST_START=$(date +%s)
            advance_xiaohongshu
        elif [ "$SRC_NAME" = "playlist" ]; then
            if [ "$FAIL_COUNT" -gt 0 ] && [ $((FAIL_COUNT % 10)) -eq 0 ]; then
                log "playlist 已连续 $FAIL_COUNT 首曲目 <10s 失败, 继续跳歌保持 playlist 音源"
            fi
            LAST_START=$(date +%s)
            advance_playlist
        else
            if [ "$FAIL_COUNT" -ge 3 ]; then
                log "音源连续快速失败 3 次, 整链退出交 systemd 重启"
                exit 0
            fi
            log "音源 '$SRC_NAME' 意外退出, 回落到 spotify"
            sleep 1
            LAST_START=$(date +%s)
            start_spotify
        fi
        SKIP_PENDING=0
        LAUNCH_REASON="natural"
    fi

    # 命令轮询, 0.3s 节拍 (缩短曲目切换检测延迟, 保证 FIFO 缓冲能盖住间隙)
    if [ "$HAVE_CMD" = 1 ]; then
        if IFS= read -r -t 0.3 -u 4 line; then
            CMD_NOTE=""; LOG_LAST=""; INTERNAL_CMD=0
            if handle_cmd "$line"; then
                if [ "${INTERNAL_CMD:-0}" = 0 ]; then
                    # 成功: 结果文本 = 本次命令触发的最后一条日志 (start_* 的 source=.. / [..] n/m: ..),
                    # 无新日志 (skip 等) → 用内存变量附当前状态
                    if [ -n "$LOG_LAST" ]; then
                        write_cmd_result OK "$LOG_LAST"
                    else
                        write_cmd_result OK "已受理 ($SRC_NAME $((PLAY_IDX + 1))/${#PLAYLIST[@]}: ${SRC_FILE:-无})"
                    fi
                    LAST_START=$(date +%s)
                fi
            else
                if [ "${INTERNAL_CMD:-0}" = 0 ]; then
                    write_cmd_result FAIL "${CMD_NOTE:-$line}"
                    LAST_START=$(date +%s)
                fi
            fi
        fi
    else
        sleep 0.3
    fi

    # 在线听众状态水平校验兜底 (配合 cmd.fifo 边沿触发): 0 人即停, >0 人即复
    _loop_now=$(date +%s)
    if [ "${_loop_now:-0}" != "${_LAST_IDLE_CHK_TS:-0}" ]; then
        _LAST_IDLE_CHK_TS="$_loop_now"
        maybe_precue_next || true
        if [ -s "$LISTENERS_FILE" ]; then
            _lcnt=$(tr -d '[:space:]' < "$LISTENERS_FILE" 2>/dev/null || echo "")
            if [ "$_lcnt" = "0" ] && [ "${PAUSED_BY_IDLE:-0}" = 0 ]; then
                handle_cmd "idle-pause" || true
            elif [ -n "$_lcnt" ] && [ "$_lcnt" != "0" ] && [ "$_lcnt" -gt 0 ] 2>/dev/null && [ "${PAUSED_BY_IDLE:-0}" = 1 ]; then
                handle_cmd "idle-resume" || true
            fi
        fi

        # Spotify 唤醒活性巡检: 若唤醒 8~30s 后既无活跃流也无播放事件且有有效快照，自动快照重建兜底
        if [ "$SRC_NAME" = "spotify" ] && [ "${PAUSED_BY_IDLE:-0}" = 0 ] && [ ! -e "$IDLE_FLAG" ] \
           && [ "${LAST_SPOTIFY_RESUME_TS:-0}" -gt 0 ] && [ "${SPOTIFY_RESUME_RETRIED:-0}" = 0 ]; then
            _sp_elapsed=$((_loop_now - LAST_SPOTIFY_RESUME_TS))
            if [ "$_sp_elapsed" -ge 8 ] && [ "$_sp_elapsed" -le 30 ]; then
                _sp_watch_rc=0
                python3 -c '
import json, os, sys
sflag, pfile, rfile, rts_s = sys.argv[1:5]
rts = float(rts_s or 0)
try:
    if os.path.exists(sflag) and os.stat(sflag).st_mtime >= rts:
        sys.exit(0)
except OSError:
    pass
try:
    if os.path.exists(pfile):
        with open(pfile, "r", encoding="utf-8") as f:
            pos = json.load(f) or {}
        if pos.get("playing") is True and float(pos.get("ts") or 0) >= rts:
            sys.exit(0)
except Exception:
    pass
try:
    with open(rfile, "r", encoding="utf-8") as f:
        snap = json.load(f) or {}
except Exception:
    sys.exit(0)
if not (snap.get("track_uri") or snap.get("context_uri")):
    sys.exit(0)
if snap.get("paused_by_idle"):
    sys.exit(10)
if not snap.get("resume_skipped"):
    res_ts = float(snap.get("resumed_at_ts") or snap.get("resumed_at") or 0)
    if res_ts >= (rts - 2.0):
        sys.exit(10)
sys.exit(0)
' "$SPOTIFY_STREAMING_FLAG" "$SPOTIFY_POS_FILE" "$CACHE_DIR/spotify_resume.json" "$LAST_SPOTIFY_RESUME_TS" >/dev/null 2>&1 || _sp_watch_rc=$?
                SPOTIFY_RESUME_RETRIED=1
                if [ "$_sp_watch_rc" -eq 10 ]; then
                    log "检测到 Spotify 唤醒 ${_sp_elapsed}s 后仍未出声, 触发快照兜底重建..."
                    touch "$GAP_FLAG" 2>/dev/null || true
                    if [ -x "$SPOTIFY_HELPER" ]; then
                        (
                            out=$("$SPOTIFY_HELPER" idle-resume --force-snapshot 2>&1)
                            rc=$?
                            [ -n "$out" ] && echo "radiod: [spotify-watchdog-recover rc=$rc] $out"
                            if [ "$rc" -eq 25 ] && [ ! -e "$IDLE_FLAG" ] && [ -p "$CMD_FIFO" ]; then
                                printf 'spotify-reconnect\n' > "$CMD_FIFO" 2>/dev/null || true
                            fi
                        ) 3>&- 4>&- &
                    fi
                fi
            fi
        fi
    fi
done

# 说明:
# - 切换/切歌瞬间总线 ffmpeg 与听众的 RTSP/HLS/WebRTC 连接保持:
#   脚本自持 FIFO 写端 + 64KB FIFO 缓冲 (~0.7s) 吸收换曲间隙 → 听众无感
# - spotify 空闲 (没人放歌) 无 PCM → 300s 后 MediaMTX readTimeout 断开发布者 →
#   总线 ffmpeg 退出 → 整链退出 → systemd 重拉, 与原设计一致; 文件/文件夹音源持续出帧, 无此循环
# - folder 每轮结束重扫目录: 运行中 scp 新文件进来, 下一轮自动进 rotation
# - 音频 FIFO 在 PrivateTmp, 仅本服务命名空间内可见; 命令 FIFO 在共享 /run/radiod 供 radioctl 写
