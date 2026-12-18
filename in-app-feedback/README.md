# Orbit 免 GitHub 账号软件内反馈适配方案

面向 **Orbit** 闭源 Android 客户端（Kotlin + Jetpack Compose，Android 12 / API 31+）的一套完整、可独立部署的**免 GitHub 账号软件内反馈闭环方案**：

- **零数据库、令牌不进客户端**：仅需一个轻量边缘中转服务（Cloudflare Workers + R2 或 Deno Deploy），GitHub Fine-grained PAT 仅存放在服务端 Secret 中；GitHub Issues 即唯一持久存储。
- **单向投稿 + 双向追踪与幂等补充**：客户端本地生成 256-bit 随机 `replyKey`，仅把带域前缀的 SHA-256 摘要随 Issue 正文公开；用户在 App 内「我的反馈」即可无账号拉取维护者回复、查看未读红点，并凭本地 `replyKey` 与 `requestId` 幂等追加日志与截图。
- **无痛对接 Orbit 现有能力**：可直接复用 Orbit 已有的「摇一摇截屏反馈」「一键打包脱敏诊断日志」「Android 12+ `ImageDecoder`」与多线路自动降级思路。
- **独立目录 + MIT 许可**：全部文件位于 `in-app-feedback/`（不改动发布仓现有 `README.md`），采用 **MIT License**，方便 Orbit 闭源客户端与私有后端无顾虑整合或迁入独立仓库。

---

## 整体架构

```mermaid
flowchart LR
    App["Orbit Android App\n(摇一摇截屏 + 脱敏日志 + Keystore 凭证)"]
    Relay1["主线中继\n(Cloudflare Workers + 自定义域名)"]
    Relay2["备线中继\n(Deno Deploy 纯文本容灾)"]
    R2["Cloudflare R2\n(img/v1/* + 月度 CAS 配额)"]
    GH["GitHub Issues\n(shangyuan006/orbit-releases)"]
    Maintainer["维护者直接评论 Issue\n(可选 <!-- orbit-feedback-canonical: N --> 归并)"]

    App -->|"POST /feedback/with-images\n或 /feedback (主备切换)"| Relay1
    App -.->|"主线网络失败时降级\nPOST /feedback (纯文本)"| Relay2
    Relay1 -->|"魔数校验 + CAS 配额预扣"| R2
    Relay1 -->|"创建带 in-app-feedback 标签 Issue\n末行写入 sha256(replyKey)"| GH
    Relay2 -->|"创建纯文本 Issue"| GH
    Maintainer -->|"GitHub 网页或通知直接回复"| GH
    App -->|"POST /feedback/replies\n(10m 缓存 + ETag)"| Relay1
    App -->|"POST /feedback/supplement*\n(HMAC 校验末行摘要 + requestId 去重)"| Relay1
    App -.->|"全中继不可用时\n浏览器打开预填 issues/new"| GH
```

---

## 与 Orbit 现有能力的结合点

| Orbit 已有能力 | 本方案如何衔接 | 参考位置 |
| --- | --- | --- |
| **前台「摇一摇截屏反馈」** | 将捕获的 `Bitmap` 直接传入 `FeedbackImageSanitizer.sanitizeBitmap()`，自动缩放至长边 `<= 1600px`、重绘剥离全部 EXIF/GPS 并压缩至 `<= 512 KiB`（高清晰度终端/设置截图优先无损 PNG） | [FeedbackImageSanitizer.kt](android-reference/FeedbackImageSanitizer.kt) |
| **系统相册选图（`ImageDecoder`）** | 延续 Orbit v2.4.0 的 Android 12+ 原生 `ImageDecoder` 路径（兼容 HEIF / UltraHDR / AVIF 并自动处理 EXIF 旋转），先探测像素上限防 OOM 再重绘脱敏 | [FeedbackImageSanitizer.kt](android-reference/FeedbackImageSanitizer.kt) |
| **一键打包脱敏诊断日志** | 复用现有脱敏日志生成器输出纯文本，按 Unicode 码点安全截断至 `20,000` 字符以内填入 `diagnostics` 字段，由服务端折叠为 `<details><summary>诊断信息</summary>` | [FeedbackProtocol.kt](android-reference/FeedbackProtocol.kt) |
| **国内无代理多源直连容灾** | `FeedbackRelayClient` 原生支持 `primary + fallback` 双端点自动切换（自定义域名 Cloudflare Worker 主线 + Deno Deploy 备线），全不可用时一键生成预填 `issues/new` 浏览器链接兜底 | [FeedbackRelayClient.kt](android-reference/FeedbackRelayClient.kt) |
| **版本号格式（如 `2.4.0+92`）** | 服务端与客户端协议均原生放行 `^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?(?:\+[0-9A-Za-z.]+)?$` | [handler.js](relay/handler.js) |

---

## 目录结构

```text
in-app-feedback/
├── LICENSE                       # MIT 许可证
├── README.md                     # 本总览文档
├── PROTOCOL.md                   # 完整 HTTP 接口、错误码、摘要与防滥用协议规范
├── relay/                        # 零依赖中转服务（Workers + R2 / Deno Deploy / Node 24）
│   ├── package.json
│   ├── wrangler.toml.example     # 脱敏部署配置模板
│   ├── handler.js                # 核心处理器（导出 DEFAULT_CATEGORIES 与 createHandler）
│   ├── worker.js                 # Cloudflare Workers 入口
│   ├── main.js                   # Deno Deploy 纯文本备线入口
│   └── test/handler.test.js      # Node 24 全离线单元测试（mock fetch + mock R2）
└── android-reference/            # Orbit Android 端 Kotlin 参考接入包
    ├── README.md
    ├── FeedbackProtocol.kt
    ├── FeedbackImageSanitizer.kt
    ├── FeedbackKeystoreStore.kt
    └── FeedbackRelayClient.kt
```

