import { z, type ZodType } from "zod";

/**
 * 对齐 packages/plugin/src/index.ts 导出的共享契约与校验辅助函数。
 */

const RPC_NAME = /^[a-z][a-z0-9._-]*$/;
export const PLUGIN_SVG_ICON_MAX_BYTES = 16 * 1024;

export interface PluginRpcContract<
  InputSchema extends ZodType = ZodType,
  OutputSchema extends ZodType = ZodType,
> {
  name: string;
  input: InputSchema;
  output: OutputSchema;
}

export interface PluginSubscriptionContract<
  InputSchema extends ZodType = ZodType,
  EventSchema extends ZodType = ZodType,
> {
  name: string;
  input: InputSchema;
  event: EventSchema;
}

export function defineRpc<InputSchema extends ZodType, OutputSchema extends ZodType>(definition: {
  name: string;
  input: InputSchema;
  output: OutputSchema;
}): PluginRpcContract<InputSchema, OutputSchema> {
  const name = definition.name.trim();
  if (!RPC_NAME.test(name)) {
    throw new Error(`Invalid plugin RPC method: ${definition.name}`);
  }
  return { ...definition, name };
}

export function defineSubscription<
  InputSchema extends ZodType,
  EventSchema extends ZodType,
>(definition: {
  name: string;
  input: InputSchema;
  event: EventSchema;
}): PluginSubscriptionContract<InputSchema, EventSchema> {
  const name = definition.name.trim();
  if (!RPC_NAME.test(name)) {
    throw new Error(`Invalid plugin subscription: ${definition.name}`);
  }
  return { ...definition, name };
}

export interface SettingsDefinition<Schema extends ZodType = ZodType> {
  id: string;
  scope: "host" | "device";
  version: number;
  schema: Schema;
  migrate?: (values: unknown, fromVersion: number) => unknown | Promise<unknown>;
}

export function defineSettings<Schema extends ZodType>(
  definition: SettingsDefinition<Schema>,
): SettingsDefinition<Schema> {
  if (!/^[a-z][a-z0-9_-]*$/.test(definition.id)) {
    throw new Error(`Invalid settings ID: ${definition.id}`);
  }
  if (definition.scope !== "host" && definition.scope !== "device") {
    throw new Error(`Invalid settings scope: ${String(definition.scope)}`);
  }
  if (!Number.isSafeInteger(definition.version) || definition.version < 1) {
    throw new Error(`Invalid settings version: ${String(definition.version)}`);
  }
  return definition;
}

export const SettingsReadResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ready"), revision: z.string(), values: z.unknown() }),
  z.object({ status: z.literal("invalid"), revision: z.string(), error: z.string() }),
]);

export const SettingsWriteResultSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("saved"), revision: z.string(), values: z.unknown() }),
  z.object({ status: z.literal("conflict"), error: z.string() }),
  z.object({ status: z.literal("invalid"), error: z.string() }),
]);

export function settingsRpc(id: string) {
  return {
    read: defineRpc({
      name: `settings.${id}.read`,
      input: z.object({}),
      output: SettingsReadResultSchema,
    }),
    write: defineRpc({
      name: `settings.${id}.write`,
      input: z.object({ revision: z.string(), values: z.unknown() }),
      output: SettingsWriteResultSchema,
    }),
    reset: defineRpc({
      name: `settings.${id}.reset`,
      input: z.object({ revision: z.string() }),
      output: SettingsWriteResultSchema,
    }),
  };
}

export const PluginAttachmentItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  subtitle: z.string().optional(),
  promptText: z.string().optional(),
});

export const PluginAttachmentSearchPayloadSchema = z.object({
  query: z.string().optional(),
});

export function defineAttachmentSource<T>(source: T): T {
  return source;
}

export function findSvgIconProblem(svg: string): string | null {
  if (typeof svg !== "string" || !svg.trim()) {
    return "SVG markup must be a non-empty string";
  }
  if (svg.length > PLUGIN_SVG_ICON_MAX_BYTES) {
    return `SVG exceeds ${PLUGIN_SVG_ICON_MAX_BYTES} byte limit`;
  }
  const lower = svg.toLowerCase();
  if (!lower.includes("<svg")) {
    return "Missing <svg> root element";
  }
  if (/<script|on[a-z]+\s*=|javascript:|<foreignobject/i.test(lower)) {
    return "Disallowed active content inside SVG icon";
  }
  return null;
}
