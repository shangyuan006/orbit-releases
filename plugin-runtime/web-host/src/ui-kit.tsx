import React, { useMemo, type ReactNode } from "react";
import {
  ActivityIndicator,
  FlatList,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
} from "./rn-compat";
import { useBridgeTheme, usePluginInstallationContext } from "./sdk-client";
import { findSvgIconProblem } from "./sdk-shared";
import {
  Action,
  Combobox,
  ComposerPill,
  Select,
  SidebarRow,
  SidebarSeparator,
  Toggle,
  WorkspaceRowBadge,
} from "./slot-emitter";

/**
 * 常用 Lucide SVG path 轻量内嵌映射表（离线运行，零外部 CDN 字体请求）。
 */
const LUCIDE_SVG_PATHS: Record<string, string> = {
  Orbit: '<circle cx="12" cy="12" r="9"/><path d="M12 8v4l3 2"/>',
  Bot: '<rect x="3" y="8" width="18" height="12" rx="3"/><path d="M12 8V4M8 4h8M9 14h.01M15 14h.01"/>',
  CalendarClock: '<rect x="3" y="4" width="18" height="18" rx="3"/><path d="M8 2v4M16 2v4M3 10h18"/>',
  Archive: '<path d="M21 8v13H3V8M1 3h22v5H1zM10 12h4"/>',
  Languages: '<path d="M5 8l6 6M4 14l6-6 2-3M2 5h12M7 2h1M22 22l-5-10-5 10M14 18h6"/>',
  Scan: '<path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2"/>',
  Terminal: '<polyline points="4 17 10 11 4 5"/><line x1="12" y1="19" x2="20" y2="19"/>',
  Plus: '<line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>',
  Search: '<circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>',
  SlidersHorizontal: '<line x1="21" y1="4" x2="14" y2="4"/><line x1="10" y1="4" x2="3" y2="4"/><line x1="21" y1="12" x2="12" y2="12"/><line x1="8" y1="12" x2="3" y2="12"/><circle cx="12" cy="4" r="2"/><circle cx="10" cy="12" r="2"/>',
  PanelsTopLeft: '<rect x="3" y="3" width="18" height="18" rx="2"/><line x1="3" y1="9" x2="21" y2="9"/><line x1="9" y1="21" x2="9" y2="9"/>',
  BellRing: '<path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/>',
};

export function Icon({
  name,
  icon,
  size = 16,
  color,
}: {
  name?: string;
  icon?: unknown;
  size?: number;
  color?: string;
}) {
  const theme = useBridgeTheme();
  const stroke = color || theme.colors.foregroundMuted;

  if (icon && typeof icon === "object" && "svg" in icon) {
    const svg = (icon as { svg?: unknown }).svg;
    if (typeof svg === "string" && findSvgIconProblem(svg) === null) {
      return React.createElement("span", {
        style: { display: "inline-flex", width: size, height: size, color: stroke },
        dangerouslySetInnerHTML: { __html: svg },
      });
    }
  }

  const iconName =
    name ?? (typeof icon === "string" ? icon : undefined) ?? "PanelsTopLeft";
  const body = LUCIDE_SVG_PATHS[iconName] ?? LUCIDE_SVG_PATHS.PanelsTopLeft;
  const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${stroke}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;

  return React.createElement("span", {
    "data-icon-name": iconName,
    style: { display: "inline-flex", width: size, height: size, alignItems: "center", justifyContent: "center" },
    dangerouslySetInnerHTML: { __html: svgMarkup },
  });
}

export function ProviderIcon({ provider, size = 16 }: { provider?: string; size?: number }) {
  const theme = useBridgeTheme();
  const label = (provider ?? "AI").slice(0, 2).toUpperCase();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: 4,
        backgroundColor: theme.colors.surface2,
        borderWidth: 1,
        borderColor: theme.colors.border,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ fontSize: Math.max(8, size * 0.52), color: theme.colors.foreground, fontWeight: "700" }}>
        {label}
      </Text>
    </View>
  );
}

export function ProjectIcon({
  project,
  size = 16,
  displayName,
}: {
  project?: { displayName?: string };
  size?: number;
  displayName?: string;
}) {
  const theme = useBridgeTheme();
  const initial = (displayName ?? project?.displayName ?? "P").slice(0, 1).toUpperCase();
  return (
    <View
      style={{
        width: size,
        height: size,
        borderRadius: 4,
        backgroundColor: theme.colors.surface2,
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <Text style={{ fontSize: Math.max(9, size * 0.6), color: theme.colors.accent, fontWeight: "700" }}>
        {initial}
      </Text>
    </View>
  );
}

export function useToast() {
  const { bridge } = usePluginInstallationContext();
  return useMemo(
    () => ({
      show(message: string, options?: { variant?: "default" | "info" | "success" | "warning" | "error" }) {
        bridge.showToast(message, options?.variant ?? "default");
      },
      error(message: string) {
        bridge.showToast(message, "error");
      },
    }),
    [bridge],
  );
}

export function copyText(text: string): Promise<void> {
  // 通过宿主原生剪贴板接口复制，避免受限 WebView 剪贴板权限弹窗
  if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).catch(() => {});
  }
  return Promise.resolve();
}

