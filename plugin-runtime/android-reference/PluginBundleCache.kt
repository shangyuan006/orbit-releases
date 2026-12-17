package com.orbit.pluginruntime

import android.content.Context
import java.io.File
import java.net.URLDecoder
import java.net.URLEncoder
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption
import java.security.MessageDigest
import java.util.UUID

/**
 * 缓存的插件客户端 Bundle 元数据，对应 Paseo `plugin.catalog.get.request` 增量协商。
 */
data class CachedBundleHint(
    val id: String,
    val clientBundleHash: String,
)

data class CachedPluginBundle(
    val id: String,
    val clientBundleHash: String,
    val clientBundle: String,
)

data class CatalogPluginEntry(
    val id: String,
    val clientBundleHash: String?,
    val clientBundle: String?,
    val minPaseoVersion: String? = null,
    val minAppVersion: String? = null,
)

/**
 * 离线 SHA-256 原子校验缓存，对齐 Paseo `packages/app/src/plugins/client-bundles/store.ts`。
 *
 * 目录布局：`noBackupFilesDir/orbit-plugin-bundles/<encodedServerId>/<encodedPluginId>.<sha256>.js`
 * - 使用 `noBackupFilesDir` 避免云备份同步可执行代码片段。
 * - 写入采用先落盘临时文件、核验 SHA-256 后原子替换；读取执行前再次计算 SHA-256。
 */
class PluginBundleCache(context: Context) {

    private val rootDir = File(context.noBackupFilesDir, "orbit-plugin-bundles")
    private val verifiedFiles = HashSet<String>()
    private val lock = Any()

    fun buildCachedBundleHints(serverId: String): List<CachedBundleHint> =
        loadServerBundles(serverId).map { CachedBundleHint(it.id, it.clientBundleHash) }

    fun loadServerBundles(serverId: String): List<CachedPluginBundle> = synchronized(lock) {
        val dir = serverDir(serverId)
        if (!dir.exists() || !dir.isDirectory) return emptyList()

        val result = mutableListOf<CachedPluginBundle>()
        val files = dir.listFiles() ?: return emptyList()
        for (file in files) {
            if (!file.isFile) continue
            val match = BUNDLE_FILENAME_REGEX.matchEntire(file.name) ?: continue
            val pluginId = decodeSegment(match.groupValues[1]) ?: continue
            val expectedHash = match.groupValues[2]

            val content = runCatching { file.readText(StandardCharsets.UTF_8) }.getOrNull() ?: continue
            if (sha256Hex(content) != expectedHash) {
                // 校验失败视为损坏或篡改，直接删除并视为缓存未命中
                file.delete()
                verifiedFiles.remove(cacheKey(serverId, file.name))
                continue
            }
            verifiedFiles.add(cacheKey(serverId, file.name))
            result.add(
                CachedPluginBundle(
                    id = pluginId,
                    clientBundleHash = expectedHash,
                    clientBundle = content,
                ),
            )
        }
        return result
    }

    /**
     * 结合增量协商返回的列表与本地已验证缓存，合并产出完整的已就绪插件 Bundle 列表并原子更新磁盘。
     */
    fun reconcileCatalog(
        serverId: String,
        entries: List<CatalogPluginEntry>,
    ): List<CachedPluginBundle> = synchronized(lock) {
        val existingById = loadServerBundles(serverId).associateBy { it.id }
        val resolved = mutableListOf<CachedPluginBundle>()

        for (entry in entries) {
            val hash = entry.clientBundleHash ?: continue
            val content = entry.clientBundle
                ?: existingById[entry.id]?.takeIf { it.clientBundleHash == hash }?.clientBundle
                ?: continue
            if (sha256Hex(content) != hash) continue
            resolved.add(CachedPluginBundle(entry.id, hash, content))
        }

        replaceServerBundlesLocked(serverId, resolved)
        return resolved
    }

    fun removeServer(serverId: String) = synchronized(lock) {
        val dir = serverDir(serverId)
        if (dir.exists()) {
            dir.deleteRecursively()
        }
        val prefix = "${encodeSegment(serverId)}/"
        verifiedFiles.removeAll { it.startsWith(prefix) }
    }

    private fun replaceServerBundlesLocked(
        serverId: String,
        bundles: List<CachedPluginBundle>,
    ) {
        val dir = serverDir(serverId)
        if (!dir.exists()) {
            dir.mkdirs()
        }
        val retainedNames = HashSet<String>(bundles.size)
        for (bundle in bundles) {
            val name = filenameFor(bundle.id, bundle.clientBundleHash)
            retainedNames.add(name)
            val key = cacheKey(serverId, name)
            val target = File(dir, name)
            if (verifiedFiles.contains(key) && target.exists()) continue

            writeAtomic(target, bundle.clientBundle)
            verifiedFiles.add(key)
        }

        val existing = dir.listFiles() ?: emptyArray()
        for (file in existing) {
            if (!retainedNames.contains(file.name)) {
                file.delete()
                verifiedFiles.remove(cacheKey(serverId, file.name))
            }
        }
    }

    private fun writeAtomic(target: File, content: String) {
        val tmp = File(target.parentFile, "${UUID.randomUUID()}.tmp")
        try {
            tmp.writeText(content, StandardCharsets.UTF_8)
            try {
                Files.move(
                    tmp.toPath(),
                    target.toPath(),
                    StandardCopyOption.ATOMIC_MOVE,
                    StandardCopyOption.REPLACE_EXISTING,
                )
            } catch (_: Exception) {
                Files.move(tmp.toPath(), target.toPath(), StandardCopyOption.REPLACE_EXISTING)
            }
        } finally {
            if (tmp.exists()) {
                tmp.delete()
            }
        }
    }

    private fun serverDir(serverId: String): File = File(rootDir, encodeSegment(serverId))

    private fun filenameFor(pluginId: String, sha256: String): String =
        "${encodeSegment(pluginId)}.$sha256.js"

    private fun cacheKey(serverId: String, filename: String): String =
        "${encodeSegment(serverId)}/$filename"

    private fun encodeSegment(raw: String): String =
        URLEncoder.encode(raw, "UTF-8").replace("+", "%20")

    private fun decodeSegment(encoded: String): String? =
        runCatching { URLDecoder.decode(encoded, "UTF-8") }.getOrNull()

    companion object {
        private val BUNDLE_FILENAME_REGEX = Regex("^(.*)\\.([a-f0-9]{64})\\.js$")

        fun sha256Hex(content: String): String {
            val digest = MessageDigest.getInstance("SHA-256")
                .digest(content.toByteArray(StandardCharsets.UTF_8))
            val hex = StringBuilder(digest.size * 2)
            for (b in digest) {
                hex.append(Character.forDigit((b.toInt() shr 4) and 0xF, 16))
                hex.append(Character.forDigit(b.toInt() and 0xF, 16))
            }
            return hex.toString()
        }
    }
}
