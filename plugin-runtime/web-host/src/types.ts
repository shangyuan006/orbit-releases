/**
 * Orbit 插件离线 WebView 运行时与 Kotlin 宿主通信的强类型协议定义。
 * 同时覆盖 Phase 1（MVP 闭环）及 Phase 2/3 预留扩展字段。
 */

export interface PluginThemeColors {
  surface0: string;
  surface1: string;
  surface2: string;
  border: string;
  foreground: string;
  foregroundMuted: string;
  accent: string;
  accentForeground: string;
  statusSuccess: string;
  statusWarning: string;
  statusDanger: string;
}

export interface PluginFontSizes {
  sm: number;
  base: number;
  lg: number;
  xl: number;
  "2xl": number;
  "3xl": number;
  "4xl": number;
  content: number;
  code: number;
}

export interface PluginTheme {
  colors: PluginThemeColors;
  fontSize?: Partial<PluginFontSizes>;
}

export interface HostSummary {
  serverId: string;
  label: string;
  status: "idle" | "connecting" | "online" | "offline" | "error";
}

export interface PluginCatalogBundle {
  serverId: string;
  pluginId: string;
  clientBundleHash: string;
  clientBundle: string;
  requirements?: {
    paseo?: string;
    app?: string;
  };
}

export interface SerializedPluginIcon {
  kind: "lucide" | "svg" | "component" | "none";
  name?: string;
  svg?: string;
}

export interface SlotBadgeDescriptor {
  text: string;
  tone: "amber" | "danger" | "success" | "info" | "neutral";
  clickable: boolean;
  callbackId?: string;
}

export interface SidebarSlotRow {
  kind: "row" | "separator";
  serverId: string;
  pluginId: string;
  section: "header" | "footer";
  contributionId: string;
  rowId: string;
  label: string;
  icon: SerializedPluginIcon;
  active?: boolean;
  badge?: SlotBadgeDescriptor;
  callbackId?: string;
}

export interface ComposerPillDescriptor {
  serverId: string;
  pluginId: string;
  contributionId: string;
  pillId: string;
  label: string;
  icon: SerializedPluginIcon;
  tone?: "default" | "warning" | "accent" | "danger";
  callbackId: string;
  workspaceId?: string;
  agentId?: string;
}

export interface SlashCommandDescriptor {
  serverId: string;
  pluginId: string;
  commandId: string;
  name: string;
  description: string;
  argumentHint?: string;
  context: "global" | "workspace" | "agent";
}

export interface CommandCenterDescriptor {
  serverId: string;
  pluginId: string;
  itemId: string;
  title: string;
  icon: SerializedPluginIcon;
  context: "global" | "workspace" | "agent";
  keywords?: string[];
}

export interface HeaderButtonDescriptor {
  serverId: string;
  pluginId: string;
  buttonId: string;
  title: string;
  icon: SerializedPluginIcon;
  callbackId: string;
}

export interface PluginSlotsSnapshot {
  sidebarRows: SidebarSlotRow[];
  composerPills: ComposerPillDescriptor[];
  slashCommands: SlashCommandDescriptor[];
  commandCenterItems: CommandCenterDescriptor[];
  headerButtons: HeaderButtonDescriptor[];
  /** Phase 2/3 能力声明计数（供宿主 UI 决定是否展示「视图」切换与插件面板标签）。 */
  capabilities: Array<{
    serverId: string;
    pluginId: string;
    workspacePanels: string[];
    agentPanels: string[];
    filePanels: string[];
    sidebarViews: string[];
    timelineRenderers: string[];
    themes: string[];
  }>;
}

export type ActiveSurfaceTarget =
  | {
      kind: "screen";
      serverId: string;
      pluginId: string;
      screenId: string;
      params?: Record<string, string | number | undefined>;
    }
  | {
      kind: "settings";
      serverId: string;
      pluginId: string;
      screenId: string;
    }
  | {
      kind: "popover";
      serverId: string;
      pluginId: string;
      popoverId: string;
      title?: string;
      workspaceId?: string;
      agentId?: string;
    }
  | {
      kind: "panel";
      serverId: string;
      pluginId: string;
      panelId: string;
      context: "workspace" | "agent" | "file";
      workspaceId?: string;
      agentId?: string;
      params?: Record<string, string | number | undefined>;
    }
  | {
      kind: "sidebarView";
      serverId: string;
      pluginId: string;
      viewId: string;
    };

