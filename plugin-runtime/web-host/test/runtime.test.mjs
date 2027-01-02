import assert from "node:assert/strict";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";
import { buildSync } from "esbuild";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import { createRoot } from "react-dom/client";

/**
 * 借助 esbuild 将 TSX 源码动态加载为共享同一份 React 单例的 CJS 内存模块，
 * 同时保持 test/ 零外部测试框架依赖（纯 node:test + jsdom）。
 */
const rootDir = path.resolve(import.meta.dirname, "..");
const nodeRequire = createRequire(import.meta.url);

const testHarnessCode = `
export { OrbitRuntimeBridge, DEFAULT_OBSIDIAN_THEME, encodeUint8ArrayBase64, decodeUint8ArrayBase64 } from "./src/bridge-client";
export { PluginRuntimeManager } from "./src/plugin-registry";
export { OrbitPluginRuntimeRoot } from "./src/runtime-app";
export { SlotCollectorStore } from "./src/slot-emitter";
export { createHostRequire, evaluatePluginBundle, ALLOWED_HOST_MODULES } from "./src/host-require";
export { MOCK_OBSERVATORY_BUNDLE, MOCK_BOTS_BUNDLE } from "./src/mock-demo";
`;

const harnessBuilt = buildSync({
  absWorkingDir: rootDir,
  stdin: {
    contents: testHarnessCode,
    resolveDir: rootDir,
    loader: "ts",
  },
  bundle: true,
  format: "cjs",
  platform: "node",
  target: "node22",
  jsx: "automatic",
  alias: {
    "react-native": path.join(rootDir, "src/rn-compat.ts"),
  },
  external: [
    "react",
    "react-dom",
    "react-dom/client",
    "react/jsx-runtime",
    "@tanstack/react-query",
    "zod",
    "react-native-web",
  ],
  write: false,
});

const harnessModule = { exports: {} };
new Function("require", "module", "exports", harnessBuilt.outputFiles[0].text)(
  nodeRequire,
  harnessModule,
  harnessModule.exports,
);
const harnessMod = harnessModule.exports;

const {
  OrbitRuntimeBridge,
  DEFAULT_OBSIDIAN_THEME,
  PluginRuntimeManager,
  OrbitPluginRuntimeRoot,
  SlotCollectorStore,
  createHostRequire,
  ALLOWED_HOST_MODULES,
  MOCK_OBSERVATORY_BUNDLE,
  MOCK_BOTS_BUNDLE,
} = harnessMod;

/** 按照 Paseo compiler-build.ts 规则把 JSX 插件代码编译为 CJS 工厂字符串 */
function compilePluginSourceLikeDaemon(jsxSource) {
  const result = buildSync({
    absWorkingDir: rootDir,
    stdin: {
      contents: jsxSource,
      resolveDir: rootDir,
      loader: "tsx",
    },
    bundle: false,
    format: "cjs",
    jsx: "automatic",
    target: "es2020",
    supported: { "async-await": false },
    write: false,
  });
  const code = result.outputFiles[0].text;
  return `(function(require) {\nconst module = { exports: {} };\nconst exports = module.exports;\n${code}\nreturn module.exports;\n})`;
}

function setupDom() {
  const dom = new JSDOM("<!DOCTYPE html><html><body><div id='root'></div></body></html>", {
    url: "https://appassets.androidplatform.net/orbit-plugin-runtime/index.html",
  });
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.HTMLElement = dom.window.HTMLElement;
  globalThis.Element = dom.window.Element;
  globalThis.Node = dom.window.Node;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  return dom;
}

