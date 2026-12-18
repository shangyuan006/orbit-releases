package com.orbit.feedback

import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

/**
 * 反馈中转客户端（支持主/备双端点自动切换与零中继浏览器降级 URL）。
 *
 * 默认提供标准 HttpURLConnection 传输实现；Orbit 可通过实现 [HttpTransport] 无缝桥接现有 OkHttp / Ktor 客户端。
 */
class FeedbackRelayClient(
    private val endpoints: List<String>,
    private val transport: HttpTransport = HttpUrlConnectionTransport(),
    private val targetIssueRepo: String = "shangyuan006/orbit-releases",
) {
    interface HttpTransport {
        fun postJson(url: String, body: ByteArray, timeoutMs: Int, maxResponseBytes: Int): HttpResponse
    }

    data class HttpResponse(
        val statusCode: Int,
        val retryAfterHeader: String?,
        val body: ByteArray,
    )

    sealed class Outcome<out T> {
        data class Success<T>(val value: T) : Outcome<T>()
        data class Failure(
            val code: String,
            val userMessage: String,
            val retryAtEpochMs: Long? = null,
        ) : Outcome<Nothing>()
    }

    fun submit(request: CreateFeedbackRequest, nowEpochMs: Long = System.currentTimeMillis()): Outcome<CreateFeedbackReceipt> {
        val withImages = request.images.isNotEmpty()
        val path = if (withImages) "/feedback/with-images" else "/feedback"
        val json = JSONObject().apply {
            put("schema", request.schema)
            put("category", request.category.wireValue)
            put("description", request.description.trim())
            put("diagnostics", request.diagnostics ?: JSONObject.NULL)
            put("appVersion", request.appVersion)
            if (request.schema == 2) {
                put("replyKey", requireNotNull(request.replyKey) { "Schema 2 requires replyKey" })
            }
            if (withImages) {
                put("images", encodeImagesJson(request.images))
            }
        }
        return postWithFailover(path, json, timeoutMs = if (withImages) 20_000 else 12_000, nowEpochMs = nowEpochMs) { resp ->
            CreateFeedbackReceipt(
                number = resp.getLong("number"),
                url = resp.getString("url"),
                replyAccess = resp.optBoolean("replyAccess", false),
            )
        }
    }

    fun fetchReplies(numbers: List<Long>, nowEpochMs: Long = System.currentTimeMillis()): Outcome<List<FeedbackReplyItem>> {
        val distinct = numbers.filter { it > 0L }.distinct().take(10)
        if (distinct.isEmpty()) return Outcome.Success(emptyList())
        val json = JSONObject().apply {
            put("schema", 1)
            put("numbers", JSONArray(distinct))
        }
        return postWithFailover("/feedback/replies", json, timeoutMs = 15_000, maxResponseBytes = 512 * 1024, nowEpochMs = nowEpochMs) { resp ->
            val itemsJson = resp.getJSONArray("items")
            val result = ArrayList<FeedbackReplyItem>(itemsJson.length())
            for (i in 0 until itemsJson.length()) {
                val obj = itemsJson.getJSONObject(i)
                val status = obj.getString("status")
                if (status != "ok") {
                    result.add(FeedbackReplyItem(number = obj.getLong("number"), status = status))
                    continue
                }
                val commentsArr = obj.getJSONArray("comments")
                val comments = ArrayList<FeedbackComment>(commentsArr.length())
                for (j in 0 until commentsArr.length()) {
                    val c = commentsArr.getJSONObject(j)
                    comments.add(
                        FeedbackComment(
                            id = c.getString("id"),
                            createdAt = c.getString("createdAt"),
                            updatedAt = c.getString("updatedAt"),
                            author = c.getString("author"),
                            text = c.getString("text"),
                            truncated = c.optBoolean("truncated", false),
                        ),
                    )
                }
                result.add(
                    FeedbackReplyItem(
                        number = obj.getLong("number"),
                        status = status,
                        state = obj.getString("state"),
                        locked = obj.getBoolean("locked"),
                        canSupplement = obj.getBoolean("canSupplement"),
                        comments = comments,
                    ),
                )
            }
            result
        }
    }

    fun supplement(request: SupplementRequest, nowEpochMs: Long = System.currentTimeMillis()): Outcome<SupplementReceipt> {
        val withImages = request.images.isNotEmpty()
        val path = if (withImages) "/feedback/supplement/with-images" else "/feedback/supplement"
        val json = JSONObject().apply {
            put("schema", 1)
            put("number", request.number)
            put("replyKey", request.replyKey)
            put("requestId", request.requestId)
            put("description", request.description.trim())
            put("diagnostics", request.diagnostics ?: JSONObject.NULL)
            put("appVersion", request.appVersion)
            if (withImages) {
                put("images", encodeImagesJson(request.images))
            }
        }
        return postWithFailover(path, json, timeoutMs = if (withImages) 20_000 else 12_000, nowEpochMs = nowEpochMs) { resp ->
            SupplementReceipt(
                number = resp.getLong("number"),
                commentId = resp.getString("commentId"),
                duplicate = resp.optBoolean("duplicate", false),
            )
        }
    }

    /** 全部中继不可用或用户选择“改用浏览器提交”时，生成预填脱敏内容的 GitHub Issue 链接。 */
    fun buildBrowserFallbackUrl(category: FeedbackCategory, description: String, diagnostics: String?, appVersion: String): String {
        val firstLine = FeedbackProtocol.truncateCodePoints(description.trim().lineSequence().firstOrNull().orEmpty(), 40)
        val title = "[反馈] ${category.displayLabel}：$firstLine"
        val body = buildString {
            appendLine("来自 Orbit $appVersion")
            appendLine()
            appendLine("**分类**：${category.displayLabel}")
            appendLine()
            appendLine("**描述**")
            appendLine("```")
            appendLine(FeedbackProtocol.truncateCodePoints(description.trim(), 1500))
            appendLine("```")
            if (!diagnostics.isNullOrBlank()) {
                appendLine()
                appendLine("**脱敏诊断摘要**")
                appendLine("```")
                appendLine(FeedbackProtocol.truncateCodePoints(diagnostics.trim(), 2500))
                appendLine("```")
            }
        }
        return "https://github.com/$targetIssueRepo/issues/new" +
            "?title=${URLEncoder.encode(title, "UTF-8")}" +
            "&body=${URLEncoder.encode(body, "UTF-8")}"
    }

    private fun <T> postWithFailover(
        path: String,
        bodyJson: JSONObject,
        timeoutMs: Int,
        maxResponseBytes: Int = 64 * 1024,
        nowEpochMs: Long,
        parseSuccess: (JSONObject) -> T,
    ): Outcome<T> {
        val payload = bodyJson.toString().toByteArray(Charsets.UTF_8)
        var lastFailure: Outcome.Failure? = null

        for (base in endpoints) {
            val cleanBase = base.trim().trimEnd('/')
            if (!cleanBase.startsWith("https://")) continue
            val url = "$cleanBase$path"
            val response = try {
                transport.postJson(url, payload, timeoutMs, maxResponseBytes)
            } catch (_: Exception) {
                lastFailure = Outcome.Failure("network", "无法连接到反馈服务，请检查网络或改用浏览器提交。")
                continue
            }

            if (response.statusCode in 200..299) {
                return try {
                    val obj = JSONObject(response.body.toString(Charsets.UTF_8))
                    Outcome.Success(parseSuccess(obj))
                } catch (_: Exception) {
                    Outcome.Failure("bad_body", "反馈服务响应格式异常，请稍后重试。")
                }
            }

            val errorCode = runCatching {
                JSONObject(response.body.toString(Charsets.UTF_8)).optString("error", "unavailable")
            }.getOrDefault("unavailable")
            val retryAt = FeedbackProtocol.parseRetryAfterEpochMs(response.retryAfterHeader, nowEpochMs)
            val failure = mapError(response.statusCode, errorCode, retryAt)
            lastFailure = failure

            // 主线因熔断 / 5xx 不可用时继续尝试备线；输入校验或权限/状态错误直接终止并提示用户。
            if (errorCode in setOf("invalid", "too_large", "denied", "closed", "images_unavailable")) {
                return failure
            }
        }
        return lastFailure ?: Outcome.Failure("unavailable", "当前未配置可用的反馈中转地址，请改用浏览器提交。")
    }

    private fun encodeImagesJson(images: List<FeedbackImagePayload>): JSONArray = JSONArray().apply {
        for (img in images) {
            put(
                JSONObject().apply {
                    put("mime", img.mime)
                    put("data", img.data)
                },
            )
        }
    }

    private fun mapError(statusCode: Int, errorCode: String, retryAt: Long?): Outcome.Failure = when (errorCode) {
        "invalid" -> Outcome.Failure(errorCode, "提交内容不符合要求，请检查描述长度或截图格式。")
        "too_large" -> Outcome.Failure(errorCode, "提交内容过长，请精简描述或减少截图数量。")
        "denied" -> Outcome.Failure(errorCode, "无法补充此反馈（凭证失效或编号无效），请新建一条反馈并注明原编号。")
        "closed" -> Outcome.Failure(errorCode, "该反馈已关闭或已锁定，无法继续补充。")
        "rate_limited" -> Outcome.Failure(errorCode, "提交或刷新过于频繁，请稍后再试。", retryAt)
        "images_unavailable" -> Outcome.Failure(errorCode, "当前截图托管暂不可用（可能已达本月限额或备线纯文本模式），请移除图片后提交或改用浏览器。")
        "disabled" -> Outcome.Failure(errorCode, "当前反馈通道维护中，请稍后再试或改用浏览器提交。")
        else -> Outcome.Failure(
            code = if (statusCode == 503) "unavailable" else errorCode,
            userMessage = "反馈服务暂时不可用，请稍后重试或改用浏览器提交。",
            retryAtEpochMs = retryAt,
        )
    }

    private class HttpUrlConnectionTransport : HttpTransport {
        override fun postJson(url: String, body: ByteArray, timeoutMs: Int, maxResponseBytes: Int): HttpResponse {
            val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                instanceFollowRedirects = false
                connectTimeout = timeoutMs
                readTimeout = timeoutMs
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
                setRequestProperty("Accept", "application/json")
                setFixedLengthStreamingMode(body.size)
            }
            try {
                conn.outputStream.use { it.write(body) }
                val code = conn.responseCode
                val stream = if (code in 200..399) conn.inputStream else (conn.errorStream ?: conn.inputStream)
                val responseBytes = ByteArrayOutputStream()
                if (stream != null) {
                    stream.use { input ->
                        val buf = ByteArray(4096)
                        var total = 0
                        while (true) {
                            val n = input.read(buf)
                            if (n <= 0) break
                            total += n
                            if (total > maxResponseBytes) throw IOException("Response exceeds $maxResponseBytes bytes")
                            responseBytes.write(buf, 0, n)
                        }
                    }
                }
                return HttpResponse(
                    statusCode = code,
                    retryAfterHeader = conn.getHeaderField("Retry-After"),
                    body = responseBytes.toByteArray(),
                )
            } finally {
                conn.disconnect()
            }
        }
    }
}
