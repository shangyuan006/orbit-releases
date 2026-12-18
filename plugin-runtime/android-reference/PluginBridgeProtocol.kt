package com.orbit.pluginruntime

import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject

/**
 * Orbit 插件离线 WebView 运行时与宿主之间的双向强类型消息模型（零三方 JSON 库依赖，纯 `org.json`）。
 *
 * 完整覆盖 Phase 1（MVP 闭环），并在 SurfaceTarget / Capabilities 中预留 Phase 2–3 字段。
 */
data class PluginThemePayload(
    val surface0: String,
    val surface1: String,
    val surface2: String,
    val border: String,
    val foreground: String,
    val foregroundMuted: String,
    val accent: String,
    val accentForeground: String,
    val statusSuccess: String,
    val statusWarning: String,
    val statusDanger: String,
    val baseFontSize: Int = 14,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put(
            "colors",
            JSONObject().apply {
                put("surface0", surface0)
                put("surface1", surface1)
                put("surface2", surface2)
                put("border", border)
                put("foreground", foreground)
                put("foregroundMuted", foregroundMuted)
                put("accent", accent)
                put("accentForeground", accentForeground)
                put("statusSuccess", statusSuccess)
                put("statusWarning", statusWarning)
                put("statusDanger", statusDanger)
            },
        )
        put(
            "fontSize",
            JSONObject().apply {
                put("sm", baseFontSize - 2)
                put("base", baseFontSize)
                put("lg", baseFontSize + 2)
                put("xl", baseFontSize + 5)
                put("2xl", baseFontSize + 8)
                put("3xl", baseFontSize + 12)
                put("4xl", baseFontSize + 16)
                put("content", baseFontSize + 0.5)
                put("code", baseFontSize - 1.5)
            },
        )
    }

    companion object {
        /** 默认对齐 Orbit v2.3.5+ 纯净深曜石暗色主题 */
        fun obsidianDefault(): PluginThemePayload = PluginThemePayload(
            surface0 = "#090b0f",
            surface1 = "#11141b",
            surface2 = "#171b24",
            border = "rgba(255, 255, 255, 0.10)",
            foreground = "#f3f5f8",
            foregroundMuted = "#9aa4b5",
            accent = "#38bdf8",
            accentForeground = "#090b0f",
            statusSuccess = "#34d399",
            statusWarning = "#f59e0b",
            statusDanger = "#fb7185",
        )
    }
}

data class HostSummaryPayload(
    val serverId: String,
    val label: String,
    val status: String,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("serverId", serverId)
        put("label", label)
        put("status", status)
    }
}

data class SerializedPluginIcon(
    val kind: String,
    val name: String? = null,
    val svg: String? = null,
) {
    companion object {
        fun fromJson(obj: JSONObject?): SerializedPluginIcon {
            if (obj == null) return SerializedPluginIcon(kind = "none")
            return SerializedPluginIcon(
                kind = obj.optString("kind", "none"),
                name = obj.optString("name").takeIf { it.isNotEmpty() },
                svg = obj.optString("svg").takeIf { it.isNotEmpty() },
            )
        }
    }
}

data class SlotBadgeDescriptor(
    val text: String,
    val tone: String,
    val clickable: Boolean,
    val callbackId: String? = null,
) {
    companion object {
        fun fromJson(obj: JSONObject?): SlotBadgeDescriptor? {
            if (obj == null) return null
            return SlotBadgeDescriptor(
                text = obj.optString("text", ""),
                tone = obj.optString("tone", "neutral"),
                clickable = obj.optBoolean("clickable", false),
                callbackId = obj.optString("callbackId").takeIf { it.isNotEmpty() },
            )
        }
    }
}

data class SidebarSlotRow(
    val kind: String,
    val serverId: String,
    val pluginId: String,
    val section: String,
    val contributionId: String,
    val rowId: String,
    val label: String,
    val icon: SerializedPluginIcon,
    val active: Boolean = false,
    val badge: SlotBadgeDescriptor? = null,
    val callbackId: String? = null,
) {
    companion object {
        fun fromJson(obj: JSONObject): SidebarSlotRow = SidebarSlotRow(
            kind = obj.optString("kind", "row"),
            serverId = obj.optString("serverId", ""),
            pluginId = obj.optString("pluginId", ""),
            section = obj.optString("section", "header"),
            contributionId = obj.optString("contributionId", ""),
            rowId = obj.optString("rowId", ""),
            label = obj.optString("label", ""),
            icon = SerializedPluginIcon.fromJson(obj.optJSONObject("icon")),
            active = obj.optBoolean("active", false),
            badge = SlotBadgeDescriptor.fromJson(obj.optJSONObject("badge")),
            callbackId = obj.optString("callbackId").takeIf { it.isNotEmpty() },
        )
    }
}

