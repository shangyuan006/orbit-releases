# 软件内反馈中转协议规范（v1）

本文档定义中转服务（`relay/`）与 Orbit 客户端（`android-reference/`）之间的完整 HTTP 交互契约。所有接口均不返回 CORS 头，面向原生移动端 / 桌面端客户端直连调用。

---

## 端点总览

| 方法与路径 | 用途 | 请求体上限 | 是否依赖 Token / R2 |
| --- | --- | --- | --- |
| `GET /health` | 存活探测 | 无 | 否（仅反映服务可达） |
| `POST /feedback` | 提交纯文本反馈 | `32,768 B` | 需 Token |
| `POST /feedback/with-images` | 提交带图反馈（1–3 张） | `2,621,440 B` | 需 Token + R2 + HTTPS 公网域名 |
| `POST /feedback/replies` | 批量查询公开回复与状态（1–10 条） | `2,048 B` | 公开仓库可免 Token（有 Token 享更高额度） |
| `POST /feedback/supplement` | 凭 `replyKey` 幂等追加文字补充 | `32,768 B` | 需 Token |
| `POST /feedback/supplement/with-images` | 凭 `replyKey` 幂等追加图文补充 | `2,621,440 B` | 需 Token + R2 + HTTPS 公网域名 |
| `GET` / `HEAD /images/v1/<YYYY-MM>/<32hex>.(png\|jpg\|webp)` | 访问托管截图 | 无 | 需 R2 |

> 其他未知路径返回 `404 {"error":"invalid"}`；已知路径不支持的方法返回 `405 {"error":"invalid"}` 并附带 `Allow` 头。

---

## 通用字段规则

- 所有 `POST` 请求必须携带 `Content-Type: application/json`（允许 `; charset=utf-8`），且 JSON 根对象字段集合必须**精确匹配**规范，多传或少传均返回 `400 {"error":"invalid"}`。
- 同时校验声明的 `Content-Length` 与流式读取的实际字节数，任一超限返回 `413 {"error":"too_large"}`。

| 字段 | 约束 |
| --- | --- |
| `category` | 默认可选 `connection`、`chat`、`console`、`ui`、`other`（可在 `createHandler({ categories })` 自定义） |
| `description` | 字符串，去除首尾空白后 `5..2000` 个 Unicode 码点；服务端清理除 `\n`/`\t` 外的控制符 |
| `diagnostics` | `null` 或 `<= 20,000` 个 Unicode 码点的字符串（创建接口中空字符串不生成诊断折叠段；补充接口中任意非 `null` 均生成） |
| `appVersion` | 最多 `32` 字符，精确匹配 `^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?(?:\+[0-9A-Za-z.]+)?$`（如 `2.4.0`、`2.4.0+92`） |
| `replyKey` | 43 字符无填充 Base64URL（`^[A-Za-z0-9_-]{43}$`），严格解码为 32 字节且末尾填充位合法 |
| `requestId` | 小写 UUID v4（36 字符） |
| `images` | 数组，`1..3` 项；每项仅含 `{"mime": "image/png"\|"image/jpeg"\|"image/webp", "data": "<base64>"}`，解码后 `16 B..512 KiB` 且校验真实文件头魔数 |

---

## 1. 创建反馈（`POST /feedback` 与 `POST /feedback/with-images`）

### Schema 1（仅单向提交）
```json
{
  "schema": 1,
  "category": "connection",
  "description": "切换 Wi-Fi 到 5G 后重连偶现卡在握手阶段",
  "diagnostics": "Orbit 2.4.0+92\n...",
  "appVersion": "2.4.0+92"
}
```
响应 `201 Created`：
```json
{
  "number": 123,
  "url": "https://github.com/shangyuan006/orbit-releases/issues/123"
}
```

### Schema 2（启用免账号回复追踪与后续补充）
在 Schema 1 基础上增加 `replyKey` 字段（若调用 `/feedback/with-images`，再增加 `images` 字段）：
```json
{
  "schema": 2,
  "category": "chat",
  "description": "切换供应商后流式输出偶发中断",
  "diagnostics": null,
  "appVersion": "2.4.0+92",
  "replyKey": "<客户端随机生成的 43 字符 Base64URL>"
}
```
响应 `201 Created`：
```json
{
  "number": 123,
  "url": "https://github.com/shangyuan006/orbit-releases/issues/123",
  "replyAccess": true
}
```
服务端会在新建 Issue 正文末尾固定附加以下两行（之后无任何额外字符或换行）：
```text
<!-- 请勿删除以下反馈追踪凭证摘要 -->
<!-- orbit-feedback-reply:v1 sha256=<64 位小写十六进制摘要> -->
```
其中摘要计算方式为：`SHA-256(UTF8("orbit/feedback/reply/v1\0" + replyKey))`。`replyKey` 原文永不发往 GitHub、永不写入日志。

---

## 2. 批量查询公开回复（`POST /feedback/replies`）

请求体（仅允许以下 2 个字段，`numbers` 为 `1..10` 个不重复正安全整数）：
```json
{
  "schema": 1,
  "numbers": [123, 124]
}
```
响应 `200 OK`：
```json
{
  "schema": 1,
  "items": [
    {
      "number": 123,
      "status": "ok",
      "state": "open",
      "locked": false,
      "canSupplement": true,
      "comments": [
        {
          "id": "1001",
          "createdAt": "2026-12-17T12:00:00Z",
          "updatedAt": "2026-12-17T12:00:00Z",
          "author": "maintainer",
          "text": "已在 v2.4.1 修复，请更新后验证。",
          "truncated": false
        }
      ]
    },
    {
      "number": 124,
      "status": "unavailable"
    }
  ]
}
```

