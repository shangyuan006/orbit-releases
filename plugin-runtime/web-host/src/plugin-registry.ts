import React, { type ComponentType } from "react";
import type { OrbitRuntimeBridge } from "./bridge-client";
import { createHostRequire, evaluatePluginBundle } from "./host-require";
import { createHostPaseoApi, resolvePluginText, useBridgeTheme } from "./sdk-client";
import { encodeUint8ArrayBase64 } from "./bridge-client";
import { serializePluginIcon } from "./slot-emitter";
import type {
  ActiveSurfaceTarget,
  CommandCenterDescriptor,
  HeaderButtonDescriptor,
  PluginCatalogBundle,
  PluginSlotsSnapshot,
  PluginTheme,
  SlashCommandDescriptor,
} from "./types";

const CONTRIBUTION_ID = /^[a-z][a-z0-9-]*$/;

function requireId(value: string, label: string): string {
  const id = String(value ?? "").trim();
  if (!CONTRIBUTION_ID.test(id)) {
    throw new Error(`Invalid ${label}: ${value}`);
  }
  return id;
}

export interface RegisteredScreen {
  id: string;
  title: unknown;
  Component: ComponentType<Record<string, unknown>>;
}

export interface RegisteredSidebarItem {
  id: string;
  section: "header" | "footer";
  title: unknown;
  Component: ComponentType<Record<string, unknown>>;
}

export interface RegisteredSettingsScreen {
  id: string;
  title: unknown;
  icon: ReturnType<typeof serializePluginIcon>;
  Component: ComponentType<Record<string, unknown>>;
}

export interface RegisteredPopover {
  id: string;
  Component: ComponentType<Record<string, unknown>>;
  workspaceId?: string;
  agentId?: string;
  title?: string;
}

export interface RegisteredComposerPillItem {
  id: string;
  title: unknown;
  Component: ComponentType<Record<string, unknown>>;
}

export interface RegisteredSlashCommand {
  descriptor: SlashCommandDescriptor;
  onSubmit: (ctx: {
    args: string;
    paseo: ReturnType<typeof createHostPaseoApi>;
    workspace?: unknown;
    agent?: unknown;
  }) => void | Promise<void>;
}

export interface RegisteredCommandCenterItem {
  descriptor: CommandCenterDescriptor;
  onSelect: (ctx: Record<string, unknown>) => void | Promise<void>;
}

export interface RegisteredPanel {
  id: string;
  title: unknown;
  context: "workspace" | "agent" | "file";
  Component: ComponentType<Record<string, unknown>>;
}

export interface EvaluatedPluginInstance {
  serverId: string;
  pluginId: string;
  bundleHash: string;
  screens: Map<string, RegisteredScreen>;
  settingsScreens: Map<string, RegisteredSettingsScreen>;
  sidebarItems: RegisteredSidebarItem[];
  composerPillItems: RegisteredComposerPillItem[];
  popovers: Map<string, RegisteredPopover>;
  slashCommands: Map<string, RegisteredSlashCommand>;
  commandCenterItems: Map<string, RegisteredCommandCenterItem>;
  headerButtons: HeaderButtonDescriptor[];
  panels: Map<string, RegisteredPanel>;
  sidebarViews: Map<string, { id: string; title: unknown; Component: ComponentType<Record<string, unknown>> }>;
  timelineRenderers: string[];
  themes: string[];
  dispose: () => Promise<void>;
}

function keyOf(serverId: string, pluginId: string): string {
  return `${serverId}\0${pluginId}`;
}

export class PluginRuntimeManager {
  readonly plugins = new Map<string, EvaluatedPluginInstance>();
  private readonly listeners = new Set<() => void>();
  private popoverSeq = 1;

  constructor(private readonly bridge: OrbitRuntimeBridge) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private emitChange() {
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }

