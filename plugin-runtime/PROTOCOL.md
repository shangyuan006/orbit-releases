# Orbit 离线插件运行时通信与安全协议（v1）

本规范定义 **Orbit Android Native（Kotlin + Jetpack Compose）** 与 **离线沙箱 WebView 运行时（`web-host`）** 之间的双向桥接协议，以及它与 **Paseo Daemon** 官方插件线协议之间的精确映射。

- **Phase 1（MVP 闭环）**：已由 `../web-host/` 与 `../android-reference/` 完整实现。
- **Phase 2–3（工作区面板 / 自定义侧栏视图 / 时间线扩展）**：协议字段已全部预留，便于平滑迭代而无需破坏既有契约。

---

## 一、Paseo Daemon 协议映射

Orbit Kotlin 层通过现有安全长连接（Noise NK Relay / WSS / LAN / 用户态 Tailscale）充当所有插件流量的唯一代理：

| 协议步骤 | Paseo Daemon 消息 | Orbit Kotlin 侧职责 |
| --- | --- | --- |
| **1. 增量目录拉取** | `plugin.catalog.get.request`（携带 `cachedClientBundles: [{ id, clientBundleHash }]`） → `plugin.catalog.get.response` | 由 `PluginBundleCache.buildCachedBundleHints()` 生成本地 Hash 清单，仅拉取变更插件并在落盘前后校验 `SHA-256` |
| **2. 首次执行门禁** | 无线上消息（本地安全边界） | `PluginExecutionApprovalStore` 按 `(serverId, pluginId)` 默认 Fail-Closed 拦截；仅 `ALLOWED` 插件才送入 WebView |
| **3. 插件双向 RPC** | `plugin.rpc.invoke.request` / `response`（支持 `Uint8Array` 二进制帧） | 转发 WebView `web.rpcInvoke` 至 `DaemonClient.invokePluginRpc`；二进制载荷通过 Base64 跨 `WebMessageChannel` 往返 |
| **4. 实时事件订阅** | `plugin.rpc.subscribe.request` / `plugin.rpc.event` / `plugin.rpc.closed` | 按 `subscriptionId` 多路复用转发 `snapshot` / `update` / `closed` / `error`；WebView 卸载组件时立即发送 `web.subStop` 释放服务端订阅 |
| **5. 插件设置读写** | `settings.<id>.read` / `settings.<id>.write` / `settings.<id>.reset` | `scope: "host"` 经 RPC 读写并响应 `status: plugin_settings_changed` 刷新；`scope: "device"` 存放在 WebView 隔离同源存储 |
| **6. 目录热更通知** | `status` (`plugin_catalog_changed` / `plugin_settings_changed`) | 目录变更时重走 `reconcileCatalog`，向 WebView 推入 `host.syncBundles` 触发热替换与旧实例 `cleanup()` |

---

## 二、WebMessageChannel 双向传输协议

### 传输层约定
- 运行时入口加载自 `WebViewAssetLoader` 虚拟源：`https://appassets.androidplatform.net/orbit-plugin-runtime/index.html`。
- 禁止使用 `@JavascriptInterface` 向全局注入敏感对象；页面 `onPageFinished` 后，Kotlin 调用 `WebViewCompat.createWebMessageChannel` 创建成对 `MessagePort`，将 `port1` 通过 `postWebMessage("", arrayOf(port1), SANDBOX_ORIGIN)` 交付给 WebView。
- 所有控制消息均以 JSON 字符串在隔离端口间传输；二进制入参/出参通过 `inputBinaryBase64` / `outputBinaryBase64`（无换行 Base64）编解码。

---

## 三、Host → WebView 控制消息

### 1. `host.init`
在 `web.ready` 抵达后初始化语言、主题（11 个语义色 + 9 档字号）、布局尺寸、已连接主机摘要、**已授权的** 插件 Bundle 及主机初始状态快照：

```json
{
  "type": "host.init",
  "locale": "zh-CN",
  "theme": {
    "colors": {
      "surface0": "#090b0f",
      "surface1": "#11141b",
      "surface2": "#171b24",
      "border": "rgba(255, 255, 255, 0.10)",
      "foreground": "#f3f5f8",
      "foregroundMuted": "#9aa4b5",
      "accent": "#38bdf8",
      "accentForeground": "#090b0f",
      "statusSuccess": "#34d399",
      "statusWarning": "#f59e0b",
      "statusDanger": "#fb7185"
    },
    "fontSize": { "sm": 12, "base": 14, "lg": 16, "xl": 19, "2xl": 22, "3xl": 26, "4xl": 30, "content": 14.5, "code": 12.5 }
  },
  "layout": { "compact": true, "width": 390, "height": 844 },
  "hosts": [{ "serverId": "srv-1", "label": "My-PC", "status": "online" }],
  "bundles": [{ "serverId": "srv-1", "pluginId": "agent-observatory", "clientBundleHash": "...", "clientBundle": "(function(require){...})" }],
  "stateByServer": { "srv-1": { "workspaces": [], "agents": [], "projects": [], "terminals": [] } }
}
```

### 2. 增量同步、主题与状态消息
- `host.syncBundles`: `{ serverId, bundles }` —— 全量替换该主机已授权插件清单（移除旧插件触发 `cleanup()`，新 Hash 触发重评估）。
- `host.removeHost`: `{ serverId }` —— 断开并移除主机时卸载该主机全部插件实例。
- `host.themeChanged` / `host.localeChanged` / `host.layoutChanged` / `host.hostsUpdated` / `host.stateUpdated`。
- `host.settingsChanged`: `{ serverId, pluginId, settingsId }` —— 失效对应插件的设置 Query 缓存。