data class ComposerPillSlotItem(
    val serverId: String,
    val pluginId: String,
    val contributionId: String,
    val pillId: String,
    val label: String,
    val icon: SerializedPluginIcon,
    val tone: String = "default",
    val callbackId: String,
    val workspaceId: String? = null,
    val agentId: String? = null,
) {
    companion object {
        fun fromJson(obj: JSONObject): ComposerPillSlotItem = ComposerPillSlotItem(
            serverId = obj.optString("serverId", ""),
            pluginId = obj.optString("pluginId", ""),
            contributionId = obj.optString("contributionId", ""),
            pillId = obj.optString("pillId", ""),
            label = obj.optString("label", ""),
            icon = SerializedPluginIcon.fromJson(obj.optJSONObject("icon")),
            tone = obj.optString("tone", "default"),
            callbackId = obj.optString("callbackId", ""),
            workspaceId = obj.optString("workspaceId").takeIf { it.isNotEmpty() },
            agentId = obj.optString("agentId").takeIf { it.isNotEmpty() },
        )
    }
}

data class SlashCommandSlotEntry(
    val serverId: String,
    val pluginId: String,
    val commandId: String,
    val name: String,
    val description: String,
    val argumentHint: String? = null,
    val context: String = "agent",
) {
    companion object {
        fun fromJson(obj: JSONObject): SlashCommandSlotEntry = SlashCommandSlotEntry(
            serverId = obj.optString("serverId", ""),
            pluginId = obj.optString("pluginId", ""),
            commandId = obj.optString("commandId", ""),
            name = obj.optString("name", ""),
            description = obj.optString("description", ""),
            argumentHint = obj.optString("argumentHint").takeIf { it.isNotEmpty() },
            context = obj.optString("context", "agent"),
        )
    }
}

data class PluginSlotsSnapshot(
    val sidebarRows: List<SidebarSlotRow> = emptyList(),
    val composerPills: List<ComposerPillSlotItem> = emptyList(),
    val slashCommands: List<SlashCommandSlotEntry> = emptyList(),
) {
    companion object {
        fun fromJson(obj: JSONObject): PluginSlotsSnapshot {
            val rows = mutableListOf<SidebarSlotRow>()
            val rowsArr = obj.optJSONArray("sidebarRows")
            if (rowsArr != null) {
                for (i in 0 until rowsArr.length()) {
                    rows.add(SidebarSlotRow.fromJson(rowsArr.getJSONObject(i)))
                }
            }
            val pills = mutableListOf<ComposerPillSlotItem>()
            val pillsArr = obj.optJSONArray("composerPills")
            if (pillsArr != null) {
                for (i in 0 until pillsArr.length()) {
                    pills.add(ComposerPillSlotItem.fromJson(pillsArr.getJSONObject(i)))
                }
            }
            val cmds = mutableListOf<SlashCommandSlotEntry>()
            val cmdsArr = obj.optJSONArray("slashCommands")
            if (cmdsArr != null) {
                for (i in 0 until cmdsArr.length()) {
                    cmds.add(SlashCommandSlotEntry.fromJson(cmdsArr.getJSONObject(i)))
                }
            }
            return PluginSlotsSnapshot(rows, pills, cmds)
        }
    }
}