  async syncServerBundles(serverId: string, bundles: PluginCatalogBundle[]) {
    const targetIds = new Set(bundles.map((b) => b.pluginId));

    for (const [key, inst] of Array.from(this.plugins.entries())) {
      if (inst.serverId !== serverId) continue;
      if (!targetIds.has(inst.pluginId)) {
        this.plugins.delete(key);
        await inst.dispose();
      }
    }

    for (const bundle of bundles) {
      const k = keyOf(serverId, bundle.pluginId);
      const existing = this.plugins.get(k);
      if (existing && existing.bundleHash === bundle.clientBundleHash) {
        continue;
      }
      if (existing) {
        this.plugins.delete(k);
        await existing.dispose();
      }
      try {
        const inst = this.evaluateAndRegister(bundle);
        this.plugins.set(k, inst);
      } catch (error) {
        this.bridge.reportPluginError(serverId, bundle.pluginId, "eval", error);
      }
    }

    this.emitChange();
  }

  async removeHost(serverId: string) {
    for (const [key, inst] of Array.from(this.plugins.entries())) {
      if (inst.serverId !== serverId) continue;
      this.plugins.delete(key);
      await inst.dispose();
    }
    this.emitChange();
  }

  getPlugin(serverId: string, pluginId: string): EvaluatedPluginInstance | undefined {
    return this.plugins.get(keyOf(serverId, pluginId));
  }

  invokeSlashCommand(
    serverId: string,
    pluginId: string,
    commandName: string,
    args: string,
    context?: { workspaceId?: string; agentId?: string },
  ) {
    const inst = this.getPlugin(serverId, pluginId);
    const cmd = inst?.slashCommands.get(commandName);
    if (!cmd) return false;
    const state = this.bridge.getHostState(serverId);
    const workspace = context?.workspaceId
      ? state.workspaces.find((w) => w.id === context.workspaceId)
      : undefined;
    const agent = context?.agentId
      ? state.agents.find((a) => a.id === context.agentId)
      : undefined;
    Promise.resolve(
      cmd.onSubmit({
        args,
        paseo: createHostPaseoApi(this.bridge, serverId),
        workspace,
        agent,
      }),
    ).catch((err) => {
      this.bridge.reportPluginError(serverId, pluginId, "runtime", err);
    });
    return true;
  }

  invokeCommandCenterItem(
    serverId: string,
    pluginId: string,
    itemId: string,
    context?: { workspaceId?: string; agentId?: string },
  ) {
    const inst = this.getPlugin(serverId, pluginId);
    const item = inst?.commandCenterItems.get(itemId);
    if (!item) return false;
    Promise.resolve(
      item.onSelect({
        paseo: createHostPaseoApi(this.bridge, serverId),
        rpc: (contract: { name: string }, input: unknown) =>
          this.bridge.invokeRpc(serverId, pluginId, contract.name, input),
        openScreen: (input: { screenId: string; params?: Record<string, string | number | undefined> }) =>
          this.openPluginScreen(serverId, pluginId, input),
        openPanel: (panelId: string) =>
          this.openPluginPanel(serverId, pluginId, panelId, context),
        workspaceLayout: {
          open: ({ panelId }: { panelId: string }) =>
            this.openPluginPanel(serverId, pluginId, panelId, context),
        },
      }),
    ).catch((err) => {
      this.bridge.reportPluginError(serverId, pluginId, "runtime", err);
    });
    return true;
  }

  openPluginScreen(
    serverId: string,
    pluginId: string,
    input: { screenId: string; params?: Record<string, string | number | undefined> },
  ) {
    const inst = this.getPlugin(serverId, pluginId);
    const screen = inst?.screens.get(input.screenId);
    const title = screen ? resolveTitleText(screen.title, this.bridge.locale, input.params) : input.screenId;
    this.bridge.openSurface(
      {
        kind: "screen",
        serverId,
        pluginId,
        screenId: input.screenId,
        params: input.params,
      },
      title,
    );
  }

