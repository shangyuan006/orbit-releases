import * as React from "react";
import * as ReactJsxRuntime from "react/jsx-runtime";
import * as ReactQuery from "@tanstack/react-query";
import * as Zod from "zod";
import type { OrbitRuntimeBridge } from "./bridge-client";
import * as ReactNativeCompat from "./rn-compat";
import * as SdkClient from "./sdk-client";
import * as SdkShared from "./sdk-shared";
import * as UiKit from "./ui-kit";

/**
 * 对齐 packages/server/src/server/plugins/plugin-sdk-specifiers.ts 的严格 9 个外部模块白名单。
 * 任何越权模块（如 node:fs、@getpaseo/plugin/client/host）立即拒绝加载。
 */
export const ALLOWED_HOST_MODULES = new Set([
  "react",
  "react/jsx-runtime",
  "react-native",
  "@tanstack/react-query",
  "zod",
  "@getpaseo/plugin",
  "@getpaseo/plugin/client",
  "@getpaseo/plugin/client/ui",
  "@getpaseo/plugin/client/react-native",
]);

function encodeSegment(value: string): string {
  return encodeURIComponent(value).replace(
    /[!'()*~]/g,
    (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}

export function pluginSourceUrl(serverId: string, pluginId: string, file: string): string {
  return `paseo-plugin://${encodeSegment(serverId)}/${encodeSegment(pluginId)}/${file}`;
}

const NativeFunction = globalThis.Function;

/**
 * 仅允许带来源 URL 标签的受控 Function 包装，供 agent-observatory 等使用 lazy-chunk 的插件在沙箱内加载分块；
 * 运行时已在离线隔离域禁用本地文件与外网直连。
 */
function createTaggingFunction(sourceUrl: string): FunctionConstructor {
  function PluginFunction(...parameters: string[]) {
    const body = parameters.length > 0 ? String(parameters.pop()) : "";
    return NativeFunction(...parameters, `${body}\n//# sourceURL=${sourceUrl}`);
  }
  PluginFunction.prototype = NativeFunction.prototype;
  return PluginFunction as unknown as FunctionConstructor;
}

export function createHostRequire(bridge: OrbitRuntimeBridge, serverId: string) {
  const clientApi = SdkClient.createHostSdkClientApi(bridge, serverId);
  const clientRuntime = {
    ...SdkClient,
    ...clientApi,
  };

  return function hostRequire(specifier: string): unknown {
    if (!ALLOWED_HOST_MODULES.has(specifier)) {
      throw new Error(`Module "${specifier}" is not available in Orbit plugin sandbox`);
    }
    switch (specifier) {
      case "react":
        return React;
      case "react/jsx-runtime":
        return ReactJsxRuntime;
      case "react-native":
        return ReactNativeCompat;
      case "@tanstack/react-query":
        return ReactQuery;
      case "zod":
        return Zod;
      case "@getpaseo/plugin":
        return SdkShared;
      case "@getpaseo/plugin/client":
        return clientRuntime;
      case "@getpaseo/plugin/client/ui":
        return UiKit;
      case "@getpaseo/plugin/client/react-native":
        // 兼容 v0.13 之前的旧包路径别名
        return {
          ...ReactNativeCompat,
          Modal: UiKit.Modal,
          ScrollView: UiKit.ScrollView,
          FlatList: UiKit.FlatList,
          TextInput: UiKit.TextInput,
          copyText: UiKit.copyText,
          useToast: UiKit.useToast,
        };
      default:
        throw new Error(`Module "${specifier}" is not available`);
    }
  };
}

export function evaluatePluginBundle(
  bundleSource: string,
  meta: { serverId: string; pluginId: string },
): (require: (name: string) => unknown) => Record<string, unknown> {
  const indexUrl = pluginSourceUrl(meta.serverId, meta.pluginId, "index.client.js");
  const chunkUrl = pluginSourceUrl(meta.serverId, meta.pluginId, "function.js");
  const scope = NativeFunction(
    "Function",
    `return (\n${bundleSource}\n);\n//# sourceURL=${indexUrl}`,
  );
  const factory = scope(createTaggingFunction(chunkUrl));
  if (typeof factory !== "function") {
    throw new Error(`Plugin ${meta.pluginId} client bundle did not evaluate to a factory function`);
  }
  return factory as (require: (name: string) => unknown) => Record<string, unknown>;
}
