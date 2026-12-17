import React, {
  createContext,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  type ReactElement,
  type ReactNode,
} from "react";
import { findSvgIconProblem } from "./sdk-shared";
import type {
  ComposerPillDescriptor,
  SerializedPluginIcon,
  SidebarSlotRow,
  SlotBadgeDescriptor,
} from "./types";

/**
 * 声明式原生槽位注册中心：
 * 在 WebView 隐形槽位渲染树中收集每个 <SidebarRow> / <SidebarSeparator> / <ComposerPill>，
 * 借助真实 DOM 节点顺序保证条件渲染与多行渲染时的排序 100% 稳定，并增量同步给 Kotlin Compose 原生绘制。
 */
export interface SlotItemMetadata {
  serverId: string;
  pluginId: string;
  contributionId: string;
  section?: "header" | "footer";
  defaultTitle?: string;
  workspaceId?: string;
  agentId?: string;
}

export interface SidebarRecord {
  rowId: string;
  kind: "row" | "separator";
  meta: SlotItemMetadata;
  label: string;
  icon: SerializedPluginIcon;
  active?: boolean;
  badge?: SlotBadgeDescriptor;
  callbackId?: string;
  onPress?: () => void;
  onTrailingPress?: () => void;
}

export interface PillRecord {
  pillId: string;
  meta: SlotItemMetadata;
  label: string;
  icon: SerializedPluginIcon;
  tone?: "default" | "warning" | "accent" | "danger";
  callbackId: string;
  onPress?: () => void;
}

export class SlotCollectorStore {
  readonly sidebarRecords = new Map<string, SidebarRecord>();
  readonly pillRecords = new Map<string, PillRecord>();
  readonly sidebarContainers = new Map<string, HTMLElement>();
  readonly pillContainers = new Map<string, HTMLElement>();
  private readonly listeners = new Set<() => void>();
  private flushScheduled = false;

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private scheduleNotify() {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      for (const listener of Array.from(this.listeners)) {
        listener();
      }
    });
  }

  setSidebarContainer(scopeKey: string, el: HTMLElement | null) {
    if (el) this.sidebarContainers.set(scopeKey, el);
    else this.sidebarContainers.delete(scopeKey);
    this.scheduleNotify();
  }

  setPillContainer(scopeKey: string, el: HTMLElement | null) {
    if (el) this.pillContainers.set(scopeKey, el);
    else this.pillContainers.delete(scopeKey);
    this.scheduleNotify();
  }

  upsertSidebarRow(record: SidebarRecord) {
    this.sidebarRecords.set(record.rowId, record);
    this.scheduleNotify();
  }

  removeSidebarRow(rowId: string) {
    if (this.sidebarRecords.delete(rowId)) {
      this.scheduleNotify();
    }
  }

  upsertPill(record: PillRecord) {
    this.pillRecords.set(record.pillId, record);
    this.scheduleNotify();
  }

  removePill(pillId: string) {
    if (this.pillRecords.delete(pillId)) {
      this.scheduleNotify();
    }
  }

  getOrderedSidebarRows(): SidebarSlotRow[] {
    const orderedIds: string[] = [];
    const seen = new Set<string>();
    for (const container of this.sidebarContainers.values()) {
      const nodes = container.querySelectorAll("[data-orbit-sidebar-row]");
      nodes.forEach((node) => {
        const id = node.getAttribute("data-orbit-sidebar-row");
        if (id && this.sidebarRecords.has(id) && !seen.has(id)) {
          seen.add(id);
          orderedIds.push(id);
        }
      });
    }
    // 兜底：若在无 DOM 容器时也能输出记录
    for (const id of this.sidebarRecords.keys()) {
      if (!seen.has(id)) orderedIds.push(id);
    }

    return orderedIds.map((id) => {
      const rec = this.sidebarRecords.get(id)!;
      return {
        kind: rec.kind,
        serverId: rec.meta.serverId,
        pluginId: rec.meta.pluginId,
        section: rec.meta.section ?? "header",
        contributionId: rec.meta.contributionId,
        rowId: rec.rowId,
        label: rec.label,
        icon: rec.icon,
        ...(rec.active !== undefined ? { active: rec.active } : {}),
        ...(rec.badge ? { badge: rec.badge } : {}),
        ...(rec.callbackId ? { callbackId: rec.callbackId } : {}),
      };
    });
  }

  getOrderedPills(): ComposerPillDescriptor[] {
    const orderedIds: string[] = [];
    const seen = new Set<string>();
    for (const container of this.pillContainers.values()) {
      const nodes = container.querySelectorAll("[data-orbit-pill-id]");
      nodes.forEach((node) => {
        const id = node.getAttribute("data-orbit-pill-id");
        if (id && this.pillRecords.has(id) && !seen.has(id)) {
          seen.add(id);
          orderedIds.push(id);
        }
      });
    }
    for (const id of this.pillRecords.keys()) {
      if (!seen.has(id)) orderedIds.push(id);
    }

    return orderedIds.map((id) => {
      const rec = this.pillRecords.get(id)!;
      return {
        serverId: rec.meta.serverId,
        pluginId: rec.meta.pluginId,
        contributionId: rec.meta.contributionId,
        pillId: rec.pillId,
        label: rec.label,
        icon: rec.icon,
        ...(rec.tone ? { tone: rec.tone } : {}),
        callbackId: rec.callbackId,
        ...(rec.meta.workspaceId ? { workspaceId: rec.meta.workspaceId } : {}),
        ...(rec.meta.agentId ? { agentId: rec.meta.agentId } : {}),
      };
    });
  }

  findSidebarCallback(callbackId: string): (() => void) | undefined {
    for (const rec of this.sidebarRecords.values()) {
      if (rec.callbackId === callbackId && rec.onPress) return rec.onPress;
      if (rec.badge?.callbackId === callbackId && rec.onTrailingPress) return rec.onTrailingPress;
    }
    return undefined;
  }

  findPillCallback(callbackId: string): (() => void) | undefined {
    for (const rec of this.pillRecords.values()) {
      if (rec.callbackId === callbackId && rec.onPress) return rec.onPress;
    }
    return undefined;
  }
}

