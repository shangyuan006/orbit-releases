import type {
  ActiveSurfaceTarget,
  HostStateSnapshot,
  HostSummary,
  HostToWebMessage,
  LayoutMetrics,
  PluginCatalogBundle,
  PluginSlotsSnapshot,
  PluginTheme,
  WebToHostMessage,
} from "./types";

export const EMPTY_HOST_STATE: HostStateSnapshot = {
  workspaces: [],
  agents: [],
  projects: [],
  terminals: [],
};

export const DEFAULT_OBSIDIAN_THEME: PluginTheme = {
  colors: {
    surface0: "#090b0f",
    surface1: "#11141b",
    surface2: "#171b24",
    border: "rgba(255, 255, 255, 0.10)",
    foreground: "#f3f5f8",
    foregroundMuted: "#9aa4b5",
    accent: "#38bdf8",
    accentForeground: "#090b0f",
    statusSuccess: "#34d399",
    statusWarning: "#f59e0b",
    statusDanger: "#fb7185",
  },
  fontSize: {
    sm: 12,
    base: 14,
    lg: 16,
    xl: 19,
    "2xl": 22,
    "3xl": 26,
    "4xl": 30,
    content: 14.5,
    code: 12.5,
  },
};

export interface BridgeTransport {
  send(message: WebToHostMessage): void;
  onMessage(listener: (message: HostToWebMessage) => void): () => void;
}

export function encodeUint8ArrayBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  if (typeof btoa === "function") return btoa(binary);
  const nodeBuf = (globalThis as { Buffer?: { from(d: Uint8Array): { toString(enc: string): string } } }).Buffer;
  if (nodeBuf) return nodeBuf.from(bytes).toString("base64");
  throw new Error("Base64 encoder unavailable");
}

export function decodeUint8ArrayBase64(base64: string): Uint8Array {
  if (typeof atob === "function") {
    const binary = atob(base64);
    const out = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      out[i] = binary.charCodeAt(i);
    }
    return out;
  }
  const nodeBuf = (globalThis as { Buffer?: { from(s: string, enc: string): Uint8Array } }).Buffer;
  if (nodeBuf) return new Uint8Array(nodeBuf.from(base64, "base64"));
  throw new Error("Base64 decoder unavailable");
}

/**
 * 创建基于 Android WebMessageChannel 的双向端口传输。
 * Android 宿主调用 webView.postWebMessage(WebMessage("", arrayOf(port1)), origin) 后，
 * window 收到 message 事件并锁存 ports[0]，避免向全局 window 暴露高危 JavascriptInterface。
 */
