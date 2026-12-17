import React, {
  Component,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  type ErrorInfo,
  type ReactNode,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { OrbitRuntimeBridge } from "./bridge-client";
import {
  buildPluginScreenProps,
  type PluginRuntimeManager,
  type RegisteredPopover,
} from "./plugin-registry";
import { Pressable, ScrollView, Text, View } from "./rn-compat";
import { PluginInstallationProvider, resolvePluginText } from "./sdk-client";
import { SlotCollectorStore, SlotScopeContext } from "./slot-emitter";

class PluginErrorBoundary extends Component<
  {
    pluginKey: string;
    onError: (err: Error) => void;
    children: ReactNode;
  },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, _info: ErrorInfo) {
    this.props.onError(error);
  }

  componentDidUpdate(prevProps: { pluginKey: string }) {
    if (prevProps.pluginKey !== this.props.pluginKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <View style={{ padding: 16, gap: 8 }}>
          <Text style={{ color: "#fb7185", fontWeight: "700", fontSize: 14 }}>
            插件界面渲染异常（已隔离，不影响宿主运行）
          </Text>
          <Text style={{ color: "#9aa4b5", fontSize: 12 }}>
            {this.state.error.message}
          </Text>
          <Pressable
            onPress={() => this.setState({ error: null })}
            style={{
              alignSelf: "flex-start",
              paddingHorizontal: 12,
              paddingVertical: 6,
              borderRadius: 8,
              backgroundColor: "#1e2430",
            }}
          >
            <Text style={{ color: "#f3f5f8", fontSize: 12, fontWeight: "600" }}>重试渲染</Text>
          </Pressable>
        </View>
      );
    }
    return this.props.children;
  }
}