function createTestHostTransport() {
  const listeners = new Set();
  const outbound = [];
  return {
    outbound,
    emit(msg) {
      for (const l of listeners) l(msg);
    },
    transport: {
      send(msg) {
        outbound.push(msg);
      },
      onMessage(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
    },
  };
}

async function mountRuntime() {
  const dom = setupDom();
  const host = createTestHostTransport();
  const bridge = new OrbitRuntimeBridge(host.transport);
  const manager = new PluginRuntimeManager(bridge);
  const collector = new SlotCollectorStore();
  const container = dom.window.document.getElementById("root");
  const root = createRoot(container);

  await act(async () => {
    root.render(React.createElement(OrbitPluginRuntimeRoot, { bridge, manager, collector }));
  });

  const flush = async () => {
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  };

  return {
    dom,
    host,
    bridge,
    manager,
    collector,
    container,
    flush,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      dom.window.close();
    },
  };
}

test("1. 按照 Paseo compiler-build 规范实时编译 TSX 插件为 CJS 工厂并成功加载渲染", async () => {
  const env = await mountRuntime();
  try {
    const compiledBundle = compilePluginSourceLikeDaemon(`
      import { useState } from "react";
      import { View, Text, Pressable } from "react-native";
      import { SidebarRow } from "@getpaseo/plugin/client/ui";
      export default function contribute(client) {
        const Screen = ({ theme }) => {
          const [count, setCount] = useState(1);
          return (
            <View>
              <Text>Compiled TSX Screen</Text>
              <Pressable onPress={() => setCount(c => c + 1)}>
                <Text>count:{count}</Text>
              </Pressable>
            </View>
          );
        };
        const stop1 = client.addScreen({ id: "hello", title: "Hello TSX", Component: Screen });
        const stop2 = client.addSidebarHeaderItem({
          id: "hello",
          title: "Hello TSX",
          Component: ({ openScreen }) => (
            <SidebarRow icon="Orbit" label="Compiled Plugin" onPress={() => openScreen({ screenId: "hello" })} />
          ),
        });
        return () => { stop2(); stop1(); };
      }
    `);

    await act(async () => {
      env.host.emit({
        type: "host.init",
        locale: "zh-CN",
        theme: DEFAULT_OBSIDIAN_THEME,
        layout: { compact: true, width: 390, height: 844 },
        hosts: [{ serverId: "s1", label: "Host-1", status: "online" }],
        bundles: [
          {
            serverId: "s1",
            pluginId: "compiled-demo",
            clientBundleHash: "hash-compiled-1",
            clientBundle: compiledBundle,
          },
        ],
        stateByServer: { s1: { workspaces: [], agents: [], projects: [], terminals: [] } },
      });
    });
    await env.flush();

    const slotMsg = [...env.host.outbound].reverse().find((m) => m.type === "web.slotsUpdated");
    assert.ok(slotMsg, "应触发 web.slotsUpdated");
    assert.equal(slotMsg.snapshot.sidebarRows.length, 1);
    assert.equal(slotMsg.snapshot.sidebarRows[0].label, "Compiled Plugin");
    assert.equal(slotMsg.snapshot.sidebarRows[0].icon.name, "Orbit");

    // 模拟用户点击抽屉行打开 Screen
    await act(async () => {
      env.host.emit({
        type: "host.invokeSlotCallback",
        callbackId: slotMsg.snapshot.sidebarRows[0].callbackId,
      });
    });
    await env.flush();

    assert.match(env.container.textContent, /Compiled TSX Screen/);
    assert.match(env.container.textContent, /count:1/);
  } finally {
    await env.unmount();
  }
});

