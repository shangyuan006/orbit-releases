import React, { useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { DEFAULT_OBSIDIAN_THEME, OrbitRuntimeBridge, type BridgeTransport } from "./bridge-client";
import { PluginRuntimeManager } from "./plugin-registry";
import { OrbitPluginRuntimeRoot } from "./runtime-app";
import { SlotCollectorStore } from "./slot-emitter";
import type {
  ActiveSurfaceTarget,
  HostToWebMessage,
  PluginSlotsSnapshot,
  WebToHostMessage,
} from "./types";

/**
 * 模拟 Paseo Daemon esbuild 编译出的真实 CommonJS 工厂插件包（1）：agent-observatory 精简演示
 */
export const MOCK_OBSERVATORY_BUNDLE = `(function(require) {
  const module = { exports: {} };
  const exports = module.exports;
  const React = require("react");
  const { View, Text, Pressable } = require("react-native");
  const { useState } = React;
  const { useRpc, useTranslation, defineTranslations } = require("@getpaseo/plugin/client");
  const { SidebarRow, ComposerPill, useToast } = require("@getpaseo/plugin/client/ui");
  const { defineRpc } = require("@getpaseo/plugin");
  const { z } = require("zod");

  const approveRpc = defineRpc({
    name: "observatory.approve",
    input: z.object({ agentId: z.string() }),
    output: z.object({ remaining: z.number() }),
  });

  const i18n = defineTranslations({
    en: { title: "Agent Observatory", attn: "Needs attention", openChat: "Open Native Chat" },
    "zh-CN": { title: "Agent 观测台", attn: "待处理关注", openChat: "跳原生对话 ↗" }
  });

  function ObservatoryScreen({ theme, navigation }) {
    const { t } = useTranslation(i18n);
    const approve = useRpc(approveRpc);
    const toast = useToast();
    const [pendingCount, setPendingCount] = useState(3);
    // 演示受控 Function 评估（对应 agent-observatory lazy-chunk 模式）
    const lazyFn = new Function("n", "return 'lazy-chunk · 已扫描 ' + n + ' 个活跃会话';");
    return React.createElement(View, { style: { flex: 1, padding: 14, gap: 10, backgroundColor: theme.colors.surface0 } },
      React.createElement(Text, { style: { color: theme.colors.foregroundMuted, fontSize: 11 } }, lazyFn(19)),
      React.createElement(View, { style: { padding: 12, borderRadius: 12, backgroundColor: theme.colors.surface1, borderWidth: 1, borderColor: theme.colors.statusWarning } },
        React.createElement(Text, { style: { color: theme.colors.foreground, fontWeight: "700", fontSize: 14 } }, "审查数据库迁移 · Claude (" + pendingCount + ")"),
        React.createElement(Text, { style: { color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 4 } }, "请求执行 Shell 命令：npx prisma migrate status"),
        React.createElement(View, { style: { flexDirection: "row", gap: 8, marginTop: 10 } },
          React.createElement(Pressable, {
            onPress: async () => {
              const res = await approve({ agentId: "agent-db-review" });
              setPendingCount(res.remaining);
              toast.show("已发送批准，剩余待处理 " + res.remaining, { variant: "success" });
            },
            style: { flex: 1, backgroundColor: theme.colors.accent, paddingVertical: 8, borderRadius: 8, alignItems: "center" }
          }, React.createElement(Text, { style: { color: theme.colors.accentForeground, fontWeight: "700", fontSize: 12 } }, "✓ 批准继续")),
          React.createElement(Pressable, {
            onPress: () => navigation.openAgent("agent-db-review"),
            style: { flex: 1, backgroundColor: theme.colors.surface2, paddingVertical: 8, borderRadius: 8, alignItems: "center" }
          }, React.createElement(Text, { style: { color: theme.colors.foreground, fontWeight: "600", fontSize: 12 } }, t("openChat")))
        )
      )
    );
  }

  function AttentionPopover({ theme, navigation }) {
    const { t } = useTranslation(i18n);
    return React.createElement(View, { style: { padding: 14, gap: 10 } },
      React.createElement(Text, { style: { color: theme.colors.foreground, fontSize: 15, fontWeight: "700" } }, t("attn") + " (3)"),
      React.createElement(Pressable, {
        onPress: () => navigation.openAgent("agent-db-review"),
        style: { padding: 10, borderRadius: 10, backgroundColor: theme.colors.surface2 }
      },
        React.createElement(Text, { style: { color: theme.colors.foreground, fontWeight: "600", fontSize: 13 } }, "审查数据库迁移 · Shell 审批"),
        React.createElement(Text, { style: { color: theme.colors.accent, fontSize: 11, marginTop: 4 } }, t("openChat"))
      )
    );
  }

  function ObservatorySidebarItem({ currentScreen, openScreen, openPopover }) {
    const { t } = useTranslation(i18n);
    return React.createElement(SidebarRow, {
      id: "observatory",
      icon: "Orbit",
      label: t("title"),
      active: currentScreen && currentScreen.screenId === "observatory",
      onPress: () => openScreen({ screenId: "observatory" }),
      trailing: React.createElement(Pressable, {
        onPress: () => openPopover(AttentionPopover),
        style: { backgroundColor: "#F59E0B" }
      }, React.createElement(Text, null, "3"))
    });
  }

  function ChecksPill({ openPopover }) {
    return React.createElement(ComposerPill, {
      id: "checks",
      icon: "Scan",
      label: "Checks · 3",
      tone: "warning",
      onPress: () => openPopover(AttentionPopover)
    });
  }

  exports.default = function contribute(client) {
    const s1 = client.addScreen({ id: "observatory", title: i18n.message("title"), Component: ObservatoryScreen });
    const s2 = client.addSidebarHeaderItem({ id: "observatory", title: i18n.message("title"), Component: ObservatorySidebarItem });
    const s3 = client.addComposerPillItem({ id: "checks", title: "Checks", Component: ChecksPill });
    return () => { s3(); s2(); s1(); };
  };
  return module.exports;
})`;

/**
 * 模拟 Paseo Daemon esbuild 编译出的真实 CommonJS 工厂插件包（2）：paseo-bots 精简演示
 */
export const MOCK_BOTS_BUNDLE = `(function(require) {
  const module = { exports: {} };
  const exports = module.exports;
  const React = require("react");
  const { View, Text } = require("react-native");
  const { defineSettings } = require("@getpaseo/plugin");
  const { useSettings } = require("@getpaseo/plugin/client");
  const { SidebarRow, SidebarSeparator, SettingsSection, SettingsCard, SettingsSwitch, AgentChat } = require("@getpaseo/plugin/client/ui");
  const { z } = require("zod");

  const botPrefs = defineSettings({
    id: "preferences",
    scope: "host",
    version: 1,
    schema: z.object({ autoRename: z.boolean().default(true) })
  });

  function BotsScreen({ theme }) {
    return React.createElement(View, { style: { flex: 1, padding: 14, gap: 10, backgroundColor: theme.colors.surface0 } },
      React.createElement(Text, { style: { color: theme.colors.foreground, fontSize: 15, fontWeight: "700" } }, "Bots 编排中心"),
      React.createElement(AgentChat, { agentId: "bot-code-reviewer" })
    );
  }

  function BotsSettings() {
    const settings = useSettings(botPrefs);
    return React.createElement(SettingsSection, { title: "Bots 偏好设置" },
      React.createElement(SettingsCard, null,
        React.createElement(SettingsSwitch, {
          title: "自动命名 Bot 会话标题",
          value: Boolean(settings.values && settings.values.autoRename),
          onValueChange: (next) => settings.save({ autoRename: next })
        })
      )
    );
  }

  const botSvg = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="9"/><path d="M9 10l1.5-1.5L12 10M12 10l1.5-1.5L15 10"/></svg>';

  function BotsSidebar({ openScreen }) {
    return React.createElement(React.Fragment, null,
      React.createElement(SidebarRow, { id: "bots-main", icon: "Bot", label: "Bots", onPress: () => openScreen({ screenId: "bots" }) }),
      React.createElement(SidebarRow, { id: "bot-cr", icon: { svg: botSvg }, label: "Code Reviewer", onPress: () => openScreen({ screenId: "bots" }) }),
      React.createElement(SidebarSeparator, null)
    );
  }

  exports.default = function contribute(client) {
    const a = client.addScreen({ id: "bots", title: "Bots", Component: BotsScreen });
    const b = client.addSidebarHeaderItem({ id: "bots", title: "Bots", Component: BotsSidebar });
    const c = client.addSettingsScreen({ id: "preferences", title: "Bots 设置", icon: "Bot", Component: BotsSettings });
    const d = client.addSlashCommand({
      name: "learn",
      description: "总结并沉淀本轮技能",
      context: "agent",
      onSubmit: async ({ paseo }) => {
        await paseo.agents.ref("bot-code-reviewer").send("/learn");
      }
    });
    return () => { d(); c(); b(); a(); };
  };
  return module.exports;
})`;

/**
 * 内存 Mock 桥接器：用于浏览器 Preview 页零依赖验证完整交互回路
 */
export function createMockHostController() {
  const hostListeners = new Set<(msg: HostToWebMessage) => void>();
  const webLogs: string[] = [];
  let slotsSnapshot: PluginSlotsSnapshot = {
    sidebarRows: [],
    composerPills: [],
    slashCommands: [],
    commandCenterItems: [],
    headerButtons: [],
    capabilities: [],
  };
  let activeSurface: ActiveSurfaceTarget | null = null;
  let activeSurfaceTitle: string | null = null;
  let pendingCounter = 3;
  let settingsState = { autoRename: true };
  const listeners = new Set<() => void>();
  let snapshotCache: {
    slotsSnapshot: PluginSlotsSnapshot;
    activeSurface: ActiveSurfaceTarget | null;
    activeSurfaceTitle: string | null;
    webLogs: string[];
  } = {
    slotsSnapshot,
    activeSurface,
    activeSurfaceTitle,
    webLogs: webLogs.slice(0, 8),
  };

  const notify = () => {
    snapshotCache = {
      slotsSnapshot,
      activeSurface,
      activeSurfaceTitle,
      webLogs: webLogs.slice(0, 8),
    };
    for (const l of listeners) l();
  };

  const emitToWeb = (msg: HostToWebMessage) => {
    for (const l of hostListeners) l(msg);
  };

  const transport: BridgeTransport = {
    onMessage(listener) {
      hostListeners.add(listener);
      return () => hostListeners.delete(listener);
    },
    send(msg: WebToHostMessage) {
      if (msg.type === "web.ready") {
        emitToWeb({
          type: "host.init",
          locale: "zh-CN",
          theme: DEFAULT_OBSIDIAN_THEME,
          layout: { compact: true, width: 390, height: 844 },
          hosts: [{ serverId: "srv-win-pc", label: "Win-PC", status: "online" }],
          bundles: [
            {
              serverId: "srv-win-pc",
              pluginId: "agent-observatory",
              clientBundleHash: "demo-hash-obs-1",
              clientBundle: MOCK_OBSERVATORY_BUNDLE,
            },
            {
              serverId: "srv-win-pc",
              pluginId: "paseo-bots",
              clientBundleHash: "demo-hash-bots-1",
              clientBundle: MOCK_BOTS_BUNDLE,
            },
          ],
          stateByServer: {
            "srv-win-pc": {
              workspaces: [{ id: "ws-1", name: "orbit-releases" }],
              agents: [
                {
                  id: "agent-db-review",
                  title: "审查数据库迁移",
                  status: "running",
                  provider: "Claude",
                  workspace: { id: "ws-1", name: "orbit-releases" },
                  requiresAttention: true,
                },
                {
                  id: "bot-code-reviewer",
                  title: "Code Reviewer Bot",
                  status: "idle",
                  provider: "Claude Opus 4.6",
                  workspace: { id: "ws-1", name: "orbit-releases" },
                },
              ],
              projects: [{ id: "proj-1", displayName: "orbit-releases", rootPath: "/repo" }],
              terminals: [],
            },
          },
        });
        return;
      }

      if (msg.type === "web.slotsUpdated") {
        slotsSnapshot = msg.snapshot;
        webLogs.unshift(`slotsUpdated: ${msg.snapshot.sidebarRows.length} 抽屉行, ${msg.snapshot.composerPills.length} 胶囊, ${msg.snapshot.slashCommands.length} 指令`);
        notify();
        return;
      }

      if (msg.type === "web.surfaceChanged") {
        activeSurface = msg.surface;
        activeSurfaceTitle = msg.title ?? null;
        webLogs.unshift(`surfaceChanged: ${msg.surface ? `${msg.surface.kind}:${msg.surface.pluginId}` : "closed"}`);
        notify();
        return;
      }

      if (msg.type === "web.rpcInvoke") {
        if (msg.method === "observatory.approve") {
          pendingCounter = Math.max(0, pendingCounter - 1);
          emitToWeb({
            type: "host.rpcResponse",
            requestId: msg.requestId,
            ok: true,
            output: { remaining: pendingCounter },
          });
        } else if (msg.method === "settings.preferences.read") {
          emitToWeb({
            type: "host.rpcResponse",
            requestId: msg.requestId,
            ok: true,
            output: { status: "ready", revision: "1", values: settingsState },
          });
        } else if (msg.method === "settings.preferences.write") {
          const body = msg.input as { values: { autoRename: boolean } };
          settingsState = body.values;
          emitToWeb({
            type: "host.rpcResponse",
            requestId: msg.requestId,
            ok: true,
            output: { status: "saved", revision: "2", values: settingsState },
          });
        }
        webLogs.unshift(`rpcInvoke: ${msg.pluginId}.${msg.method}`);
        notify();
        return;
      }

      if (msg.type === "web.navigate") {
        webLogs.unshift(`原生导航跳转: ${msg.target} -> ${msg.id ?? msg.url ?? ""}`);
        notify();
        return;
      }

      if (msg.type === "web.toast") {
        webLogs.unshift(`原生 Toast [${msg.variant}]: ${msg.message}`);
        notify();
        return;
      }
    },
  };

  return {
    transport,
    emitToWeb,
    subscribe: (cb: () => void) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getSnapshot: () => snapshotCache,
  };
}

export function MockPreviewWorkbench() {
  const [{ controller, bridge, manager, collector }] = useState(() => {
    const ctrl = createMockHostController();
    const b = new OrbitRuntimeBridge(ctrl.transport);
    const m = new PluginRuntimeManager(b);
    const c = new SlotCollectorStore();
    return { controller: ctrl, bridge: b, manager: m, collector: c };
  });

  const snap = useSyncExternalStore(
    controller.subscribe,
    () => controller.getSnapshot(),
    () => controller.getSnapshot(),
  );

  React.useEffect(() => {
    bridge.notifyReady();
    // 默认展示一个插件界面，打开 preview.html 即可直观看到左右联动效果
    const timer = setTimeout(() => {
      controller.emitToWeb({
        type: "host.openSurface",
        surface: { kind: "screen", serverId: "srv-win-pc", pluginId: "agent-observatory", screenId: "observatory" },
      });
    }, 30);
    return () => clearTimeout(timer);
  }, [bridge, controller]);

  return (
    <div style={{ display: "flex", gap: 20, padding: 24, minHeight: "100vh", background: "#06080c", color: "#f3f5f8", fontFamily: "system-ui, sans-serif" }}>
      <div style={{ width: 340, background: "#11141b", border: "1px solid rgba(255,255,255,0.1)", borderRadius: 16, padding: 16, display: "flex", flexDirection: "column", gap: 12 }}>
        <div style={{ fontSize: 15, fontWeight: 700 }}>Compose 原生槽位实时预览（Mock）</div>
        <div style={{ fontSize: 12, color: "#9aa4b5" }}>以下抽屉行、可点击数字角标与胶囊完全来自 WebView 插件声明式槽位回传：</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {snap.slotsSnapshot.sidebarRows.map((row) =>
            row.kind === "separator" ? (
              <div key={row.rowId} style={{ height: 1, background: "rgba(255,255,255,0.08)", margin: "4px 0" }} />
            ) : (
              <div
                key={row.rowId}
                onClick={() => row.callbackId && controller.emitToWeb({ type: "host.invokeSlotCallback", callbackId: row.callbackId })}
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  padding: "8px 10px",
                  borderRadius: 10,
                  background: "#171b24",
                  cursor: "pointer",
                  fontSize: 13,
                }}
              >
                <span>{row.label}</span>
                {row.badge ? (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      if (row.badge?.callbackId) {
                        controller.emitToWeb({ type: "host.invokeSlotCallback", callbackId: row.badge.callbackId });
                      }
                    }}
                    style={{
                      background: "#f59e0b",
                      color: "#090b0f",
                      border: "none",
                      borderRadius: 999,
                      padding: "2px 8px",
                      fontWeight: 700,
                      cursor: "pointer",
                    }}
                  >
                    {row.badge.text}
                  </button>
                ) : null}
              </div>
            ),
          )}
        </div>
        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
          {snap.slotsSnapshot.composerPills.map((pill) => (
            <button
              key={pill.pillId}
              type="button"
              onClick={() => controller.emitToWeb({ type: "host.invokeSlotCallback", callbackId: pill.callbackId })}
              style={{
                background: "rgba(245,158,11,0.16)",
                color: "#fde68a",
                border: "1px solid rgba(245,158,11,0.45)",
                borderRadius: 999,
                padding: "4px 10px",
                fontSize: 12,
                cursor: "pointer",
              }}
            >
              {pill.label}
            </button>
          ))}
        </div>
        <div style={{ marginTop: "auto", fontSize: 11, color: "#9aa4b5", borderTop: "1px solid rgba(255,255,255,0.08)", paddingTop: 10 }}>
          <div style={{ fontWeight: 700, marginBottom: 4 }}>Bridge 日志：</div>
          {snap.webLogs.map((l, idx) => (
            <div key={idx} style={{ fontFamily: "monospace", marginBottom: 2 }}>{l}</div>
          ))}
        </div>
      </div>

      <div style={{ width: 390, height: 760, background: "#090b0f", border: "1px solid rgba(255,255,255,0.16)", borderRadius: 28, overflow: "hidden", display: "flex", flexDirection: "column" }}>
        <div style={{ padding: "12px 14px", background: "#11141b", borderBottom: "1px solid rgba(255,255,255,0.08)", display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <span style={{ fontWeight: 700, fontSize: 14 }}>{snap.activeSurfaceTitle ?? "请从左侧点击插件行或角标"}</span>
          {snap.activeSurface ? (
            <button
              type="button"
              onClick={() => controller.emitToWeb({ type: "host.openSurface", surface: null })}
              style={{ background: "#1e2430", color: "#f3f5f8", border: "none", borderRadius: 6, padding: "4px 8px", fontSize: 12, cursor: "pointer" }}
            >
              关闭
            </button>
          ) : null}
        </div>
        <div style={{ flex: 1, overflow: "auto" }}>
          <OrbitPluginRuntimeRoot bridge={bridge} manager={manager} collector={collector} />
        </div>
      </div>
    </div>
  );
}

export function mountMockPreview(container: HTMLElement) {
  createRoot(container).render(<MockPreviewWorkbench />);
}