### 3. 表面切换与槽位回调消息
- `host.openSurface`: `{ surface: ActiveSurfaceTarget | null }`
  - `kind`: `"screen"` | `"settings"` | `"popover"` | `"panel"`（P2）| `"sidebarView"`（P2）
  - 传入 `null` 关闭当前插件表面并清理订阅。
- `host.invokeSlotCallback`: `{ callbackId, context? }` —— 当用户在 Compose 原生抽屉点击某行、单独点击数字角标或点击输入框胶囊时下发。
- `host.invokeSlashCommand`: `{ serverId, pluginId, commandName, args, workspaceId?, agentId? }`
- `host.invokeCommandCenterItem`: `{ serverId, pluginId, itemId, workspaceId?, agentId? }`

### 4. RPC 与订阅回包
- `host.rpcResponse`: `{ requestId, ok, output?, outputBinaryBase64?, error? }`
- `host.subEvent`: `{ subscriptionId, eventKind: "snapshot"|"update"|"closed"|"error", payload?, error? }`

---

## 四、WebView → Host 事件与声明式槽位协议

### 1. `web.ready`
页面挂载完成并准备接收 `host.init`。

### 2. `web.slotsUpdated`（声明式原生槽位核心协议）
插件在隐形渲染树中执行 React Hook 后，将 `<SidebarRow>`、`<SidebarSeparator>`、`<ComposerPill>` 序列化为如下增量结构同步给 Compose 原生绘制：

```json
{
  "type": "web.slotsUpdated",
  "snapshot": {
    "sidebarRows": [
      {
        "kind": "row",
        "serverId": "srv-1",
        "pluginId": "agent-observatory",
        "section": "header",
        "contributionId": "observatory",
        "rowId": "srv-1:agent-observatory:observatory:observatory",
        "label": "Agent 观测台",
        "icon": { "kind": "lucide", "name": "Orbit" },
        "active": false,
        "callbackId": "sidebar-row:...",
        "badge": {
          "text": "3",
          "tone": "amber",
          "clickable": true,
          "callbackId": "sidebar-trailing:..."
        }
      }
    ],
    "composerPills": [
      {
        "serverId": "srv-1",
        "pluginId": "agent-observatory",
        "contributionId": "checks",
        "pillId": "...",
        "label": "Checks · 3",
        "icon": { "kind": "lucide", "name": "Scan" },
        "tone": "warning",
        "callbackId": "composer-pill:..."
      }
    ],
    "slashCommands": [{ "serverId": "srv-1", "pluginId": "paseo-bots", "commandId": "learn", "name": "learn", "description": "总结本轮技能", "context": "agent" }],
    "commandCenterItems": [],
    "headerButtons": [],
    "capabilities": [{ "serverId": "srv-1", "pluginId": "tree-sidebar", "workspacePanels": [], "agentPanels": ["background-work"], "filePanels": [], "sidebarViews": ["tree-sidebar"], "timelineRenderers": [], "themes": [] }]
  }
}
```

> **设计要点**：若 `badge.clickable == true`，Orbit 左抽屉可把数字角标单独设为可点胶囊（触发 `badge.callbackId` 弹出 `ModalBottomSheet`），点击行其余区域则触发 `row.callbackId`（跳转全屏 `PluginFullScreenHost`），完整复刻 `agent-observatory` 的桌面与移动端交互语义。

### 3. 交互控制、RPC 与错误上报
- `web.surfaceChanged`: `{ surface, title? }` —— WebView 内插件调用 `openScreen` / `openPopover` / `tab.setTitle` 时通知 Kotlin 切换原生路由或打开 `ModalBottomSheet`。
- `web.rpcInvoke` / `web.subStart` / `web.subStop` / `web.paseoCall`。
- `web.navigate`: `{ serverId, target: "agent"|"workspace"|"terminal"|"project"|"externalUrl"|"settings", id?, url? }` —— 切回 Orbit 原生页面或由原生确认后唤起外链。
- `web.toast`: `{ message, variant }` / `web.copyText`: `{ text }`。
- `web.pluginError`: `{ serverId, pluginId, phase: "eval"|"render"|"runtime", message }` —— 单插件异常由 `PluginErrorBoundary` 捕获隔离，不影响其余插件或宿主进程。

---

## 五、安全白名单与威胁边界

1. **宿主模块 9 项严格白名单**：`createHostRequire` 仅放行 `react`、`react/jsx-runtime`、`react-native`、`@tanstack/react-query`、`zod`、`@getpaseo/plugin`、`@getpaseo/plugin/client`、`@getpaseo/plugin/client/ui`、`@getpaseo/plugin/client/react-native`；其余任何模块导入（含 `node:*` 及私有 `@getpaseo/plugin/client/host`）直接抛错终止并上报 `web.pluginError`。
2. **禁止外网直连与本地文件探针**：Android `PluginWebViewPool` 强制 `allowFileAccess = false`、`allowContentAccess = false`，且 `shouldInterceptRequest` 对一切非 `https://appassets.androidplatform.net/orbit-plugin-runtime/` 请求返回 HTTP 403。
3. **内联 SVG 清洗**：`<Icon>` 与槽位图标仅接受不含 `<script>`、事件属性（`on*`）、`javascript:` 或 `<foreignObject>` 且体积 `<= 16 KiB` 的纯静态 SVG。
4. **受控动态分包求值**：`evaluatePluginBundle` 为插件及 `lazy-chunk` 注入带 `paseo-plugin://<server>/<plugin>/` 标签的受控 `Function` 包装，执行仍完全锁死在离线 WebView 渲染进程内；即使触发进程崩溃，也由 `onRenderProcessGone` 自动清理恢复，确保 Orbit 主进程零闪退风险。
