import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { build } from "esbuild";

const rootDir = import.meta.dirname;
const distDir = path.join(rootDir, "dist");
mkdirSync(distDir, { recursive: true });

const commonDefine = {
  "process.env.NODE_ENV": '"production"',
  global: "globalThis",
};

// 1. 生产离线运行时产物（内嵌到 Orbit Android assets，零 Mock 代码）
const runtimeResult = await build({
  absWorkingDir: rootDir,
  entryPoints: [path.join(rootDir, "src/main.tsx")],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  jsx: "automatic",
  define: commonDefine,
  alias: {
    "react-native": path.join(rootDir, "src/rn-compat.ts"),
  },
  outfile: path.join(distDir, "runtime.js"),
  metafile: true,
});

// 2. 本地交互式演示页面（可在桌面浏览器直接打开预览）
await build({
  absWorkingDir: rootDir,
  entryPoints: [path.join(rootDir, "src/preview-main.tsx")],
  bundle: true,
  minify: true,
  format: "iife",
  target: "es2020",
  jsx: "automatic",
  define: commonDefine,
  alias: {
    "react-native": path.join(rootDir, "src/rn-compat.ts"),
  },
  outfile: path.join(distDir, "preview.js"),
});

const htmlTemplate = readFileSync(path.join(rootDir, "index.html"), "utf8");
writeFileSync(path.join(distDir, "index.html"), htmlTemplate, "utf8");
writeFileSync(
  path.join(distDir, "preview.html"),
  htmlTemplate.replace("./runtime.js", "./preview.js").replace("Orbit Plugin Runtime", "Orbit Plugin Runtime · Mock Preview"),
  "utf8",
);

const runtimeBytes = readFileSync(path.join(distDir, "runtime.js"));
const gzipBytes = gzipSync(runtimeBytes, { level: 9 });
const stats = {
  runtimeRawBytes: runtimeBytes.length,
  runtimeRawKiB: Number((runtimeBytes.length / 1024).toFixed(2)),
  runtimeGzipBytes: gzipBytes.length,
  runtimeGzipKiB: Number((gzipBytes.length / 1024).toFixed(2)),
  inputsCount: Object.keys(runtimeResult.metafile.inputs).length,
};
writeFileSync(path.join(distDir, "bundle-stats.json"), JSON.stringify(stats, null, 2), "utf8");

console.log("[build] dist/runtime.js raw:", `${stats.runtimeRawKiB} KiB (${stats.runtimeRawBytes} B)`);
console.log("[build] dist/runtime.js gzip:", `${stats.runtimeGzipKiB} KiB (${stats.runtimeGzipBytes} B)`);
console.log("[build] dist/preview.html ready for offline browser inspection");