export function createWebMessageChannelTransport(): BridgeTransport {
  let port: MessagePort | null = null;
  const pendingOutbound: WebToHostMessage[] = [];
  const listeners = new Set<(message: HostToWebMessage) => void>();

  const dispatchIncoming = (raw: unknown) => {
    try {
      const parsed = (typeof raw === "string" ? JSON.parse(raw) : raw) as HostToWebMessage;
      if (!parsed || typeof parsed !== "object" || !("type" in parsed)) return;
      for (const listener of listeners) {
        listener(parsed);
      }
    } catch {
      // 忽略格式异常消息，防止恶意负载触发解析崩溃
    }
  };

  if (typeof window !== "undefined") {
    window.addEventListener("message", (event) => {
      if (event.ports && event.ports.length > 0 && !port) {
        port = event.ports[0]!;
        port.onmessage = (portEvent) => dispatchIncoming(portEvent.data);
        port.start?.();
        while (pendingOutbound.length > 0) {
          const msg = pendingOutbound.shift()!;
          port.postMessage(JSON.stringify(msg));
        }
        return;
      }
      dispatchIncoming(event.data);
    });
  }

  return {
    send(message) {
      if (port) {
        port.postMessage(JSON.stringify(message));
      } else {
        pendingOutbound.push(message);
      }
    },
    onMessage(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

type RpcPending = {
  resolve: (value: unknown) => void;
  reject: (reason: Error) => void;
};

type SubObserver = {
  onSnapshot?: (payload: unknown) => void;
  onUpdate?: (payload: unknown) => void;
  onClosed?: () => void;
  onError?: (error: Error) => void;
};

export interface ToastNotice {
  id: number;
  message: string;
  variant: "default" | "info" | "success" | "warning" | "error";
}

/**
 * 宿主状态与桥接总控：维护目录包、主机状态、主题、语言、RPC 多路复用与回调槽位路由。
 */
export class OrbitRuntimeBridge {
  private readonly pendingRpc = new Map<string, RpcPending>();
  private readonly activeSubs = new Map<string, SubObserver>();
  private readonly slotCallbacks = new Map<
    string,
    (context?: { workspaceId?: string; agentId?: string }) => void
  >();
  private readonly deviceSettings = new Map<string, string>();
  private readonly listeners = new Set<() => void>();
  private readonly settingsListeners = new Set<(event: { serverId: string; pluginId: string; settingsId: string }) => void>();
  private readonly toastListeners = new Set<(toast: ToastNotice) => void>();

  private nextSeq = 1;
  private nextToastId = 1;
  private lastSlotsJson = "";

  theme: PluginTheme = DEFAULT_OBSIDIAN_THEME;
  locale = "zh-CN";
  layout: LayoutMetrics = { compact: true, width: 390, height: 844 };
  hosts: HostSummary[] = [];
  bundlesByServer = new Map<string, PluginCatalogBundle[]>();
  stateByServer = new Map<string, HostStateSnapshot>();
  activeSurface: ActiveSurfaceTarget | null = null;
  activeSurfaceTitle: string | null = null;
  onCommandInvoke?: (
    msg: Extract<
      HostToWebMessage,
      { type: "host.invokeSlashCommand" | "host.invokeCommandCenterItem" }
    >,
  ) => void;

  constructor(private readonly transport: BridgeTransport) {
    this.transport.onMessage((msg) => this.handleHostMessage(msg));
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  subscribeSettingsInvalidation(
    listener: (event: { serverId: string; pluginId: string; settingsId: string }) => void,
  ): () => void {
    this.settingsListeners.add(listener);
    return () => this.settingsListeners.delete(listener);
  }

  subscribeToasts(listener: (toast: ToastNotice) => void): () => void {
    this.toastListeners.add(listener);
    return () => this.toastListeners.delete(listener);
  }

  private emitChange() {
    for (const listener of Array.from(this.listeners)) {
      listener();
    }
  }

  notifyReady() {
    this.transport.send({ type: "web.ready" });
  }

  registerCallback(
    id: string,
    fn: (context?: { workspaceId?: string; agentId?: string }) => void,
  ): () => void {
    this.slotCallbacks.set(id, fn);
    return () => {
      if (this.slotCallbacks.get(id) === fn) {
        this.slotCallbacks.delete(id);
      }
    };
  }

  invokeCallback(id: string, context?: { workspaceId?: string; agentId?: string }): boolean {
    const fn = this.slotCallbacks.get(id);
    if (!fn) return false;
    fn(context);
    return true;
  }

  emitSlots(snapshot: PluginSlotsSnapshot) {
    const nextJson = JSON.stringify(snapshot);
    if (nextJson === this.lastSlotsJson) return;
    this.lastSlotsJson = nextJson;
    this.transport.send({ type: "web.slotsUpdated", snapshot });
  }

  openSurface(surface: ActiveSurfaceTarget | null, title?: string) {
    this.activeSurface = surface;
    this.activeSurfaceTitle = title ?? null;
    this.transport.send({ type: "web.surfaceChanged", surface, title });
    this.emitChange();
  }

  setSurfaceTitle(title: string | null) {
    this.activeSurfaceTitle = title;
    if (this.activeSurface) {
      this.transport.send({
        type: "web.surfaceChanged",
        surface: this.activeSurface,
        title: title ?? undefined,
      });
    }
    this.emitChange();
  }

  async invokeRpc(serverId: string, pluginId: string, method: string, input: unknown): Promise<unknown> {
    const requestId = `rpc-${this.nextSeq++}`;
    const isBinary = input instanceof Uint8Array;
    return new Promise((resolve, reject) => {
      this.pendingRpc.set(requestId, { resolve, reject });
      this.transport.send({
        type: "web.rpcInvoke",
        requestId,
        serverId,
        pluginId,
        method,
        ...(isBinary
          ? { inputBinaryBase64: encodeUint8ArrayBase64(input) }
          : { input }),
      });
    });
  }

  subscribeRpc(
    serverId: string,
    pluginId: string,
    method: string,
    input: unknown,
    observer: SubObserver,
  ): () => void {
    const subscriptionId = `sub-${this.nextSeq++}`;
    this.activeSubs.set(subscriptionId, observer);
    this.transport.send({
      type: "web.subStart",
      subscriptionId,
      serverId,
      pluginId,
      method,
      input,
    });
    return () => {
      if (this.activeSubs.delete(subscriptionId)) {
        this.transport.send({ type: "web.subStop", subscriptionId });
      }
    };
  }

  async callPaseo(serverId: string, action: string, payload?: unknown): Promise<unknown> {
    const requestId = `paseo-${this.nextSeq++}`;
    return new Promise((resolve, reject) => {
      this.pendingRpc.set(requestId, { resolve, reject });
      this.transport.send({
        type: "web.paseoCall",
        requestId,
        serverId,
        action,
        payload,
      });
    });
  }

  navigate(
    serverId: string,
    target: "agent" | "workspace" | "terminal" | "project" | "externalUrl" | "settings",
    opts?: { id?: string; url?: string },
  ) {
    this.transport.send({
      type: "web.navigate",
      serverId,
      target,
      ...(opts?.id ? { id: opts.id } : {}),
      ...(opts?.url ? { url: opts.url } : {}),
    });
  }

  showToast(
    message: string,
    variant: "default" | "info" | "success" | "warning" | "error" = "default",
  ) {
    this.transport.send({ type: "web.toast", message, variant });
    const notice: ToastNotice = { id: this.nextToastId++, message, variant };
    for (const listener of this.toastListeners) {
      listener(notice);
    }
  }

  copyText(text: string) {
    this.transport.send({ type: "web.copyText", text });
  }

  reportPluginError(
    serverId: string,
    pluginId: string,
    phase: "eval" | "render" | "runtime",
    error: unknown,
  ) {
    const message = error instanceof Error ? error.message : String(error);
    this.transport.send({ type: "web.pluginError", serverId, pluginId, phase, message });
  }

  readDeviceSettings(key: string): string | null {
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        const stored = window.localStorage.getItem(`orbit-plugin-settings:${key}`);
        if (stored !== null) return stored;
      } catch {
        // 受限沙箱降级到内存存储
      }
    }
    return this.deviceSettings.get(key) ?? null;
  }

  writeDeviceSettings(key: string, jsonValue: string) {
    this.deviceSettings.set(key, jsonValue);
    if (typeof window !== "undefined" && window.localStorage) {
      try {
        window.localStorage.setItem(`orbit-plugin-settings:${key}`, jsonValue);
      } catch {
        // ignore storage quota errors
      }
    }
  }

  getHostSummary(serverId: string): HostSummary {
    return (
      this.hosts.find((h) => h.serverId === serverId) ?? {
        serverId,
        label: serverId,
        status: "online",
      }
    );
  }

  getHostState(serverId: string): HostStateSnapshot {
    return this.stateByServer.get(serverId) ?? EMPTY_HOST_STATE;
  }

  private handleHostMessage(msg: HostToWebMessage) {
    switch (msg.type) {
      case "host.init": {
        this.locale = msg.locale;
        this.theme = msg.theme;
        this.layout = msg.layout;
        this.hosts = msg.hosts;
        this.bundlesByServer.clear();
        for (const bundle of msg.bundles) {
          const list = this.bundlesByServer.get(bundle.serverId) ?? [];
          list.push(bundle);
          this.bundlesByServer.set(bundle.serverId, list);
        }
        this.stateByServer.clear();
        for (const [serverId, state] of Object.entries(msg.stateByServer)) {
          this.stateByServer.set(serverId, state);
        }
        this.emitChange();
        break;
      }
      case "host.syncBundles": {
        this.bundlesByServer.set(msg.serverId, msg.bundles);
        this.emitChange();
        break;
      }
      case "host.removeHost": {
        this.bundlesByServer.delete(msg.serverId);
        this.stateByServer.delete(msg.serverId);
        this.emitChange();
        break;
      }
      case "host.themeChanged": {
        this.theme = msg.theme;
        this.emitChange();
        break;
      }
      case "host.localeChanged": {
        this.locale = msg.locale;
        this.emitChange();
        break;
      }
      case "host.layoutChanged": {
        this.layout = msg.layout;
        this.emitChange();
        break;
      }
      case "host.hostsUpdated": {
        this.hosts = msg.hosts;
        this.emitChange();
        break;
      }
      case "host.stateUpdated": {
        this.stateByServer.set(msg.serverId, msg.state);
        this.emitChange();
        break;
      }
      case "host.openSurface": {
        this.activeSurface = msg.surface;
        this.activeSurfaceTitle = null;
        this.emitChange();
        break;
      }
      case "host.invokeSlotCallback": {
        this.invokeCallback(msg.callbackId, msg.context);
        break;
      }
      case "host.invokeSlashCommand":
      case "host.invokeCommandCenterItem": {
        this.onCommandInvoke?.(msg);
        break;
      }
      case "host.settingsChanged": {
        for (const listener of this.settingsListeners) {
          listener({
            serverId: msg.serverId,
            pluginId: msg.pluginId,
            settingsId: msg.settingsId,
          });
        }
        break;
      }
      case "host.rpcResponse": {
        const pending = this.pendingRpc.get(msg.requestId);
        if (!pending) return;
        this.pendingRpc.delete(msg.requestId);
        if (msg.ok) {
          const out =
            typeof msg.outputBinaryBase64 === "string"
              ? decodeUint8ArrayBase64(msg.outputBinaryBase64)
              : msg.output;
          pending.resolve(out);
        } else {
          pending.reject(new Error(msg.error ?? "RPC call failed"));
        }
        break;
      }
      case "host.subEvent": {
        const observer = this.activeSubs.get(msg.subscriptionId);
        if (!observer) return;
        if (msg.eventKind === "snapshot") {
          observer.onSnapshot?.(msg.payload);
        } else if (msg.eventKind === "update") {
          observer.onUpdate?.(msg.payload);
        } else if (msg.eventKind === "closed") {
          this.activeSubs.delete(msg.subscriptionId);
          observer.onClosed?.();
        } else if (msg.eventKind === "error") {
          this.activeSubs.delete(msg.subscriptionId);
          observer.onError?.(new Error(msg.error ?? "Subscription error"));
        }
        break;
      }
      default:
        break;
    }
  }
}