export function ExternalLink({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  const { bridge, serverId } = usePluginInstallationContext();
  const theme = useBridgeTheme();
  return (
    <Pressable onPress={() => bridge.navigate(serverId, "externalUrl", { url: href })}>
      <Text style={{ color: theme.colors.accent, textDecorationLine: "underline" }}>{children}</Text>
    </Pressable>
  );
}

export function Loading() {
  const theme = useBridgeTheme();
  return (
    <View style={{ padding: 24, alignItems: "center", justifyContent: "center" }}>
      <ActivityIndicator color={theme.colors.foregroundMuted} />
    </View>
  );
}

export function StreamedText({ text }: { text: string; phase?: "streaming" | "complete" }) {
  const theme = useBridgeTheme();
  return <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.content ?? 14 }}>{text}</Text>;
}

export function Markdown({ children, text }: { children?: string; text?: string }) {
  const theme = useBridgeTheme();
  return (
    <Text style={{ color: theme.colors.foreground, fontSize: theme.fontSize?.content ?? 14, lineHeight: 20 }}>
      {children ?? text ?? ""}
    </Text>
  );
}

export function SettingsSection({ title, children }: { title?: string; children: ReactNode }) {
  const theme = useBridgeTheme();
  return (
    <View style={{ marginBottom: 16 }}>
      {title ? (
        <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "600", marginBottom: 6 }}>
          {title}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

export const SettingsGroup = SettingsSection;

export function SettingsCard({ children }: { children: ReactNode }) {
  const theme = useBridgeTheme();
  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 12,
        padding: 12,
        gap: 10,
      }}
    >
      {children}
    </View>
  );
}

export function SettingsRow({
  title,
  description,
  trailing,
}: {
  title: string;
  description?: string;
  trailing?: ReactNode;
}) {
  const theme = useBridgeTheme();
  return (
    <View style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
      <View style={{ flex: 1 }}>
        <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "600" }}>{title}</Text>
        {description ? (
          <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12, marginTop: 2 }}>{description}</Text>
        ) : null}
      </View>
      {trailing}
    </View>
  );
}

export function SettingsSwitch({
  title,
  description,
  value,
  onValueChange,
}: {
  title: string;
  description?: string;
  value: boolean;
  onValueChange: (next: boolean) => void;
}) {
  const theme = useBridgeTheme();
  return (
    <SettingsRow
      title={title}
      description={description}
      trailing={
        <Pressable
          accessibilityRole="switch"
          accessibilityState={{ checked: value }}
          onPress={() => onValueChange(!value)}
          style={{
            paddingHorizontal: 12,
            paddingVertical: 6,
            borderRadius: 999,
            backgroundColor: value ? theme.colors.accent : theme.colors.surface2,
          }}
        >
          <Text style={{ color: value ? theme.colors.accentForeground : theme.colors.foreground, fontSize: 12, fontWeight: "700" }}>
            {value ? "已开启" : "已关闭"}
          </Text>
        </Pressable>
      }
    />
  );
}

