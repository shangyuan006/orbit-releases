import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ZodType } from "zod";
import type { OrbitRuntimeBridge } from "./bridge-client";
import type {
  PluginRpcContract,
  PluginSubscriptionContract,
  SettingsDefinition,
} from "./sdk-shared";
import type {
  HostSummary,
  PluginAgentSnapshot,
  PluginProjectSnapshot,
  PluginTerminalSnapshot,
  PluginTheme,
  PluginWorkspaceSnapshot,
} from "./types";

export interface PluginMessageToken {
  readonly __pluginMessage: true;
  readonly key: string;
  readonly resources: Record<string, Record<string, unknown>>;
  readonly options?: Record<string, unknown>;
}

export type PluginText = string | PluginMessageToken;

export interface PluginInstallationRuntimeContextValue {
  serverId: string;
  pluginId: string;
  bridge: OrbitRuntimeBridge;
  openScreen: (input: {
    screenId: string;
    params?: Record<string, string | number | undefined>;
  }) => void;
  openPanel?: (
    panelId: string,
    options?: { workspaceId?: string; agentId?: string; location?: string },
  ) => void;
}

const PluginInstallationContext = createContext<PluginInstallationRuntimeContextValue | null>(null);

export function PluginInstallationProvider({
  value,
  children,
}: {
  value: PluginInstallationRuntimeContextValue;
  children: ReactNode;
}) {
  return React.createElement(PluginInstallationContext.Provider, { value }, children);
}

export function usePluginInstallationContext(): PluginInstallationRuntimeContextValue {
  const ctx = useContext(PluginInstallationContext);
  if (!ctx) {
    throw new Error("Plugin hooks must be called inside a Paseo plugin installation context");
  }
  return ctx;
}

function lookupTranslation(
  dict: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  if (!dict) return undefined;
  if (typeof dict[key] === "string") return dict[key] as string;
  const parts = key.split(".");
  let cursor: unknown = dict;
  for (const part of parts) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return typeof cursor === "string" ? cursor : undefined;
}

function interpolateTemplate(template: string, options?: Record<string, unknown>): string {
  if (!options) return template;
  return template.replace(/\{\{\s*([^},\s]+)[^}]*\}\}/g, (_, rawName: string) => {
    const val = options[rawName.trim()];
    return val === undefined || val === null ? "" : String(val);
  });
}

export function resolvePluginText(
  text: unknown,
  locale: string,
): string {
  if (typeof text === "string") return text;
  if (text && typeof text === "object" && "__pluginMessage" in text) {
    const token = text as PluginMessageToken;
    const shortLocale = locale.split("-")[0] ?? "en";
    const count = typeof token.options?.count === "number" ? token.options.count : undefined;
    const lookupKey =
      count !== undefined && count !== 1 ? `${token.key}_other` : token.key;

    const candidates = [
      token.resources[locale],
      token.resources[shortLocale],
      token.resources["zh-CN"],
      token.resources.en,
    ];
    for (const dict of candidates) {
      const tpl =
        lookupTranslation(dict, lookupKey) ?? lookupTranslation(dict, token.key);
      if (tpl !== undefined) {
        return interpolateTemplate(tpl, token.options);
      }
    }
    return token.key;
  }
  return "";
}

export function defineTranslations<Resource extends Record<string, unknown>>(
  resources: Record<string, Resource> & { en: Resource },
) {
  return {
    resources,
    message(key: string, options?: Record<string, unknown>): PluginMessageToken {
      return {
        __pluginMessage: true,
        key,
        resources,
        options,
      };
    },
  };
}

export function useTranslation<Resource extends Record<string, unknown>>(
  translations?: { resources: Record<string, Resource> },
) {
  const { bridge } = usePluginInstallationContext();
  const locale = useSyncExternalStore(
    (cb) => bridge.subscribe(cb),
    () => bridge.locale,
    () => bridge.locale,
  );
  const t = useCallback(
    (key: string, options?: Record<string, unknown>) => {
      if (!translations) return key;
      return resolvePluginText(
        {
          __pluginMessage: true,
          key,
          resources: translations.resources,
          options,
        },
        locale,
      );
    },
    [translations, locale],
  );
  return { t, locale };
}

export function useBridgeTheme(): PluginTheme {
  const { bridge } = usePluginInstallationContext();
  return useSyncExternalStore(
    (cb) => bridge.subscribe(cb),
    () => bridge.theme,
    () => bridge.theme,
  );
}

