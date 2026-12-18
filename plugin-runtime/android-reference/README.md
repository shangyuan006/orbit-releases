# Orbit Android 端接入指南（Phase 1 · Kotlin + Jetpack Compose）

本目录提供与 `../web-host/` 及 `../PROTOCOL.md` 完全对齐的零非标三方依赖参考实现（包名 `com.orbit.pluginruntime`，Android 12 / API 31+），可直接整合进 Orbit 主工程。

---

## 模块职责与对接关系

| 文件 | 核心职责 | 对接 Orbit 现有能力 |
| --- | --- | --- |
| [PluginBundleCache.kt](PluginBundleCache.kt) | `noBackupFilesDir` 原子落盘 + `SHA-256` 双端校验 + `cachedClientBundles` 增量协商 | 复用现有 Paseo Daemon 连接与文件目录规范 |
| [PluginExecutionApprovalStore.kt](PluginExecutionApprovalStore.kt) | 按 `(serverId, pluginId)` 默认 Fail-Closed 持久化审批 + 顺序队列 `ApprovalQueueState` | 防止未授权第三方 `clientBundle` 直接执行 |
| [PluginBridgeProtocol.kt](PluginBridgeProtocol.kt) | Phase 1 强类型协议编解码（`org.json` 零依赖，支持 `ByteArray` Base64）+ P2/P3 预留 | 对接现有 `v2.3.5` 通用插件 RPC 与深曜石主题 Token |
| [PluginWebViewPool.kt](PluginWebViewPool.kt) | 单实例按需懒启动、`WebViewAssetLoader` 离线同源、`shouldInterceptRequest` 禁外网直连、`onRenderProcessGone` 自愈 | 沿用 `v2.3.2` 沙箱 `xterm.js` WebView 隔离思路 |
| [PluginHostScreen.kt](PluginHostScreen.kt) | Compose 原生左抽屉「插件」组、全屏 TopBar + 主机切换、`ModalBottomSheet` (80%) 与授权弹窗 | 保留 `v2.3.5` `# AI 角色` 快捷能力零回退 |

---

## 推荐接线步骤（5 步闭环）

### 1. 打包并置入离线 WebView 宿主资源
在 `../web-host/` 执行 `npm run build`，将产物放入 Android 工程 `app/src/main/assets/orbit-plugin-runtime/`：
- `index.html`
- `runtime.js`（仅 ~178 KiB gzipped，无任何外网 CDN 依赖）

### 2. 主机建连后增量同步插件目录并过授权门禁
```kotlin
// 1) 发送增量请求
val hints = bundleCache.buildCachedBundleHints(serverId)
daemonClient.sendPluginCatalogGet(hints)

// 2) 收到 plugin.catalog.get.response 后核验 SHA-256 并推入首次授权队列
val resolvedBundles = bundleCache.reconcileCatalog(serverId, response.plugins)
approvalStore.reconcileHostPlugins(serverId, resolvedBundles.map { it.id })

// 3) 仅把已明确 ALLOWED 的插件包送入 WebView；若无 UI 插件则不启动 WebView (0 MB 内存)
val approved = resolvedBundles.filter { approvalStore.isAllowed(serverId, it.id) }
if (approved.isNotEmpty()) {
    webViewPool.ensureStarted()
    webViewPool.postJson(PluginBridgeProtocol.encodeSyncBundles(serverId, approved))
}
```

### 3. 处理 `WebToHostEvent` 双向桥梁回调
```kotlin
when (event) {
    is WebToHostEvent.SlotsUpdated -> pluginUiState.updateSlots(event.snapshot)
    is WebToHostEvent.SurfaceChanged -> pluginUiState.updateSurface(event.surface, event.title)
    is WebToHostEvent.RpcInvoke -> scope.launch {
        // 复用 Orbit v2.3.5 通用插件 RPC 通道（含 Noise NK / Tailscale）
        runCatching {
            daemonClient.invokePluginRpc(event.serverId, event.pluginId, event.method, event.input, event.inputBinary)
        }.onSuccess { result ->
            webViewPool.postJson(PluginBridgeProtocol.encodeRpcResponse(event.requestId, ok = true, output = result))
        }.onFailure { err ->
            webViewPool.postJson(PluginBridgeProtocol.encodeRpcResponse(event.requestId, ok = false, error = err.message))
        }
    }
    is WebToHostEvent.Navigate -> when (event.target) {
        "agent" -> navigator.openAgentChat(event.serverId, event.id!!) // 直跳 Orbit 原生 Compose 对话页
        "workspace" -> navigator.openWorkspace(event.serverId, event.id!!)
        "externalUrl" -> externalLinkHandler.confirmAndOpen(event.url!!)
    }
}
```

### 4. 在 Compose 抽屉、输入栏与主导航中挂载原生壳层
- 左抽屉：在会话列表上方挂载 `PluginDrawerSection`，点击整行或点击独立数字角标时向 WebView 发送 `PluginBridgeProtocol.encodeInvokeSlotCallback(callbackId)`。
- 收到 `SurfaceChanged(kind = "screen" | "settings")` 时导航至 `PluginFullScreenHost`；收到 `kind = "popover"` 时弹出 `PluginPopoverBottomSheet`。
- 收到 `v2.3.5` 已支持的 `paseo-bots` 数据时，**保留 `# AI 角色` 浮层原生快速发送与 `Bot 模式` 小黑球**；同时用户可在左抽屉进入完整 `Bots` 管理页。

### 5. Android 备份排除规则（API 31+）
`PluginBundleCache` 与 `PluginExecutionApprovalStore` 均写入 `context.noBackupFilesDir`。如果工程配置了自定义 `dataExtractionRules` 或 `fullBackupContent`，请勿将 `orbit-plugin-bundles/` 与 `orbit-plugin-approvals-v1.json` 纳入云端备份，避免跨设备恢复未经本地确认的执行授权状态。