export interface SlotScopeValue {
  collector: SlotCollectorStore;
  meta: SlotItemMetadata;
  resolveText: (text: unknown) => string;
}

export const SlotScopeContext = createContext<SlotScopeValue | null>(null);

export function serializePluginIcon(icon: unknown): SerializedPluginIcon {
  if (!icon) return { kind: "none" };
  if (typeof icon === "string") {
    return { kind: "lucide", name: icon };
  }
  if (typeof icon === "object" && icon !== null && "svg" in icon) {
    const svg = (icon as { svg?: unknown }).svg;
    if (typeof svg === "string" && findSvgIconProblem(svg) === null) {
      return { kind: "svg", svg };
    }
  }
  if (typeof icon === "function" || (typeof icon === "object" && icon !== null)) {
    return { kind: "component" };
  }
  return { kind: "none" };
}

function collectTextAndStyle(
  node: ReactNode,
  acc: { texts: string[]; colors: string[]; onPress?: () => void },
): void {
  if (node == null || typeof node === "boolean") return;
  if (typeof node === "string" || typeof node === "number") {
    const s = String(node).trim();
    if (s) acc.texts.push(s);
    return;
  }
  if (Array.isArray(node)) {
    for (const child of node) collectTextAndStyle(child, acc);
    return;
  }
  if (React.isValidElement(node)) {
    const props = (node as ReactElement<Record<string, unknown>>).props ?? {};
    if (typeof props.onPress === "function" && !acc.onPress) {
      acc.onPress = props.onPress as () => void;
    }
    const inspectStyle = (style: unknown) => {
      if (!style) return;
      if (Array.isArray(style)) {
        for (const s of style) inspectStyle(s);
      } else if (typeof style === "object") {
        const st = style as Record<string, unknown>;
        for (const key of ["backgroundColor", "color", "borderColor"]) {
          if (typeof st[key] === "string") acc.colors.push(st[key] as string);
        }
      }
    };
    if (typeof props.style === "function") {
      try {
        inspectStyle((props.style as (state: { pressed: boolean }) => unknown)({ pressed: false }));
      } catch {
        // ignore dynamic style probe error
      }
    } else {
      inspectStyle(props.style);
    }
    if ("children" in props) {
      collectTextAndStyle(props.children as ReactNode, acc);
    }
  }
}