test("2. agent-observatory 模式：独立点击数字角标弹 Popover、行点击进全屏与 lazy-chunk/原生跳转", async () => {
  const env = await mountRuntime();
  try {
    await act(async () => {
      env.host.emit({
        type: "host.init",
        locale: "zh-CN",
        theme: DEFAULT_OBSIDIAN_THEME,
        layout: { compact: true, width: 390, height: 844 },
        hosts: [{ serverId: "s1", label: "Win-PC", status: "online" }],
        bundles: [
          {
            serverId: "s1",
            pluginId: "agent-observatory",
            clientBundleHash: "obs-1",
            clientBundle: MOCK_OBSERVATORY_BUNDLE,
          },
        ],
        stateByServer: {
          s1: {
            workspaces: [{ id: "w1", name: "orbit" }],
            agents: [{ id: "agent-db-review", title: "DB", status: "running", workspace: { id: "w1" } }],
            projects: [],
            terminals: [],
          },
        },
      });
    });
    await env.flush();

    const slotMsg = [...env.host.outbound].reverse().find((m) => m.type === "web.slotsUpdated");
    const row = slotMsg.snapshot.sidebarRows.find((r) => r.pluginId === "agent-observatory");
    assert.equal(row.label, "Agent 观测台");
    assert.equal(row.badge.text, "3");
    assert.equal(row.badge.tone, "amber");
    assert.equal(row.badge.clickable, true);
    assert.equal(slotMsg.snapshot.composerPills[0].label, "Checks · 3");

    // A) 点击数字角标独立回调 -> 打开 Popover
    await act(async () => {
      env.host.emit({ type: "host.invokeSlotCallback", callbackId: row.badge.callbackId });
    });
    await env.flush();

    assert.equal(env.bridge.activeSurface.kind, "popover");
    assert.match(env.container.textContent, /待处理关注 \(3\)/);

    // B) 点击行主体回调 -> 打开全屏 ObservatoryScreen，执行受控 Function (lazy-chunk)
    await act(async () => {
      env.host.emit({ type: "host.invokeSlotCallback", callbackId: row.callbackId });
    });
    await env.flush();

    assert.equal(env.bridge.activeSurface.kind, "screen");
    assert.match(env.container.textContent, /lazy-chunk · 已扫描 19 个活跃会话/);

    // C) 点击「跳原生对话 ↗」验证触发 web.navigate(target: "agent")
    const jumpBtn = Array.from(env.container.querySelectorAll("*")).find(
      (el) => el.textContent === "跳原生对话 ↗" && el.getAttribute("role") === null,
    );
    assert.ok(jumpBtn);
    await act(async () => {
      jumpBtn.click();
    });
    const navMsg = env.host.outbound.find((m) => m.type === "web.navigate" && m.target === "agent");
    assert.ok(navMsg);
    assert.equal(navMsg.id, "agent-db-review");
  } finally {
    await env.unmount();
  }
});

test("3. paseo-bots 模式：单组件发射多行 SidebarRow + Separator + Inline SVG + /learn 斜杠命令", async () => {
  const env = await mountRuntime();
  try {
    await act(async () => {
      env.host.emit({
        type: "host.init",
        locale: "zh-CN",
        theme: DEFAULT_OBSIDIAN_THEME,
        layout: { compact: true, width: 390, height: 844 },
        hosts: [{ serverId: "s1", label: "Win-PC", status: "online" }],
        bundles: [
          {
            serverId: "s1",
            pluginId: "paseo-bots",
            clientBundleHash: "bots-1",
            clientBundle: MOCK_BOTS_BUNDLE,
          },
        ],
        stateByServer: {
          s1: {
            workspaces: [{ id: "w1", name: "orbit" }],
            agents: [{ id: "bot-code-reviewer", title: "CR", status: "idle", workspace: { id: "w1" } }],
            projects: [],
            terminals: [],
          },
        },
      });
    });
    await env.flush();

    const slotMsg = [...env.host.outbound].reverse().find((m) => m.type === "web.slotsUpdated");
    assert.equal(slotMsg.snapshot.sidebarRows.length, 3);
    assert.equal(slotMsg.snapshot.sidebarRows[0].label, "Bots");
    assert.equal(slotMsg.snapshot.sidebarRows[1].label, "Code Reviewer");
    assert.equal(slotMsg.snapshot.sidebarRows[1].icon.kind, "svg");
    assert.equal(slotMsg.snapshot.sidebarRows[2].kind, "separator");
    assert.equal(slotMsg.snapshot.slashCommands[0].name, "learn");

    // 触发 /learn 命令，确认发出 web.paseoCall -> agents.send
    await act(async () => {
      env.manager.invokeSlashCommand("s1", "paseo-bots", "learn", "topic", { agentId: "bot-code-reviewer" });
    });
    const sendCall = env.host.outbound.find((m) => m.type === "web.paseoCall" && m.action === "agents.send");
    assert.ok(sendCall);
    assert.equal(sendCall.payload.agentId, "bot-code-reviewer");
  } finally {
    await env.unmount();
  }
});