export function SettingsSelect({
  title,
  description,
  value,
  options,
  onValueChange,
}: {
  title: string;
  description?: string;
  value: string;
  options: Array<{ label: string; value: string }>;
  onValueChange: (next: string) => void;
}) {
  const theme = useBridgeTheme();
  return (
    <View style={{ gap: 8 }}>
      <SettingsRow title={title} description={description} />
      <View style={{ flexDirection: "row", flexWrap: "wrap", gap: 6 }}>
        {options.map((opt) => {
          const active = opt.value === value;
          return (
            <Pressable
              key={opt.value}
              onPress={() => onValueChange(opt.value)}
              style={{
                paddingHorizontal: 10,
                paddingVertical: 6,
                borderRadius: 8,
                backgroundColor: active ? theme.colors.accent : theme.colors.surface2,
                borderWidth: 1,
                borderColor: active ? theme.colors.accent : theme.colors.border,
              }}
            >
              <Text style={{ color: active ? theme.colors.accentForeground : theme.colors.foreground, fontSize: 12, fontWeight: "600" }}>
                {opt.label}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function SettingsInput({
  title,
  value,
  onChangeText,
  placeholder,
}: {
  title: string;
  value: string;
  onChangeText: (v: string) => void;
  placeholder?: string;
}) {
  const theme = useBridgeTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{title}</Text>
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={theme.colors.foregroundMuted}
        style={{
          backgroundColor: theme.colors.surface2,
          color: theme.colors.foreground,
          borderColor: theme.colors.border,
          borderWidth: 1,
          borderRadius: 8,
          paddingHorizontal: 10,
          paddingVertical: 8,
          fontSize: 13,
        }}
      />
    </View>
  );
}

export function SettingsAction({ title, onPress }: { title: string; onPress: () => void }) {
  const theme = useBridgeTheme();
  return (
    <Pressable
      onPress={onPress}
      style={{
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 8,
        backgroundColor: theme.colors.surface2,
        alignItems: "center",
      }}
    >
      <Text style={{ color: theme.colors.foreground, fontSize: 13, fontWeight: "600" }}>{title}</Text>
    </Pressable>
  );
}

function ModalBase({
  title,
  open,
  onOpenChange,
  children,
}: {
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}) {
  const theme = useBridgeTheme();
  if (!open) return null;
  return (
    <View
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: 0,
        bottom: 0,
        backgroundColor: "rgba(0,0,0,0.62)",
        justifyContent: "flex-end",
        zIndex: 40,
      }}
    >
      <View
        style={{
          backgroundColor: theme.colors.surface1,
          borderTopLeftRadius: 18,
          borderTopRightRadius: 18,
          borderWidth: 1,
          borderColor: theme.colors.border,
          maxHeight: "82%",
          padding: 16,
        }}
      >
        <View style={{ flexDirection: "row", justifyContent: "space-between", alignItems: "center", marginBottom: 12 }}>
          <Text style={{ color: theme.colors.foreground, fontSize: 16, fontWeight: "700" }}>{title}</Text>
          <Pressable onPress={() => onOpenChange(false)}>
            <Text style={{ color: theme.colors.foregroundMuted, fontSize: 14 }}>关闭</Text>
          </Pressable>
        </View>
        {children}
      </View>
    </View>
  );
}

function ModalContent({ children }: { children: ReactNode }) {
  return <ScrollView style={{ flexGrow: 0 }}>{children}</ScrollView>;
}

export const Modal = Object.assign(ModalBase, { Content: ModalContent });

export function HtmlFrame({ html }: { html: string }) {
  return (
    <View style={{ padding: 12 }}>
      <Text style={{ fontSize: 12 }}>HTML Frame ({html.length} bytes)</Text>
    </View>
  );
}

export function DocumentFrame({ children }: { children?: ReactNode }) {
  return <View style={{ flex: 1 }}>{children}</View>;
}

export function Shortcut({ action }: { action: string }) {
  return <Text style={{ fontSize: 11, opacity: 0.7 }}>{action}</Text>;
}

/**
 * Phase 1 的 <AgentChat> 提供轻量会话导览卡片与一键直跳 Orbit 原生 Compose 聊天页，
 * 避免在插件 WebView 内复制整套原生长对话与语音/流式渲染引擎。
 */
export function AgentChat({
  agentId,
  hostId,
}: {
  agentId: string;
  hostId?: string;
  composer?: false | { controls?: "none" | "all"; placeholder?: string };
}) {
  const { bridge, serverId } = usePluginInstallationContext();
  const targetHost = hostId ?? serverId;
  const theme = useBridgeTheme();
  const agent = bridge.getHostState(targetHost).agents.find((a) => a.id === agentId);

  return (
    <View
      style={{
        backgroundColor: theme.colors.surface1,
        borderColor: theme.colors.border,
        borderWidth: 1,
        borderRadius: 12,
        padding: 14,
        gap: 8,
      }}
    >
      <Text style={{ color: theme.colors.foreground, fontSize: 14, fontWeight: "700" }}>
        {agent?.title ?? `会话 ${agentId}`}
      </Text>
      <Text style={{ color: theme.colors.foregroundMuted, fontSize: 12 }}>
        当前状态：{agent?.status ?? "未知"} {agent?.provider ? `· ${agent.provider}` : ""}
      </Text>
      <Pressable
        accessibilityRole="button"
        onPress={() => bridge.navigate(targetHost, "agent", { id: agentId })}
        style={{
          marginTop: 4,
          backgroundColor: theme.colors.accent,
          paddingVertical: 9,
          paddingHorizontal: 14,
          borderRadius: 9,
          alignItems: "center",
        }}
      >
        <Text style={{ color: theme.colors.accentForeground, fontSize: 13, fontWeight: "700" }}>
          在 Orbit 原生对话中打开 ↗
        </Text>
      </Pressable>
    </View>
  );
}

export {
  Action,
  Combobox,
  ComposerPill,
  FlatList,
  ScrollView,
  Select,
  SidebarRow,
  SidebarSeparator,
  TextInput,
  Toggle,
  WorkspaceRowBadge,
};
