package com.orbit.feedback

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.nio.ByteBuffer
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * 基于 Android Keystore (AES-256-GCM) 的本地反馈记录与追踪密钥存储。
 *
 * 存储路径置于 `context.noBackupFilesDir`，避免被 Android Auto Backup 同步到云端导致 `replyKey` 扩散；
 * 采用临时文件 + 原子替换写入，若旧存储损坏则自动备份并重置，绝不阻塞用户新反馈提交。
 */
class FeedbackKeystoreStore(
    context: Context,
    private val fileName: String = "orbit-feedback-v1.dat",
    private val keyAlias: String = "orbit_feedback_store_aes_v1",
) {
    private val lock = Any()
    private val storeFile = File(context.noBackupFilesDir, fileName)
    private var records: MutableList<FeedbackRecord> = mutableListOf()
    var lastWarning: String? = null
        private set

    init {
        synchronized(lock) {
            records = loadLocked()
        }
    }

    fun snapshot(): List<FeedbackRecord> = synchronized(lock) {
        records.toList()
    }

    fun unreadCount(): Int = synchronized(lock) {
        records.sumOf { it.unreadCount }
    }

    fun update(transform: (MutableList<FeedbackRecord>) -> Unit): List<FeedbackRecord> = synchronized(lock) {
        val next = records.toMutableList()
        transform(next)
        val trimmed = next.sortedByDescending { it.createdAtEpochMs }.take(100)
        saveLocked(trimmed)
        records = trimmed.toMutableList()
        trimmed
    }

    private fun getOrCreateKey(): SecretKey {
        val keyStore = KeyStore.getInstance(ANDROID_KEYSTORE).apply { load(null) }
        val existing = keyStore.getKey(keyAlias, null) as? SecretKey
        if (existing != null) return existing
        val spec = KeyGenParameterSpec.Builder(
            keyAlias,
            KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
        )
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEYSTORE).run {
            init(spec)
            generateKey()
        }
    }

    private fun encrypt(plaintext: ByteArray): ByteArray {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        require(iv.size == GCM_IV_LENGTH) { "Unexpected GCM IV length: ${iv.size}" }
        val ciphertext = cipher.doFinal(plaintext)
        return ByteBuffer.allocate(1 + iv.size + ciphertext.size)
            .put(FORMAT_VERSION)
            .put(iv)
            .put(ciphertext)
            .array()
    }

    private fun decrypt(blob: ByteArray): ByteArray {
        require(blob.size > 1 + GCM_IV_LENGTH + 16) { "Truncated store blob" }
        require(blob[0] == FORMAT_VERSION) { "Unsupported store format: ${blob[0]}" }
        val iv = blob.copyOfRange(1, 1 + GCM_IV_LENGTH)
        val ciphertext = blob.copyOfRange(1 + GCM_IV_LENGTH, blob.size)
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
        return cipher.doFinal(ciphertext)
    }

    private fun loadLocked(): MutableList<FeedbackRecord> {
        if (!storeFile.exists()) return mutableListOf()
        return try {
            val raw = decrypt(storeFile.readBytes())
            decodeRecords(raw.toString(Charsets.UTF_8)).toMutableList()
        } catch (_: Exception) {
            runCatching {
                val backup = File(storeFile.parentFile, "$fileName.bak.${System.currentTimeMillis()}")
                storeFile.copyTo(backup, overwrite = true)
            }
            lastWarning = "本地历史反馈凭证无法读取，已自动备份旧文件并重置。已提交的反馈记录在 GitHub 端不受影响。"
            mutableListOf()
        }
    }

    private fun saveLocked(items: List<FeedbackRecord>) {
        storeFile.parentFile?.mkdirs()
        val payload = encodeRecords(items).toByteArray(Charsets.UTF_8)
        val encrypted = encrypt(payload)
        val tmp = File(storeFile.parentFile, "$fileName.tmp.${System.nanoTime()}")
        try {
            tmp.writeBytes(encrypted)
            if (storeFile.exists() && !storeFile.delete()) {
                // 在部分文件系统上 renameTo 允许覆盖；先尽力替换。
            }
            check(tmp.renameTo(storeFile)) { "原子写入反馈存储失败" }
        } finally {
            if (tmp.exists()) tmp.delete()
        }
    }

    private fun encodeRecords(items: List<FeedbackRecord>): String {
        val array = JSONArray()
        for (item in items) {
            val commentsJson = JSONArray()
            for (c in item.comments) {
                commentsJson.put(
                    JSONObject().apply {
                        put("id", c.id)
                        put("createdAt", c.createdAt)
                        put("updatedAt", c.updatedAt)
                        put("author", c.author)
                        put("text", c.text)
                        put("truncated", c.truncated)
                    },
                )
            }
            val readJson = JSONArray().apply { item.readCommentIds.forEach { put(it) } }
            val pendingJson = item.pendingSupplement?.let { p ->
                JSONObject().apply {
                    put("requestId", p.requestId)
                    put("description", p.description)
                    put("diagnostics", p.diagnostics)
                    put("appVersion", p.appVersion)
                    if (p.retryAtEpochMs != null) put("retryAtEpochMs", p.retryAtEpochMs)
                }
            }
            array.put(
                JSONObject().apply {
                    put("number", item.number)
                    put("url", item.url)
                    put("createdAtEpochMs", item.createdAtEpochMs)
                    put("category", item.category.wireValue)
                    put("summary", item.summary)
                    if (item.replyKey != null) put("replyKey", item.replyKey)
                    put("state", item.state)
                    put("locked", item.locked)
                    put("canSupplement", item.canSupplement)
                    if (item.lastCheckedAtEpochMs != null) put("lastCheckedAtEpochMs", item.lastCheckedAtEpochMs)
                    if (item.nextCheckAtEpochMs != null) put("nextCheckAtEpochMs", item.nextCheckAtEpochMs)
                    put("lastActivityAtEpochMs", item.lastActivityAtEpochMs)
                    if (item.closedAtEpochMs != null) put("closedAtEpochMs", item.closedAtEpochMs)
                    put("failures", item.failures)
                    put("comments", commentsJson)
                    put("readCommentIds", readJson)
                    if (pendingJson != null) put("pendingSupplement", pendingJson)
                },
            )
        }
        return JSONObject().apply {
            put("schema", 1)
            put("records", array)
        }.toString()
    }

    private fun decodeRecords(jsonText: String): List<FeedbackRecord> {
        val root = JSONObject(jsonText)
        val array = root.optJSONArray("records") ?: return emptyList()
        val out = ArrayList<FeedbackRecord>(array.length())
        for (i in 0 until array.length()) {
            val obj = array.getJSONObject(i)
            val number = obj.getLong("number")
            if (number <= 0L) continue
            val commentsArr = obj.optJSONArray("comments") ?: JSONArray()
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
            val readArr = obj.optJSONArray("readCommentIds") ?: JSONArray()
            val readIds = HashSet<String>(readArr.length())
            for (j in 0 until readArr.length()) {
                readIds.add(readArr.getString(j))
            }
            val pendingObj = obj.optJSONObject("pendingSupplement")
            val pending = pendingObj?.let {
                PendingSupplement(
                    requestId = it.getString("requestId"),
                    description = it.getString("description"),
                    diagnostics = if (it.isNull("diagnostics")) null else it.optString("diagnostics"),
                    appVersion = it.getString("appVersion"),
                    retryAtEpochMs = if (it.has("retryAtEpochMs")) it.getLong("retryAtEpochMs") else null,
                )
            }
            out.add(
                FeedbackRecord(
                    number = number,
                    url = obj.optString("url", ""),
                    createdAtEpochMs = obj.optLong("createdAtEpochMs", 0L),
                    category = FeedbackCategory.fromWire(obj.optString("category", "other")),
                    summary = obj.optString("summary", ""),
                    replyKey = if (obj.isNull("replyKey")) null else obj.optString("replyKey"),
                    state = obj.optString("state", "open"),
                    locked = obj.optBoolean("locked", false),
                    canSupplement = obj.optBoolean("canSupplement", false),
                    lastCheckedAtEpochMs = if (obj.has("lastCheckedAtEpochMs")) obj.getLong("lastCheckedAtEpochMs") else null,
                    nextCheckAtEpochMs = if (obj.has("nextCheckAtEpochMs")) obj.getLong("nextCheckAtEpochMs") else null,
                    lastActivityAtEpochMs = obj.optLong("lastActivityAtEpochMs", obj.optLong("createdAtEpochMs", 0L)),
                    closedAtEpochMs = if (obj.has("closedAtEpochMs")) obj.getLong("closedAtEpochMs") else null,
                    failures = obj.optInt("failures", 0),
                    comments = comments,
                    readCommentIds = readIds,
                    pendingSupplement = pending,
                ),
            )
        }
        return out
    }

    private companion object {
        const val ANDROID_KEYSTORE = "AndroidKeyStore"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val FORMAT_VERSION: Byte = 1
        const val GCM_IV_LENGTH = 12
    }
}
