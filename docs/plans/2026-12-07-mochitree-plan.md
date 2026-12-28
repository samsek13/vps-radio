# JAM 3D 许愿树（猪猪侠 & 奶龙 MochiTree）Implementation Plan

> **For Codex:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task.

**Goal:** 将豆包《MochiTree》3D 软体圣诞树小游戏以「猪猪侠 + 奶龙 + 快乐小猫 + 原版魔性黄仔」混搭形态无缝集成至 JAM 用户端播放页并静默上线。

**Architecture:** 基于线上最新 `/var/www/jam/` 前端基线，采用「主页全屏浮层 + 同源按需 `iframe` (`/mochitree.html`)」隔离 Three.js WebGL 渲染与快捷键；将单一黄仔图集扩展为 4 套共享 `ShaderMaterial` 图集池并离线烘焙猪猪侠/奶龙/小猫多面挂件纹理；内置本地 `vendor/three.min.js` 与 `vendor/confetti.browser.min.js` 零外网依赖运行。

**Tech Stack:** Vanilla ES2022, Three.js r128, WebGL GLSL Shaders, Canvas 2D Atlas Baking, Web Audio API, Python 3 + Chrome CDP Headless Tests, SSH/SCP Atomic Deploy.

---

### Task 1: 同步线上 `/var/www/jam/` 基线至本地并提取本地静态依赖
- 从 VPS `/var/www/jam/` 同步最新 `index.html`、`gacha.css`、`gacha.js`、`pigwash.css`、`pigwash.js`、`cards/` 到 `www/` 和根目录（不修改 `admin-panel.html`）。
- 下载 `three.min.js` (r128) 与 `confetti.browser.min.js` (1.9.3) 到 `www/vendor/` 与 `vendor/`。
- 从 `.firecrawl/doubao-game.json` / scratch 解析并保存 9 张 turntable WebP (`sp-0.webp`..`sp-8.webp`) 与 `sp-hood.webp` 到 `www/mochitree-assets/` 与 `mochitree-assets/`。

### Task 2: 构建多角色 3D 软体圣诞树游戏 (`www/mochitree.html`, `www/mochitree.css`, `www/mochitree.js`)
- 实现多角色图集烘焙器（`ggbond`、`nailoong`、`cat`、`mochi`），支持 4 种釉色、背面斗篷/尾纹生成与原版 `mochi` 实时眼动眨眼。
- 实现全套豆包 MochiTree 核心交互：3D 极光夜空、黑曜石镜湖波纹、5 种空间阵型、3 种挂法、拉杆挤出机、超级喷射、多米诺波浪、12 席围炉聚会、自定义贺卡/海报导出、相框换图、Web Audio 音效、吹气互动与按需手势识别。
- 新增灵动岛 5 档阵容切换（全员混搭 / 纯猪猪侠 / 纯奶龙 / 纯小猫 / 原版黄仔）与右侧拉杆喷嘴自选弹药。
- 接入同源父页 `JAM_PALACE_BRIDGE`：只读获取在播状态、歌名、专辑封面（映射第一相框）与低频律动脉冲（驱动树顶星光与挂件轻微跳动），并响应父页暂停/恢复指令及 `Esc` 关闭通知。

### Task 3: 接入 JAM 用户端主页 (`www/index.html`, `www/mochitree-host.css`, `www/mochitree-host.js` 或同步脚本)
- 在 `www/index.html` 顶部 HUD、中央 3D 舞台与左下角悬浮按钮区新增 3D 许愿树入口（快捷键 `T`），并避开 `.wash-fab` / `.gacha-fab` 位置。
- 新增 `#jamMochiModal` 全屏浮层宿主：开启时按需挂载 `/mochitree.html` 并打上 `body.mochitree-open`（暂停主舞台 `tick()` 绘制以释放 GPU）；关闭时发送休眠消息给子页。
- 增强 `JAM_PALACE_BRIDGE` 暴露只读 `getAudioPulse()`（基于 `computeAudioBands` 计算实时低音/中音能量），绝不触碰任何切歌或 `cmd.fifo` 接口。
- 将所有变更镜像同步至根目录，保证根路径与 `www/` SHA-256 完全一致。

### Task 4: 静默自动化测试 (`test_mochitree.py`) 与无头浏览器 E2E 校验
- 校验双端（根路径 vs `www/`）所有文件 SHA-256 一致、`admin-panel.html` 未被本次修改。
- 用 `node --check` 校验 `mochitree.js`、`mochitree-host.js` 及 `index.html` 内联脚本语法；校验所有脚本无 `/np/skip`、`/np/preset`、`cmd.fifo` 调用。
- 启动本地只读 HTTP 静态服务器 + Chrome CDP 无头浏览器访问 `index.html`：验证按下 `T` 或点击入口打开浮层、WebGL 渲染无 JS 报错、树上同时存在 `ggbond` 与 `nailoong` 挂件、切换纯猪猪侠/纯奶龙/混搭阵容、触发挤出喷射使挂件数从 64 增加、切换阵型与 `Esc` 退出关闭。

### Task 5: 静默原子部署至线上 VPS 并核验
- 备份 VPS `/var/www/jam/index.html` 为 `index.html.bak-20261207-mochitree`。
- 使用 `scp` 将测试通过的 `index.html`、`mochitree*`、`vendor/`、`mochitree-assets/` 传至 `/tmp/`，再原子 `mv` 至 `/var/www/jam/` 并设置 `chown www-data:www-data`、`chmod 644/755`（绝不触碰 `radiod`、`mediamtx` 或 `cmd.fifo`）。
- 对 `https://jam.yashixiang.top/` 及新增静态文件发起 `curl`/HTTP `GET` 静默核验，确认 200 OK 且内容完整。
