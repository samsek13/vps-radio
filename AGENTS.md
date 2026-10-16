# 工作纪律与开发规范 (Working Discipline & Guidelines)

## 核心工作纪律：静默开发与静默测试 (Silent Development & Silent Testing)

> [!IMPORTANT]
> **本电台为全天候在线、面向真实听众的公开广播服务 (`jam.yashixiang.top`)。任何后续开发、调试、排障均须恪守“静默开发、静默测试”原则，严禁以任何形式干扰线上听众的实时收听体验！**

### 1. 生产环境与听众零干扰 (Zero Disruption to Live Listeners)
- 任何调试、排障、功能验证过程中，**严禁向实时音频总线 (`/run/radiod/cmd.fifo`) 发送导致电台切源、切歌、跳曲或静音的测试命令**（包括 `radioctl netease play/song`、`radioctl skip`、`switch-to-*` 等）。
- 严禁为了“测试某首歌能不能放”而直接在生产播出的电台总线上点播试听。

### 2. 静默测试准则 (Silent Testing Protocols)
- **API 与数据测试**：仅验证 API 请求返回值、JSON 格式、Cookie 登录态、HTTP 状态码。
- **解析测试**：仅验证直链解析输出（例如运行各 helper 的 `resolve <ID>` 打印直链，确认 exit code 为 0 且返回合法 CDN URL）。
- **拉流/转码测试**：如需验证音频拉流与 FFmpeg 解码连通性，必须输出至空设备或测试文件（例如 `ffmpeg -i "$url" -t 3 -f null -`），**严禁直接写入 `/run/radiod/audio.fifo`**。
- **权限与沙箱测试**：通过 `nsenter` 验证沙箱内只读/读写挂载状态，通过临时测试文件验证目录写权限，测试后立即清理临时测试文件。

### 3. 管理面板与控制指令防护
- 测试后台 API 时，只测试读取接口（如 `/api/status`, `/api/netease-search`, `/api/library` 等）。
- 若需验证 `POST /api/command` 参数解析与权限逻辑，通过单元测试或 mock 校验，禁止真实派发到命令管道打断线上播放。

### 4. 服务配置与重启规范
- systemd 配置修改、权限重载或服务重启前，必须确认当前正在播放的音源与受众状态，避免不必要的总线断流或意外回落。
