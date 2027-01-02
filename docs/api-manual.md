# VPS Radio (JAM) HTTP API 手册

> 适用服务：`radio-admin`（监听 `127.0.0.1:8811`，生产环境经 Caddy 反向代理对外暴露）。  
> 关联文档：[README.md](../README.md) · [radio-runbook.md](../radio-runbook.md)

---

## 1. 基础接入与认证机制

### 1.1 访问基址

| 访问路径 | 说明 | 认证要求 |
|----------|------|----------|
| `https://<域名>/np*` | 公开收听端只读状态与听众基础控制接口 | 免鉴权（带全局冷却频控） |
| `https://<域名>/admin/*` | 管理面板与管理 API（Caddy 会剥离 `/admin` 前缀） | **外层 Caddy `basic_auth` + 内层 `Authorization: Bearer <admin_token>`** |
| `http://127.0.0.1:8811/*` | 本机直连后端调试端口（无 `/admin` 前缀） | 除 `/np*` 外均需携带 `Authorization: Bearer <admin_token>` |

> **提示**：下文中管理接口路径均按后端真实路径书写（如 `/api/logs`）。通过公网 Caddy 访问时请加上 `/admin` 前缀（即 `/admin/api/logs`）。

### 1.2 操作者身份识别与审计透传头

为准确追踪“**谁在什么时候做了什么**”（如切歌、换源、调音量、删库），服务端按以下优先级提取操作者身份：

1. **Caddy Basic Auth 用户透传（推荐用于多管理员账号）**：  
   在 Caddyfile 的 `handle /admin/*` 块中配置：
   ```caddy
   header_up X-Remote-User {http.auth.user.id}
   ```
   后端会读取 `X-Remote-User` 作为登录管理员标识；若公开端 `/np/*` 伪造携带该请求头，会被服务端**强制忽略**。
2. **显式操作者标识**：请求头 `X-Actor: <name>` 或 JSON 请求体字段 `"actor": "<name>"`。
   - 当同时存在 `X-Remote-User`（例如 `alice`）和不同的 `X-Actor`（例如 `bot`）时，记录为 `alice(bot)`。
   - 若管理接口均未提供 `X-Remote-User` 与 `X-Actor`，自动回落为 `admin@<client_ip>`。
3. **听众客户端标识**：URL 查询参数 `?cid=<uuid>`、请求头 `X-Client-Id` 或 JSON 请求体字段 `"cid"`。
   - 公开听众端点（`/np/skip`、`/np/preset`、`/np/forward`）优先识别为 `listener:<cid前8位>`（若同时带 `X-Actor`/`body.actor`，则为 `listener:<actor>(<cid前8位>)`）；无 `cid` 时回落为 `listener:<client_ip>`。
4. **客户端 IP**：优先取 `X-Forwarded-For` 首段，其次取 TCP 来源地址 `client_address`。

---

## 2. 操作审计日志 API（Who Did What）

所有控制动作（公开听众切歌/预设/快进、管理面板指令/音量/倍速/媒体库/播放列表/登录变更、`radioctl` CLI 命令、Spotify Connect 自动接管）均持久化写入 **`/var/lib/radiod/audit.jsonl`**（可通过环境变量 `RADIOD_AUDIT_LOG` 覆盖）。

- **历史归档合并**：通过 `audit-backfill` 从 `journalctl` 回填的历史审计归档保存在只读文件 **`/var/lib/radiod/audit.history.jsonl`**（可通过环境变量 `RADIOD_AUDIT_HISTORY_LOG` 覆盖）。`/api/logs`、`/api/logs/summary` 与 `radioctl logs` 会自动将历史归档与实时日志按 `id` 去重合并展示；历史记录带 `"historical": true` 标记（旧版无 `X-Remote-User` / `cid` 透传时的归因分别为 `admin(history)`、`listener(history)` 或 `spotify-connect`），且**不受**实时日志 3000 条滚动裁剪影响。
- **日志滚动机制**：实时文件 `/var/lib/radiod/audit.jsonl` 超过 **2 MiB**（`AUDIT_MAX_BYTES`）时自动原子裁剪保留最近 **3000 条**（`AUDIT_KEEP_ENTRIES`）。
- **敏感信息脱敏**：`qqmusic-login-cookie`、`spotify-auth` 等鉴权接口**绝不记录** Cookie、OAuth `code`、`client_secret` 或 `refresh_token`。

### 2.1 `GET /api/logs` — 查询操作审计日志

#### 查询参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `action` | string | — | 按动作精确过滤，支持逗号分隔多值（如 `skip,switch_source,switch_preset`） |
| `category` | string | — | 按分类过滤，支持逗号分隔多值：`playback` \| `source` \| `audio` \| `library` \| `playlist` \| `auth` \| `control` |
| `channel` | string | — | 按来源渠道过滤，支持逗号分隔多值：`public` \| `admin` \| `cli` \| `system` |
| `origin` | string | `all` | 按日志来源范围过滤：`all`（历史+实时合并）、`live`（仅实时记录）、`history`（仅 `journald` 回填历史归档） |
| `status` | string | — | 按执行结果过滤，支持逗号分隔多值：`ok` \| `rejected` \| `error` |
| `actor` | string | — | 按操作者模糊匹配（不区分大小写，匹配 `actor`、`user`、`actor_header`、`cid`、`ip`） |
| `ip` | string | — | 按客户端 IP 精确或前缀匹配（如 `203.0.113.`） |
| `cid` | string | — | 按听众 `cid` 精确或前缀匹配（如 `f47ac10b`） |
| `since` | string | — | 起始时间（含）。支持 Unix 秒数、ISO-8601（如 `2026-12-09T10:00:00Z`）或相对时长（如 `30m`、`1h`、`7d`、`2w`） |
| `until` | string | — | 结束时间（含），格式同 `since` |
| `q` | string | — | 全文关键字检索（匹配操作者、动作、命令、目标、下发指令、详情、切换前曲目 `before`、IP 等） |
| `order` | string | `desc` | 排序方式：`desc`（最新优先）或 `asc`（最早优先） |
| `limit` | int | `50` | 单页返回条数，范围 `1 ~ 500` |
| `offset` | int | `0` | 分页偏移量，`>= 0` |
| `format` | string | `json` | 输出格式：`json`（标准 JSON 分页对象）或 `jsonl`（`application/x-ndjson`，每行一条记录，便于 `jq` 流式分析） |

参数非法时返回 `400 {"error": "..."}`。

