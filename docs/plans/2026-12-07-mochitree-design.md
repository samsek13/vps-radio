# JAM 3D 许愿树（猪猪侠 & 奶龙混搭 MochiTree）设计文档

**日期:** 2026-12-07  
**目标:** 将豆包《MochiTree — Spatial Soft-Body Installation》3D 软体挂件圣诞树小游戏完整接入 JAM 用户端播放页（`jam user ui`），以「猪猪侠 + 奶龙 + 快乐小猫 + 原版 360° 魔性黄仔」混搭作为默认阵容，并静默上线至生产 VPS `/var/www/jam/`。

---

## 1. 架构决策

1. **主页接入模式：全屏浮层 + 同源按需 `iframe`（`/mochitree.html`）**
   - 保持背景电台音频流（HLS / WebRTC）与 `/np` 轮询 100% 不中断。
   - 打开 `#jamMochiModal` 时按需挂载或唤醒 `iframe`，关闭时通知子页暂停 `requestAnimationFrame`，同时主舞台 `tick()` 在 `body.mochitree-open` 下跳过重绘，彻底避免双 WebGL/Canvas 抢占 GPU。
   - 绝不调用 `/np/skip`、`/np/preset`、`/api/command` 或触碰 `cmd.fifo`，仅通过 `window.parent.JAM_PALACE_BRIDGE` 读取只读播控状态、封面图 URL 与实时音频低频能量（`getAudioPulse()`）。
2. **多角色 3D 软体渲染：4 套共享 Atlas 材质 + 统一软体 Shader**
   - 保留原版 `ShaderMaterial`（体积守恒果冻揉捏 `uSquish`、摆锤摇曳 `uSwayPhase`、喷嘴拉丝挤出 `uCrownPinch`/`uClipTopV`、3D 凸起浮雕）。
   - 为 **猪猪侠（`/ggbond.png`）**、**飞车奶龙（`/nailoong.png`）**、**快乐小猫（`/cat.png`）** 离屏烘焙 `3×3`（`1350×1380`）多角度质感图集：正面（`135°–180°`）高保真立绘 + 侧倾压缩阴影（`67.5°–112.5°`）+ 背面专属背影/斗篷纹章（`0°–45°`，如猪猪侠红金战衣+五灵徽记、奶龙背棘、小猫尾巴剪影），支持 4 种釉色染色与情绪高光。
   - 保留原版 **360° 魔性黄仔（`mochi`）** 9 角度精灵与实时眼球追踪/眨眼/露齿笑。
3. **无外网依赖本地化**
   - 将 `three.min.js`（r128）与 `confetti.browser.min.js`（1.9.3）内置到 `vendor/`，将豆包 9 角度 WebP 与喷嘴图抽离至 `mochitree-assets/`，避免国内网络加载 CDN 超时；摄像头手势库仅在用户点击手势开关时才按需加载。

---

## 2. 线上基线同步与入口布局

通过只读核查确认线上 `/var/www/jam/` 已部署 `pigwash`（洗猪猪侠，快捷键 `W`）和升级版 `gacha`（含 `/cards/` 与浮夸看板 `.gacha-hero-stage`）。因此本次改造：
- 先把线上 `index.html`、`gacha.css`、`gacha.js`、`pigwash.css`、`pigwash.js`、`cards/*` 同步为本地 `www/` 与根路径基线（**严禁改动 `admin-panel.html`**）。
- 主页新增 3 处无冲突入口：
  1. 顶栏 `.top-hud` 按钮 `#mochiHudBtn`（`🎄 3D许愿树`）
  2. 中央舞台 `#mochiHeroStage` / `#btnOpenMochiTree`（与 `#washHeroStage`、`#gachaHeroStage` 同风格巴洛克鎏金看板，展示猪猪侠、奶龙、小猫立绘与 `按 T 开玩` 提示）
  3. 左下角悬浮球 `#mochiFab`（位于 `.wash-fab` 上方 `bottom: 274px`，手机端 `bottom: 194px`，任意游戏浮层开启时自动隐藏）
- 底部快捷键栏新增 `<kbd>T</kbd> 3D许愿树`。

---

## 3. 小游戏扩展玩法设计

1. **默认三宠大乱斗混搭 & 一键切换阵型**
   - 开局 64 个挂件及 12 席围炉聚会均包含猪猪侠、奶龙、快乐小猫与原版魔性黄仔。
   - 左上角灵动岛新增阵容切换胶囊：`全员混搭` / `纯猪猪侠` / `纯奶龙` / `纯小猫` / `原版黄仔`。
2. **喷嘴自选弹药挤出**
   - 右侧拉杆上方新增喷嘴角色选择按钮（轮流 / 🐷 / 🐲 / 🐱 / 🟡），拉下拉杆或按 `Space` 从顶部喷嘴挤出对应角色飞落树枝，并触发对应角色彩蛋粒子（棒棒糖/龙息火焰/小鱼干音符）与合成音效。
3. **电台只读联动**
   - 游戏右上角胶囊展示当前电台在播曲名与轻量暂停/继续按钮；电台播歌时树顶星光与所有挂件随 `getAudioPulse()` 产生柔和节奏弹跳；树上相框第一槽位自动加载当前在播专辑封面（无封面则回退原版高定画作）。

---

## 4. 静默测试与原子部署规范

- **静默测试 (`test_mochitree.py`)**：校验根目录与 `www/` 双端文件 SHA-256 一致、JS/HTML 语法合法、零 `/np/skip` / `/np/preset` / `cmd.fifo` 调用、无头 Chrome CDP 启动 `index.html` 打开 `#jamMochiModal` 校验 WebGL 渲染、猪猪侠/奶龙切换、拉杆挤出、阵型切换、Esc 关闭且无运行时 JS 异常。
- **静默上线**：测试全部通过后，备份线上 `/var/www/jam/` 现有变更文件（`.bak-20261207-mochitree`），用 `scp` 上传临时目录后原子 `mv` 至 `/var/www/jam/` 并设权 `www-data:www-data`，**不重启 `radiod` / `mediamtx`**，最后通过 HTTPS `GET` 核验所有新增路由返回 `200 OK`。
