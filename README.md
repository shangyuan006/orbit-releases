# Orbit

**Orbit** 是一款面向自托管 [Paseo](https://github.com/getpaseo/paseo) 守护进程的原生 Android 移动端指挥舱（Kotlin + Jetpack Compose），用于在手机上随时连接并管理多台电脑上的 AI 编程 Agent、终端、文件与 Git 工作区。

> 本仓库仅用于发布 **Orbit** 的正式签名 Android APK 与更新日志，不包含源码。

---

## 下载安装

- **最新正式版**：前往 [Releases 页面](https://github.com/shangyuan006/orbit-releases/releases/latest) 下载 `Orbit-v*-release.apk`
- **系统要求**：Android 12（API 31）及以上
- **守护进程兼容**：Paseo Daemon `0.13.x – 0.21.x`（已同步至 `v0.21.4` 协议与体验）
- **安装包校验**：每个 Release 均附带 `.sha256` 校验文件及正文 `SHA256` 摘要，可用于校验文件完整性

### 应用内一键更新
安装 `v2.1.0` 及以上正式签名版后，可直接在 App 内 **「设置 → 关于与更新 → 检查更新」** 拉取本仓库最新 Release，自动完成进度下载、SHA-256 校验并唤起系统覆盖安装（亦支持在「更新源设置」中配置可选 HTTPS 镜像加速前缀）。

---

## 核心特性

- **多主机安全连接**：支持 Relay 端到端加密（Noise NK）、受控 TLS（`wss`）与私网直连，内置用户态 Tailscale 隧道，支持断网幂等发送队列与重连权威对账。
- **跨主机「全景」与多 Agent 协作**：支持跨主机全局会话查找与 Paseo Hub 互联编排、新建会话 `Bot 模式` 与 `#角色` 快捷浮层、子代理时间线下钻、定时任务与心跳监控。
- **高效移动交互**：离线原生 Markdown / LaTeX 数学公式 / 代码高亮 / Mermaid / Generative UI（OpenUI）渲染，微信式按住说话（远端听写 + 本机语音识别），自定义 3–5 格底部导航栏。
- **完整主机控制台**：文件浏览与在线编辑（含条件缓存与 `.gitignore` 灰显）、沙箱隔离离线 `xterm.js` 终端、Git Diff / Commit / Push 面板、Skills 中心、插件在线更新，以及 UU 远程 / RustDesk / Moonlight 远控联动。
- **「剩余额度」仪表盘与分享 2.0**：多供应商环形额度表（含匀速时间刻度线与活跃点阵）、抽屉顶部固定额度条；支持 6 套主题长图/分页导出及 5 套模板（原生 / 视觉小说 / 小票 / 终端 / 3D 活页本）本地硬件编码 MP4 动态视频导出。

---

## 更新日志

完整历史版本说明请查看 [GitHub Releases](https://github.com/shangyuan006/orbit-releases/releases) 或在 App 内 **「设置 → 更新记录」** 浏览。

---

## 致谢与许可说明

- 本应用对接开源项目 [getpaseo/paseo](https://github.com/getpaseo/paseo)（Apache License 2.0）协议规范。
- 内置离线终端资源使用 [xterm.js](https://xtermjs.org/)（MIT License）。