#### 常见动作与分类枚举

| `category` | 常见 `action` | 触发场景说明 |
|------------|---------------|--------------|
| `playback` | `skip`, `prev`, `forward`, `seek`, `mode` | 切下一首、上一首、快进、指定时点跳转、切换播放循环模式 |
| `source` | `switch_source`, `switch_preset` | 切换音源（Spotify / 媒体库 / 网易云 / SoundCloud / B站 / YouTube / Bandcamp / 小宇宙 / QQ音乐 / JAM 播放列表）或点击听众预设频道 |
| `audio` | `volume`, `speed`, `eq`, `bridge` | 总线实时音量倍率调整、10 段音频均衡器调节、播放倍速调整、曲目桥接模式与参数调整 |
| `library` | `library_upload`, `library_delete` | 上传本地音频至媒体库、删除媒体库文件 |
| `playlist` | `playlist_create`, `playlist_delete`, `playlist_rename`, `playlist_add`, `playlist_remove`, `playlist_move`, `playlist_reorder`, `playlist_clear`, `playlist_import` | JAM 跨源播放列表增删改排序 |
| `auth` | `netease_login`, `netease_logout`, `qqmusic_login`, `qqmusic_logout`, `bilibili_login`, `bilibili_logout`, `xiaohongshu_cookie`, `xiaohongshu_logout`, `spotify_auth` | 平台扫码/Cookie/OAuth 登录与登出（不含凭据原文） |

#### 响应示例（`200 application/json`）

```json
{
  "ok": true,
  "total": 2,
  "limit": 50,
  "offset": 0,
  "order": "desc",
  "has_more": false,
  "filters": {
    "action": ["skip"]
  },
  "entries": [
    {
      "id": "1796812345123-a1b2c3d4",
      "ts": 1796812345.123,
      "iso": "2026-12-09T10:32:25Z",
      "channel": "public",
      "actor": "listener:f47ac10b",
      "actor_detail": {
        "user": "",
        "actor_header": "",
        "cid": "f47ac10b-58cc-4372-a567-0e02b2c3d479",
        "ip": "203.0.113.42",
        "user_agent": "Mozilla/5.0 ..."
      },
      "action": "skip",
      "category": "playback",
      "target": "",
      "command": "skip",
      "args": [],
      "sent": "skip",
      "status": "ok",
      "http_status": 200,
      "detail": "",
      "before": {
        "source": "netease",
        "dir": "daily",
        "track": "186016 晴天 - 周杰伦"
      }
    }
  ]
}
```

> **`before` 字段**：在执行切歌、快进、换源、调速或调音量前，服务端快照记录当时 `source.state` 中的音源、上下文与曲目名称，可直接看出“**谁把哪一首歌切掉了**”。

---

### 2.2 `GET /api/logs/summary` — 操作统计与操作者排行

按与 `/api/logs` 相同的过滤条件聚合日志统计。

#### 额外查询参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `top` | int | `20` | `by_actor` 排行榜最多返回人数，范围 `1 ~ 100` |
| （其余过滤参数） | — | — | 支持 `action`、`category`、`channel`、`status`、`actor`、`ip`、`cid`、`since`、`until`、`q` |

#### 响应示例（`200 application/json`）

```json
{
  "ok": true,
  "total": 42,
  "filters": {
    "since": "24h"
  },
  "window": {
    "earliest_ts": 1796726000.1,
    "latest_ts": 1796812345.123
  },
  "by_action": {
    "skip": 25,
    "switch_source": 10,
    "switch_preset": 7
  },
  "by_category": {
    "playback": 25,
    "source": 17
  },
  "by_channel": {
    "public": 29,
    "admin": 10,
    "cli": 3
  },
  "by_status": {
    "ok": 39,
    "rejected": 3
  },
  "by_actor": [
    {
      "actor": "listener:f47ac10b",
      "channel": "public",
      "count": 18,
      "last_ts": 1796812345.123,
      "last_iso": "2026-12-09T10:32:25Z",
      "actions": {
        "skip": 14,
        "switch_preset": 4
      }
    }
  ]
}
```

### 2.3 常用 `curl` 排查示例

```bash
# 1. 查看最近 20 条“谁切了歌”或“谁换了音源”
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/logs?action=skip,switch_source,switch_preset&limit=20" | jq

# 2. 查看最近 24 小时所有操作，包含被冷却拦截的请求
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/logs?since=24h&limit=100" | jq

# 3. 追查某个听众 cid 或 IP 的全部操作记录
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/logs?cid=f47ac10b" | jq
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/logs?ip=203.0.113.42" | jq

# 4. 按关键词查找谁播过或切掉过特定歌曲
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/logs?q=%E6%99%B4%E5%A4%A9" | jq

# 5. 统计过去 7 天各操作者活跃排行榜
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/logs/summary?since=7d&top=10" | jq

# 6. 导出为 JSONL (NDJSON) 供本地脚本分析
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/logs?since=7d&limit=500&format=jsonl" > audit_7d.jsonl

# 7. 仅查询实时增量审计记录 / 仅查询历史归档
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/logs?origin=live&limit=20" | jq
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/logs/summary?origin=history&top=10" | jq
```

在服务器 SSH 终端也可直接使用 `radioctl logs [条数]` 快速查看最近操作记录（自动合并读取 `audit.history.jsonl` 与 `audit.jsonl`）。

---

## 3. 公开听众端点（免鉴权）

| 方法与路径 | 说明 | 请求体 / 参数 | 返回示例 / 状态码 |
|------------|------|---------------|-------------------|
| `GET /np` | 获取当前播放信息并上报听众心跳 | Query: `cid`（客户端 UUID）、`listening=1\|0`、`leave=1` | `200 {source, listeners, paused, paused_sec, resumed, speed, bridge, dj, progress, cover, preset, presets}` |
| `GET` / `POST /np/leave` | 听众离开/关闭标签页时快速缩短心跳 TTL | Query: `cid` | `200 {"ok": true}` |
| `POST /np/skip` | 听众切下一首（共享 15s 冷却） | Query `cid` 或 Header `X-Client-Id` 或 Body `{"cid","actor"}` | `200 {"ok": true, "sent": "skip"}` / `429` / `503` |
| `POST /np/preset` | 听众切换公开预设频道（共享 15s 冷却） | JSON: `{"id": "daily"\|"fm"\|"library", "cid"?, "actor"?}` | `200 {"ok": true, "sent": "..."}` / `400` / `429` |
| `POST /np/forward` | 听众快进 30 秒（共享 5s 冷却） | Query `cid` 或 Body `{"cid"?, "actor"?}` | `200 {"ok": true, "sent": "..."}` / `429` / `500` |