function inferBadgeTone(colors: string[]): SlotBadgeDescriptor["tone"] {
  const joined = colors.join(" ").toLowerCase();
  if (/(#fb7185|#f43f5e|#be123c|#ef4444|red|rose|danger)/.test(joined)) return "danger";
  if (/(#f59e0b|#fbbf24|#d97706|#b45309|amber|orange|warn)/.test(joined)) return "amber";
  if (/(#34d399|#10b981|#22c55e|green|success)/.test(joined)) return "success";
  if (/(#38bdf8|#0ea5e9|sky|blue|info)/.test(joined)) return "info";
  return "neutral";
}

function extractTrailingBadge(
  trailing: ReactNode,
  trailingCallbackId: string,
): { badge?: SlotBadgeDescriptor; onTrailingPress?: () => void } {
  if (trailing == null || trailing === false) return {};
  const acc: { texts: string[]; colors: string[]; onPress?: () => void } = {
    texts: [],
    colors: [],
  };
  collectTextAndStyle(trailing, acc);
  const text = acc.texts.join(" ").trim();
  if (!text && !acc.onPress) return {};
  return {
    badge: {
      text: text || "•",
      tone: inferBadgeTone(acc.colors),
      clickable: typeof acc.onPress === "function",
      ...(typeof acc.onPress === "function" ? { callbackId: trailingCallbackId } : {}),
    },
    onTrailingPress: acc.onPress,
  };
}

export interface SidebarRowProps {
  id?: string;
  icon?: unknown;
  label?: unknown;
  onPress: () => void;
  active?: boolean;
  trailing?: ReactNode;
}

export function SidebarRow({ id, icon, label, onPress, active, trailing }: SidebarRowProps) {
  const scope = useContext(SlotScopeContext);
  const reactId = useId();
  const onPressRef = useRef(onPress);
  onPressRef.current = onPress;

  const rowKey = scope
    ? `${scope.meta.serverId}:${scope.meta.pluginId}:${scope.meta.contributionId}:${id ?? reactId}`
    : `standalone:${id ?? reactId}`;
  const callbackId = `sidebar-row:${rowKey}`;
  const trailingCallbackId = `sidebar-trailing:${rowKey}`;

  const { badge, onTrailingPress } = extractTrailingBadge(trailing, trailingCallbackId);
  const onTrailingRef = useRef(onTrailingPress);
  onTrailingRef.current = onTrailingPress;

  const resolvedLabel = scope
    ? scope.resolveText(label ?? scope.meta.defaultTitle ?? "")
    : typeof label === "string"
      ? label
      : "";
  const serializedIcon = serializePluginIcon(icon);

  useLayoutEffect(() => {
    if (!scope) return;
    scope.collector.upsertSidebarRow({
      rowId: rowKey,
      kind: "row",
      meta: scope.meta,
      label: resolvedLabel,
      icon: serializedIcon,
      active,
      badge,
      callbackId,
      onPress: () => onPressRef.current(),
      onTrailingPress: () => onTrailingRef.current?.(),
    });
  });

  const collector = scope?.collector;
  useEffect(() => {
    if (!collector) return;
    return () => {
      collector.removeSidebarRow(rowKey);
    };
  }, [collector, rowKey]);

  return React.createElement("span", {
    "data-orbit-sidebar-row": rowKey,
    style: { display: "none" },
  });
}

export function SidebarSeparator() {
  const scope = useContext(SlotScopeContext);
  const reactId = useId();
  const rowKey = scope
    ? `${scope.meta.serverId}:${scope.meta.pluginId}:${scope.meta.contributionId}:sep:${reactId}`
    : `standalone:sep:${reactId}`;

  useLayoutEffect(() => {
    if (!scope) return;
    scope.collector.upsertSidebarRow({
      rowId: rowKey,
      kind: "separator",
      meta: scope.meta,
      label: "",
      icon: { kind: "none" },
    });
  });

  const collector = scope?.collector;
  useEffect(() => {
    if (!collector) return;
    return () => {
      collector.removeSidebarRow(rowKey);
    };
  }, [collector, rowKey]);

  return React.createElement("span", {
    "data-orbit-sidebar-row": rowKey,
    style: { display: "none" },
  });
}

export interface ComposerPillProps {
  id?: string;
  icon?: unknown;
  label: unknown;
  onPress: () => void;
  tone?: "default" | "warning" | "accent" | "danger";
}

export function ComposerPill({ id, icon, label, onPress, tone = "default" }: ComposerPillProps) {
  const scope = useContext(SlotScopeContext);
  const reactId = useId();
  const onPressRef = useRef(onPress);
  onPressRef.current = onPress;

  const pillKey = scope
    ? `${scope.meta.serverId}:${scope.meta.pluginId}:${scope.meta.contributionId}:${id ?? reactId}`
    : `pill:${id ?? reactId}`;
  const callbackId = `composer-pill:${pillKey}`;
  const resolvedLabel = scope ? scope.resolveText(label) : typeof label === "string" ? label : "";
  const serializedIcon = serializePluginIcon(icon);

  useLayoutEffect(() => {
    if (!scope) return;
    scope.collector.upsertPill({
      pillId: pillKey,
      meta: scope.meta,
      label: resolvedLabel,
      icon: serializedIcon,
      tone,
      callbackId,
      onPress: () => onPressRef.current(),
    });
  });

  const collector = scope?.collector;
  useEffect(() => {
    if (!collector) return;
    return () => {
      collector.removePill(pillKey);
    };
  }, [collector, pillKey]);

  return React.createElement("span", {
    "data-orbit-pill-id": pillKey,
    style: { display: "none" },
  });
}

export function WorkspaceRowBadge({
  label,
}: {
  label?: unknown;
  icon?: unknown;
  tone?: string;
}) {
  const scope = useContext(SlotScopeContext);
  const text = scope ? scope.resolveText(label) : typeof label === "string" ? label : "";
  return React.createElement(
    "span",
    {
      "data-orbit-workspace-badge": text,
      style: { display: "inline-flex", fontSize: 11, opacity: 0.85 },
    },
    text,
  );
}

/* Phase 2 预留：Composer 扩展面板控件声明 */
export function Action({ title }: { title: unknown; icon?: unknown; onPress: () => void }) {
  const scope = useContext(SlotScopeContext);
  return React.createElement("span", {
    "data-orbit-composer-action": scope ? scope.resolveText(title) : String(title ?? ""),
    style: { display: "none" },
  });
}

export function Toggle({
  title,
  value,
}: {
  title: unknown;
  icon?: unknown;
  value: boolean;
  onValueChange: (next: { value: boolean }) => void;
}) {
  const scope = useContext(SlotScopeContext);
  return React.createElement("span", {
    "data-orbit-composer-toggle": scope ? scope.resolveText(title) : String(title ?? ""),
    "data-value": String(Boolean(value)),
    style: { display: "none" },
  });
}

export function Select({ title }: { title: unknown; value?: unknown; options?: unknown[]; onValueChange?: (v: unknown) => void }) {
  const scope = useContext(SlotScopeContext);
  return React.createElement("span", {
    "data-orbit-composer-select": scope ? scope.resolveText(title) : String(title ?? ""),
    style: { display: "none" },
  });
}

export const Combobox = Select;