test("4. useSettings 双作用域（host RPC + settingsChanged 失效 / device 本地隔离）", async () => {
  const env = await mountRuntime();
  try {
    const bundle = compilePluginSourceLikeDaemon(`
      import { View, Text, Pressable } from "react-native";
      import { defineSettings } from "@getpaseo/plugin";
      import { useSettings } from "@getpaseo/plugin/client";
      import { z } from "zod";
      const hostDef = defineSettings({ id: "hprefs", scope: "host", version: 1, schema: z.object({ mode: z.string().default("fast") }) });
      const devDef = defineSettings({ id: "dprefs", scope: "device", version: 1, schema: z.object({ compact: z.boolean().default(false) }) });
      export default function contribute(client) {
        const S = () => {
          const h = useSettings(hostDef);
          const d = useSettings(devDef);
          return (
            <View>
              <Text>hostMode:{h.values ? h.values.mode : "loading"}</Text>
              <Text>devCompact:{d.values ? String(d.values.compact) : "loading"}</Text>
              <Pressable onPress={() => { void h.save({ mode: "deep" }); void d.save({ compact: true }); }}>
                <Text>save-both</Text>
              </Pressable>
            </View>
          );
        };
        return client.addSettingsScreen({ id: "prefs", title: "Prefs", Component: S });
      }
    `);

    await act(async () => {
      env.host.emit({
        type: "host.init",
        locale: "zh-CN",
        theme: DEFAULT_OBSIDIAN_THEME,
        layout: { compact: true, width: 390, height: 844 },
        hosts: [{ serverId: "s1", label: "H1", status: "online" }],
        bundles: [{ serverId: "s1", pluginId: "settings-p", clientBundleHash: "sp1", clientBundle: bundle }],
        stateByServer: { s1: { workspaces: [], agents: [], projects: [], terminals: [] } },
      });
      env.host.emit({
        type: "host.openSurface",
        surface: { kind: "settings", serverId: "s1", pluginId: "settings-p", screenId: "prefs" },
      });
    });
    await env.flush();

    const readReq = env.host.outbound.find((m) => m.type === "web.rpcInvoke" && m.method === "settings.hprefs.read");
    assert.ok(readReq);

    await act(async () => {
      env.host.emit({
        type: "host.rpcResponse",
        requestId: readReq.requestId,
        ok: true,
        output: { status: "ready", revision: "1", values: { mode: "fast" } },
      });
    });
    await env.flush();

    assert.match(env.container.textContent, /hostMode:fast/);
    assert.match(env.container.textContent, /devCompact:false/);

    // 触发保存并验证 device settings 不发 RPC、host settings 发 write RPC
    const saveEl = Array.from(env.container.querySelectorAll("*")).find((el) => el.textContent === "save-both");
    await act(async () => {
      saveEl.click();
    });
    await env.flush();

    const writeReq = env.host.outbound.find((m) => m.type === "web.rpcInvoke" && m.method === "settings.hprefs.write");
    assert.ok(writeReq);
    assert.deepEqual(writeReq.input.values, { mode: "deep" });
    assert.match(env.container.textContent, /devCompact:true/);
    assert.equal(
      env.host.outbound.some((m) => m.type === "web.rpcInvoke" && m.method === "settings.dprefs.write"),
      false,
    );
  } finally {
    await env.unmount();
  }
});

