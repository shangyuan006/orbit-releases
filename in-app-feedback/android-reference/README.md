# Orbit Android 端接入指南（Kotlin + Jetpack Compose / API 31+）

本目录提供与 `../relay/` 协议完全对齐的零三方依赖参考实现，可直接复制或改写集成到 Orbit 私有源码工程中。

## 文件职责

| 文件 | 核心职责 | 对接 Orbit 现有模块 |
| --- | --- | --- |
| [FeedbackProtocol.kt](FeedbackProtocol.kt) | 协议模型、`SecureRandom` 生成 43 字符 `replyKey`、UUID v4 `requestId`、指数退避轮询调度器 `FeedbackPollScheduler` | 对应 Orbit 现有分类与版本号格式（如 `2.4.0+92`） |
| [FeedbackImageSanitizer.kt](FeedbackImageSanitizer.kt) | Android 12+ `ImageDecoder` 解码缩放（长边 `<= 1600px`）、重绘彻底剥离 EXIF/GPS、压缩至 `<= 512 KiB`（优先 PNG） | 直接对接 Orbit 前台「摇一摇截屏反馈」(`sanitizeBitmap`) 与系统相册选图 (`sanitizeUri`) |
| [FeedbackKeystoreStore.kt](FeedbackKeystoreStore.kt) | Android Keystore `AES/GCM/NoPadding` 加密本地凭证与回复历史，存于 `noBackupFilesDir` | 保管每条反馈的 `number`、`replyKey`、`unreadCount` 与 `pendingSupplement` |
| [FeedbackRelayClient.kt](FeedbackRelayClient.kt) | 主备双端点自动切换、`Retry-After` 退避、错误码本地化映射、零中继浏览器兜底 URL 生成器 | 复用 Orbit 主备容灾思路；可实现 `HttpTransport` 接入现有 OkHttp/Ktor 客户端 |

---

## 推荐接入流程

### 1. 接入「摇一摇截屏反馈」与「脱敏诊断日志」
- 用户摇一摇触发截屏后，把当前界面 `Bitmap` 传给 `FeedbackImageSanitizer.sanitizeBitmap(bitmap)`，即可直接得到已剥离系统元信息、体积受控的 `FeedbackImagePayload` 预览缩略图；支持继续从相册补选最多 3 张。
- 复用 Orbit 现有「一键打包脱敏诊断日志」生成的纯文本摘要（或关键日志尾部），经 `FeedbackProtocol.truncateCodePoints(diag, 20_000)` 截断后作为 `diagnostics` 字段随反馈一同提交；提交前提示用户**复核描述与截图内不含主机令牌或敏感隐私**。

### 2. 提交反馈并保存本地追踪凭证
```kotlin
val replyKey = FeedbackProtocol.newReplyKey()
val request = CreateFeedbackRequest(
    schema = 2,
    category = selectedCategory,
    description = userText,
    diagnostics = sanitizedDiagnostics,
    appVersion = BuildConfig.VERSION_NAME, // 如 "2.4.0+92"
    replyKey = replyKey,
    images = attachedImages,
)
when (val outcome = client.submit(request)) {
    is FeedbackRelayClient.Outcome.Success -> {
        val now = System.currentTimeMillis()
        store.update { list ->
            list.add(
                0,
                FeedbackRecord(
                    number = outcome.value.number,
                    url = outcome.value.url,
                    createdAtEpochMs = now,
                    category = selectedCategory,
                    summary = FeedbackProtocol.truncateCodePoints(userText.trim(), 40),
                    replyKey = replyKey,
                    canSupplement = outcome.value.replyAccess,
                    nextCheckAtEpochMs = FeedbackPollScheduler.firstCheckEpochMs(now, Math.random()),
                ),
            )
        }
    }
    is FeedbackRelayClient.Outcome.Failure -> {
        // 提示错误并提供“改用浏览器提交”按钮：client.buildBrowserFallbackUrl(...)
    }
}
```

### 3. 在「设置 → 我的反馈」追踪维护者回复与追加补充
- **列表与详情页（Jetpack Compose）**：通过 `store.snapshot()` 渲染用户提交过的历史反馈，标题旁用 `store.unreadCount()` 展示未读红点；打开某条反馈详情时将其 `comments` ID 写入 `readCommentIds`。
- **静默轮询（WorkManager / 前台生命周期）**：仅对 `nextCheckAtEpochMs <= now` 且尚未关闭的记录批量调用 `client.fetchReplies(numbers)`（每次最多 10 条），拉到维护者新回复后更新 `comments` 并触发本地通知或角标刷新；未命中或出错时由 `FeedbackPollScheduler.nextCheckEpochMs(...)` 自动退避。
- **幂等追加补充**：当 `record.maySupplement` 为 `true` 时开放补充输入框，先持久化 `pendingSupplement`（含固定 `requestId`）再调用 `client.supplement(...)`；若网络超时失败，用户点“重试”时复用同一个 `requestId`，服务端会自动去重并返回 `duplicate = true`，绝不会产生重复评论。

### 4. 安全注意（Android 备份排除）
- `FeedbackKeystoreStore` 默认将文件保存在 `context.noBackupFilesDir`，Android Auto Backup 不会上传该文件。
- 如果工程中自定义了 `android:dataExtractionRules`（API 31+）或 `android:fullBackupContent`，请确保不要把 `orbit-feedback-v1.dat` 纳入云备份规则，因为 Android Keystore 私钥本身不可跨设备迁移，恢复后的密文也无法在新机解密，且能防止追踪密钥意外流转到第三方备份。
