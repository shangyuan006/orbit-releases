package com.orbit.pluginruntime

import android.content.Context
import org.json.JSONObject
import java.io.File
import java.nio.charset.StandardCharsets

enum class PluginExecutionDecision(val wireValue: String) {
    ALLOWED("allowed"),
    DENIED("denied");

    companion object {
        fun fromWire(value: String?): PluginExecutionDecision? =
            entries.firstOrNull { it.wireValue == value }
    }
}

data class PluginApprovalRequest(
    val id: Long,
    val serverId: String,
    val pluginId: String,
)

data class ApprovalQueueState(
    val current: PluginApprovalRequest? = null,
    val pendingCount: Int = 0,
    val step: Int = 0,
    val totalInBatch: Int = 0,
)

/**
 * 按 `(serverId, pluginId)` 维护插件客户端代码的首次执行授权门禁，
 * 严格遵循 Paseo `PluginExecutionApprovals` 默认 Fail-Closed 策略：
 * 未水合、未授权或被拒绝的 `clientBundle` 绝不注入 WebView 执行。
 */
class PluginExecutionApprovalStore(context: Context) {

    private val storageFile = File(context.noBackupFilesDir, "orbit-plugin-approvals-v1.json")
    private val decisions = LinkedHashMap<String, MutableMap<String, PluginExecutionDecision>>()
    private val queue = ArrayList<PluginApprovalRequest>()
    private val listeners = LinkedHashSet<(ApprovalQueueState) -> Unit>()
    private val lock = Any()

    @Volatile
    private var hydrated = false
    private var bypassAll = false
    private var nextRequestId = 1L
    private var completedInBatch = 0
    private var queueState = ApprovalQueueState()

    fun load() = synchronized(lock) {
        if (hydrated) return
        if (storageFile.exists()) {
            runCatching {
                val root = JSONObject(storageFile.readText(StandardCharsets.UTF_8))
                bypassAll = root.optBoolean("bypass", false)
                val hostsObj = root.optJSONObject("decisions")
                if (hostsObj != null) {
                    val serverKeys = hostsObj.keys()
                    while (serverKeys.hasNext()) {
                        val serverId = serverKeys.next()
                        val pluginsObj = hostsObj.optJSONObject(serverId) ?: continue
                        val map = LinkedHashMap<String, PluginExecutionDecision>()
                        val pluginKeys = pluginsObj.keys()
                        while (pluginKeys.hasNext()) {
                            val pluginId = pluginKeys.next()
                            val decision = PluginExecutionDecision.fromWire(pluginsObj.optString(pluginId))
                            if (decision != null) {
                                map[pluginId] = decision
                            }
                        }
                        if (map.isNotEmpty()) {
                            decisions[serverId] = map
                        }
                    }
                }
            }
        }
        hydrated = true
    }

    fun isAllowed(serverId: String, pluginId: String): Boolean = synchronized(lock) {
        if (!hydrated) return false
        if (bypassAll) return true
        return decisions[serverId]?.get(pluginId) == PluginExecutionDecision.ALLOWED
    }

    fun getDecision(serverId: String, pluginId: String): PluginExecutionDecision? = synchronized(lock) {
        decisions[serverId]?.get(pluginId)
    }

    fun isBypassEnabled(): Boolean = synchronized(lock) { bypassAll }

    fun setBypassEnabled(enabled: Boolean) {
        var stateToNotify: ApprovalQueueState?
        synchronized(lock) {
            load()
            bypassAll = enabled
            if (enabled) {
                queue.clear()
                completedInBatch = 0
            }
            persistLocked()
            stateToNotify = recomputeQueueLocked()
        }
        stateToNotify?.let(::notifyListeners)
    }

