import * as ReactNativeWeb from "react-native-web";

/**
 * 包装 react-native-web 并补齐 Paseo 客户端插件常用原语与兼容属性，
 * 确保直接编译给 React Native / Web 的官方插件包可无缝运行。
 */

const basePlatform = (ReactNativeWeb as Record<string, unknown>).Platform as
  | {
      OS?: string;
      Version?: number | string;
      select?: <T>(spec: Record<string, T>) => T | undefined;
    }
  | undefined;

export const Platform = {
  OS: "android" as const,
  // 标识当前为 Orbit 离线 WebView 运行时宿主，方便插件诊断日志识别同时沿用原生移动端布局策略
  Version: 31,
  isTV: false,
  isTesting: false,
  select<T>(spec: Record<string, T>): T | undefined {
    if ("android" in spec) return spec.android;
    if ("native" in spec) return spec.native;
    if ("web" in spec) return spec.web;
    if ("default" in spec) return spec.default;
    return basePlatform?.select?.(spec);
  },
};

const baseStyleSheet = (ReactNativeWeb as Record<string, unknown>).StyleSheet as Record<
  string,
  unknown
>;

export const StyleSheet = {
  ...baseStyleSheet,
  hairlineWidth:
    typeof baseStyleSheet?.hairlineWidth === "number" ? baseStyleSheet.hairlineWidth : 1,
};

export * from "react-native-web";