test("5. 双向 RPC（含 Uint8Array 二进制编解码）与订阅流接收及卸载清理", async () => {
  const env = await mountRuntime();
  try {
    const bundle = compilePluginSourceLikeDaemon(`
      import { useEffect, useState } from "react";
      import { Text } from "react-native";
      import { defineRpc, defineSubscription } from "@getpaseo/plugin";
      import { useRpc, useSubscription } from "@getpaseo/plugin/client";
      import { z } from "zod";
      const binRpc = defineRpc({ name: "bin.echo", input: z.instanceof(Uint8Array), output: z.instanceof(Uint8Array) });
      const streamSub = defineSubscription({ name: "stream.tick", input: z.object({ topic: z.string() }), event: z.object({ seq: z.number() }) });
      export default function contribute(client) {
        const Screen = () => {
          const echo = useRpc(binRpc);
          const [hex, setHex] = useState("");
          const sub = useSubscription(streamSub, { topic: "cpu" });
          useEffect(() => {
            void echo(new Uint8Array([1, 2, 255])).then((out) => setHex(Array.from(out).join("-")));
          }, [echo]);
          return <Text>bin:{hex}|seq:{sub.data ? sub.data.seq : "none"}</Text>;
        };
        return client.addScreen({ id: "main", title: "Bin", Component: Screen });
      }
    `);

    await act(async () => {
      env.host.emit({
        type: "host.init",
        locale: "zh-CN",
        theme: DEFAULT_OBSIDIAN_THEME,
        layout: { compact: true, width: 390, height: 844 },
        hosts: [{ serverId: "s1", label: "H1", status: "online" }],
        bundles: [{ serverId: "s1", pluginId: "bin-sub", clientBundleHash: "bs1", clientBundle: bundle }],
        stateByServer: { s1: { workspaces: [], agents: [], projects: [], terminals: [] } },
      });
      env.host.emit({
        type: "host.openSurface",
        surface: { kind: "screen", serverId: "s1", pluginId: "bin-sub", screenId: "main" },
      });
    });
    await env.flush();

    const binReq = env.host.outbound.find((m) => m.type === "web.rpcInvoke" && m.method === "bin.echo");
    const subReq = env.host.outbound.find((m) => m.type === "web.subStart" && m.method === "stream.tick");
    assert.ok(binReq?.inputBinaryBase64);
    assert.ok(subReq);

    await act(async () => {
      env.host.emit({
        type: "host.rpcResponse",
        requestId: binReq.requestId,
        ok: true,
        outputBinaryBase64: binReq.inputBinaryBase64,
      });
      env.host.emit({
        type: "host.subEvent",
        subscriptionId: subReq.subscriptionId,
        eventKind: "update",
        payload: { seq: 42 },
      });
    });
    await env.flush();

    assert.match(env.container.textContent, /bin:1-2-255\|seq:42/);

    // 卸载屏幕时必须主动停止订阅
    await act(async () => {
      env.host.emit({ type: "host.openSurface", surface: null });
    });
    await env.flush();

    const stopMsg = env.host.outbound.find((m) => m.type === "web.subStop" && m.subscriptionId === subReq.subscriptionId);
    assert.ok(stopMsg);
  } finally {
    await env.unmount();
  }
});