    /**
     * 同步某台主机当前目录里包含 UI Bundle 的插件列表；未决插件自动推入顺序审批队列。
     */
    fun reconcileHostPlugins(serverId: String, promptablePluginIds: List<String>) {
        var stateToNotify: ApprovalQueueState?
        synchronized(lock) {
            load()
            val validIds = promptablePluginIds.toHashSet()
            queue.removeAll { it.serverId == serverId && !validIds.contains(it.pluginId) }
            if (!bypassAll) {
                for (pluginId in promptablePluginIds) {
                    val existing = decisions[serverId]?.get(pluginId)
                    val alreadyQueued = queue.any { it.serverId == serverId && it.pluginId == pluginId }
                    if (existing == null && !alreadyQueued) {
                        queue.add(PluginApprovalRequest(nextRequestId++, serverId, pluginId))
                    }
                }
            }
            if (queue.isEmpty()) completedInBatch = 0
            stateToNotify = recomputeQueueLocked()
        }
        stateToNotify?.let(::notifyListeners)
    }

    fun answerCurrent(requestId: Long, decision: PluginExecutionDecision) {
        var stateToNotify: ApprovalQueueState?
        synchronized(lock) {
            load()
            val front = queue.firstOrNull() ?: return
            if (front.id != requestId) return
            queue.removeAt(0)
            completedInBatch += 1
            val hostMap = decisions.getOrPut(front.serverId) { LinkedHashMap() }
            hostMap[front.pluginId] = decision
            if (queue.isEmpty()) completedInBatch = 0
            persistLocked()
            stateToNotify = recomputeQueueLocked()
        }
        stateToNotify?.let(::notifyListeners)
    }

    fun revokePlugin(serverId: String, pluginId: String) {
        var stateToNotify: ApprovalQueueState?
        synchronized(lock) {
            load()
            val hostMap = decisions[serverId] ?: return
            hostMap.remove(pluginId)
            if (hostMap.isEmpty()) decisions.remove(serverId)
            queue.removeAll { it.serverId == serverId && it.pluginId == pluginId }
            persistLocked()
            stateToNotify = recomputeQueueLocked()
        }
        stateToNotify?.let(::notifyListeners)
    }

    fun clearHost(serverId: String) {
        var stateToNotify: ApprovalQueueState?
        synchronized(lock) {
            load()
            decisions.remove(serverId)
            queue.removeAll { it.serverId == serverId }
            if (queue.isEmpty()) completedInBatch = 0
            persistLocked()
            stateToNotify = recomputeQueueLocked()
        }
        stateToNotify?.let(::notifyListeners)
    }

    fun subscribe(listener: (ApprovalQueueState) -> Unit): () -> Unit {
        synchronized(listeners) {
            listeners.add(listener)
        }
        listener(queueState)
        return {
            synchronized(listeners) {
                listeners.remove(listener)
            }
        }
    }

    private fun recomputeQueueLocked(): ApprovalQueueState? {
        val current = queue.firstOrNull()
        val pendingCount = queue.size
        val next = if (current == null) {
            ApprovalQueueState()
        } else {
            ApprovalQueueState(
                current = current,
                pendingCount = pendingCount,
                step = completedInBatch + 1,
                totalInBatch = completedInBatch + pendingCount,
            )
        }
        if (next == queueState) return null
        queueState = next
        return next
    }

    private fun persistLocked() {
        runCatching {
            val root = JSONObject()
            root.put("bypass", bypassAll)
            val hostsObj = JSONObject()
            for ((serverId, map) in decisions) {
                if (map.isEmpty()) continue
                val pluginsObj = JSONObject()
                for ((pluginId, decision) in map) {
                    pluginsObj.put(pluginId, decision.wireValue)
                }
                hostsObj.put(serverId, pluginsObj)
            }
            root.put("decisions", hostsObj)
            storageFile.writeText(root.toString(), StandardCharsets.UTF_8)
        }
    }

    private fun notifyListeners(state: ApprovalQueueState) {
        val snapshot = synchronized(listeners) { listeners.toList() }
        for (l in snapshot) l(state)
    }
}