export function useRpc<InputSchema extends ZodType, OutputSchema extends ZodType>(
  contract: PluginRpcContract<InputSchema, OutputSchema>,
) {
  const { bridge, serverId, pluginId } = usePluginInstallationContext();
  return useCallback(
    async (input: unknown) => {
      const validatedInput = contract.input.parse(input);
      const rawOutput = await bridge.invokeRpc(serverId, pluginId, contract.name, validatedInput);
      return contract.output.parse(rawOutput);
    },
    [bridge, serverId, pluginId, contract],
  );
}

export interface PluginSubscriptionState<EventType> {
  status: "connecting" | "open" | "closed" | "error";
  data: EventType | undefined;
  error: Error | null;
}

export function useSubscription<InputSchema extends ZodType, EventSchema extends ZodType>(
  contract: PluginSubscriptionContract<InputSchema, EventSchema>,
  input: unknown,
  onEvent?: (event: unknown) => void,
  options?: { enabled?: boolean },
): PluginSubscriptionState<unknown> {
  const { bridge, serverId, pluginId } = usePluginInstallationContext();
  const enabled = options?.enabled ?? true;
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;
  const serializedInput = useMemo(() => JSON.stringify(input ?? null), [input]);

  const [state, setState] = useState<PluginSubscriptionState<unknown>>({
    status: enabled ? "connecting" : "closed",
    data: undefined,
    error: null,
  });

  useEffect(() => {
    if (!enabled) {
      setState((prev) => ({ ...prev, status: "closed" }));
      return;
    }
    const parsedInput = contract.input.parse(JSON.parse(serializedInput));
    setState({ status: "connecting", data: undefined, error: null });
    const stop = bridge.subscribeRpc(serverId, pluginId, contract.name, parsedInput, {
      onSnapshot: (payload) => {
        const parsed = contract.event.parse(payload);
        setState({ status: "open", data: parsed, error: null });
        onEventRef.current?.(parsed);
      },
      onUpdate: (payload) => {
        const parsed = contract.event.parse(payload);
        setState({ status: "open", data: parsed, error: null });
        onEventRef.current?.(parsed);
      },
      onClosed: () => {
        setState((prev) => ({ ...prev, status: "closed" }));
      },
      onError: (error) => {
        setState((prev) => ({ ...prev, status: "error", error }));
      },
    });
    return () => {
      stop();
    };
  }, [bridge, serverId, pluginId, contract, serializedInput, enabled]);

  return state;
}

export function useSettings<Schema extends ZodType>(definition: SettingsDefinition<Schema>) {
  const { bridge, serverId, pluginId } = usePluginInstallationContext();
  const queryClient = useQueryClient();
  const queryKey = useMemo(
    () => ["plugin-settings", serverId, pluginId, definition.scope, definition.id] as const,
    [serverId, pluginId, definition.scope, definition.id],
  );

  useEffect(() => {
    if (definition.scope !== "host") return;
    return bridge.subscribeSettingsInvalidation((ev) => {
      if (ev.serverId === serverId && ev.pluginId === pluginId && ev.settingsId === definition.id) {
        void queryClient.invalidateQueries({ queryKey });
      }
    });
  }, [bridge, serverId, pluginId, definition.id, definition.scope, queryClient, queryKey]);

  const query = useQuery({
    queryKey,
    queryFn: async () => {
      if (definition.scope === "device") {
        const storageKey = `${pluginId}:${definition.id}`;
        const raw = bridge.readDeviceSettings(storageKey);
        const parsed = raw ? JSON.parse(raw) : { version: definition.version, values: {} };
        const val = definition.schema.safeParse(parsed.values ?? {});
        return {
          revision: String(parsed.revision ?? "0"),
          values: val.success ? val.data : definition.schema.parse({}),
        };
      }
      const res = (await bridge.invokeRpc(serverId, pluginId, `settings.${definition.id}.read`, {})) as {
        status: "ready" | "invalid";
        revision: string;
        values?: unknown;
        error?: string;
      };
      if (res.status === "invalid") {
        throw new Error(res.error ?? "Invalid settings payload");
      }
      return {
        revision: res.revision,
        values: definition.schema.parse(res.values),
      };
    },
  });

  const save = useCallback(
    async (nextValues: unknown) => {
      const validated = definition.schema.parse(nextValues);
      if (definition.scope === "device") {
        const storageKey = `${pluginId}:${definition.id}`;
        const nextRevision = String(Number(query.data?.revision ?? "0") + 1);
        bridge.writeDeviceSettings(
          storageKey,
          JSON.stringify({ version: definition.version, revision: nextRevision, values: validated }),
        );
        await queryClient.invalidateQueries({ queryKey });
        return { status: "saved" as const, revision: nextRevision, values: validated };
      }
      const res = await bridge.invokeRpc(serverId, pluginId, `settings.${definition.id}.write`, {
        revision: query.data?.revision ?? "0",
        values: validated,
      });
      await queryClient.invalidateQueries({ queryKey });
      return res;
    },
    [bridge, serverId, pluginId, definition, query.data?.revision, queryClient, queryKey],
  );

  const reset = useCallback(async () => {
    if (definition.scope === "device") {
      const storageKey = `${pluginId}:${definition.id}`;
      const defaults = definition.schema.parse({});
      const nextRevision = String(Number(query.data?.revision ?? "0") + 1);
      bridge.writeDeviceSettings(
        storageKey,
        JSON.stringify({ version: definition.version, revision: nextRevision, values: defaults }),
      );
      await queryClient.invalidateQueries({ queryKey });
      return { status: "saved" as const, revision: nextRevision, values: defaults };
    }
    const res = await bridge.invokeRpc(serverId, pluginId, `settings.${definition.id}.reset`, {
      revision: query.data?.revision ?? "0",
    });
    await queryClient.invalidateQueries({ queryKey });
    return res;
  }, [bridge, serverId, pluginId, definition, query.data?.revision, queryClient, queryKey]);

  return {
    status: query.isLoading ? "loading" : query.isError ? "error" : "ready",
    values: query.data?.values,
    revision: query.data?.revision,
    error: query.error instanceof Error ? query.error.message : null,
    save,
    reset,
    refetch: query.refetch,
  };
}

