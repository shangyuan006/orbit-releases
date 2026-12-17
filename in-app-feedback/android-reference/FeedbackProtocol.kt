package com.orbit.feedback

import java.security.SecureRandom
import java.time.Instant
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Base64
import java.util.Locale
import java.util.UUID
import java.util.concurrent.TimeUnit
import kotlin.math.min
import kotlin.math.pow

enum class FeedbackCategory(val wireValue: String, val displayLabel: String) {
    CONNECTION("connection", "连接与保活"),
    CHAT("chat", "对话与模型"),
    CONSOLE("console", "主机与终端"),
    UI("ui", "界面与分享"),
    OTHER("other", "其他");

    companion object {
        fun fromWire(value: String?): FeedbackCategory =
            entries.firstOrNull { it.wireValue == value } ?: OTHER
    }
}

data class FeedbackImagePayload(
    val mime: String,
    val data: String,
)

data class CreateFeedbackRequest(
    val schema: Int = 2,
    val category: FeedbackCategory,
    val description: String,
    val diagnostics: String?,
    val appVersion: String,
    val replyKey: String?,
    val images: List<FeedbackImagePayload> = emptyList(),
)

data class CreateFeedbackReceipt(
    val number: Long,
    val url: String,
    val replyAccess: Boolean,
)

data class FeedbackComment(
    val id: String,
    val createdAt: String,
    val updatedAt: String,
    val author: String,
    val text: String,
    val truncated: Boolean,
)

data class FeedbackReplyItem(
    val number: Long,
    val status: String,
    val state: String? = null,
    val locked: Boolean = false,
    val canSupplement: Boolean = false,
    val comments: List<FeedbackComment> = emptyList(),
)

data class SupplementRequest(
    val number: Long,
    val replyKey: String,
    val requestId: String,
    val description: String,
    val diagnostics: String?,
    val appVersion: String,
    val images: List<FeedbackImagePayload> = emptyList(),
)

data class SupplementReceipt(
    val number: Long,
    val commentId: String,
    val duplicate: Boolean,
)

data class PendingSupplement(
    val requestId: String,
    val description: String,
    val diagnostics: String?,
    val appVersion: String,
    val retryAtEpochMs: Long? = null,
)

data class FeedbackRecord(
    val number: Long,
    val url: String,
    val createdAtEpochMs: Long,
    val category: FeedbackCategory,
    val summary: String,
    val replyKey: String?,
    val state: String = "open",
    val locked: Boolean = false,
    val canSupplement: Boolean = false,
    val lastCheckedAtEpochMs: Long? = null,
    val nextCheckAtEpochMs: Long? = null,
    val lastActivityAtEpochMs: Long = createdAtEpochMs,
    val closedAtEpochMs: Long? = null,
    val failures: Int = 0,
    val comments: List<FeedbackComment> = emptyList(),
    val readCommentIds: Set<String> = emptySet(),
    val pendingSupplement: PendingSupplement? = null,
) {
    val maySupplement: Boolean
        get() = !replyKey.isNullOrEmpty() && canSupplement && !locked && state == "open"

    val unreadCount: Int
        get() = comments.count { it.id !in readCommentIds }
}

object FeedbackProtocol {
    const val MAX_DESCRIPTION_CODEPOINTS = 2000
    const val MIN_DESCRIPTION_CODEPOINTS = 5
    const val MAX_DIAGNOSTICS_CODEPOINTS = 20000
    const val MAX_IMAGES = 3
    private val MAX_RETRY_HORIZON_MS = TimeUnit.DAYS.toMillis(7)
    private val REPLY_KEY_RE = Regex("^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$")
    private val UUID_V4_RE = Regex("^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")
    private val APP_VERSION_RE = Regex("^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.]+)?(?:\\+[0-9A-Za-z.]+)?$")
    private val secureRandom = SecureRandom()

    fun newReplyKey(): String {
        val bytes = ByteArray(32)
        secureRandom.nextBytes(bytes)
        return Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }

    fun isValidReplyKey(key: String?): Boolean {
        if (key == null || !REPLY_KEY_RE.matches(key)) return false
        return try {
            Base64.getUrlDecoder().decode(key).size == 32
        } catch (_: IllegalArgumentException) {
            false
        }
    }