### 过滤、缓存与重复单归并规则
- **严格校验**：非 Issue（PR）、404、或未携带 `feedbackLabel`（默认 `in-app-feedback`）的条目返回 `status: "unavailable"`；单条上游异常返回 `status: "error"`，不连坐整批请求。
- **评论筛选**：仅返回维护者账号（`maintainerIds`，且不以 `<!-- orbit-feedback-supplement:v1 ` 开头）的评论（`author: "maintainer"`），以及分诊机器人（`triageBotId` 且以 `<!-- orbit-feedback-triage:v1 -->` 开头，返回 `author: "automation"` 并剥离首行标记）。每条文本最多保留 `4000` 个 Unicode 码点（超出时 `truncated: true`），最多保留最新 `50` 条评论。
- **重复 Issue 主单归并（Canonical Merging）**：维护者在重复反馈下评论独立行 `<!-- orbit-feedback-canonical: <主单号> -->`（需位于代码块之外）并关闭重复单后，中转服务自动拉取主单下的维护者公开评论并合并返回（同时剥离标记行），状态也同步反映主单 `open/closed`，用户无需在旧单失联。
- **缓存与水位保护**：每个 Issue 及其最多 3 页（`per_page=100`）评论缓存 `10 分钟`（内存最多 500 条），过期后自动携带 `If-None-Match` 做 `304` 条件刷新；当 GitHub 响应 `X-RateLimit-Remaining < 1000` 或达到每小时读预算（默认 `1200` 次）时，仅放行已缓存命中条目，未缓存条目返回 `status: "error"`。

---

## 3. 凭凭证幂等补充（`POST /feedback/supplement` 与 `/supplement/with-images`）

请求体：
```json
{
  "schema": 1,
  "number": 123,
  "replyKey": "<创建时本地保存的 43 字符密钥>",
  "requestId": "12345678-1234-4234-8234-123456789abc",
  "description": "补传复现操作步骤与最新日志",
  "diagnostics": null,
  "appVersion": "2.4.0+92"
}
```

### 校验与幂等语义
1. **串行锁与前置拦截**：同一 Issue 编号的补充请求在实例内串行排队；检查目标存在、带反馈标签，且为 `open`、未锁定、评论数 `< 100`（否则 `403 denied` 或 `409 closed`）。
2. **末行凭证摘要校验**：仅对 Issue 正文 `body.trimEnd()` 的**最后一行**匹配 `<!-- orbit-feedback-reply:v1 sha256=... -->`，经 Web Crypto HMAC-SHA256 做恒定时间比对；用户在描述或代码块中伪造的标记行全部无效。维护者若需撤销补充权限，只需在 GitHub 编辑 Issue 正文删除末行摘要即可。
3. **幂等去重**：检查历史评论是否已存在维护者发布的 `<!-- orbit-feedback-supplement:v1 request=<requestId> -->`；若存在，直接返回 `200 OK`：
   ```json
   {
     "number": 123,
     "commentId": "2002",
     "duplicate": true
   }
   ```
   不重复发评论也不消耗新的成功写入配额。
4. **新建成功**：返回 `201 Created`（`duplicate: false`）并立即失效该 Issue 的 `/feedback/replies` 缓存。

---

## 4. 错误码规范

错误响应体统一为 `{"error":"<code>"}`：

| HTTP 状态码 | `error` 代码 | 说明 |
| --- | --- | --- |
| `400` / `404` / `405` | `invalid` | 请求头、JSON 结构、字段约束、图片魔数、路径或 HTTP 方法不合法 |
| `413` | `too_large` | 声明的 `Content-Length` 或实际流式字节超出上限 |
| `403` | `denied` | 目标不是反馈 Issue、标签缺失或 `replyKey` 摘要不匹配 |
| `409` | `closed` | Issue 已关闭、已锁定或评论数已达 100 |
| `429` | `rate_limited` | 触发本地限流或单 Issue 24 小时 6 条补充上限（含 `Retry-After` 秒头） |
| `503` | `disabled` | 服务端未配置 `FEEDBACK_GITHUB_TOKEN` 或 `FEEDBACK_DISABLED=1` |
| `503` | `images_unavailable` | 未绑定 R2 / 未配置 HTTPS 公网域名 / 图片开关关闭 / 月配额已满 |
| `503` | `unavailable` | GitHub 403/429 熔断器生效中（响应头包含 `Retry-After`） |
| `502` | `unavailable` | GitHub 上游网络超时、5xx、响应畸形或非法重定向 |

---

## 5. 默认限流参考表

| 维度 | 构造默认值（`handler.js`） | 生产推荐值（`wrangler.toml.example`） |
| --- | --- | --- |
| 创建反馈（按地址哈希 / 小时） | `3` | `10` |
| 创建反馈（全局 / 小时 & 24h） | `20` / `200` | `80` / `600` |
| 拉取回复（按地址哈希 / 小时） | `30` | `60` |
| 图片上传（按地址哈希 / 小时） | `6` | `12` |
| 图床月配额（总张数 / 总字节） | `1500` / `500 MiB` | `1500` / `500 MiB` |
| 补充预认证尝试（按地址哈希 / 小时） | `30` | `30` |
| 补充成功上限（按地址 / 24h & 按 Issue / 24h） | `10` / `6` | `10` / `6` |