---

## 5 分钟快速部署（中转端）

### 1. 本地验证
需 Node.js 22+/24+（零 `npm install`，无任何外部依赖）：
```bash
cd in-app-feedback/relay
npm test
```

### 2. 创建最小权限 GitHub Fine-grained PAT
1. 打开 GitHub **Settings → Developer settings → Personal access tokens → Fine-grained tokens**。
2. **Repository access** 选择 **Only select repositories** → 仅勾选 `shangyuan006/orbit-releases`。
3. **Permissions → Repository permissions** 仅开启 **Issues: Read and write**（`Metadata: Read-only` 会自动附带）。
4. 妥善设置有效期，切勿将令牌写入客户端 APK 或任何仓库文件。

### 3. 部署主线：Cloudflare Workers + R2（支持图文 + 回复 + 补充）
1. 在 Cloudflare 控制台新建 R2 Bucket（例如 `orbit-feedback-images`），并建议在 Worker 绑定自己的自定义 HTTPS 域名（如 `https://feedback.yourdomain.com`，避免部分地区 `*.workers.dev` 访问受阻）。
2. 复制模板并配置参数：
   ```bash
   cd in-app-feedback/relay
   cp wrangler.toml.example wrangler.toml
   # 编辑 wrangler.toml：取消 [[r2_buckets]] 注释，并将 FEEDBACK_PUBLIC_ORIGIN 改为你的自定义 HTTPS 域名
   ```
3. 注入 GitHub Secret 并部署：
   ```bash
   npx wrangler login
   npx wrangler secret put FEEDBACK_GITHUB_TOKEN
   npx wrangler deploy
   ```
4. 验证：`curl https://feedback.yourdomain.com/health` 返回 `{"ok":true}`。

### 4. 部署备线（可选）：Deno Deploy（纯文本提交 + 回复轮询 + 补充）
1. 登录 Deno Deploy 创建新项目并指向独立仓库中的 `relay/main.js`。
2. 配置环境变量 `FEEDBACK_GITHUB_TOKEN`（Secret）、`FEEDBACK_REPO=shangyuan006/orbit-releases`、`FEEDBACK_MAINTAINER_IDS=86616346`。
3. 将 Deno 地址作为 `FeedbackRelayClient` 的第二个备选端点；由于备线不带 R2，发送截图时仅主线可用，纯文本反馈、回复拉取与文字补充可无缝故障转移。

> 紧急熔断：若遇到异常刷帖，在控制台设置环境变量 `FEEDBACK_DISABLED=1` 即可秒级关停写入（`/health` 与 `/feedback/replies` 仍可只读使用）；若仅需关停图床，设置 `FEEDBACK_IMAGES_DISABLED=1`。

---

## 安全与隐私边界

1. **凭证不外泄**：GitHub PAT 只存在于服务端环境变量；客户端的 `replyKey` 仅加密保存在 Android Keystore 保护的 `noBackupFilesDir` 文件中，GitHub 正文末行只存不可逆的域隔离 SHA-256 摘要，服务端通过 Web Crypto HMAC 做恒定时间校验。
2. **不信任转发头，不留存原 IP**：Workers 仅读取平台注入的 `CF-Connecting-IP`，Deno 仅读取 `info.remoteAddr.hostname`；内存中只保存 `SHA-256("address:" + ip)`，不落盘、不输出日志。
3. **防注入与富文本隔离**：
   - Issue 标题去除换行与控制符，并将 `@`、`#` 替换为全角 `＠`、`＃`，防止恶意提及或关联无关 Issue；
   - 描述与诊断文本置于动态长度反引号围栏内（取正文最长连续反引号 `+ 1`），防止用户输入跳出代码块插入外链、图片或伪造 HTML 注释凭证；
   - 截图先经前端 `ImageDecoder` + `Bitmap` 重绘彻底剥离 EXIF，再经服务端验证文件魔数，读取响应强制携带 `X-Content-Type-Options: nosniff` 与 `Content-Security-Policy: default-src 'none'; sandbox`。
4. **多重防刷与上游熔断**：
   - 创建限流：每地址默认 10/小时（`handler.js` 构造默认 3/小时，`wrangler.toml.example` 推荐 10/小时）+ 全局 80/小时 & 600/24h；
   - 图床月配额：每次上传前通过 R2 条件 `PUT`（`etagMatches` / `etagDoesNotMatch`）原子预扣月计数与总字节，GitHub 明确拒绝（4xx）时自动删图回滚；
   - 上游保护：GitHub 返回 403/429 时触发全局共享熔断器（按 `Retry-After` / `X-RateLimit-Reset` 最长暂停 1 小时）；`X-RateLimit-Remaining < 1000` 自动暂停非缓存回复拉取，优先保障新反馈提交通道。
5. **脱敏日志**：服务端异常日志仅输出 `relay_error stage=<阶段> status=<状态码> kind=<类别>`，绝不打印请求头、正文、用户文本、IP、令牌或 `replyKey`。