---

## 4. 管理面板状态与播放控制 API（需认证）

### 4.1 `GET /api/status`
返回电台完整运行态：
- 服务活性：`radiod`, `mediamtx`, `caddy`, `ncm-api`（布尔）
- 音频状态：`volume`, `speed`, `eq`（10 段均衡器开关/预设/频段增益）, `bridge`（配置与实时双卡座状态）, `paused`, `paused_sec`, `listeners`, `_now`
- 当前音源与进度：`source`（`{name, dir, file, idx, total, order, ts}`）, `progress`
- 登录与授权状态：`netease_logged_in`, `qqmusic_logged_in`, `xiaohongshu_cookie_configured`, `bilibili_cookie_configured`, `spotify_auth_ready`
- 最近一次 `radiod` 回执：`last_cmd`（`{ts, status, text}`）

### 4.2 `POST /api/command`

请求体 JSON：`{"cmd": "<命令>", "args": ["..."], "actor"?: "..."}`（`args` 通常为长度不超过 2 的字符串数组；`eq` 命令最多支持 11 个参数，如 `["bands", "6", "5", ..., "0"]` 或 `["band", "1k", "3.0"]`）。

| `cmd` | `args` 说明 | 效果 |
|-------|-------------|------|
| `skip` / `spotify-skip` | `[]` | 切到下一首 |
| `spotify-prev` | `[]` | Spotify 切回上一首 |
| `forward` / `ffwd` | `[秒数]`（可选，默认 `30`） | 当前曲目快进指定秒数 |
| `seek` | `[时点]`（`mm:ss` / `hh:mm:ss` / 秒） | 跳转到指定时点（非 Spotify） |
| `mode` | `[repeat\|loop\|seq\|shuffle]` | 切换当前列表播放模式（非 Spotify） |
| `speed` | `[倍率]`（`0.5` ~ `3.0`） | 调整播放倍速并从当前位置无缝续播 |
| `volume` | `[倍数]`（`0.1` ~ `10.0`） | 实时调整总线音量倍率 |
| `bridge` | `[mode, duration?]` 或 `[duration\|intro_skip\|self_loop\|beatmatch\|dj_order\|spotify\|trim\|loudness, val]` | 热更新曲目桥接与 AI DJ 配置（`dj\|smart\|crossfade\|dj_eq\|echo\|vinyl\|off`） |
| `eq` | `["on"\|"off"\|"reset"]`、`["preset", "<预设名>"]`、`["bands", "6,5,..."]` 或 `["band", "<0-9或频率>", "<dB>"]` | 热更新 10 段图形均衡器（无需写 `cmd.fifo`，直连 ZMQ 生效并写审计日志） |
| `spotify` | `[]` | 切换至 Spotify Connect 音源 |
| `file` | `[绝对路径, 起始时点?]` | 循环播放 `/var/lib/radiod/media` 下单个文件 |
| `folder` | `[目录路径, 模式?]` | 循环/随机播放媒体库目录 |
| `netease-playlist` / `netease-album` / `netease-podcast` / `netease-program` / `netease-song` | `[ID或分享链接/歌名, 模式?]` | 切换网易云音源（支持智能链接识别与不可播预检） |
| `netease-fm` / `netease-daily` | `[]` | 网易云私人 FM / 每日推荐 |
| `netease-play` / `netease-podcast-play` | `[0基序号, 模式?]` | 播放最近网易云单曲/播客搜索缓存中的第 N 项 |
| `soundcloud-likes` / `soundcloud-playlist` / `soundcloud-track` / `soundcloud-play` | `[用户名/ID/链接或0基序号, 模式?]` | 切换 SoundCloud 音源 |
| `bilibili-video` / `bilibili-fav` / `bilibili-season` / `bilibili-play` | `[BV/URL/ID或0基序号, 模式?]` | 切换 Bilibili 音源 |
| `youtube-smart` / `youtube-video` / `youtube-playlist` / `youtube-play` | `[URL/ID或0基序号, 模式?]` | 切换 YouTube 音源 |
| `bandcamp-smart` / `bandcamp-track` / `bandcamp-album` / `bandcamp-artist` / `bandcamp-play` | `[URL或0基序号, 模式?]` | 切换 Bandcamp 音源 |
| `xiaoyuzhou-smart` / `xiaoyuzhou-episode` / `xiaoyuzhou-podcast` / `xiaoyuzhou-play` | `[URL/ID/文案或0基序号, 模式?]` | 切换小宇宙播客音源 |
| `qqmusic-smart` / `qqmusic-song` / `qqmusic-playlist` / `qqmusic-album` / `qqmusic-singer` / `qqmusic-toplist` / `qqmusic-play` | `[URL/ID或0基序号, 模式?]` | 切换 QQ 音乐音源 |
| `playlist` | `[列表名, 模式?]` | 从头播放指定 JAM 跨源播放列表 |
| `playlist-play` | `[列表名, 0基起始下标]` | 从指定下标循环播放 JAM 列表 |