  openPluginPanel(
    serverId: string,
    pluginId: string,
    panelId: string,
    context?: { workspaceId?: string; agentId?: string },
  ) {
    const inst = this.getPlugin(serverId, pluginId);
    const panel = inst?.panels.get(panelId);
    if (!panel) return;
    const title = resolvePluginText(panel.title, this.bridge.locale);
    this.bridge.openSurface(
      {
        kind: "panel",
        serverId,
        pluginId,
        panelId,
        context: panel.context,
        workspaceId: context?.workspaceId,
        agentId: context?.agentId,
      },
      title,
    );
  }

  openPluginPopover(
    serverId: string,
    pluginId: string,
    Component: ComponentType<Record<string, unknown>>,
    meta?: { title?: string; workspaceId?: string; agentId?: string },
  ) {
    const inst = this.getPlugin(serverId, pluginId);
    if (!inst) return;
    const popoverId = `popover-${this.popoverSeq++}`;
    inst.popovers.set(popoverId, {
      id: popoverId,
      Component,
      title: meta?.title,
      workspaceId: meta?.workspaceId,
      agentId: meta?.agentId,
    });
    this.bridge.openSurface(
      {
        kind: "popover",
        serverId,
        pluginId,
        popoverId,
        title: meta?.title,
        workspaceId: meta?.workspaceId,
        agentId: meta?.agentId,
      },
      meta?.title,
    );
  }

  buildSlotsSnapshot(
    sidebarRows: PluginSlotsSnapshot["sidebarRows"],
    composerPills: PluginSlotsSnapshot["composerPills"],
  ): PluginSlotsSnapshot {
    const slashCommands: SlashCommandDescriptor[] = [];
    const commandCenterItems: CommandCenterDescriptor[] = [];
    const headerButtons: HeaderButtonDescriptor[] = [];
    const capabilities: PluginSlotsSnapshot["capabilities"] = [];

    for (const inst of this.plugins.values()) {
      for (const cmd of inst.slashCommands.values()) {
        slashCommands.push({
          ...cmd.descriptor,
          description: resolvePluginText(cmd.descriptor.description, this.bridge.locale),
        });
      }
      for (const item of inst.commandCenterItems.values()) {
        commandCenterItems.push({
          ...item.descriptor,
          title: resolvePluginText(item.descriptor.title, this.bridge.locale),
        });
      }
      for (const btn of inst.headerButtons) {
        headerButtons.push(btn);
      }
      capabilities.push({
        serverId: inst.serverId,
        pluginId: inst.pluginId,
        workspacePanels: Array.from(inst.panels.values())
          .filter((p) => p.context === "workspace")
          .map((p) => p.id),
        agentPanels: Array.from(inst.panels.values())
          .filter((p) => p.context === "agent")
          .map((p) => p.id),
        filePanels: Array.from(inst.panels.values())
          .filter((p) => p.context === "file")
          .map((p) => p.id),
        sidebarViews: Array.from(inst.sidebarViews.keys()),
        timelineRenderers: [...inst.timelineRenderers],
        themes: [...inst.themes],
      });
    }

    return {
      sidebarRows,
      composerPills,
      slashCommands,
      commandCenterItems,
      headerButtons,
      capabilities,
    };
  }

