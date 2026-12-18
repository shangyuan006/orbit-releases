// Cloudflare Workers 入口（支持 R2 截图托管与边缘 Cache API）。
import { createHandler } from "./handler.js";

let handler = null;
let configKey = "";
let handlerToken;
let handlerImageStore;

function parseEnvNonNegativeInt(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return 0; // 配置异常时按 fail-closed 拦截。
  const value = Number(text);
  return Number.isSafeInteger(value) ? value : 0;
}

function parseMaintainerIds(raw) {
  if (typeof raw !== "string" || !raw.trim()) return undefined;
  const ids = [];
  for (const part of raw.split(/[\s,;]+/)) {
    const clean = part.trim();
    if (!clean) continue;
    const n = Number(clean);
    if (Number.isSafeInteger(n) && n > 0) ids.push(n);
  }
  return ids.length ? ids : undefined;
}

function parsePositiveInt(raw) {
  if (raw === undefined || raw === null || raw === "") return undefined;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return undefined;
  const n = Number(text);
  return Number.isSafeInteger(n) && n > 0 ? n : undefined;
}

export default {
  async fetch(request, env, ctx) {
    const token = typeof env.FEEDBACK_GITHUB_TOKEN === "string"
      ? env.FEEDBACK_GITHUB_TOKEN.trim() : undefined;
    const imageStore = env.FEEDBACK_IMAGES || null;
    const imageBaseUrl = typeof env.FEEDBACK_PUBLIC_ORIGIN === "string" && env.FEEDBACK_PUBLIC_ORIGIN.trim()
      ? env.FEEDBACK_PUBLIC_ORIGIN.trim() : null;
    const imagesDisabled = env.FEEDBACK_IMAGES_DISABLED === "1";
    const repo = typeof env.FEEDBACK_REPO === "string" && env.FEEDBACK_REPO.trim()
      ? env.FEEDBACK_REPO.trim() : undefined;
    const feedbackLabel = typeof env.FEEDBACK_LABEL === "string" && env.FEEDBACK_LABEL.trim()
      ? env.FEEDBACK_LABEL.trim() : undefined;
    const maintainerIds = parseMaintainerIds(env.FEEDBACK_MAINTAINER_IDS);
    const triageBotId = parsePositiveInt(env.FEEDBACK_TRIAGE_BOT_ID);

    const addressCreateLimit = parseEnvNonNegativeInt(env.FEEDBACK_ADDRESS_HOUR_LIMIT);
    const globalHourLimit = parseEnvNonNegativeInt(env.FEEDBACK_GLOBAL_HOUR_LIMIT);
    const globalDayLimit = parseEnvNonNegativeInt(env.FEEDBACK_GLOBAL_DAY_LIMIT);
    const replyReadAddressLimit = parseEnvNonNegativeInt(env.FEEDBACK_REPLY_READ_HOUR_LIMIT);
    const imageUploadAddressLimit = parseEnvNonNegativeInt(env.FEEDBACK_IMAGE_UPLOAD_HOUR_LIMIT);
    const monthlyImageCountLimit = parseEnvNonNegativeInt(env.FEEDBACK_IMAGE_MONTHLY_MAX_COUNT);
    const monthlyImageBytesLimit = parseEnvNonNegativeInt(env.FEEDBACK_IMAGE_MONTHLY_MAX_BYTES);
    const imageOriginReadsPerMin = parseEnvNonNegativeInt(env.FEEDBACK_IMAGE_ORIGIN_READS_PER_MIN);
    const imageOriginReadsPerDay = parseEnvNonNegativeInt(env.FEEDBACK_IMAGE_ORIGIN_READS_PER_DAY);
    const imageCache = typeof globalThis.caches !== "undefined" && globalThis.caches?.default
      ? globalThis.caches.default : null;

    const key = [
      token ? "t" : "-",
      repo || "",
      feedbackLabel || "",
      maintainerIds ? maintainerIds.join(",") : "",
      triageBotId ?? "",
      env.FEEDBACK_DISABLED || "",
      imageStore ? "r2" : "-",
      imageBaseUrl || "",
      imagesDisabled ? "1" : "0",
      addressCreateLimit ?? "",
      globalHourLimit ?? "",
      globalDayLimit ?? "",
      replyReadAddressLimit ?? "",
      imageUploadAddressLimit ?? "",
      monthlyImageCountLimit ?? "",
      monthlyImageBytesLimit ?? "",
      imageOriginReadsPerMin ?? "",
      imageOriginReadsPerDay ?? "",
      imageCache ? "c" : "-",
    ].join("|");

    if (!handler || key !== configKey || token !== handlerToken || imageStore !== handlerImageStore) {
      handler = createHandler({
        token,
        repo,
        feedbackLabel,
        ...(maintainerIds === undefined ? {} : { maintainerIds }),
        ...(triageBotId === undefined ? {} : { triageBotId }),
        disabled: env.FEEDBACK_DISABLED === "1",
        imageStore,
        imageBaseUrl,
        imagesDisabled,
        imageCache,
        ...(addressCreateLimit === undefined ? {} : { addressCreateLimit }),
        ...(globalHourLimit === undefined ? {} : { globalHourLimit }),
        ...(globalDayLimit === undefined ? {} : { globalDayLimit }),
        ...(replyReadAddressLimit === undefined ? {} : { replyReadAddressLimit }),
        ...(imageUploadAddressLimit === undefined ? {} : { imageUploadAddressLimit }),
        ...(monthlyImageCountLimit === undefined ? {} : { monthlyImageCountLimit }),
        ...(monthlyImageBytesLimit === undefined ? {} : { monthlyImageBytesLimit }),
        ...(imageOriginReadsPerMin === undefined ? {} : { imageOriginReadsPerMin }),
        ...(imageOriginReadsPerDay === undefined ? {} : { imageOriginReadsPerDay }),
      });
      configKey = key;
      handlerToken = token;
      handlerImageStore = imageStore;
    }

    const waitUntil = ctx && typeof ctx.waitUntil === "function" ? (promise) => ctx.waitUntil(promise) : null;
    return handler(request, request.headers.get("CF-Connecting-IP") || undefined, { waitUntil });
  },
};