data class ActiveSurfaceTarget(
    val kind: String, // "screen" | "settings" | "popover" | "panel" | "sidebarView"
    val serverId: String,
    val pluginId: String,
    val targetId: String,
    val title: String? = null,
    val workspaceId: String? = null,
    val agentId: String? = null,
) {
    fun toJson(): JSONObject = JSONObject().apply {
        put("kind", kind)
        put("serverId", serverId)
        put("pluginId", pluginId)
        when (kind) {
            "screen" -> put("screenId", targetId)
            "settings" -> put("screenId", targetId)
            "popover" -> put("popoverId", targetId)
            "panel" -> put("panelId", targetId)
            "sidebarView" -> put("viewId", targetId)
        }
        title?.let { put("title", it) }
        workspaceId?.let { put("workspaceId", it) }
        agentId?.let { put("agentId", it) }
    }

    companion object {
        fun fromJson(obj: JSONObject?): ActiveSurfaceTarget? {
            if (obj == null) return null
            val kind = obj.optString("kind", "")
            if (kind.isEmpty()) return null
            val targetId = when (kind) {
                "screen", "settings" -> obj.optString("screenId", "")
                "popover" -> obj.optString("popoverId", "")
                "panel" -> obj.optString("panelId", "")
                "sidebarView" -> obj.optString("viewId", "")
                else -> ""
            }
            return ActiveSurfaceTarget(
                kind = kind,
                serverId = obj.optString("serverId", ""),
                pluginId = obj.optString("pluginId", ""),
                targetId = targetId,
                title = obj.optString("title").takeIf { it.isNotEmpty() },
                workspaceId = obj.optString("workspaceId").takeIf { it.isNotEmpty() },
                agentId = obj.optString("agentId").takeIf { it.isNotEmpty() },
            )
        }
    }
}

sealed interface WebToHostEvent {
    data object Ready : WebToHostEvent
    data class SlotsUpdated(val snapshot: PluginSlotsSnapshot) : WebToHostEvent
    data class SurfaceChanged(val surface: ActiveSurfaceTarget?, val title: String?) : WebToHostEvent
    data class RpcInvoke(
        val requestId: String,
        val serverId: String,
        val pluginId: String,
        val method: String,
        val input: Any?,
        val inputBinary: ByteArray?,
    ) : WebToHostEvent
    data class SubStart(
        val subscriptionId: String,
        val serverId: String,
        val pluginId: String,
        val method: String,
        val input: Any?,
    ) : WebToHostEvent
    data class SubStop(val subscriptionId: String) : WebToHostEvent
    data class PaseoCall(
        val requestId: String,
        val serverId: String,
        val action: String,
        val payload: Any?,
    ) : WebToHostEvent
    data class Navigate(
        val serverId: String,
        val target: String,
        val id: String?,
        val url: String?,
    ) : WebToHostEvent
    data class Toast(val message: String, val variant: String) : WebToHostEvent
    data class CopyText(val text: String) : WebToHostEvent
    data class PluginError(
        val serverId: String,
        val pluginId: String,
        val phase: String,
        val message: String,
    ) : WebToHostEvent
}

object PluginBridgeProtocol {

    fun encodeInit(
        locale: String,
        theme: PluginThemePayload,
        compact: Boolean,
        widthDp: Int,
        heightDp: Int,
        hosts: List<HostSummaryPayload>,
        bundles: Map<String, List<CachedPluginBundle>>,
        stateByServer: Map<String, JSONObject>,
    ): String = JSONObject().apply {
        put("type", "host.init")
        put("locale", locale)
        put("theme", theme.toJson())
        put(
            "layout",
            JSONObject().apply {
                put("compact", compact)
                put("width", widthDp)
                put("height", heightDp)
            },
        )
        put("hosts", JSONArray().apply { hosts.forEach { put(it.toJson()) } })
        put(
            "bundles",
            JSONArray().apply {
                for ((serverId, list) in bundles) {
                    for (b in list) {
                        put(
                            JSONObject().apply {
                                put("serverId", serverId)
                                put("pluginId", b.id)
                                put("clientBundleHash", b.clientBundleHash)
                                put("clientBundle", b.clientBundle)
                            },
                        )
                    }
                }
            },
        )
        put(
            "stateByServer",
            JSONObject().apply {
                for ((serverId, state) in stateByServer) {
                    put(serverId, state)
                }
            },
        )
    }.toString()

    fun encodeSyncBundles(serverId: String, bundles: List<CachedPluginBundle>): String =
        JSONObject().apply {
            put("type", "host.syncBundles")
            put("serverId", serverId)
            put(
                "bundles",
                JSONArray().apply {
                    bundles.forEach { b ->
                        put(
                            JSONObject().apply {
                                put("serverId", serverId)
                                put("pluginId", b.id)
                                put("clientBundleHash", b.clientBundleHash)
                                put("clientBundle", b.clientBundle)
                            },
                        )
                    }
                },
            )
        }.toString()