export interface PluginWorkspaceSnapshot {
  id: string;
  name: string;
  projectId?: string;
  cwd?: string;
  archivedAt?: string | null;
}

export interface PluginAgentSnapshot {
  id: string;
  title?: string;
  status: "idle" | "running" | "initializing" | "closed" | "error";
  provider?: string;
  model?: string;
  workspace: { id: string; name?: string };
  requiresAttention?: boolean;
  attentionReason?: string | null;
  pendingPermissions?: Array<{ id: string; kind?: string; description?: string }>;
  labels?: Record<string, unknown>;
  metadata?: Record<string, unknown>;
  archivedAt?: string | null;
  updatedAt?: string;
}

export interface PluginProjectSnapshot {
  id: string;
  displayName: string;
  rootPath: string;
}

export interface PluginTerminalSnapshot {
  id: string;
  title?: string;
  workspace: { id: string };
}

export interface HostStateSnapshot {
  workspaces: PluginWorkspaceSnapshot[];
  agents: PluginAgentSnapshot[];
  projects: PluginProjectSnapshot[];
  terminals: PluginTerminalSnapshot[];
}

export interface LayoutMetrics {
  compact: boolean;
  width: number;
  height: number;
}

/** 宿主 Kotlin -> WebView 控制消息 */
export type HostToWebMessage =
  | {
      type: "host.init";
      locale: string;
      theme: PluginTheme;
      layout: LayoutMetrics;
      hosts: HostSummary[];
      bundles: PluginCatalogBundle[];
      stateByServer: Record<string, HostStateSnapshot>;
    }
  | { type: "host.syncBundles"; serverId: string; bundles: PluginCatalogBundle[] }
  | { type: "host.removeHost"; serverId: string }
  | { type: "host.themeChanged"; theme: PluginTheme }
  | { type: "host.localeChanged"; locale: string }
  | { type: "host.layoutChanged"; layout: LayoutMetrics }
  | { type: "host.hostsUpdated"; hosts: HostSummary[] }
  | { type: "host.stateUpdated"; serverId: string; state: HostStateSnapshot }
  | { type: "host.openSurface"; surface: ActiveSurfaceTarget | null }
  | { type: "host.invokeSlotCallback"; callbackId: string; context?: { workspaceId?: string; agentId?: string } }
  | {
      type: "host.invokeSlashCommand";
      serverId: string;
      pluginId: string;
      commandName: string;
      args: string;
      workspaceId?: string;
      agentId?: string;
    }
  | {
      type: "host.invokeCommandCenterItem";
      serverId: string;
      pluginId: string;
      itemId: string;
      workspaceId?: string;
      agentId?: string;
    }
  | { type: "host.settingsChanged"; serverId: string; pluginId: string; settingsId: string }
  | {
      type: "host.rpcResponse";
      requestId: string;
      ok: boolean;
      output?: unknown;
      outputBinaryBase64?: string;
      error?: string;
    }
  | {
      type: "host.subEvent";
      subscriptionId: string;
      eventKind: "snapshot" | "update" | "closed" | "error";
      payload?: unknown;
      error?: string;
    };

/** WebView -> 宿主 Kotlin 消息 */
export type WebToHostMessage =
  | { type: "web.ready" }
  | { type: "web.slotsUpdated"; snapshot: PluginSlotsSnapshot }
  | { type: "web.surfaceChanged"; surface: ActiveSurfaceTarget | null; title?: string }
  | {
      type: "web.rpcInvoke";
      requestId: string;
      serverId: string;
      pluginId: string;
      method: string;
      input?: unknown;
      inputBinaryBase64?: string;
    }
  | {
      type: "web.subStart";
      subscriptionId: string;
      serverId: string;
      pluginId: string;
      method: string;
      input: unknown;
    }
  | { type: "web.subStop"; subscriptionId: string }
  | {
      type: "web.paseoCall";
      requestId: string;
      serverId: string;
      action: string;
      payload?: unknown;
    }
  | {
      type: "web.navigate";
      serverId: string;
      target: "agent" | "workspace" | "terminal" | "project" | "externalUrl" | "settings";
      id?: string;
      url?: string;
    }
  | { type: "web.toast"; message: string; variant: "default" | "info" | "success" | "warning" | "error" }
  | { type: "web.copyText"; text: string }
  | { type: "web.pluginError"; serverId: string; pluginId: string; phase: "eval" | "render" | "runtime"; message: string };