### 4.3 `POST /api/volume`, `POST /api/speed`, `POST /api/bridge`, `GET /api/eq` & `POST /api/eq`
- `POST /api/volume`：请求体 `{"volume": 1.25}`（`0.1 ~ 10.0`），通过 ZMQ 即时调节并持久化。
- `POST /api/speed`：请求体 `{"speed": 1.25}`（`0.5 ~ 3.0`），持久化倍速并无缝 `seek` 续播。
- `POST /api/bridge`：请求体支持任意子集 `{"mode": "dj|smart|crossfade|dj_eq|echo|vinyl|off", "duration": 8.0, "intro_skip": "auto|always|off", "self_loop": "auto|runway|off", "beatmatch": true, "dj_order": false, "spotify_bridge": true, "trim_silence": true, "loudness_match": true}`（`duration` 范围 `1.0 ~ 16.0`），持久化至 `/var/lib/radiod/bridge_config.json` 并经 `/run/radiod/bridge.sock` 与 `cmd.fifo` 实时热生效。完整的 AI DJ 返回字段定义与适配说明见 [第 8 章](#8-ai-dj-智能接歌引擎与-api-适配指南)。

#### `GET /api/eq` — 获取 10 段音频均衡器状态与预设列表
返回总线 10 段图形均衡器（ISO 倍频程：`31Hz`、`62Hz`、`125Hz`、`250Hz`、`500Hz`、`1kHz`、`2kHz`、`4kHz`、`8kHz`、`16kHz`）的当前配置及全部内置预设。

- **响应 `200 OK`**:
```json
{
  "enabled": true,
  "preset": "bass",
  "freqs": [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000],
  "labels": ["31Hz", "62Hz", "125Hz", "250Hz", "500Hz", "1kHz", "2kHz", "4kHz", "8kHz", "16kHz"],
  "bands": [6.0, 5.0, 4.0, 2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0],
  "min_db": -12.0,
  "max_db": 12.0,
  "presets": {
    "flat":       {"label": "平直",     "bands": [0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]},
    "bass":       {"label": "低音增强", "bands": [6.0, 5.0, 4.0, 2.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0]},
    "vocal":      {"label": "人声清晰", "bands": [-2.0, -1.0, 0.0, 2.0, 4.0, 4.0, 3.0, 1.0, 0.0, -1.0]},
    "electronic": {"label": "电子舞曲", "bands": [5.0, 4.0, 1.0, -1.0, -2.0, 0.0, 2.0, 3.0, 4.0, 4.0]},
    "rock":       {"label": "摇滚现场", "bands": [4.0, 3.0, 1.0, -1.0, -2.0, 0.0, 2.0, 4.0, 4.0, 3.0]},
    "jazz":       {"label": "爵士温暖", "bands": [3.0, 2.0, 1.0, 2.0, -1.0, -1.0, 0.0, 1.0, 2.0, 3.0]},
    "classical":  {"label": "古典厅堂", "bands": [4.0, 3.0, 2.0, 1.0, -1.0, -1.0, 0.0, 2.0, 3.0, 4.0]},
    "pop":        {"label": "流行均衡", "bands": [-1.0, 1.0, 3.0, 4.0, 2.0, 0.0, -1.0, 1.0, 2.0, 2.0]},
    "late_night": {"label": "深夜护耳", "bands": [-4.0, -2.0, 0.0, 2.0, 3.0, 2.0, 1.0, -1.0, -2.0, -4.0]}
  }
}
```

#### `POST /api/eq` — 实时调节 10 段音频均衡器
通过 FFmpeg `azmq` 滤镜（`equalizer@eq0..eq9`）对全音源（含 Spotify、媒体库与全部网络平台）及全输出流（WebRTC Opus + HLS AAC）实时生效，并持久化至 `/var/lib/radiod/bus_eq.json`（同时写审计日志与 `cmd.result`），调音期间听众不断流。

- **请求体**（支持以下任意一种或组合字段，至少需传一个有效字段）：
  - `preset` (`string`): 切换内置预设，枚举值：`flat` | `bass` | `vocal` | `electronic` | `rock` | `jazz` | `classical` | `pop` | `late_night`（未显式传 `enabled` 时自动开启 EQ）
  - `bands` (`number[10]`): 一次设置全部 10 段增益（顺序对应 `31Hz ~ 16kHz`，每项范围 `-12.0 ~ +12.0` dB，四舍五入至 1 位小数；与预设一致时自动匹配预设名，否则记为 `"custom"`）
  - `band` (`int | string`) + `gain` (`number`): 调节单个频段；`band` 支持 `0 ~ 9` 下标或频率别名（如 `"31"`、`"1k"`、`"1000"`、`"16kHz"`），`gain` 范围 `-12.0 ~ +12.0` dB
  - `freq` (`int | string`) + `gain` (`number`): 按中心频率调节单个频段（如 `{"freq": 1000, "gain": 3.5}`）
  - `enabled` (`bool`): 开启（`true`）或旁路（`false`）；旁路时总线下发全 `0.0 dB` 平直响应，但持久化保留已设定的 `bands` 曲线，再次开启立即恢复
  - `reset` (`bool`): 传 `true` 时将 10 段全部归零为 `flat` 并开启 EQ
- **响应 `200 OK`**:
  - 正常：`{"ok": true, "eq": {"enabled": true, "preset": "vocal", "freqs": [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000], "bands": [-2.0, -1.0, 0.0, 2.0, 4.0, 4.0, 3.0, 1.0, 0.0, -1.0]}}`
  - 0 听众待机期间：`{"ok": true, "eq": {...}, "deferred": true}`（配置已持久化，待听众进入触发 `idle-resume` 时自动同步至音频总线）
  - ZMQ 未立即响应：额外包含 `"warning": "已存盘，但总线未立即响应: ..."`
- **错误**:
  - `400`：缺少有效参数、未知预设、`bands` 长度不为 10、频段无效、`enabled`/`reset` 非布尔值或增益超出 `-12.0 ~ +12.0` dB
  - `401`：未携带有效 `Authorization: Bearer <admin_token>`
  - `500`：均衡器配置文件写盘失败

```bash
# 查看当前均衡器与预设（公网 Caddy 访问请使用 /admin/api/eq）
curl -s -u admin:<密码> "https://jam.yashixiang.top/admin/api/eq" | jq '{enabled, preset, bands}'

# 切换预设 / 自定义 10 段曲线 / 微调单频段 / 旁路 / 归零
curl -s -X POST -u admin:<密码> -H "Content-Type: application/json" \
  -d '{"preset":"vocal"}' "https://jam.yashixiang.top/admin/api/eq" | jq
curl -s -X POST -u admin:<密码> -H "Content-Type: application/json" \
  -d '{"bands":[4.0,3.0,1.5,0.0,0.0,1.0,2.0,2.5,3.0,2.0]}' "https://jam.yashixiang.top/admin/api/eq" | jq
curl -s -X POST -u admin:<密码> -H "Content-Type: application/json" \
  -d '{"freq":1000,"gain":3.5}' "https://jam.yashixiang.top/admin/api/eq" | jq
curl -s -X POST -u admin:<密码> -H "Content-Type: application/json" \
  -d '{"enabled":false}' "https://jam.yashixiang.top/admin/api/eq" | jq
curl -s -X POST -u admin:<密码> -H "Content-Type: application/json" \
  -d '{"reset":true}' "https://jam.yashixiang.top/admin/api/eq" | jq
```

---

## 5. 媒体库管理 API（需认证）

| 方法与路径 | 说明 | 参数 / 请求体 |
|------------|------|---------------|
| `GET /api/library` | 列出媒体库音频文件 | 返回 `{"files": [{name, path, size, mtime}]}` |
| `POST /api/library/upload` | 上传音频至媒体库（限 500 MB，需 `ffprobe` 校验有效音频流） | Raw binary（`?filename=` 或 `X-Filename` 头）或 `multipart/form-data` |
| `POST /api/library/delete` | 删除媒体库指定文件 | JSON: `{"path": "/var/lib/radiod/media/..."}` |

---

## 6. 多平台检索与登录鉴权 API（需认证）

### 6.1 平台搜索接口（均为 `POST`，请求体 `{"q": "<关键词>"}`，返回 `{"output": "..."}`）
- `/api/netease-search`
- `/api/netease-podcast-search`
- `/api/soundcloud-search`
- `/api/bilibili-search`
- `/api/youtube-search`
- `/api/bandcamp-search`
- `/api/xiaoyuzhou-search`
- `/api/qqmusic-search`

### 6.2 平台状态与登录接口
- `GET /api/netease-status` / `GET /api/netease-login-qr`（PNG + `X-QR-Key` 头） / `GET /api/netease-login-check?key=<unikey>` / `POST /api/netease-login-cookie`（`{"cookie": "..."}`） / `POST /api/netease-logout`
- `GET /api/qqmusic-status` / `GET /api/qqmusic-login-qr?type=qq|wx` / `GET /api/qqmusic-login-check?key=<key>` / `POST /api/qqmusic-login-cookie`（`{"cookie": "..."}`） / `POST /api/qqmusic-logout`
- `GET /api/bilibili-status` / `POST /api/bilibili-cookie`（`{"cookie": "..."}`） / `POST /api/bilibili-logout`
- `GET /api/xiaohongshu-status` / `POST /api/xiaohongshu-cookie`（`{"cookie": "..."}`） / `POST /api/xiaohongshu-logout`
- `GET /api/soundcloud-status`
- `POST /api/spotify-auth`（`action`: `"url"` | `"exchange"` | `"set"`）

---

## 7. JAM 跨源播放列表 API（需认证）

| 方法与路径 | 说明 | 请求体 / 参数 |
|------------|------|---------------|
| `GET /api/playlists` | 列出所有播放列表 | — |
| `GET /api/playlists/get?name=<name>` | 获取指定播放列表曲目明细 | Query: `name`（默认 `default`） |
| `POST /api/playlists/create` | 新建播放列表 | `{"name"}` |
| `POST /api/playlists/delete` | 删除播放列表 | `{"name"}` |
| `POST /api/playlists/rename` | 重命名播放列表 | `{"old_name", "new_name"}` |
| `POST /api/playlists/resolve` | 智能识别并预览/单曲直添链接或搜索源 | `{"name", "input"?, "source"?, "ctx"?, "cid"?, "commit_single"?}` |
| `POST /api/playlists/add` | 添加曲目（支持 `preview_token` / `tracks` / `search_index` / 单曲直传 / `input`） | JSON（可带 `position` 指定插入下标） |
| `POST /api/playlists/remove` | 按下标移除曲目 | `{"name", "index"}` |
| `POST /api/playlists/move` | 拖拽移动单曲位置 | `{"name", "from", "to"}` |
| `POST /api/playlists/reorder` | 批量重排列表顺序 | `{"name", "tracks" \| "indices"}` |
| `POST /api/playlists/clear` | 清空播放列表 | `{"name"}` |
| `POST /api/playlists/import` | 导入整张歌单/专辑/频道 | `{"name", "source", "ctx", "cid"?}` |
| `POST /api/playlists/play` | 从指定下标起播播放列表 | `{"name", "index"?: 0, "order"?: "loop"}` |

---

## 8. AI DJ 智能接歌引擎与 API 适配指南

本节面向听众端、第三方客户端与管理面板接入方，说明 AI DJ 引擎上线后的字段结构、进度条行为变化及热更新配置方式。

### 8.1 兼容性总览

- **零破坏性升级**：原有接口路径、鉴权方式与核心字段完全保留，旧版听众端和管理端可不改代码继续正常运行。
- **公开端点严格隔离**：`GET /np` 的 `bridge` 对象保持旧版 3 字段（`mode`、`duration`、`bridging`）；所有 AI DJ 实时状态均放在顶层新增的 `dj` 对象中。
- **增量配置更新**：`POST /api/bridge` 支持传入任意字段子集做局部热更新；参数校验失败统一返回 `400 {"error": "..."}`。

### 8.2 公开听众端 `GET /np` 适配说明

#### 响应示例（节选）

```json
{
  "source": {
    "name": "playlist",
    "dir": "its-my-house",
    "file": "netease:1394579744 Who Am I (Original Main Mix)",
    "idx": 0,
    "total": 423,
    "order": "shuffle",
    "ts": 1798613310
  },
  "listeners": 1,
  "paused": false,
  "paused_sec": 0,
  "resumed": false,
  "speed": 1.0,
  "bridge": {
    "mode": "dj",
    "duration": 8.0,
    "bridging": false
  },
  "dj": {
    "style": "",
    "active_bpm": 120.0,
    "active_key": "4A",
    "dj_loop_active": false,
    "dj_loop_info": "",
    "dj_plan": {
      "style": "dj_beatmatch",
      "intro_action": "skip_to_drum",
      "overlap_beats": 16,
      "bpm_a": 123.62,
      "bpm_b": 124.0,
      "key_a": "6A",
      "key_b": "6A",
      "key_compat": 1.0,
      "out_cue_sec": 223.8,
      "in_cue_sec": 16.4,
      "use_outro_loop_a": false,
      "use_intro_loop_b": false,
      "reason_text": "跳过 16.4s 无鼓前奏，直奔鼓点 16 拍对拍 (124→124 BPM)"
    }
  },
  "progress": {
    "pos_sec": 44.6,
    "duration_sec": 383.7,
    "playing": true,
    "buffering": false,
    "speed": 1.0,
    "source_type": "dj_spool"
  }
}
```

#### `dj` 对象字段说明

| 字段 | 类型 | 说明 |
|------|------|------|
| `dj.style` | string | 当前过渡风格：`""` \| `"dj_beatmatch"` \| `"dj_eq"` \| `"crossfade"` \| `"echo"` \| `"vinyl"` \| `"off"`；非过渡态为空字符串 |
| `dj.active_bpm` | float | 当前曲目真实小数 BPM（如 `123.62`、`120.0`）；播客、无稳定节拍或尚未完成分析时为 `0.0` |
| `dj.active_key` | string | Camelot 调性代码（如 `"4A"`、`"6B"`）；未知或非音乐内容时为 `""` |
| `dj.dj_loop_active` | bool | 当前是否正在执行曲中鼓点自循环（或 Spotify 尾奏撑场 Loop） |
| `dj.dj_loop_info` | string | 自循环实时展示文案（如 `"🥁 4小节 ×2 (第1遍)"`）；未触发时为 `""` |
| `dj.dj_plan` | object \| null | 下一曲已预载并完成分析时的过渡规划摘要，否则为 `null` |

`dj.dj_plan` 内部字段：

| 字段 | 类型 | 说明 |
|------|------|------|
| `style` | string | 规划采用的过渡风格（如 `"dj_beatmatch"`、`"echo"`） |
| `intro_action` | string | 入歌策略：`"skip_to_drum"`（跳过无鼓前奏直奔鼓点）\| `"layer_intro"`（保留无鼓前奏叠轨 Drop-in）\| `"keep_intro"`（保留前奏并用回声重置）\| `"normal"`（正常带鼓开场） |
| `overlap_beats` | int | 重叠拍数 |
| `bpm_a` / `bpm_b` | float | 当前曲目与下一曲目的 BPM |
| `key_a` / `key_b` | string | 当前曲目与下一曲目的 Camelot 调性 |
| `key_compat` | float | 调性兼容度评分（`0.0 ~ 1.0`） |
| `out_cue_sec` | float | 当前曲目出点（秒） |
| `in_cue_sec` | float | 下一曲目入点（秒） |
| `use_outro_loop_a` | bool | 是否启用 A 轨尾奏跑道 Loop |
| `use_intro_loop_b` | bool | 是否启用 B 轨前奏跑道 Loop |
| `reason_text` | string | 面向用户的中文决策说明 |

#### `progress` 进度条适配重点（`source_type: "dj_spool"`）

DJ 模式下 `progress.source_type` 会返回 `"dj_spool"`（取代 `"ffmpeg"`），直接读取 `radio-bridge` 的 `DeckSpool` 真实逻辑游标（支持约 `17.5` 分钟立体声 PCM 无损入卷）：

- **跳过无鼓前奏（`intro_action == "skip_to_drum"`）**：新曲切入时 `progress.pos_sec` 可能直接从第一下鼓点起跳（例如 `16.4` 秒），属于正常行为，前端不要强行归零。
- **曲中鼓点自循环（`dj_loop_active == true`）**：循环期间 `progress.pos_sec` 会在 Loop 区间内周期性回绕，前端进度条应允许 `pos_sec` 回退，不要对 `pos_sec` 做单调递增锁死。
- **入卷期间的动态时长**：曲目刚开始下载入卷时，`duration_sec` 会随缓冲推进收敛至精确全曲时长，且绝不会短于已入卷缓冲时长。

### 8.3 管理端 `GET /api/status` 扩展字段（`bridge` 对象）

在 `GET /api/status` 返回的 `bridge` 对象中，除基础配置外还会透出双卡座与 AI DJ 实时遥测字段：

- **配置项**：`mode`、`duration`、`intro_skip`、`self_loop`、`beatmatch`、`dj_order`、`spotify_bridge`、`trim_silence`、`loudness_match`
- **运行态与缓冲**：`state`（`"idle"` \| `"playing"` \| `"bridging"` \| `"wash_wait"` \| `"fade_out"` \| `"offline"`）、`bridging`、`active_deck`、`standby_deck`、`active_buf_sec`、`standby_buf_sec`、`sp_prefill_active`
- **游标与剩余时长**：`active_source_pos_sec`、`active_source_dur_sec`、`active_rem_sec`（在曲目入卷期间即实时返回，无需等待解码完成）
- **AI DJ 引擎遥测**：`rubberband_ok`、`active_bpm`、`active_key`、`standby_bpm`、`standby_key`、`dj_plan`、`dj_loop_active`、`dj_loop_info`、`dj_last_event`
- **过渡统计与最近一次桥接**：`bridge_style`、`bridge_progress`（`0.0 ~ 1.0`）、`bridges_count`、`underruns`、`last_bridge`

> **响度增益说明**：DJ 模式下 `last_bridge.gain` 优先依据两首曲目的综合 LUFS 差值计算，并安全钳制在 `[0.78, 1.28]`（约 `±2.2 dB`）；缺乏 LUFS 时回落至 RMS 匹配，钳制在 `[0.75, 1.35]`。

### 8.4 配置更新：`POST /api/bridge` 与 `POST /api/command`（`cmd="bridge"`）

#### 参数校验表

| 字段 | 类型 / 取值范围 | 默认值 | 说明 |
|------|-----------------|--------|------|
| `mode` | `"dj"` \| `"smart"` \| `"crossfade"` \| `"dj_eq"` \| `"echo"` \| `"vinyl"` \| `"off"` | `"smart"` | 桥接模式；启用 AI DJ 请设为 `"dj"` |
| `duration` | float，`1.0 ~ 16.0` | `5.0` | 默认重叠过渡时长（秒），DJ 模式推荐 `8.0` |
| `intro_skip` | `"auto"` \| `"always"` \| `"off"` | `"auto"` | 无鼓前奏处理策略 |
| `self_loop` | `"auto"` \| `"runway"` \| `"off"` | `"auto"` | `auto` 含曲中鼓点自循环 + 首尾跑道；`runway` 仅首尾跑道；`off` 全部关闭 |
| `beatmatch` | bool（支持 `true/false`、`on/off`、`1/0`） | `true` | 是否启用不变调变速对拍（`librubberband.so.2`） |
| `dj_order` | bool（支持 `true/false`、`on/off`、`1/0`） | `false` | 是否按 Camelot 调性与 BPM 兼容度智能选下一曲 |
| `spotify_bridge` | bool（支持 `true/false`、`on/off`、`1/0`） | `true` | 是否启用 Spotify 切入/切出过渡桥接 |
| `trim_silence` | bool（支持 `true/false`、`on/off`、`1/0`） | `true` | 是否裁剪曲首尾静音 |
| `loudness_match` | bool（支持 `true/false`、`on/off`、`1/0`） | `true` | 是否启用跨曲响度匹配 |

- **成功响应**：`200 {"ok": true, "bridge": { ...完整配置... }, "message": "曲目桥接已设为: ..."}`
- **错误响应**：参数非法返回 `400 {"error": "..."}`；未鉴权返回 `401 {"error": "unauthorized"}`。

#### 常用 `curl` 示例

> 通过公网 Caddy 访问时请在路径前加 `/admin`（即 `/admin/api/bridge`、`/admin/api/command`），并同时携带外层 Basic Auth 与内层 `Authorization: Bearer <admin_token>`。

```bash
# 1. 开启全自动 AI DJ 模式（推荐 8s 窗口）
curl -s -X POST -u admin:<密码> \
  -H "Authorization: Bearer <admin_token>" \
  -H "Content-Type: application/json" \
  -d '{"mode":"dj","duration":8.0,"intro_skip":"auto","self_loop":"auto","beatmatch":true}' \
  "https://jam.yashixiang.top/admin/api/bridge" | jq

# 2. 改为仅保留首尾接歌跑道 Loop（关闭曲中鼓点自循环）
curl -s -X POST -u admin:<密码> \
  -H "Authorization: Bearer <admin_token>" \
  -H "Content-Type: application/json" \
  -d '{"self_loop":"runway"}' \
  "https://jam.yashixiang.top/admin/api/bridge" | jq

# 3. 开启基于 Camelot 调性与 BPM 的智能排歌
curl -s -X POST -u admin:<密码> \
  -H "Authorization: Bearer <admin_token>" \
  -H "Content-Type: application/json" \
  -d '{"dj_order":true}' \
  "https://jam.yashixiang.top/admin/api/bridge" | jq

# 4. 通过通用控制接口单项热调
curl -s -X POST -u admin:<密码> \
  -H "Authorization: Bearer <admin_token>" \
  -H "Content-Type: application/json" \
  -d '{"cmd":"bridge","args":["intro_skip","always"]}' \
  "https://jam.yashixiang.top/admin/api/command" | jq
```

### 8.5 接入方最佳实践清单

1. **容忍非单调与非零起播进度**：当 `progress.source_type == "dj_spool"` 时，允许 `pos_sec` 从非 `0` 起播（跳前奏）以及在 `dj_loop_active == true` 期间周期回绕。
2. **优雅降级节拍与调性徽章**：当 `active_bpm <= 0` 或 `active_key == ""`（播客、尚未完成分析或无稳定鼓点曲目）时隐藏 BPM/Camelot 标签，不要展示 `0 BPM` 或空占位符。
3. **防御性访问新增对象**：使用可选链读取 `data?.dj?.active_bpm` 与 `data?.dj?.dj_plan?.reason_text`，并在 `dj_plan === null` 时回退到常规“即将播放”状态。
4. **理解智能排歌的冷启动特性**：`dj_order: true` 依赖服务端 `/var/lib/radiod/dj_cache.sqlite` 中积累的 `v2` 特征缓存，新歌单会在播放过程中逐步沉淀分析结果，效果随覆盖率提升而变好。
5. **遵守静默调试规范**：接入调试阶段请仅调用只读接口（`/np`、`/api/status`）；对线上服务验证 `POST /api/bridge`、`POST /api/command` 等写接口时务必避开高峰收听时段或先在测试/mock 环境完成校验。

---

## 9. 平台个人收藏与歌单查看 API（需认证 + 平台 Cookie / OAuth）

当服务端已通过扫码、OAuth 或 Cookie 导入接口配置某音源平台的登录凭据时，API 调用方可通过以下**只读端点**查看该账号下的**收藏歌单、自建歌单、我喜欢的音乐、推荐歌单、已订阅播客、收藏专辑、收藏歌手、收藏夹与曲目明细**。

### 9.1 `GET /api/collections` — 平台收藏能力与登录态总览

#### 查询参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `verify` | bool | `false` | 传 `1` / `true` 时实时向各已配置平台发起账号状态校验；默认仅读取本地凭据文件状态，零外网开销 |

#### 响应示例（`200 application/json`）

```json
{
  "ok": true,
  "verified": false,
  "platforms": {
    "netease": {
      "label": "网易云音乐",
      "cookie_configured": true,
      "logged_in": true,
      "types": ["playlists", "recommend_playlists", "daily", "podcasts", "albums", "artists", "recent", "cloud", "all"],
      "endpoint": "/api/collections/netease",
      "items_endpoint": "/api/collections/netease/items"
    },
    "qqmusic": {
      "label": "QQ音乐",
      "cookie_configured": true,
      "logged_in": true,
      "types": ["playlists", "albums", "all"],
      "endpoint": "/api/collections/qqmusic",
      "items_endpoint": "/api/collections/qqmusic/items"
    },
    "spotify": {
      "label": "Spotify",
      "cookie_configured": true,
      "logged_in": true,
      "types": ["playlists", "liked_tracks", "albums", "all"],
      "endpoint": "/api/collections/spotify",
      "items_endpoint": "/api/collections/spotify/items"
    },
    "bilibili": {
      "label": "哔哩哔哩",
      "cookie_configured": false,
      "logged_in": false,
      "types": ["favs", "collected", "all"],
      "endpoint": "/api/collections/bilibili",
      "items_endpoint": "/api/collections/bilibili/items"
    }
  }
}
```

---

### 9.2 `GET /api/collections/<platform>` — 获取平台个人收藏列表

`<platform>` 支持：`netease` \| `qqmusic` \| `spotify` \| `bilibili`。

#### 查询参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `type` | string | `playlists`（`bilibili` 默认 `favs`） | 分类名，见下方各平台支持矩阵；均支持 `all` 返回聚合摘要 |
| `scope` | string | `all` | 针对歌单/收藏夹的子过滤：`all` \| `subscribed`（仅收藏） \| `created`（仅自建，含我喜欢） \| `liked`（仅「我喜欢」） |
| `q` | string | — | 关键字模糊过滤（不区分大小写，匹配歌单名、标题、创建者、歌手、分类等，上限 128 字符） |
| `limit` | int | `100` | 单页返回条数，范围 `1 ~ 500` |
| `offset` | int | `0` | 分页偏移量，`>= 0` |
| `refresh` | bool | `false` | 传 `1` / `true` 绕过服务端 30 秒内存 TTL 缓存 |

#### 各平台支持的 `type` 清单

| `platform` | 支持的 `type` | 说明 |
|------------|---------------|------|
| `netease` | `playlists`（默认） | 用户全部歌单（通过 `subscribed` 与 `is_liked` 区分收藏歌单、创建歌单与「我喜欢的音乐」） |
| `netease` | `recommend_playlists` | 每日推荐歌单 |
| `netease` | `daily` | 每日推荐歌曲（30 首） |
| `netease` | `podcasts` | 已订阅播客电台（优先直连明文接口，失败自动回退 `ncm-api`） |
| `netease` | `albums` | 已收藏专辑 |
| `netease` | `artists` | 已关注歌手 |
| `netease` | `recent` / `cloud` | 最近播放单曲 / 音乐云盘（经 `ncm-api` 容器读取，容器离线时优雅返回 `warning`） |
| `netease` | `all` | 一次性聚合返回 `playlists`、`recommend_playlists`、`podcasts`、`albums`、`artists` |
| `qqmusic` | `playlists`（默认） | 自建歌单（含「我喜欢」）+ 收藏歌单（自动解压并解码接口字段） |
| `qqmusic` | `albums` | 收藏专辑 |
| `qqmusic` | `all` | 聚合返回 `playlists` 与 `albums` |
| `spotify` | `playlists`（默认） | 账号下的自建与收藏歌单（基于 `owner.id != me.id` 识别 `subscribed`） |
| `spotify` | `liked_tracks` / `albums` | 我喜欢的单曲 / 收藏专辑（需 OAuth 含 `user-library-read`；旧授权缺少该 scope 时返回 `200` + `scope_required` 提示与空数组） |
| `spotify` | `all` | 聚合返回 `playlists`、`liked_tracks`、`albums` |
| `bilibili` | `favs`（默认，兼容别名 `playlists`） | 用户创建的收藏夹 + 收藏的收藏夹与订阅合集 |
| `bilibili` | `collected` | 仅收藏的收藏夹与订阅合集 |
| `bilibili` | `all` | 聚合返回 `favs` 与 `collected` |

#### 响应示例（`GET /api/collections/netease?scope=subscribed&limit=2`）

```json
{
  "ok": true,
  "platform": "netease",
  "type": "playlists",
  "scope": "subscribed",
  "logged_in": true,
  "account": {
    "uid": 106580332,
    "nickname": "samsek",
    "vip_type": 0,
    "vip_label": "无会员",
    "avatar": "https://..."
  },
  "total": 27,
  "limit": 2,
  "offset": 0,
  "has_more": true,
  "counts": {
    "total": 47,
    "created": 20,
    "subscribed": 27,
    "liked": 1
  },
  "items": [
    {
      "id": "18201922722",
      "name": "Its my house",
      "subscribed": true,
      "is_liked": false,
      "kind": "subscribed",
      "special_type": 0,
      "track_count": 423,
      "play_count": 157,
      "cover": "https://...",
      "creator": {
        "id": "123456",
        "nickname": "dada0532"
      },
      "description": "",
      "play_cmd": {
        "cmd": "netease-playlist",
        "args": ["18201922722", "loop"]
      }
    }
  ]
}
```

> **提示**：除 Spotify 由手机/桌面客户端控制切歌（`play_cmd: null`，附带 `uri` 与 `external_url`）外，其余平台的歌单、专辑、播客、收藏夹及单曲条目均返回可直接提交给 `POST /api/command` 的 `play_cmd` 对象。

---

### 9.3 `GET /api/collections/<platform>/items` — 查看歌单/专辑/收藏夹曲目明细

#### 查询参数

| 参数 | 类型 | 默认值 | 说明 |
|------|------|--------|------|
| `type` | string | 平台默认 | `netease`: `playlist` \| `album` \| `podcast` \| `daily` \| `fm`；`qqmusic`: `playlist` \| `album`；`spotify`: `playlist` \| `album`；`bilibili`: `fav` \| `season` |
| `id` | string | 必填（`daily`/`fm` 可省略） | 歌单/专辑/播客/收藏夹/合集 ID |
| `mid` | string | — | 仅 `bilibili` `type=season` 时可选传 UP 主 `mid` |
| `q` | string | — | 曲目关键字筛选 |
| `limit` | int | `100` | 返回条数（`1 ~ 500`） |
| `offset` | int | `0` | 分页偏移量（支持对超过 1000 首的网易云歌单深分页） |

#### 响应示例（`200 application/json`）

```json
{
  "ok": true,
  "platform": "qqmusic",
  "type": "playlist",
  "id": "8513956839",
  "meta": {},
  "total": 417,
  "limit": 2,
  "offset": 0,
  "has_more": true,
  "items": [
    {
      "index": 0,
      "id": "0039MnYb0qxYhV",
      "title": "晴天",
      "artists": ["周杰伦"],
      "album": "叶惠美",
      "duration_sec": 269,
      "cover": "https://y.gtimg.cn/music/photo_new/T002R500x500M000000MkjYN19m0yN.jpg",
      "play_cmd": {
        "cmd": "qqmusic-song",
        "args": ["0039MnYb0qxYhV", "repeat"]
      }
    }
  ]
}
```

---

### 9.4 错误码约定与 `curl` 示例

| HTTP 状态码 | 含义 | 说明 |
|-------------|------|------|
| `401` | 管理员认证失败 | 仅当内层 `Authorization: Bearer <admin_token>` 缺失或错误时返回 |
| `412` | 平台未登录 / Cookie 失效 | 返回 `{"ok": false, "logged_in": false, "platform": "...", "code": "not_logged_in", "error": "..."}`；不会误触发管理端 401 |
| `400` | 参数错误 | 非法 `type` / `scope` / `limit` / `offset` / 缺少 `id` / Cookie 格式无效 |
| `404` | 未知平台或路径 | 不在 `netease` / `qqmusic` / `spotify` / `bilibili` 范围内 |
| `502` | 上游请求失败 | 平台接口超时或响应异常 |

```bash
# 1. 查看所有平台凭据与收藏支持状态
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/collections" | jq

# 2. 查看网易云收藏歌单（仅看收藏，不含自建）
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/collections/netease?scope=subscribed&limit=20" | jq

# 3. 关键字搜索 QQ音乐个人歌单（支持自建与收藏）
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/collections/qqmusic?q=Disco" | jq

# 4. 查看网易云大歌单第 1001~1020 首曲目
curl -s -u admin:<密码> \
  "https://jam.yashixiang.top/admin/api/collections/netease/items?type=playlist&id=129434402&offset=1000&limit=20" | jq

# 5. 导入网易云 Cookie（日志不记录明文 Cookie）
curl -s -X POST -u admin:<密码> \
  -H "Content-Type: application/json" \
  -d '{"cookie":"MUSIC_U=...; __csrf=..."}' \
  "https://jam.yashixiang.top/admin/api/netease-login-cookie" | jq
```