export function createHostPaseoApi(bridge: OrbitRuntimeBridge, serverId: string) {
  return {
    config: {
      get: () => bridge.callPaseo(serverId, "config.get"),
    },
    workspaces: {
      list: async () => ({
        entries: bridge.getHostState(serverId).workspaces.map((workspace) => ({ workspace })),
      }),
      ref: (workspaceId: string) => ({
        refresh: () => bridge.callPaseo(serverId, "workspaces.refresh", { workspaceId }),
        archive: () => bridge.callPaseo(serverId, "workspaces.archive", { workspaceId }),
        open: () => bridge.navigate(serverId, "workspace", { id: workspaceId }),
      }),
    },
    agents: {
      list: async (options?: { filter?: { includeArchived?: boolean } }) => {
        const includeArchived = Boolean(options?.filter?.includeArchived);
        const agents = bridge
          .getHostState(serverId)
          .agents.filter((a) => includeArchived || !a.archivedAt);
        return {
          entries: agents.map((agent) => ({ agent })),
          pageInfo: { nextCursor: null, hasMore: false },
        };
      },
      subscribe: (listener: () => void) => bridge.subscribe(listener),
      ref: (agentId: string) => ({
        refresh: () => bridge.callPaseo(serverId, "agents.refresh", { agentId }),
        archive: () => bridge.callPaseo(serverId, "agents.archive", { agentId }),
        open: () => bridge.navigate(serverId, "agent", { id: agentId }),
        send: (
          message: string,
          options?: { activeTurnBehavior?: "queue" | "interrupt"; messageId?: string },
        ) => bridge.callPaseo(serverId, "agents.send", { agentId, message, options }),
        respondToPermission: (input: { requestId: string; response: unknown }) =>
          bridge.callPaseo(serverId, "agents.respondToPermission", { agentId, ...input }),
        timeline: {
          refetch: (params?: unknown) =>
            bridge.callPaseo(serverId, "agents.timeline.refetch", { agentId, params }),
          append: (item: unknown) =>
            bridge.callPaseo(serverId, "agents.timeline.append", { agentId, item }),
          subscribe: () => () => {},
        },
      }),
    },
    terminals: {
      list: async () => ({
        entries: bridge.getHostState(serverId).terminals.map((terminal) => ({ terminal })),
      }),
      ref: (terminalId: string) => ({
        open: () => bridge.navigate(serverId, "terminal", { id: terminalId }),
      }),
    },
    projects: {
      list: async () => ({
        entries: bridge.getHostState(serverId).projects.map((project) => ({ project })),
      }),
      ref: (projectId: string) => ({
        open: () => bridge.navigate(serverId, "project", { id: projectId }),
      }),
    },
  };
}

