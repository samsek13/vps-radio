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
| `audio` | `volume`, `speed`, `bridge` | 总线实时音量倍率调整、播放倍速调整、曲目桥接模式与参数调整 |
| `library` | `library_upload`, `library_delete` | 上传本地音频至媒体库、删除媒体库文件 |
| `playlist` | `playlist_create`, `playlist_delete`, `playlist_rename`, `playlist_add`, `playlist_remove`, `playlist_move`, `playlist_reorder`, `playlist_clear`, `playlist_import` | JAM 跨源播放列表增删改排序 |
| `auth` | `netease_login`, `qqmusic_login`, `qqmusic_logout`, `spotify_auth` | 平台扫码/Cookie/OAuth 登录与登出（不含凭据原文） |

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
- 音频状态：`volume`, `speed`, `bridge`（配置与实时双卡座状态）, `paused`, `paused_sec`, `listeners`, `_now`
- 当前音源与进度：`source`（`{name, dir, file, idx, total, order, ts}`）, `progress`
- 登录与授权状态：`netease_logged_in`, `qqmusic_logged_in`, `spotify_auth_ready`
- 最近一次 `radiod` 回执：`last_cmd`（`{ts, status, text}`）

### 4.2 `POST /api/command`

请求体 JSON：`{"cmd": "<命令>", "args": ["..."], "actor"?: "..."}`（`args` 为长度不超过 2 的字符串数组）。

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

### 4.3 `POST /api/volume`, `POST /api/speed` & `POST /api/bridge`
- `POST /api/volume`：请求体 `{"volume": 1.25}`（`0.1 ~ 10.0`），通过 ZMQ 即时调节并持久化。
- `POST /api/speed`：请求体 `{"speed": 1.25}`（`0.5 ~ 3.0`），持久化倍速并无缝 `seek` 续播。
- `POST /api/bridge`：请求体支持任意子集 `{"mode": "dj|smart|crossfade|dj_eq|echo|vinyl|off", "duration": 8.0, "intro_skip": "auto|always|off", "self_loop": "auto|runway|off", "beatmatch": true, "dj_order": false, "spotify_bridge": true, "trim_silence": true, "loudness_match": true}`（`duration` 范围 `1.0 ~ 16.0`），持久化至 `/var/lib/radiod/bridge_config.json` 并经 `/run/radiod/bridge.sock` 与 `cmd.fifo` 实时热生效。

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
- `GET /api/netease-status` / `GET /api/netease-login-qr`（PNG + `X-QR-Key` 头） / `GET /api/netease-login-check?key=<unikey>`
- `GET /api/qqmusic-status` / `GET /api/qqmusic-login-qr?type=qq|wx` / `GET /api/qqmusic-login-check?key=<key>` / `POST /api/qqmusic-login-cookie`（`{"cookie": "..."}`） / `POST /api/qqmusic-logout`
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