  private evaluateAndRegister(bundle: PluginCatalogBundle): EvaluatedPluginInstance {
    const manager = this;
    const bridge = this.bridge;
    const { serverId, pluginId } = bundle;
    const screens = new Map<string, RegisteredScreen>();
    const settingsScreens = new Map<string, RegisteredSettingsScreen>();
    const sidebarItems: RegisteredSidebarItem[] = [];
    const composerPillItems: RegisteredComposerPillItem[] = [];
    const popovers = new Map<string, RegisteredPopover>();
    const slashCommands = new Map<string, RegisteredSlashCommand>();
    const commandCenterItems = new Map<string, RegisteredCommandCenterItem>();
    const headerButtons: HeaderButtonDescriptor[] = [];
    const panels = new Map<string, RegisteredPanel>();
    const sidebarViews = new Map<
      string,
      { id: string; title: unknown; Component: ComponentType<Record<string, unknown>> }
    >();
    const timelineRenderers: string[] = [];
    const themes: string[] = [];
    const activeSubs = new Set<() => void>();
    const removals = new Set<() => void>();

    let stopped = false;

    const track = (fn: () => void) => {
      const cleanup = () => {
        if (!removals.has(cleanup)) return;
        removals.delete(cleanup);
        fn();
      };
      removals.add(cleanup);
      return cleanup;
    };

    const paseoApi = createHostPaseoApi(this.bridge, serverId);
    const rpcInvoke = async (contract: { name: string; input?: { parse: (v: unknown) => unknown }; output?: { parse: (v: unknown) => unknown } }, input: unknown) => {
      const parsedInput = contract.input ? contract.input.parse(input) : input;
      const raw = await this.bridge.invokeRpc(serverId, pluginId, contract.name, parsedInput);
      return contract.output ? contract.output.parse(raw) : raw;
    };

    const clientContext = {
      paseo: paseoApi,
      rpc: rpcInvoke,
      subscribe: (
        contract: { name: string },
        input: unknown,
        onEvent: (ev: unknown) => void,
      ) => {
        const stop = this.bridge.subscribeRpc(serverId, pluginId, contract.name, input, {
          onSnapshot: onEvent,
          onUpdate: onEvent,
        });
        activeSubs.add(stop);
        return () => {
          activeSubs.delete(stop);
          stop();
        };
      },
      openScreen: (input: { screenId: string; params?: Record<string, string | number | undefined> }) =>
        this.openPluginScreen(serverId, pluginId, input),
      openSettings: (input?: { screenId?: string }) => {
        const firstSettings = settingsScreens.values().next().value;
        const targetScreenId = input?.screenId ?? firstSettings?.id;
        if (targetScreenId) {
          this.bridge.openSurface({ kind: "settings", serverId, pluginId, screenId: targetScreenId });
        } else {
          this.bridge.navigate(serverId, "settings");
        }
      },
      playAudio: async () => {},
      i18n: {
        get language() {
          return bridge.locale;
        },
        get locale() {
          return bridge.locale;
        },
        subscribe: (cb: () => void) => bridge.subscribe(cb),
      },
      sidebarView: {
        isActive: async () => false,
        select: async () => {},
        selectDefault: async () => {},
        toggle: async () => {},
        subscribe: () => () => {},
      },
      workspaceLayout: {
        open: ({ panelId }: { panelId: string }) =>
          this.openPluginPanel(serverId, pluginId, panelId),
      },
      composers: () => [],

      /* ===== Phase 1 核心贡献 API ===== */
      addScreen(c: { id: string; title: unknown; Component: ComponentType<Record<string, unknown>> }) {
        const id = requireId(c.id, "screen id");
        screens.set(id, { id, title: c.title, Component: c.Component });
        return track(() => screens.delete(id));
      },
      addSurface(surfaceId: string, Component: ComponentType<Record<string, unknown>>) {
        const id = requireId(surfaceId, "surface id");
        screens.set(id, { id, title: id, Component });
        return track(() => screens.delete(id));
      },
      addSidebarHeaderItem(c: { id: string; title: unknown; Component: ComponentType<Record<string, unknown>> }) {
        const id = requireId(c.id, "sidebar header item id");
        const entry: RegisteredSidebarItem = { id, section: "header", title: c.title, Component: c.Component };
        sidebarItems.push(entry);
        return track(() => {
          const idx = sidebarItems.indexOf(entry);
          if (idx >= 0) sidebarItems.splice(idx, 1);
        });
      },
      addSidebarFooterItem(c: { id: string; title: unknown; Component: ComponentType<Record<string, unknown>> }) {
        const id = requireId(c.id, "sidebar footer item id");
        const entry: RegisteredSidebarItem = { id, section: "footer", title: c.title, Component: c.Component };
        sidebarItems.push(entry);
        return track(() => {
          const idx = sidebarItems.indexOf(entry);
          if (idx >= 0) sidebarItems.splice(idx, 1);
        });
      },
      addSidebarItem(c: { id: string; title: unknown; icon?: unknown; surface: string }) {
        const id = requireId(c.id, "legacy sidebar item id");
        const surfaceId = requireId(c.surface, "sidebar surface id");
        const entry: RegisteredSidebarItem = {
          id,
          section: "header",
          title: c.title,
          Component: () => {
            // 动态绑定遗留 addSidebarItem 至对应 screenId
            const ui = createHostRequire(bridge, serverId)("@getpaseo/plugin/client/ui") as {
              SidebarRow: ComponentType<Record<string, unknown>>;
            };
            return React.createElement(ui.SidebarRow, {
              id,
              icon: c.icon,
              label: c.title,
              onPress: () => manager.openPluginScreen(serverId, pluginId, { screenId: surfaceId }),
            });
          },
        };
        sidebarItems.push(entry);
        return track(() => {
          const idx = sidebarItems.indexOf(entry);
          if (idx >= 0) sidebarItems.splice(idx, 1);
        });
      },
      addSettingsScreen(c: { id: string; title: unknown; icon?: unknown; Component: ComponentType<Record<string, unknown>> }) {
        const id = requireId(c.id, "settings screen id");
        settingsScreens.set(id, {
          id,
          title: c.title,
          icon: serializePluginIcon(c.icon),
          Component: c.Component,
        });
        return track(() => settingsScreens.delete(id));
      },
      addComposerPillItem(c: { id: string; title: unknown; Component: ComponentType<Record<string, unknown>> }) {
        const id = requireId(c.id, "composer pill item id");
        const entry: RegisteredComposerPillItem = { id, title: c.title, Component: c.Component };
        composerPillItems.push(entry);
        return track(() => {
          const idx = composerPillItems.indexOf(entry);
          if (idx >= 0) composerPillItems.splice(idx, 1);
        });
      },
      addComposerPill(c: { id?: string; title?: unknown; label?: unknown; icon?: unknown; onPress?: () => void }) {
        const id = requireId(c.id ?? `pill-${composerPillItems.length + 1}`, "composer pill id");
        const label = c.label ?? c.title ?? id;
        const entry: RegisteredComposerPillItem = {
          id,
          title: label,
          Component: () => {
            const ui = createHostRequire(bridge, serverId)("@getpaseo/plugin/client/ui") as {
              ComposerPill: ComponentType<Record<string, unknown>>;
            };
            return React.createElement(ui.ComposerPill, {
              id,
              icon: c.icon,
              label,
              onPress: () => c.onPress?.(),
            });
          },
        };
        composerPillItems.push(entry);
        const remove = track(() => {
          const idx = composerPillItems.indexOf(entry);
          if (idx >= 0) composerPillItems.splice(idx, 1);
        });
        return { update: () => {}, remove };
      },
      addSlashCommand(c: {
        name: string;
        description: unknown;
        argumentHint?: string;
        context?: "global" | "workspace" | "agent";
        onSubmit: RegisteredSlashCommand["onSubmit"];
      }) {
        const name = String(c.name).trim().replace(/^\//, "");
        slashCommands.set(name, {
          descriptor: {
            serverId,
            pluginId,
            commandId: name,
            name,
            description: resolvePluginText(c.description, bridge.locale),
            argumentHint: c.argumentHint,
            context: c.context ?? "agent",
          },
          onSubmit: c.onSubmit,
        });
        return track(() => slashCommands.delete(name));
      },
      addCommandCenterItem(c: {
        id: string;
        title?: unknown;
        icon?: unknown;
        context?: "global" | "workspace" | "agent";
        keywords?: string[];
        action?: string;
        onSelect?: (ctx: Record<string, unknown>) => void | Promise<void>;
      }) {
        const id = requireId(c.id, "command center item id");
        commandCenterItems.set(id, {
          descriptor: {
            serverId,
            pluginId,
            itemId: id,
            title: resolvePluginText(c.title ?? c.action ?? id, bridge.locale),
            icon: serializePluginIcon(c.icon),
            context: c.context ?? "global",
            keywords: c.keywords,
          },
          onSelect: c.onSelect ?? (() => {}),
        });
        return track(() => commandCenterItems.delete(id));
      },
      addHeaderButton(c: { id?: string; title: unknown; icon?: unknown; onPress?: () => void }) {
        const id = requireId(c.id ?? `hdr-${headerButtons.length + 1}`, "header button id");
        const callbackId = `header-btn:${serverId}:${pluginId}:${id}`;
        const stopCb = bridge.registerCallback(callbackId, () => c.onPress?.());
        const desc: HeaderButtonDescriptor = {
          serverId,
          pluginId,
          buttonId: id,
          title: resolvePluginText(c.title, bridge.locale),
          icon: serializePluginIcon(c.icon),
          callbackId,
        };
        headerButtons.push(desc);
        const remove = track(() => {
          stopCb();
          const idx = headerButtons.indexOf(desc);
          if (idx >= 0) headerButtons.splice(idx, 1);
        });
        return { update: () => {}, remove };
      },

      /* ===== Phase 2 / 3 预留注册接口（安全受理记录，保证复杂插件 contribute() 零中断） ===== */
      addWorkspacePanel(c: { id: string; title: unknown; context?: "workspace" | "agent"; Component: ComponentType<Record<string, unknown>> }) {
        const id = requireId(c.id, "workspace panel id");
        panels.set(id, { id, title: c.title, context: c.context ?? "workspace", Component: c.Component });
        return track(() => panels.delete(id));
      },
      addAgentPanel(c: { id: string; title: unknown; Component: ComponentType<Record<string, unknown>> }) {
        const id = requireId(c.id, "agent panel id");
        panels.set(id, { id, title: c.title, context: "agent", Component: c.Component });
        return track(() => panels.delete(id));
      },
      addFilePanel(c: { id: string; title: unknown; Component: ComponentType<Record<string, unknown>> }) {
        const id = requireId(c.id, "file panel id");
        panels.set(id, { id, title: c.title, context: "file", Component: c.Component });
        return track(() => panels.delete(id));
      },
      addSidebarView(c: { id: string; title: unknown; Component: ComponentType<Record<string, unknown>> }) {
        const id = requireId(c.id, "sidebar view id");
        sidebarViews.set(id, { id, title: c.title, Component: c.Component });
        return track(() => sidebarViews.delete(id));
      },
      addComposerItem: () => () => {},
      addNewWorkspaceItem: () => () => {},
      addAttachmentSource: () => () => {},
      addWorkspaceRowBadgeItem: () => () => {},
      addAction: () => () => {},
      addKeybinding: () => () => {},
      addChatFooterItem: () => () => {},
      addTimelineTransformer: () => () => {},
      addTimelineRenderer: (c: { kind: string; version: number }) => {
        const key = `${c.kind}/${c.version}`;
        timelineRenderers.push(key);
        return () => {};
      },
      addTheme: (c: { id: string }) => {
        themes.push(c.id);
        return () => {};
      },
      onNotificationOpen: () => () => {},
    };

    const hostRequire = createHostRequire(this.bridge, serverId);
    const factory = evaluatePluginBundle(bundle.clientBundle, { serverId, pluginId });
    const moduleExports = factory(hostRequire);
    const contribute =
      moduleExports && typeof moduleExports === "object"
        ? (Reflect.get(moduleExports, "default") as ((ctx: unknown) => unknown) | undefined)
        : undefined;
    if (typeof contribute !== "function") {
      throw new Error(`Plugin ${pluginId} must default-export a contribute(client) function`);
    }

    let entryCleanup: (() => unknown) | undefined;
    try {
      const cleanupResult = contribute(clientContext);
      if (typeof cleanupResult !== "function") {
        throw new Error(`Plugin ${pluginId} contribute(client) must return a cleanup function`);
      }
      entryCleanup = cleanupResult as () => unknown;
    } catch (error) {
      for (const stop of activeSubs) stop();
      for (const remove of Array.from(removals)) remove();
      throw error;
    }

    const dispose = async () => {
      if (stopped) return;
      stopped = true;
      try {
        await entryCleanup?.();
      } finally {
        for (const stop of activeSubs) stop();
        for (const remove of Array.from(removals)) remove();
      }
    };

    // 保留对 encodeUint8ArrayBase64 的模块使用一致性引用
    void encodeUint8ArrayBase64;

    return {
      serverId,
      pluginId,
      bundleHash: bundle.clientBundleHash,
      screens,
      settingsScreens,
      sidebarItems,
      composerPillItems,
      popovers,
      slashCommands,
      commandCenterItems,
      headerButtons,
      panels,
      sidebarViews,
      timelineRenderers,
      themes,
      dispose,
    };
  }
}

function resolveTitleText(
  title: unknown,
  locale: string,
  params?: Record<string, string | number | undefined>,
): string {
  if (typeof title === "function") {
    try {
      return resolveTitleText((title as (p: unknown) => unknown)(params ?? {}), locale, params);
    } catch {
      return "";
    }
  }
  return resolvePluginText(title, locale);
}

export function buildPluginScreenProps(input: {
  bridge: OrbitRuntimeBridge;
  manager: PluginRuntimeManager;
  serverId: string;
  pluginId: string;
  theme: PluginTheme;
  surface: ActiveSurfaceTarget;
}): Record<string, unknown> {
  const { bridge, manager, serverId, pluginId, theme, surface } = input;
  const host = bridge.getHostSummary(serverId);
  const paseo = createHostPaseoApi(bridge, serverId);
  const state = bridge.getHostState(serverId);

  const openScreen = (req: {
    screenId: string;
    params?: Record<string, string | number | undefined>;
  }) => manager.openPluginScreen(serverId, pluginId, req);

  const openPopover = (Component: ComponentType<Record<string, unknown>>) => {
    manager.openPluginPopover(serverId, pluginId, Component, {
      workspaceId: "workspaceId" in surface ? surface.workspaceId : undefined,
      agentId: "agentId" in surface ? surface.agentId : undefined,
    });
  };

  return {
    theme,
    layout: bridge.layout,
    host: {
      id: host.serverId,
      label: host.label,
      online: host.status === "online",
    },
    params: "params" in surface && surface.params ? surface.params : {},
    paseo,
    navigation: {
      openAgent: (agentId: string) => bridge.navigate(serverId, "agent", { id: agentId }),
      openWorkspace: (workspaceId: string) =>
        bridge.navigate(serverId, "workspace", { id: workspaceId }),
      openTerminal: (terminalId: string) =>
        bridge.navigate(serverId, "terminal", { id: terminalId }),
    },
    openScreen,
    openPopover,
    closePopover: () => bridge.openSurface(null),
    tab: {
      id: "panelId" in surface ? surface.panelId : "main",
      setModified: () => {},
      setTitle: (next: string | null) => bridge.setSurfaceTitle(next),
      state: {},
      setState: () => {},
    },
    workspaceId: "workspaceId" in surface ? surface.workspaceId ?? state.workspaces[0]?.id : undefined,
    agentId: "agentId" in surface ? surface.agentId ?? state.agents[0]?.id : undefined,
  };
}

export function useThemeSync(): PluginTheme {
  return useBridgeTheme();
}