export function OrbitPluginRuntimeRoot({
  bridge,
  manager,
  collector,
}: {
  bridge: OrbitRuntimeBridge;
  manager: PluginRuntimeManager;
  collector: SlotCollectorStore;
}) {
  const queryClient = useMemo(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: 1, staleTime: 5000 } },
      }),
    [],
  );

  // 订阅桥接状态变化与插件清单变化
  useSyncExternalStore(
    (cb) => bridge.subscribe(cb),
    () => `${bridge.locale}|${bridge.theme.colors.surface0}|${bridge.hosts.length}|${bridge.activeSurface ? JSON.stringify(bridge.activeSurface) : "none"}`,
    () => "",
  );

  const pluginRevision = useSyncExternalStore(
    (cb) => manager.subscribe(cb),
    () => Array.from(manager.plugins.values()).map((p) => `${p.serverId}:${p.pluginId}:${p.bundleHash}`).join(","),
    () => "",
  );

  // 当宿主下发新 bundles 时同步评估插件
  useEffect(() => {
    const syncAll = async () => {
      const activeHosts = new Set(bridge.bundlesByServer.keys());
      for (const inst of Array.from(manager.plugins.values())) {
        if (!activeHosts.has(inst.serverId)) {
          await manager.removeHost(inst.serverId);
        }
      }
      for (const [serverId, bundles] of bridge.bundlesByServer.entries()) {
        await manager.syncServerBundles(serverId, bundles);
      }
    };
    void syncAll();
    return bridge.subscribe(() => {
      void syncAll();
    });
  }, [bridge, manager]);

  // 槽位变更后增量通知 Kotlin Compose，同时把动态生成的回调挂进 bridge
  useEffect(() => {
    const flushSlots = () => {
      const sidebarRows = collector.getOrderedSidebarRows();
      const composerPills = collector.getOrderedPills();
      for (const row of sidebarRows) {
        if (row.callbackId) {
          bridge.registerCallback(row.callbackId, () => {
            collector.findSidebarCallback(row.callbackId!)?.();
          });
        }
        if (row.badge?.clickable && row.badge.callbackId) {
          const badgeCbId = row.badge.callbackId;
          bridge.registerCallback(badgeCbId, () => {
            collector.findSidebarCallback(badgeCbId)?.();
          });
        }
      }
      for (const pill of composerPills) {
        bridge.registerCallback(pill.callbackId, () => {
          collector.findPillCallback(pill.callbackId)?.();
        });
      }
      bridge.emitSlots(manager.buildSlotsSnapshot(sidebarRows, composerPills));
    };

    const unsubCollector = collector.subscribe(flushSlots);
    const unsubManager = manager.subscribe(flushSlots);
    flushSlots();
    return () => {
      unsubCollector();
      unsubManager();
    };
  }, [bridge, collector, manager, pluginRevision]);

  const plugins = Array.from(manager.plugins.values());
  const surface = bridge.activeSurface;
  const activePlugin = surface ? manager.getPlugin(surface.serverId, surface.pluginId) : undefined;
  const sidebarContainerRef = useRef<HTMLDivElement | null>(null);
  const pillContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    collector.setSidebarContainer("root", sidebarContainerRef.current);
    collector.setPillContainer("root", pillContainerRef.current);
  }, [collector]);

  let surfaceElement: ReactNode = null;
  if (surface && activePlugin) {
    const props = buildPluginScreenProps({
      bridge,
      manager,
      serverId: activePlugin.serverId,
      pluginId: activePlugin.pluginId,
      theme: bridge.theme,
      surface,
    });

    if (surface.kind === "screen") {
      const screen = activePlugin.screens.get(surface.screenId);
      if (screen) {
        surfaceElement = React.createElement(screen.Component, props);
      }
    } else if (surface.kind === "settings") {
      const settingsScreen = activePlugin.settingsScreens.get(surface.screenId);
      if (settingsScreen) {
        surfaceElement = React.createElement(settingsScreen.Component, props);
      }
    } else if (surface.kind === "popover") {
      const pop: RegisteredPopover | undefined = activePlugin.popovers.get(surface.popoverId);
      if (pop) {
        surfaceElement = React.createElement(pop.Component, props);
      }
    } else if (surface.kind === "panel") {
      const panel = activePlugin.panels.get(surface.panelId);
      if (panel) {
        surfaceElement = React.createElement(panel.Component, props);
      }
    } else if (surface.kind === "sidebarView") {
      const view = activePlugin.sidebarViews.get(surface.viewId);
      if (view) {
        surfaceElement = React.createElement(view.Component, props);
      }
    }
  }

  return (
    <QueryClientProvider client={queryClient}>
      {/* 1. 隐形声明式槽位区：保持插件 hooks（如数字角标轮询/订阅）实时运行并回传原生抽屉/胶囊 */}
      <div style={{ display: "none" }} aria-hidden="true">
        <div ref={sidebarContainerRef}>
          {plugins.map((inst) => (
            <PluginInstallationProvider
              key={`slot-sidebar-${inst.serverId}:${inst.pluginId}`}
              value={{
                serverId: inst.serverId,
                pluginId: inst.pluginId,
                bridge,
                openScreen: (req) => manager.openPluginScreen(inst.serverId, inst.pluginId, req),
              }}
            >
              {inst.sidebarItems.map((item) => {
                const host = bridge.getHostSummary(inst.serverId);
                return (
                  <SlotScopeContext.Provider
                    key={`${item.section}:${item.id}`}
                    value={{
                      collector,
                      meta: {
                        serverId: inst.serverId,
                        pluginId: inst.pluginId,
                        contributionId: item.id,
                        section: item.section,
                        defaultTitle: resolvePluginText(item.title, bridge.locale),
                      },
                      resolveText: (txt) => resolvePluginText(txt, bridge.locale),
                    }}
                  >
                    <PluginErrorBoundary
                      pluginKey={`sidebar:${inst.serverId}:${inst.pluginId}:${item.id}`}
                      onError={(err) => bridge.reportPluginError(inst.serverId, inst.pluginId, "render", err)}
                    >
                      {React.createElement(item.Component, {
                        theme: bridge.theme,
                        host: { id: host.serverId, label: host.label, online: host.status === "online" },
                        currentScreen:
                          surface?.kind === "screen" &&
                          surface.serverId === inst.serverId &&
                          surface.pluginId === inst.pluginId
                            ? { screenId: surface.screenId }
                            : null,
                        openScreen: (req: { screenId: string; params?: Record<string, string | number | undefined> }) =>
                          manager.openPluginScreen(inst.serverId, inst.pluginId, req),
                        openPopover: (Comp: React.ComponentType<Record<string, unknown>>) =>
                          manager.openPluginPopover(inst.serverId, inst.pluginId, Comp, {
                            title: resolvePluginText(item.title, bridge.locale),
                          }),
                      })}
                    </PluginErrorBoundary>
                  </SlotScopeContext.Provider>
                );
              })}
            </PluginInstallationProvider>
          ))}
        </div>

        <div ref={pillContainerRef}>
          {plugins.map((inst) => (
            <PluginInstallationProvider
              key={`slot-pill-${inst.serverId}:${inst.pluginId}`}
              value={{
                serverId: inst.serverId,
                pluginId: inst.pluginId,
                bridge,
                openScreen: (req) => manager.openPluginScreen(inst.serverId, inst.pluginId, req),
              }}
            >
              {inst.composerPillItems.map((item) => {
                const ws = bridge.getHostState(inst.serverId).workspaces[0];
                const agent = bridge.getHostState(inst.serverId).agents[0];
                return (
                  <SlotScopeContext.Provider
                    key={`pill:${item.id}`}
                    value={{
                      collector,
                      meta: {
                        serverId: inst.serverId,
                        pluginId: inst.pluginId,
                        contributionId: item.id,
                        defaultTitle: resolvePluginText(item.title, bridge.locale),
                        workspaceId: ws?.id,
                        agentId: agent?.id,
                      },
                      resolveText: (txt) => resolvePluginText(txt, bridge.locale),
                    }}
                  >
                    <PluginErrorBoundary
                      pluginKey={`pill:${inst.serverId}:${inst.pluginId}:${item.id}`}
                      onError={(err) => bridge.reportPluginError(inst.serverId, inst.pluginId, "render", err)}
                    >
                      {React.createElement(item.Component, {
                        theme: bridge.theme,
                        workspaceId: ws?.id,
                        agentId: agent?.id,
                        openPopover: (Comp: React.ComponentType<Record<string, unknown>>) =>
                          manager.openPluginPopover(inst.serverId, inst.pluginId, Comp, {
                            title: resolvePluginText(item.title, bridge.locale),
                            workspaceId: ws?.id,
                            agentId: agent?.id,
                          }),
                      })}
                    </PluginErrorBoundary>
                  </SlotScopeContext.Provider>
                );
              })}
            </PluginInstallationProvider>
          ))}
        </div>
      </div>

      {/* 2. 可见 Portal 渲染区：承载 Screen / Settings / Popover / Panel */}
      <View
        style={{
          flex: 1,
          minHeight: "100%",
          backgroundColor: bridge.theme.colors.surface0,
        }}
      >
        {surface && activePlugin && surfaceElement ? (
          <PluginInstallationProvider
            value={{
              serverId: activePlugin.serverId,
              pluginId: activePlugin.pluginId,
              bridge,
              openScreen: (req) => manager.openPluginScreen(activePlugin.serverId, activePlugin.pluginId, req),
            }}
          >
            <PluginErrorBoundary
              pluginKey={`surface:${activePlugin.serverId}:${activePlugin.pluginId}:${JSON.stringify(surface)}`}
              onError={(err) => bridge.reportPluginError(activePlugin.serverId, activePlugin.pluginId, "render", err)}
            >
              <ScrollView style={{ flex: 1 }} contentContainerStyle={{ flexGrow: 1 }}>
                {surfaceElement}
              </ScrollView>
            </PluginErrorBoundary>
          </PluginInstallationProvider>
        ) : null}
      </View>
    </QueryClientProvider>
  );
}