    fun newRequestId(): String = UUID.randomUUID().toString().lowercase(Locale.ROOT)

    fun isValidRequestId(id: String?): Boolean = id != null && UUID_V4_RE.matches(id)

    fun isValidAppVersion(version: String?): Boolean =
        version != null && version.length <= 32 && APP_VERSION_RE.matches(version)

    fun truncateCodePoints(text: String, maxCodePoints: Int): String {
        if (maxCodePoints <= 0 || text.isEmpty()) return ""
        val count = text.codePointCount(0, text.length)
        if (count <= maxCodePoints) return text
        val endOffset = text.offsetByCodePoints(0, maxCodePoints)
        return text.substring(0, endOffset)
    }

    /** 清洗控制字符并隔离双向排版控制符，安全渲染 GitHub 评论文本。 */
    fun sanitizeDisplayText(value: String?): String {
        if (value.isNullOrEmpty()) return ""
        val normalized = value.replace("\r\n", "\n")
        val out = StringBuilder(normalized.length)
        var i = 0
        while (i < normalized.length) {
            val cp = normalized.codePointAt(i)
            val charCount = Character.charCount(cp)
            when {
                cp in 0x202A..0x202E || cp in 0x2066..0x2069 -> out.append('\uFFFD')
                cp == '\n'.code || cp == '\t'.code || !Character.isISOControl(cp) ->
                    out.appendCodePoint(cp)
            }
            i += charCount
        }
        return out.toString()
    }

    fun parseRetryAfterEpochMs(rawHeader: String?, nowEpochMs: Long): Long? {
        if (rawHeader.isNullOrBlank()) return null
        val trimmed = rawHeader.trim()
        val seconds = trimmed.toLongOrNull()
        if (seconds != null && seconds >= 0L) {
            val capped = min(seconds * 1000L, MAX_RETRY_HORIZON_MS)
            return nowEpochMs + capped
        }
        return try {
            val parsedMs = ZonedDateTime.parse(trimmed, DateTimeFormatter.RFC_1123_DATE_TIME)
                .toInstant()
                .toEpochMilli()
            if (parsedMs > nowEpochMs) {
                min(parsedMs, nowEpochMs + MAX_RETRY_HORIZON_MS)
            } else {
                null
            }
        } catch (_: Exception) {
            try {
                val parsedMs = Instant.parse(trimmed).toEpochMilli()
                if (parsedMs > nowEpochMs) min(parsedMs, nowEpochMs + MAX_RETRY_HORIZON_MS) else null
            } catch (_: Exception) {
                null
            }
        }
    }
}

/** 根据活跃天数与连续失败次数计算指数退避轮询间隔，避免移动网络与 GitHub 配额无效消耗。 */
object FeedbackPollScheduler {
    fun firstCheckEpochMs(nowEpochMs: Long, randomUnit: Double): Long {
        val unit = clampUnit(randomUnit)
        val minutes = 1.0 + 9.0 * unit
        return nowEpochMs + (minutes * 60_000.0).toLong()
    }

    fun nextCheckEpochMs(record: FeedbackRecord, nowEpochMs: Long, randomUnit: Double): Long? {
        if (record.state == "closed") {
            return null
        }
        val idleDays = ((nowEpochMs - record.lastActivityAtEpochMs).coerceAtLeast(0L)) /
            TimeUnit.DAYS.toMillis(1).toDouble()
        val baseMinutes = when {
            idleDays <= 2.0 -> 15L
            idleDays <= 14.0 -> 60L
            idleDays <= 30.0 -> 360L
            else -> 1440L
        }
        val factor = 2.0.pow(min(record.failures.coerceAtLeast(0), 5)).toLong()
        val delayMs = min(TimeUnit.HOURS.toMillis(24), baseMinutes * 60_000L * factor)
        val jitterMs = (delayMs * 0.2 * clampUnit(randomUnit)).toLong()
        return nowEpochMs + delayMs + jitterMs
    }

    private fun clampUnit(value: Double): Double =
        if (value.isNaN() || value.isInfinite()) 0.5 else value.coerceIn(0.0, 1.0)
}