    fun encodeInvokeSlotCallback(callbackId: String): String = JSONObject().apply {
        put("type", "host.invokeSlotCallback")
        put("callbackId", callbackId)
    }.toString()

    fun encodeOpenSurface(surface: ActiveSurfaceTarget?): String = JSONObject().apply {
        put("type", "host.openSurface")
        put("surface", surface?.toJson() ?: JSONObject.NULL)
    }.toString()

    fun encodeThemeChanged(theme: PluginThemePayload): String = JSONObject().apply {
        put("type", "host.themeChanged")
        put("theme", theme.toJson())
    }.toString()

    fun encodeRpcResponse(
        requestId: String,
        ok: Boolean,
        output: Any? = null,
        outputBinary: ByteArray? = null,
        error: String? = null,
    ): String = JSONObject().apply {
        put("type", "host.rpcResponse")
        put("requestId", requestId)
        put("ok", ok)
        if (ok) {
            if (outputBinary != null) {
                put("outputBinaryBase64", Base64.encodeToString(outputBinary, Base64.NO_WRAP))
            } else {
                put("output", output ?: JSONObject.NULL)
            }
        } else {
            put("error", error ?: "RPC error")
        }
    }.toString()

    fun encodeSubEvent(
        subscriptionId: String,
        eventKind: String,
        payload: Any? = null,
        error: String? = null,
    ): String = JSONObject().apply {
        put("type", "host.subEvent")
        put("subscriptionId", subscriptionId)
        put("eventKind", eventKind)
        payload?.let { put("payload", it) }
        error?.let { put("error", it) }
    }.toString()

    fun decodeWebMessage(rawJson: String): WebToHostEvent? {
        val obj = runCatching { JSONObject(rawJson) }.getOrNull() ?: return null
        return when (obj.optString("type")) {
            "web.ready" -> WebToHostEvent.Ready
            "web.slotsUpdated" -> {
                val snap = obj.optJSONObject("snapshot") ?: return null
                WebToHostEvent.SlotsUpdated(PluginSlotsSnapshot.fromJson(snap))
            }
            "web.surfaceChanged" -> WebToHostEvent.SurfaceChanged(
                surface = ActiveSurfaceTarget.fromJson(obj.optJSONObject("surface")),
                title = obj.optString("title").takeIf { it.isNotEmpty() },
            )
            "web.rpcInvoke" -> {
                val binB64 = obj.optString("inputBinaryBase64").takeIf { it.isNotEmpty() }
                WebToHostEvent.RpcInvoke(
                    requestId = obj.optString("requestId", ""),
                    serverId = obj.optString("serverId", ""),
                    pluginId = obj.optString("pluginId", ""),
                    method = obj.optString("method", ""),
                    input = obj.opt("input"),
                    inputBinary = binB64?.let { Base64.decode(it, Base64.DEFAULT) },
                )
            }
            "web.subStart" -> WebToHostEvent.SubStart(
                subscriptionId = obj.optString("subscriptionId", ""),
                serverId = obj.optString("serverId", ""),
                pluginId = obj.optString("pluginId", ""),
                method = obj.optString("method", ""),
                input = obj.opt("input"),
            )
            "web.subStop" -> WebToHostEvent.SubStop(obj.optString("subscriptionId", ""))
            "web.paseoCall" -> WebToHostEvent.PaseoCall(
                requestId = obj.optString("requestId", ""),
                serverId = obj.optString("serverId", ""),
                action = obj.optString("action", ""),
                payload = obj.opt("payload"),
            )
            "web.navigate" -> WebToHostEvent.Navigate(
                serverId = obj.optString("serverId", ""),
                target = obj.optString("target", ""),
                id = obj.optString("id").takeIf { it.isNotEmpty() },
                url = obj.optString("url").takeIf { it.isNotEmpty() },
            )
            "web.toast" -> WebToHostEvent.Toast(
                message = obj.optString("message", ""),
                variant = obj.optString("variant", "default"),
            )
            "web.copyText" -> WebToHostEvent.CopyText(obj.optString("text", ""))
            "web.pluginError" -> WebToHostEvent.PluginError(
                serverId = obj.optString("serverId", ""),
                pluginId = obj.optString("pluginId", ""),
                phase = obj.optString("phase", "runtime"),
                message = obj.optString("message", ""),
            )
            else -> null
        }
    }
}