test("6. 安全白名单校验：严禁越权导入 node:fs 或 @getpaseo/plugin/client/host", async () => {
  const env = await mountRuntime();
  try {
    assert.equal(ALLOWED_HOST_MODULES.size, 9);
    const hostRequire = createHostRequire(env.bridge, "s1");
    assert.throws(() => hostRequire("node:fs"), /not available/);
    assert.throws(() => hostRequire("@getpaseo/plugin/client/host"), /not available/);

    const badBundle = `(function(require) {
      const module = { exports: {} };
      require("node:fs");
      module.exports.default = () => () => {};
      return module.exports;
    })`;

    await act(async () => {
      env.host.emit({
        type: "host.init",
        locale: "zh-CN",
        theme: DEFAULT_OBSIDIAN_THEME,
        layout: { compact: true, width: 390, height: 844 },
        hosts: [{ serverId: "s1", label: "H1", status: "online" }],
        bundles: [{ serverId: "s1", pluginId: "evil-plugin", clientBundleHash: "evil-1", clientBundle: badBundle }],
        stateByServer: { s1: { workspaces: [], agents: [], projects: [], terminals: [] } },
      });
    });
    await env.flush();

    const errMsg = env.host.outbound.find((m) => m.type === "web.pluginError" && m.pluginId === "evil-plugin");
    assert.ok(errMsg);
    assert.equal(errMsg.phase, "eval");
    assert.equal(env.manager.getPlugin("s1", "evil-plugin"), undefined);
  } finally {
    await env.unmount();
  }
});

test("7. 热重载与 cleanup() 生命周期清理 + 8. ErrorBoundary 异常隔离", async () => {
  const env = await mountRuntime();
  try {
    const crashyBundle = compilePluginSourceLikeDaemon(`
      import { SidebarRow } from "@getpaseo/plugin/client/ui";
      export default function contribute(client) {
        const CrashScreen = () => {
          throw new Error("boom inside plugin screen");
        };
        const stop1 = client.addScreen({ id: "boom", title: "Boom", Component: CrashScreen });
        const stop2 = client.addSidebarHeaderItem({
          id: "boom",
          title: "Boom",
          Component: ({ openScreen }) => <SidebarRow label="Crashy" onPress={() => openScreen({ screenId: "boom" })} />
        });
        return () => { stop2(); stop1(); };
      }
    `);

    await act(async () => {
      env.host.emit({
        type: "host.init",
        locale: "zh-CN",
        theme: DEFAULT_OBSIDIAN_THEME,
        layout: { compact: true, width: 390, height: 844 },
        hosts: [{ serverId: "s1", label: "H1", status: "online" }],
        bundles: [
          { serverId: "s1", pluginId: "paseo-bots", clientBundleHash: "b1", clientBundle: MOCK_BOTS_BUNDLE },
          { serverId: "s1", pluginId: "crash-p", clientBundleHash: "c1", clientBundle: crashyBundle },
        ],
        stateByServer: { s1: { workspaces: [], agents: [], projects: [], terminals: [] } },
      });
      env.host.emit({
        type: "host.openSurface",
        surface: { kind: "screen", serverId: "s1", pluginId: "crash-p", screenId: "boom" },
      });
    });
    await env.flush();

    // ErrorBoundary 隔离报错，并保持旁边插件的槽位全部完好
    assert.match(env.container.textContent, /插件界面渲染异常/);
    const renderErr = env.host.outbound.find((m) => m.type === "web.pluginError" && m.pluginId === "crash-p" && m.phase === "render");
    assert.ok(renderErr);
    const latestSlots = [...env.host.outbound].reverse().find((m) => m.type === "web.slotsUpdated");
    assert.ok(latestSlots.snapshot.sidebarRows.some((r) => r.pluginId === "paseo-bots"));

    // 卸载 crash-p（同步空目录移除），验证槽位被干净清除
    await act(async () => {
      env.host.emit({
        type: "host.syncBundles",
        serverId: "s1",
        bundles: [{ serverId: "s1", pluginId: "paseo-bots", clientBundleHash: "b1", clientBundle: MOCK_BOTS_BUNDLE }],
      });
    });
    await env.flush();

    assert.equal(env.manager.getPlugin("s1", "crash-p"), undefined);
    const afterSlots = [...env.host.outbound].reverse().find((m) => m.type === "web.slotsUpdated");
    assert.equal(afterSlots.snapshot.sidebarRows.some((r) => r.pluginId === "crash-p"), false);
  } finally {
    await env.unmount();
  }
});
