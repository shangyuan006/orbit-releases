# Orbit 移动端 Paseo 插件系统接入方案（离线 WebView 沙箱 + Compose 原生壳）

本目录为面向 **Orbit** 纯原生 Android 客户端（Kotlin + Jetpack Compose，Android 12 / API 31+）提供的 **Paseo 客户端插件系统兼容方案、可编译离线运行时原型与 Android 参考接入包**（MIT License，与主仓现有 `README.md` 及其他提案完全独立）。

- **设计核心**：沿用 Paseo 官方以 `esbuild` 下发标准化 CommonJS `clientBundle` 的契约，以**单实例按需懒启动的离线 WebView 沙箱**运行精简 `react-native-web` 兼容层，同时通过**声明式槽位桥接**将侧栏分组、可点击数字角标、输入栏胶囊、顶栏导航与底部 `ModalBottomSheet` 交由 **Jetpack Compose 100% 原生绘制**。
- **零回退共存**：完全保留 Orbit `v2.3.5` 已实现的 `# AI 角色` 快捷接入（`paseo-bots`）与「剩余额度」环形仪表盘，并复用 Orbit 现有的 Noise NK / Tailscale 长连接、`v2.3.2` WebView 隔离经验与通用插件 RPC 底座。

---

## 交互效果与架构预览

### 1. 交互与界面融合预览（Orbit v2.4+ 深曜石设计语言）
![Orbit 移动端插件系统交互预览](docs/assets/01-orbit-plugin-ui-preview.png)

### 2. 分层架构与安全沙箱设计
![Orbit 插件系统分层架构与安全沙箱](docs/assets/02-orbit-plugin-architecture.png)

### 3. 20+ 客户端贡献点兼容矩阵与三阶段路线图
![Orbit 插件兼容矩阵与 PR 路线图](docs/assets/03-orbit-plugin-roadmap-matrix.png)

---

## 为什么选择离线 WebView 沙箱 + Compose 原生壳？

| 方案 | 实现方式 | APK 体积影响 | 生态兼容率 | 中继 / 私网穿透 | 综合评价 |
| --- | --- | --- | --- | --- | --- |
| **A. 逐插件手写 Kotlin** | 为特定插件硬编码原生页面 | 极小 | 极低（无法支持社区/自写插件） | 100% | 仅适合作高频入口补充 |
| **B. 内嵌 React Native / Hermes** | 将 RN 运行时编入 APK | **+25–45 MB** | 100% | 100% | 引入 JNI 与包体积负担，破坏纯原生定位 |
| **C. WebView 直连 Daemon Web UI** | 打开 `http://host:6767` | ~0 KB | 100% | **Relay Noise NK 下不可用** | 无直连 HTTP 地址且导航割裂 |
| **D. 本方案：离线 WebView + Compose 壳** | 单实例离线 `react-native-web` + 声明式原生槽位 | **实测核心 178 KiB gzip** | **85%（P1）→ 100%（P3）** | **100% 复用 Kotlin 长连接** | **轻量、全通道互通、崩溃进程隔离** |

---

## `web-host` 原型实测指标（已离线构建与验证）

在 [`web-host/`](web-host/) 目录中，已完整实现 Phase 1 离线宿主运行时原型并完成本地验证：

- **产物体积（`npm run build` 实测）**：
  - 生产内嵌资产 `dist/runtime.js`：**596.44 KiB raw / 178.16 KiB gzip**（仅包含 React 19 + `react-native-web` + `@tanstack/react-query` + `zod` + `@getpaseo/plugin` 宿主实现，零外网 CDN 依赖）。
- **空载内存开销**：未授权或未启用带 `clientBundle` 的插件时（如仅使用纯服务端用量插件），不初始化 WebView（**0 MB 额外内存**）。
- **自动化单元测试（`npm test` 实测 7/7 全部通过）**：
  1. 实时使用 `esbuild` 按 Paseo `compiler-build.ts` 规范编译 JSX 插件为 CJS 工厂并挂载渲染；
  2. 复现 `agent-observatory` 模式：`SidebarRow` 独立提取可点击数字角标 `3` 弹出 `openPopover`，点击行本体进入全屏页、支持受控 `Function`（`lazy-chunk`）及一键跳转 Orbit 原生对话；
  3. 复现 `paseo-bots` 模式：单组件发射多行 `SidebarRow` + `SidebarSeparator` + 安全校验后的内联 SVG，并触发 `/learn` 斜杠命令；
  4. `useSettings` 双作用域：`scope: "host"` 走 `settings.<id>.read/write` RPC 配合缓存失效，`scope: "device"` 本地隔离持久化；
  5. 双向 RPC（含 `Uint8Array` 二进制帧 Base64 往返）与 `plugin.rpc.subscribe` 流式订阅及卸载释放；
  6. 9 模块白名单安全拦截：越权导入 `node:fs` 或 `@getpaseo/plugin/client/host` 立即阻断并上报；
  7. 插件热替换 `cleanup()` 彻底清理 + `PluginErrorBoundary` 单插件崩溃隔离（不影响同主机其余插件）。