export function usePaseo() {
  const { bridge, serverId } = usePluginInstallationContext();
  return useMemo(() => createHostPaseoApi(bridge, serverId), [bridge, serverId]);
}

function useServerStateSnapshot(serverIdOverride?: string) {
  const { bridge, serverId } = usePluginInstallationContext();
  const targetId = serverIdOverride ?? serverId;
  return useSyncExternalStore(
    (cb) => bridge.subscribe(cb),
    () => bridge.getHostState(targetId),
    () => bridge.getHostState(targetId),
  );
}

type RefOrId = string | { id: string; hostId?: string };

function parseRef(refOrId: RefOrId): { id: string; hostId?: string } {
  return typeof refOrId === "string" ? { id: refOrId } : refOrId;
}

export function useAgent<T = PluginAgentSnapshot | undefined>(
  refOrId: RefOrId,
  selector?: (agent: PluginAgentSnapshot) => T,
): T {
  const { id, hostId } = parseRef(refOrId);
  const state = useServerStateSnapshot(hostId);
  const agent = state.agents.find((item) => item.id === id);
  if (!agent) return undefined as T;
  return selector ? selector(agent) : (agent as unknown as T);
}

export function useWorkspace<T = PluginWorkspaceSnapshot | undefined>(
  refOrId: RefOrId,
  selector?: (workspace: PluginWorkspaceSnapshot) => T,
): T {
  const { id, hostId } = parseRef(refOrId);
  const state = useServerStateSnapshot(hostId);
  const ws = state.workspaces.find((item) => item.id === id);
  if (!ws) return undefined as T;
  return selector ? selector(ws) : (ws as unknown as T);
}

export function useProject<T = PluginProjectSnapshot | undefined>(
  refOrId: RefOrId,
  selector?: (project: PluginProjectSnapshot) => T,
): T {
  const { id, hostId } = parseRef(refOrId);
  const state = useServerStateSnapshot(hostId);
  const proj = state.projects.find((item) => item.id === id);
  if (!proj) return undefined as T;
  return selector ? selector(proj) : (proj as unknown as T);
}

export function useTerminal<T = PluginTerminalSnapshot | undefined>(
  refOrId: RefOrId,
  selector?: (terminal: PluginTerminalSnapshot) => T,
): T {
  const { id, hostId } = parseRef(refOrId);
  const state = useServerStateSnapshot(hostId);
  const term = state.terminals.find((item) => item.id === id);
  if (!term) return undefined as T;
  return selector ? selector(term) : (term as unknown as T);
}

export function useAgents() {
  return useServerStateSnapshot().agents;
}
export function useWorkspaces() {
  return useServerStateSnapshot().workspaces;
}
export function useProjects() {
  return useServerStateSnapshot().projects;
}
export function useTerminals() {
  return useServerStateSnapshot().terminals;
}

export function useHosts(): readonly HostSummary[] {
  const { bridge } = usePluginInstallationContext();
  return useSyncExternalStore(
    (cb) => bridge.subscribe(cb),
    () => bridge.hosts,
    () => bridge.hosts,
  );
}

export function createHostSdkClientApi(
  bridge: OrbitRuntimeBridge,
  defaultServerId: string,
) {
  return {
    getPaseoClient: (targetServerId: string) => createHostPaseoApi(bridge, targetServerId),
    openExternalUrl: async (url: string) => {
      bridge.navigate(defaultServerId, "externalUrl", { url });
    },
  };
}

export function useTabState<T>(initialState: T): [T, (next: T | ((prev: T) => T)) => void] {
  return useState<T>(initialState);
}

export function useComposer() {
  const { bridge, serverId } = usePluginInstallationContext();
  return {
    prompt: "",
    insertText: (text: string) => {
      void bridge.callPaseo(serverId, "composer.insertText", { text });
    },
    setMetadata: (metadata: Record<string, unknown>) => {
      void bridge.callPaseo(serverId, "composer.setMetadata", { metadata });
    },
    focus: async () => {},
    agent: { metadata: {} as Record<string, unknown> },
  };
}

export function useComposers() {
  return [] as ReturnType<typeof useComposer>[];
}

export function useNewWorkspace() {
  return {
    branch: "",
    setBranch: () => {},
    setMetadata: () => {},
  };
}

export function useActionScope(name: string) {
  return { name, active: true };
}

export function useActionHandler(
  _action: string,
  _handler: () => boolean | Promise<boolean>,
  _options?: { scope?: string },
) {
  // Phase 2 外接键盘快捷键作用域预留钩子
}