---

## 3 分钟本地构建、测试与浏览器交互预览

需要 Node.js 20+（推荐 Node 22/24），**全程离线可运行**：

```bash
cd plugin-runtime/web-host
npm install
npm run typecheck   # TypeScript 严格类型检查
npm run build       # 构建 dist/runtime.js（生产包）与 dist/preview.html（交互演示页）
npm test            # 运行全部离线单元测试（node:test + jsdom + esbuild）
```

构建完成后，直接用浏览器打开 `plugin-runtime/web-host/dist/preview.html`，即可在桌面直观体验左侧「Compose 原生槽位（含独立可点角标 `3` 与胶囊 `Checks · 3`）」与右侧「WebView 沙箱画布」的双向联动效果（支持触发审批 RPC、切换 BottomSheet 浮层与查看实时 Bridge 日志）。

---

## 目录结构

```text
plugin-runtime/
├── LICENSE                         # MIT License
├── README.md                       # 本总览文档
├── PROTOCOL.md                     # Daemon 协议映射、WebMessageChannel 双向帧与安全规范（含 P2/P3 预留）
├── docs/assets/                    # 3 张高分辨率设计/架构/路线图预览 PNG
├── web-host/                       # 可独立构建与离线单测的 react-native-web 宿主运行时原型
│   ├── package.json
│   ├── tsconfig.json
│   ├── build.mjs                   # 打包生产 dist/runtime.js 与交互式 dist/preview.html
│   ├── index.html
│   ├── src/
│   │   ├── types.ts                # 强类型双向消息与槽位定义
│   │   ├── rn-compat.ts            # react-native-web Android 兼容性封装
│   │   ├── sdk-shared.ts           # @getpaseo/plugin 共享契约（RPC/订阅/Settings/SVG 校验）
│   │   ├── bridge-client.ts        # WebMessageChannel 端口传输与多路复用桥
│   │   ├── slot-emitter.tsx        # <SidebarRow>/<ComposerPill> 声明式槽位发射器
│   │   ├── sdk-client.tsx          # @getpaseo/plugin/client Hooks 与国际化上下文
│   │   ├── ui-kit.tsx              # @getpaseo/plugin/client/ui 组件与原生对话跳板
│   │   ├── host-require.ts         # 9 模块白名单与受控求值（paseo-plugin:// 源码标记）
│   │   ├── plugin-registry.ts      # PluginClientContext 收集与热重载生命周期管理
│   │   ├── runtime-app.tsx         # 隐形槽位挂载区 + Portal 视图 + ErrorBoundary 隔离
│   │   ├── mock-demo.tsx           # 真实 CJS 工厂测试插件与交互工作台
│   │   ├── main.tsx                # 生产环境 WebView 入口
│   │   └── preview-main.tsx        # 浏览器离线演示入口
│   └── test/runtime.test.mjs       # 全离线单元测试套件
└── android-reference/              # Phase 1 精炼 Kotlin + Jetpack Compose 参考实现
    ├── README.md                   # Orbit 5 步集成指南
    ├── PluginBundleCache.kt        # noBackupFilesDir + SHA-256 原子缓存
    ├── PluginExecutionApprovalStore.kt # (serverId, pluginId) Fail-Closed 审批队列
    ├── PluginBridgeProtocol.kt     # 零三方依赖 JSON / Base64 协议编解码
    ├── PluginWebViewPool.kt        # 单实例懒启动、禁外网 403 拦截与渲染进程崩溃自愈
    └── PluginHostScreen.kt         # Compose 抽屉插件组、全屏 TopBar、BottomSheet 与授权弹窗
```
