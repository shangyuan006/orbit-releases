// 通用免账号 GitHub Issues 反馈中转核心处理器（零外部依赖，MIT License）。
const DEFAULT_REPO = "shangyuan006/orbit-releases";
const DEFAULT_LABEL = "in-app-feedback";
const DEFAULT_MAINTAINER_ID = 86616346;
const DEFAULT_TRIAGE_BOT_ID = 41898282;

export const DEFAULT_CATEGORIES = Object.freeze({
  connection: "连接与保活",
  chat: "对话与模型",
  console: "主机与终端",
  ui: "界面与分享",
  other: "其他",
});

const MAX_BODY_BYTES = 32768;
const MAX_REPLIES_BODY_BYTES = 2048;
const MAX_IMAGE_BODY_BYTES = 2621440;
const MAX_IMAGES = 3;
const MIN_IMAGE_BYTES = 16;
const MAX_IMAGE_BYTES = 524288;
const MAX_IMAGE_BASE64_CHARS = Math.ceil(MAX_IMAGE_BYTES / 3) * 4;
const IMAGE_ROUTE_PREFIX = "/images/v1/";
const IMAGE_KEY_PREFIX = "img/v1/";
const IMAGE_QUOTA_KEY_PREFIX = "meta/quota/";
const IMAGE_QUOTA_CAS_RETRIES = 4;
const DEFAULT_MONTHLY_IMAGE_COUNT_LIMIT = 1500;
const DEFAULT_MONTHLY_IMAGE_BYTES_LIMIT = 500 * 1024 * 1024;
const DEFAULT_IMAGE_ORIGIN_READS_PER_MIN = 60;
const DEFAULT_IMAGE_ORIGIN_READS_PER_DAY = 2000;
const IMAGE_CACHE_CONTROL = "public, max-age=2592000, immutable";
const IMAGE_NOT_FOUND_CACHE_CONTROL = "public, max-age=60";
const IMAGE_MEM_CACHE_MAX_ENTRIES = 16;
const IMAGE_MEM_CACHE_MAX_ITEM_BYTES = 256 * 1024;
const IMAGE_MEM_CACHE_MAX_TOTAL_BYTES = 4 * 1024 * 1024;
const IMAGE_MEM_CACHE_TTL = 10 * 60 * 1000;
const IMAGE_MEM_404_MAX_ENTRIES = 256;
const IMAGE_MEM_404_TTL = 60 * 1000;
const IMAGE_PATH_PATTERN = /^([0-9]{4}-(?:0[1-9]|1[0-2]))\/([0-9a-f]{32})\.(png|jpg|webp)$/;
const IMAGE_TYPES = Object.freeze({
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
});
const EXT_TO_MIME = Object.freeze({
  png: "image/png",
  jpg: "image/jpeg",
  webp: "image/webp",
});

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const MAX_ADDRESSES = 10000;
const GITHUB_TIMEOUT = 10000;
const REPLY_TTL = 10 * MINUTE;

const CREATE_FIELDS = ["schema", "category", "description", "diagnostics", "appVersion"];
const SUPPLEMENT_FIELDS = ["schema", "number", "replyKey", "requestId", "description", "diagnostics", "appVersion"];
const REPLY_DOMAIN_PREFIX = "orbit/feedback/reply/v1\0";
const REPLY_NOTICE = "<!-- 请勿删除以下反馈追踪凭证摘要 -->";
const REPLY_MARKER_RE = /^<!-- orbit-feedback-reply:v1 sha256=([0-9a-f]{64}) -->$/;
const SUPPLEMENT_PREFIX = "<!-- orbit-feedback-supplement:v1 ";
const TRIAGE_MARKER = "<!-- orbit-feedback-triage:v1 -->";
const CANONICAL_LINE_RE = /^<!--\s*orbit-feedback-canonical:\s*([1-9][0-9]{0,8})\s*-->$/;
const APP_VERSION_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?(?:\+[0-9A-Za-z.]+)?$/;
const UUID_V4_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

class RelayError extends Error {
  constructor(stage, status, kind) {
    super();
    this.stage = stage;
    this.status = status;
    this.kind = kind;
  }
}

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
  });
}

function error(status, code, headers) {
  return json(status, { error: code }, headers);
}

function limited(seconds) {
  return error(429, "rate_limited", { "Retry-After": String(seconds) });
}

function cleanText(text) {
  return text.replace(/\r\n/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
}

function characters(text) {
  return Array.from(text);
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function normalizeNonNegativeLimit(value, fallback) {
  if (value === undefined) return fallback;
  return Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function normalizeMaintainerIds(maintainerId, maintainerIds) {
  const result = new Set();
  if (Array.isArray(maintainerIds) || maintainerIds instanceof Set) {
    for (const id of maintainerIds) {
      if (positiveInteger(id)) result.add(id);
    }
  }
  if (positiveInteger(maintainerId)) {
    result.add(maintainerId);
  }
  if (result.size === 0) {
    result.add(DEFAULT_MAINTAINER_ID);
  }
  return result;
}

function normalizeCategories(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return DEFAULT_CATEGORIES;
  const normalized = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof k === "string" && k && typeof v === "string" && v.trim()) {
      normalized[k] = v.trim();
    }
  }
  return Object.keys(normalized).length ? Object.freeze(normalized) : DEFAULT_CATEGORIES;
}

function parsePublicImageOrigin(imageBaseUrl) {
  if (typeof imageBaseUrl !== "string" || !imageBaseUrl.trim()) return null;
  let parsed;
  try {
    parsed = new URL(imageBaseUrl.trim());
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password
      || parsed.pathname !== "/" || parsed.search || parsed.hash) {
    return null;
  }
  return parsed.origin;
}

function matchesImageMagic(mime, bytes) {
  if (mime === "image/png") {
    return bytes.byteLength >= 24
      && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47
      && bytes[4] === 0x0d && bytes[5] === 0x0a && bytes[6] === 0x1a && bytes[7] === 0x0a
      && bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
  }
  if (mime === "image/jpeg") {
    return bytes.byteLength >= 16
      && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff && bytes[3] >= 0xc0
      && bytes[bytes.byteLength - 2] === 0xff && bytes[bytes.byteLength - 1] === 0xd9;
  }
  if (mime === "image/webp") {
    return bytes.byteLength >= 12
      && bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46
      && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  }
  return false;
}

function decodeBase64Url(segment, expectedExactBytes) {
  if (typeof segment !== "string" || !/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  const mod = segment.length % 4;
  if (mod === 1) return null;
  let padded = segment.replace(/-/g, "+").replace(/_/g, "/");
  if (mod === 2) padded += "==";
  else if (mod === 3) padded += "=";
  let binary;
  try {
    binary = atob(padded);
  } catch {
    return null;
  }
  if (binary.length !== expectedExactBytes) return null;
  const canonical = btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  if (canonical !== segment) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function validReplyKey(value) {
  return typeof value === "string" && value.length === 43 && decodeBase64Url(value, 32) !== null;
}

function decodeImages(rawImages) {
  if (!Array.isArray(rawImages) || rawImages.length < 1 || rawImages.length > MAX_IMAGES) return null;
  const decoded = [];
  for (const item of rawImages) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return null;
    const keys = Object.keys(item);
    if (keys.length !== 2 || !Object.hasOwn(item, "mime") || !Object.hasOwn(item, "data")) return null;
    if (typeof item.mime !== "string" || !Object.hasOwn(IMAGE_TYPES, item.mime)) return null;
    if (typeof item.data !== "string" || item.data.length < 24 || item.data.length > MAX_IMAGE_BASE64_CHARS
        || item.data.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(item.data)) {
      return null;
    }
    let binary;
    try {
      binary = atob(item.data);
    } catch {
      return null;
    }
    if (binary.length < MIN_IMAGE_BYTES || binary.length > MAX_IMAGE_BYTES) return null;
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    if (!matchesImageMagic(item.mime, bytes)) return null;
    decoded.push({ mime: item.mime, ext: IMAGE_TYPES[item.mime], bytes });
  }
  return decoded;
}

async function replyHash(key) {
  const digest = await globalThis.crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(REPLY_DOMAIN_PREFIX + key),
  );
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function replyMarker(body) {
  if (typeof body !== "string") return null;
  const lastLine = body.trimEnd().split("\n").at(-1);
  return REPLY_MARKER_RE.exec(lastLine)?.[1] ?? null;
}

async function equalHash(left, right) {
  // 借助 Web Crypto HMAC 做恒定时间比较，避免 JS 字符串比较短路泄露时间特征。
  const crypto = globalThis.crypto.subtle;
  const key = await crypto.importKey(
    "raw", new Uint8Array(32), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"],
  );
  const encoder = new TextEncoder();
  const signature = await crypto.sign("HMAC", key, encoder.encode(left));
  return crypto.verify("HMAC", key, signature, encoder.encode(right));
}

function codeBlock(text) {
  let longest = 0;
  for (const run of text.matchAll(/`+/g)) longest = Math.max(longest, run[0].length);
  const fence = "`".repeat(Math.max(3, longest + 1));
  return `${fence}\n${text}\n${fence}`;
}

function imageMarkdown(urls) {
  const lines = urls.map((url, index) => `![反馈图片 ${index + 1}](${url})`);
  return `### 附带图片\n\n${lines.join("\n\n")}`;
}

function issueContent(payload, imageUrls = [], categories, feedbackLabel) {
  const category = categories[payload.category];
  const firstLine = characters(payload.description.split("\n", 1)[0]).slice(0, 40).join("");
  const title = characters(`[程序内反馈] ${category}：${firstLine}`
    .replace(/[\r\n\u2028\u2029]/g, " ").replace(/@/g, "＠").replace(/#/g, "＃"))
    .slice(0, 120).join("");
  let body = `来自程序内反馈 · 版本 ${payload.appVersion}\n\n**类型**：${category}\n\n**描述**\n${codeBlock(payload.description)}`;
  if (imageUrls.length) {
    body += `\n\n${imageMarkdown(imageUrls)}`;
  }
  if (payload.diagnostics !== null && payload.diagnostics !== "") {
    body += `\n\n<details><summary>诊断信息</summary>\n\n${codeBlock(payload.diagnostics)}\n\n</details>`;
  }
  return { title, body, labels: [feedbackLabel] };
}

function supplementContent(payload, imageUrls = []) {
  let body = `${SUPPLEMENT_PREFIX}request=${payload.requestId} -->\n来自程序内补充 · 版本 ${payload.appVersion}\n\n**描述**\n${codeBlock(payload.description)}`;
  if (imageUrls.length) {
    body += `\n\n${imageMarkdown(imageUrls)}`;
  }
  if (payload.diagnostics !== null) {
    body += `\n\n<details><summary>诊断信息</summary>\n\n${codeBlock(payload.diagnostics)}\n\n</details>`;
  }
  return { body };
}

// 仅在内存保留地址 SHA-256 哈希、时间戳与进行中计数，从不保存或输出原始 IP。
function slidingQuota(limit, window) {
  const entries = new Map();
  return (key, at) => {
    for (const [storedKey, events] of entries) {
      while (events.length && events[0].at <= at - window) events.shift();
      if (!events.length) entries.delete(storedKey);
    }
    let events = entries.get(key);
    if (!events) {
      if (entries.size >= MAX_ADDRESSES) return { retry: Math.ceil(window / 1000) };
      events = [];
      entries.set(key, events);
    }
    if (limit <= 0) return { retry: Math.ceil(window / 1000) };
    if (events.length >= limit) return { retry: Math.max(1, Math.ceil((events[0].at + window - at) / 1000)) };
    const event = { at };
    events.push(event);
    return {
      release() {
        const index = events.indexOf(event);
        if (index !== -1) events.splice(index, 1);
        if (!events.length && entries.get(key) === events) entries.delete(key);
      },
    };
  };
}

async function hashAddress(info) {
  const address = typeof info === "string" ? info : info?.remoteAddr?.hostname;
  const input = typeof address === "string" && address ? `address:${address}` : "unknown";
  const digest = await globalThis.crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function matchesETag(condition, etag) {
  if (condition?.trim() === "*") return true;
  if (!condition || !etag) return false;
  return Array.from(condition.matchAll(/(?:W\/)?"[\x21\x23-\x7e\x80-\xff]*"/g))
    .some(([tag]) => tag.replace(/^W\//, "") === etag.replace(/^W\//, ""));
}

async function readR2Json(object) {
  if (typeof object.text === "function") return JSON.parse(await object.text());
  if (object.body instanceof Uint8Array) {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(object.body));
  }
  if (typeof object.arrayBuffer === "function") {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(await object.arrayBuffer()));
  }
  if (object.body !== undefined && object.body !== null) {
    return await new Response(object.body).json();
  }
  throw new Error("unreadable");
}

function stripCanonicalLines(text) {
  let fence = null;
  const kept = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(rawLine);
    if (fenceMatch) {
      const marker = fenceMatch[1];
      if (!fence) fence = marker;
      else if (marker[0] === fence[0] && marker.length >= fence.length && /^\s*(`{3,}|~{3,})\s*$/.test(rawLine)) fence = null;
      kept.push(rawLine);
      continue;
    }
    if (!fence && CANONICAL_LINE_RE.test(rawLine.trim())) continue;
    kept.push(rawLine);
  }
  return kept.join("\n").replace(/\n+$/, "");
}

/**
 * 构建可移植的 Fetch 请求处理器（适配 Cloudflare Workers、Deno Deploy 与 Node 24 测试）。
 * info 参数仅接收可信主机名字符串或 Deno serve info；从不信任可伪造的 X-Forwarded-For 头。
 */
export function createHandler({
  token,
  repo = DEFAULT_REPO,
  feedbackLabel = DEFAULT_LABEL,
  categories: rawCategories = DEFAULT_CATEGORIES,
  fetch: fetchImpl = globalThis.fetch,
  now = Date.now,
  disabled = false,
  log = console.error,
  maintainerId,
  maintainerIds,
  triageBotId = DEFAULT_TRIAGE_BOT_ID,
  replyReadBudget = 1200,
  addressCreateLimit = 3,
  globalHourLimit = 20,
  globalDayLimit = 200,
  replyReadAddressLimit = 30,
  imageUploadAddressLimit = 6,
  imageStore = null,
  imageBaseUrl = null,
  imagesDisabled = false,
  imageCache = null,
  monthlyImageCountLimit = DEFAULT_MONTHLY_IMAGE_COUNT_LIMIT,
  monthlyImageBytesLimit = DEFAULT_MONTHLY_IMAGE_BYTES_LIMIT,
  imageOriginReadsPerMin = DEFAULT_IMAGE_ORIGIN_READS_PER_MIN,
  imageOriginReadsPerDay = DEFAULT_IMAGE_ORIGIN_READS_PER_DAY,
} = {}) {
  if (typeof token === "string") token = token.trim();
  const categories = normalizeCategories(rawCategories);
  const maintainerIdSet = normalizeMaintainerIds(maintainerId, maintainerIds);
  const validImageOrigin = parsePublicImageOrigin(imageBaseUrl);

  const normalizedAddressCreateLimit = normalizeNonNegativeLimit(addressCreateLimit, 3);
  const normalizedGlobalHourLimit = normalizeNonNegativeLimit(globalHourLimit, 20);
  const normalizedGlobalDayLimit = normalizeNonNegativeLimit(globalDayLimit, 200);
  const normalizedReplyReadAddressLimit = normalizeNonNegativeLimit(replyReadAddressLimit, 30);
  const normalizedImageUploadAddressLimit = normalizeNonNegativeLimit(imageUploadAddressLimit, 6);
  const normalizedMonthlyImageCountLimit = normalizeNonNegativeLimit(monthlyImageCountLimit, DEFAULT_MONTHLY_IMAGE_COUNT_LIMIT);
  const normalizedMonthlyImageBytesLimit = normalizeNonNegativeLimit(monthlyImageBytesLimit, DEFAULT_MONTHLY_IMAGE_BYTES_LIMIT);
  const normalizedOriginReadsPerMin = normalizeNonNegativeLimit(imageOriginReadsPerMin, DEFAULT_IMAGE_ORIGIN_READS_PER_MIN);
  const normalizedOriginReadsPerDay = normalizeNonNegativeLimit(imageOriginReadsPerDay, DEFAULT_IMAGE_ORIGIN_READS_PER_DAY);

  const replyCache = new Map();
  const canonicalCache = new Map();
  const imageMemCache = new Map();
  let imageMemCacheBytes = 0;
  const imageMem404 = new Map();
  const supplementLocks = new Map();

  const reserveRead = slidingQuota(normalizedReplyReadAddressLimit, HOUR);
  const reserveReplyUpstream = slidingQuota(replyReadBudget, HOUR);
  const reserveSupplementAttempt = slidingQuota(30, HOUR);
  const reserveSupplementAddress = slidingQuota(10, DAY);
  const reserveSupplementGlobal = slidingQuota(Math.max(20, normalizedGlobalHourLimit), HOUR);
  const reserveImageRead = slidingQuota(30, MINUTE);
  const reserveImageUploadAddress = slidingQuota(normalizedImageUploadAddressLimit, HOUR);
  const reserveImageOriginReadMinute = slidingQuota(normalizedOriginReadsPerMin, MINUTE);
  const reserveImageOriginReadDay = slidingQuota(normalizedOriginReadsPerDay, DAY);

  let pausedUntil = 0;
  let latestRateLimit = null;
  const addresses = new Map();

  function reserveCreate(key, at) {
    for (const [storedKey, entry] of addresses) {
      while (entry.successes.length && entry.successes[0] <= at - HOUR) entry.successes.shift();
      if (!entry.pending && !entry.successes.length) addresses.delete(storedKey);
    }
    let entry = addresses.get(key);
    if (!entry) {
      if (addresses.size >= MAX_ADDRESSES) return { retry: 3600 };
      entry = { successes: [], pending: 0 };
      addresses.set(key, entry);
    }
    if (normalizedAddressCreateLimit <= 0 || entry.successes.length + entry.pending >= normalizedAddressCreateLimit) {
      return {
        retry: entry.successes.length
          ? Math.max(1, Math.ceil((entry.successes[0] + HOUR - at) / 1000)) : 60,
      };
    }
    entry.pending++;
    return { entry };
  }

  function releasePendingCreate(key, entry) {
    entry.pending--;
    if (!entry.pending && !entry.successes.length) addresses.delete(key);
  }

  function pauseSeconds() {
    if (!pausedUntil) return 0;
    return Math.max(0, Math.ceil((pausedUntil - now()) / 1000));
  }

  function observeRateLimit(response) {
    const remainingHeader = response.headers?.get("x-ratelimit-remaining");
    if (remainingHeader === null || remainingHeader === undefined) return;
    const remainingText = remainingHeader.trim();
    if (!/^\d+$/.test(remainingText)) return;
    const remaining = Number(remainingText);
    if (!Number.isSafeInteger(remaining)) return;
    const resetHeader = response.headers?.get("x-ratelimit-reset");
    const resetText = resetHeader === null || resetHeader === undefined ? "" : resetHeader.trim();
    let resetAt = null;
    if (/^\d+$/.test(resetText)) {
      const resetSeconds = Number(resetText);
      if (Number.isSafeInteger(resetSeconds) && resetSeconds <= Number.MAX_SAFE_INTEGER / 1000) {
        resetAt = resetSeconds * 1000;
      }
    }
    latestRateLimit = { remaining, resetAt };
  }

  function replyWatermarkActive() {
    return latestRateLimit !== null && latestRateLimit.remaining < 1000
      && (latestRateLimit.resetAt === null || latestRateLimit.resetAt > now());
  }

  function protectUpstream(response) {
    if (![403, 429].includes(response.status)) return;
    const retry = response.headers?.get("retry-after");
    const exhausted = response.headers?.get("x-ratelimit-remaining") === "0";
    if (retry == null && !exhausted) return;
    const at = now();
    const deadlines = [];
    if (retry !== null && retry !== undefined) {
      const deadline = /^\d+(\.\d+)?$/.test(retry) ? at + Number(retry) * 1000 : Date.parse(retry);
      if (Number.isFinite(deadline)) deadlines.push(deadline);
    }
    if (exhausted) {
      const reset = response.headers?.get("x-ratelimit-reset");
      if (reset !== null && /^\d+$/.test(reset)) deadlines.push(Number(reset) * 1000);
    }
    const until = deadlines.length ? Math.max(...deadlines) : at + HOUR;
    pausedUntil = Math.max(pausedUntil, Math.min(at + HOUR, until));
  }

  function logFailure(failure) {
    const { stage, status, kind } = failure instanceof RelayError
      ? failure : { stage: "unexpected", status: 0, kind: "unexpected" };
    try {
      log(`relay_error stage=${stage} status=${status} kind=${kind}`);
    } catch {
      // 日志记录失败不影响脱敏错误返回。
    }
  }

  async function readPayload(request, route) {
    const withImages = route === "/feedback/with-images" || route === "/feedback/supplement/with-images";
    const limit = route === "/feedback/replies"
      ? MAX_REPLIES_BODY_BYTES : withImages ? MAX_IMAGE_BODY_BYTES : MAX_BODY_BYTES;
    const length = request.headers.get("content-length");
    if (length !== null) {
      if (!/^\d+$/.test(length)) return { failure: error(400, "invalid") };
      if (Number(length) > limit) return { failure: error(413, "too_large") };
    }
    const type = request.headers.get("content-type")?.split(";", 1)[0].trim().toLowerCase();
    if (type !== "application/json" || !request.body) {
      return { failure: error(400, "invalid") };
    }

    const reader = request.body.getReader();
    const chunks = [];
    let size = 0;
    let payload;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > limit) {
          void reader.cancel().catch(() => {});
          return { failure: error(413, "too_large") };
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
      }
      payload = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    } catch {
      return { failure: error(400, "invalid") };
    } finally {
      reader.releaseLock();
    }

    const isSupplement = route === "/feedback/supplement" || route === "/feedback/supplement/with-images";
    const isReplies = route === "/feedback/replies";
    const baseFields = isReplies ? ["schema", "numbers"]
      : isSupplement ? SUPPLEMENT_FIELDS
        : payload?.schema === 2 ? [...CREATE_FIELDS, "replyKey"] : CREATE_FIELDS;
    const fields = withImages ? [...baseFields, "images"] : baseFields;

    if (!payload || typeof payload !== "object" || Array.isArray(payload)
        || Object.keys(payload).length !== fields.length
        || !fields.every((field) => Object.hasOwn(payload, field))) {
      return { failure: error(400, "invalid") };
    }

    if (isReplies) {
      if (payload.schema !== 1 || !Array.isArray(payload.numbers)
          || payload.numbers.length < 1 || payload.numbers.length > 10
          || !payload.numbers.every(positiveInteger)
          || new Set(payload.numbers).size !== payload.numbers.length) {
        return { failure: error(400, "invalid") };
      }
      return { payload };
    }

    if ((isSupplement ? payload.schema !== 1 : ![1, 2].includes(payload.schema))
        || (!isSupplement && (typeof payload.category !== "string" || !Object.hasOwn(categories, payload.category)))
        || ((isSupplement || payload.schema === 2) && !validReplyKey(payload.replyKey))
        || (isSupplement && (!positiveInteger(payload.number) || typeof payload.requestId !== "string"
          || !UUID_V4_RE.test(payload.requestId) || payload.requestId.length !== 36))
        || typeof payload.description !== "string"
        || (payload.diagnostics !== null && typeof payload.diagnostics !== "string")
        || typeof payload.appVersion !== "string") {
      return { failure: error(400, "invalid") };
    }

    const description = payload.description.trim();
    const descriptionLength = characters(description).length;
    if (descriptionLength < 5 || descriptionLength > 2000
        || (payload.diagnostics !== null && characters(payload.diagnostics).length > 20000)
        || payload.appVersion.length > 32
        || APP_VERSION_RE.exec(payload.appVersion)?.[0] !== payload.appVersion) {
      return { failure: error(400, "invalid") };
    }

    let images = [];
    if (withImages) {
      images = decodeImages(payload.images);
      if (!images) return { failure: error(400, "invalid") };
    }
    return {
      payload: {
        ...payload,
        description: cleanText(description),
        diagnostics: payload.diagnostics === null ? null : cleanText(payload.diagnostics),
        images,
      },
    };
  }

  async function githubJson(stage, url, method = "GET", body,
    { cached, allowMissing = false, replyRead = false } = {}) {
    if (pauseSeconds()) throw new RelayError(stage, 0, "paused");
    const target = new URL(url);
    if (target.origin !== "https://api.github.com" || target.username || target.password || target.hash) {
      throw new RelayError(stage, 0, "redirect");
    }
    if (replyRead && replyWatermarkActive()) throw new RelayError(stage, 0, "watermark");
    if (replyRead && reserveReplyUpstream("global", now()).retry) {
      throw new RelayError(stage, 0, "read_budget");
    }
    const controller = new AbortController();
    let timeout;
    let status = 0;
    try {
      return await Promise.race([
        new Promise((_, reject) => {
          timeout = setTimeout(() => {
            reject(new RelayError(stage, status, "timeout"));
            controller.abort();
          }, GITHUB_TIMEOUT);
        }),
        (async () => {
          let response;
          try {
            response = await fetchImpl(url, {
              method,
              redirect: "manual",
              credentials: "omit",
              headers: {
                ...(typeof token === "string" && token ? { Authorization: `Bearer ${token}` } : {}),
                Accept: "application/vnd.github+json",
                "X-GitHub-Api-Version": "2022-11-28",
                "User-Agent": "orbit-feedback-relay",
                ...(body === undefined ? {} : { "Content-Type": "application/json" }),
                ...(cached?.etag ? { "If-None-Match": cached.etag } : {}),
              },
              signal: controller.signal,
              ...(body === undefined ? {} : { body: JSON.stringify(body) }),
            });
          } catch {
            throw new RelayError(stage, 0, "network");
          }
          status = Number.isInteger(response.status) && response.status >= 100 && response.status <= 599
            ? response.status : 0;
          observeRateLimit(response);
          if (controller.signal.aborted) {
            if (response.body) void response.body.cancel().catch(() => {});
            throw new RelayError(stage, status, "timeout");
          }
          protectUpstream(response);
          if (status === 304 && cached?.etag) {
            return {
              ...cached,
              status,
              etag: response.headers?.get("etag") ?? cached.etag,
              link: response.headers?.get("link") ?? cached.link,
            };
          }
          if (status === 404 && allowMissing) return { data: null, status };
          if (status >= 300 && status < 400) throw new RelayError(stage, status, "redirect");
          if (!response.ok) throw new RelayError(stage, status, "http");
          try {
            const data = await response.json();
            controller.signal.throwIfAborted();
            return {
              data,
              status,
              etag: response.headers?.get("etag") ?? null,
              link: response.headers?.get("link") ?? null,
            };
          } catch {
            throw new RelayError(stage, status, "bad_body");
          }
        })(),
      ]);
    } finally {
      clearTimeout(timeout);
    }
  }

  async function searchCount(stage, since) {
    const url = new URL("https://api.github.com/search/issues");
    url.searchParams.set("q", `repo:${repo} is:issue label:${feedbackLabel} created:>=${new Date(since).toISOString()}`);
    url.searchParams.set("per_page", "1");
    const { data, status } = await githubJson(stage, url.href);
    if (!Number.isSafeInteger(data?.total_count) || data.total_count < 0 || data.incomplete_results === true) {
      throw new RelayError(stage, status, "bad_body");
    }
    return data.total_count;
  }

  async function checkGlobalCreateQuota(at) {
    const counts = await Promise.allSettled([
      searchCount("search_hour", at - HOUR),
      searchCount("search_day", at - DAY),
    ]);
    const failed = counts.find((count) => count.status === "rejected");
    if (failed) throw failed.reason;
    if (counts[0].value >= normalizedGlobalHourLimit) return 3600;
    if (counts[1].value >= normalizedGlobalDayLimit) return 86400;
    return 0;
  }

  function issueURL(number) {
    return `https://api.github.com/repos/${repo}/issues/${number}`;
  }

  function validIssueShape(issue, stage, status) {
    if (!issue || typeof issue !== "object" || issue.pull_request) return false;
    if (!["open", "closed"].includes(issue.state) || typeof issue.locked !== "boolean"
        || !Number.isSafeInteger(issue.comments) || issue.comments < 0
        || (issue.body !== null && typeof issue.body !== "string")) {
      throw new RelayError(stage, status, "bad_body");
    }
    return true;
  }

  function availableIssue(issue, stage, status) {
    if (!validIssueShape(issue, stage, status)) return false;
    if (!Array.isArray(issue.labels)) throw new RelayError(stage, status, "bad_body");
    return issue.labels.some((label) => (typeof label === "string" ? label : label?.name) === feedbackLabel);
  }

  function nextComments(link, number, stage, status) {
    if (!link) return null;
    for (const part of link.split(/,(?=\s*<)/)) {
      const match = /^\s*<([^>]+)>(.*)$/.exec(part);
      if (!match) throw new RelayError(stage, status, "bad_body");
      const relation = /;\s*rel\s*=\s*(?:"([^"]*)"|([^;\s,]+))/i.exec(match[2]);
      if (!(relation?.[1] ?? relation?.[2] ?? "").split(/\s+/).includes("next")) continue;
      let next;
      try {
        next = new URL(match[1]);
      } catch {
        throw new RelayError(stage, status, "redirect");
      }
      if (next.origin !== "https://api.github.com" || next.username || next.password || next.hash
          || next.pathname !== new URL(issueURL(number) + "/comments").pathname || !next.search) {
        throw new RelayError(stage, status, "redirect");
      }
      return next.href;
    }
    return null;
  }

  async function commentsFor(number, stage, cachedPages = []) {
    let url = issueURL(number) + "/comments?per_page=100";
    const pages = [];
    const seen = new Set();
    while (url && pages.length < 3) {
      if (seen.has(url)) throw new RelayError(stage, 0, "bad_body");
      seen.add(url);
      const cached = cachedPages.find((page) => page.url === url);
      const resource = await githubJson(stage, url, "GET", undefined, {
        cached,
        replyRead: stage === "replies_comments" || stage === "canonical_comments",
      });
      if (!Array.isArray(resource.data) || resource.data.length > 100
          || resource.data.some((comment) => !comment || typeof comment !== "object"
            || (comment.body !== null && typeof comment.body !== "string"))) {
        throw new RelayError(stage, resource.status, "bad_body");
      }
      pages.push({ ...resource, url });
      url = nextComments(resource.link, number, stage, resource.status);
    }
    return { pages, comments: pages.flatMap((page) => page.data) };
  }

  function commentId(comment, stage, status = 200) {
    if (positiveInteger(comment?.id)) return String(comment.id);
    if (typeof comment?.id === "string" && /^[1-9][0-9]*$/.exec(comment.id)?.[0] === comment.id) return comment.id;
    throw new RelayError(stage, status, "bad_body");
  }

  function commentTime(value, stage) {
    const parsed = typeof value === "string" ? Date.parse(value) : NaN;
    if (!Number.isFinite(parsed)) throw new RelayError(stage, 200, "bad_body");
    return parsed;
  }

  function extractCanonicalNumber(comments, selfNumber) {
    const self = Number(selfNumber);
    if (!positiveInteger(self)) return null;
    let canonical = null;
    for (const comment of comments) {
      const text = comment?.body;
      if (typeof text !== "string") continue;
      const trustedMaintainer = maintainerIdSet.has(comment.user?.id) && !text.startsWith(SUPPLEMENT_PREFIX);
      const trustedTriage = comment.user?.id === triageBotId && text.startsWith(TRIAGE_MARKER);
      if (!trustedMaintainer && !trustedTriage) continue;
      let fence = null;
      for (const rawLine of text.split(/\r?\n/)) {
        const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(rawLine);
        if (fenceMatch) {
          const marker = fenceMatch[1];
          if (!fence) fence = marker;
          else if (marker[0] === fence[0] && marker.length >= fence.length && /^\s*(`{3,}|~{3,})\s*$/.test(rawLine)) fence = null;
          continue;
        }
        if (fence) continue;
        const match = CANONICAL_LINE_RE.exec(rawLine.trim());
        if (!match) continue;
        const parsed = Number(match[1]);
        if (positiveInteger(parsed) && parsed !== self) canonical = parsed;
      }
    }
    return canonical;
  }

  function publicComments(comments, { maintainerOnly = false, stage = "replies_comments" } = {}) {
    const selected = new Map();
    for (const comment of comments) {
      let text = comment.body;
      if (typeof text !== "string") continue;
      let author;
      if (maintainerIdSet.has(comment.user?.id) && !text.startsWith(SUPPLEMENT_PREFIX)) {
        author = "maintainer";
      } else if (!maintainerOnly && comment.user?.id === triageBotId && text.startsWith(TRIAGE_MARKER)) {
        author = "automation";
        text = text.slice(TRIAGE_MARKER.length).replace(/^\r?\n/, "");
      } else {
        continue;
      }
      if (text.includes("orbit-feedback-canonical:")) {
        text = stripCanonicalLines(text);
        if (!text.trim()) continue;
      }
      const id = commentId(comment, stage);
      commentTime(comment.created_at, stage);
      commentTime(comment.updated_at, stage);
      const points = characters(text);
      selected.set(id, {
        id,
        createdAt: comment.created_at,
        updatedAt: comment.updated_at,
        author,
        text: points.slice(0, 4000).join(""),
        truncated: points.length > 4000,
      });
    }
    return [...selected.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
      || (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).slice(-50);
  }

  async function canonicalFor(number) {
    if (pauseSeconds()) throw new RelayError("canonical_issue", 0, "paused");
    const cached = canonicalCache.get(number);
    if (cached && cached.expires > now()) return cached.data;
    const resource = await githubJson("canonical_issue", issueURL(number), "GET", undefined,
      { cached: cached?.resource, allowMissing: true, replyRead: true });
    let pages = [];
    let data = null;
    const issue = resource.data;
    if (validIssueShape(issue, "canonical_issue", resource.status)) {
      const result = await commentsFor(number, "canonical_comments", cached?.pages);
      pages = result.pages;
      data = {
        state: issue.state,
        locked: issue.locked,
        comments: publicComments(result.comments, { maintainerOnly: true, stage: "canonical_comments" }),
      };
    }
    canonicalCache.delete(number);
    canonicalCache.set(number, { resource, pages, data, expires: now() + REPLY_TTL });
    if (canonicalCache.size > 200) canonicalCache.delete(canonicalCache.keys().next().value);
    return data;
  }

  function mergeCanonicalItem(baseItem, canonical) {
    if (!canonical || baseItem.status !== "ok") return baseItem;
    const merged = new Map();
    for (const c of baseItem.comments) merged.set(c.id, c);
    for (const c of canonical.comments) if (!merged.has(c.id)) merged.set(c.id, c);
    const comments = [...merged.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
      || (BigInt(a.id) < BigInt(b.id) ? -1 : 1)).slice(-50);
    const state = baseItem.state === "open" ? "open" : canonical.state;
    const locked = Boolean(baseItem.locked || (baseItem.state !== "open" && canonical.locked));
    return { ...baseItem, state, locked, comments };
  }

  async function repliesFor(number) {
    if (pauseSeconds()) throw new RelayError("replies_issue", 0, "paused");
    const cached = replyCache.get(number);
    if (cached && cached.expires > now()) {
      if (!cached.canonicalNumber) return cached.item;
      return mergeCanonicalItem(cached.item, await canonicalFor(cached.canonicalNumber));
    }
    const resource = await githubJson("replies_issue", issueURL(number), "GET", undefined,
      { cached: cached?.resource, allowMissing: true, replyRead: true });
    let item = { number, status: "unavailable" };
    let pages = [];
    let canonicalNumber = null;
    const issue = resource.data;
    if (availableIssue(issue, "replies_issue", resource.status)) {
      const result = await commentsFor(number, "replies_comments", cached?.pages);
      pages = result.pages;
      canonicalNumber = extractCanonicalNumber(result.comments, number);
      item = {
        number,
        status: "ok",
        state: issue.state,
        locked: issue.locked,
        canSupplement: issue.state === "open" && !issue.locked && issue.comments < 100 && replyMarker(issue.body) !== null,
        comments: publicComments(result.comments),
      };
    }
    replyCache.delete(number);
    replyCache.set(number, { resource, pages, item, canonicalNumber, expires: now() + REPLY_TTL });
    if (replyCache.size > 500) replyCache.delete(replyCache.keys().next().value);
    if (!canonicalNumber) return item;
    return mergeCanonicalItem(item, await canonicalFor(canonicalNumber));
  }

  async function replies(payload, info) {
    const key = await hashAddress(info);
    const paused = pauseSeconds();
    if (paused) return error(503, "unavailable", { "Retry-After": String(paused) });
    const reservation = reserveRead(key, now());
    if (reservation.retry) return limited(reservation.retry);
    const items = [];
    for (const number of payload.numbers) {
      try {
        items.push(await repliesFor(number));
      } catch (failure) {
        logFailure(failure);
        items.push({ number, status: "error" });
      }
    }
    return json(200, { schema: 1, items });
  }

  function randomHex16() {
    const bytes = new Uint8Array(16);
    globalThis.crypto.getRandomValues(bytes);
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  }

  async function deleteImages(keys) {
    if (!keys.length || !imageStore || typeof imageStore.delete !== "function") return;
    await Promise.allSettled(keys.map((r2Key) => imageStore.delete(r2Key)));
  }

  function scheduleBackground(context, promise) {
    const safe = Promise.resolve(promise).catch(() => {});
    if (context && typeof context.waitUntil === "function") {
      try {
        context.waitUntil(safe);
      } catch {
        // 尽力异步写缓存，失败不影响正常响应。
      }
    }
  }

  function memCacheGet(r2Key, at) {
    const entry = imageMemCache.get(r2Key);
    if (!entry) return null;
    if (entry.expires <= at) {
      imageMemCache.delete(r2Key);
      imageMemCacheBytes -= entry.bytes.byteLength;
      return null;
    }
    return entry;
  }

  function memCachePut(r2Key, bytes, headers, etag, at) {
    if (!(bytes instanceof Uint8Array) || bytes.byteLength > IMAGE_MEM_CACHE_MAX_ITEM_BYTES) return;
    const existing = imageMemCache.get(r2Key);
    if (existing) {
      imageMemCache.delete(r2Key);
      imageMemCacheBytes -= existing.bytes.byteLength;
    }
    for (const [k, v] of imageMemCache) {
      if (v.expires <= at) {
        imageMemCache.delete(k);
        imageMemCacheBytes -= v.bytes.byteLength;
      }
    }
    while (imageMemCache.size >= IMAGE_MEM_CACHE_MAX_ENTRIES
        || imageMemCacheBytes + bytes.byteLength > IMAGE_MEM_CACHE_MAX_TOTAL_BYTES) {
      const oldestKey = imageMemCache.keys().next().value;
      if (oldestKey === undefined) break;
      const oldest = imageMemCache.get(oldestKey);
      imageMemCache.delete(oldestKey);
      imageMemCacheBytes -= oldest.bytes.byteLength;
    }
    if (imageMemCacheBytes + bytes.byteLength > IMAGE_MEM_CACHE_MAX_TOTAL_BYTES) return;
    imageMemCache.set(r2Key, { bytes, headers, etag, expires: at + IMAGE_MEM_CACHE_TTL });
    imageMemCacheBytes += bytes.byteLength;
  }

  function mem404Has(r2Key, at) {
    const expires = imageMem404.get(r2Key);
    if (expires === undefined) return false;
    if (expires <= at) {
      imageMem404.delete(r2Key);
      return false;
    }
    return true;
  }

  function mem404Put(r2Key, at) {
    for (const [k, exp] of imageMem404) {
      if (exp <= at) imageMem404.delete(k);
    }
    if (imageMem404.size >= IMAGE_MEM_404_MAX_ENTRIES) {
      imageMem404.delete(imageMem404.keys().next().value);
    }
    imageMem404.set(r2Key, at + IMAGE_MEM_404_TTL);
  }

  async function readMonthlyImageQuota(ym) {
    const quotaKey = `${IMAGE_QUOTA_KEY_PREFIX}${ym}.json`;
    if (!imageStore || typeof imageStore.get !== "function") {
      return { quotaKey, ym, exists: false, etag: null, images: 0, bytes: 0 };
    }
    let object;
    try {
      object = await imageStore.get(quotaKey);
    } catch {
      throw new RelayError("image_quota", 503, "storage");
    }
    if (!object) return { quotaKey, ym, exists: false, etag: null, images: 0, bytes: 0 };
    let parsed;
    try {
      parsed = await readR2Json(object);
    } catch {
      throw new RelayError("image_quota", 503, "corrupt");
    }
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)
        || !Number.isSafeInteger(parsed.images) || parsed.images < 0
        || !Number.isSafeInteger(parsed.bytes) || parsed.bytes < 0) {
      throw new RelayError("image_quota", 503, "corrupt");
    }
    const rawEtag = typeof object.etag === "string" && object.etag
      ? object.etag.replace(/^"+|"+$/g, "")
      : typeof object.httpEtag === "string" && object.httpEtag
        ? object.httpEtag.replace(/^W\//, "").replace(/^"+|"+$/g, "")
        : null;
    return { quotaKey, ym, exists: true, etag: rawEtag, images: parsed.images, bytes: parsed.bytes };
  }

  // 在任何图片写入前通过 R2 条件 PUT (CAS) 原子预扣月度配额；不确定结果时不回退计数，避免超配。
  async function reserveMonthlyImageQuota(images, ym, at) {
    const batchImages = images.length;
    const batchBytes = images.reduce((sum, image) => sum + image.bytes.byteLength, 0);
    if (normalizedMonthlyImageCountLimit <= 0 || normalizedMonthlyImageBytesLimit <= 0) {
      throw new RelayError("image_quota", 503, "quota_exceeded");
    }
    for (let attempt = 0; attempt < IMAGE_QUOTA_CAS_RETRIES; attempt++) {
      const current = await readMonthlyImageQuota(ym);
      if (current.images + batchImages > normalizedMonthlyImageCountLimit
          || current.bytes + batchBytes > normalizedMonthlyImageBytesLimit) {
        throw new RelayError("image_quota", 503, "quota_exceeded");
      }
      const nextRecord = JSON.stringify({
        images: current.images + batchImages,
        bytes: current.bytes + batchBytes,
        updatedAt: new Date(at).toISOString(),
      });
      const onlyIf = current.exists
        ? (current.etag ? { etagMatches: current.etag } : undefined)
        : { etagDoesNotMatch: "*" };
      let written;
      try {
        written = await imageStore.put(current.quotaKey, new TextEncoder().encode(nextRecord), {
          httpMetadata: { contentType: "application/json; charset=utf-8" },
          ...(onlyIf ? { onlyIf } : {}),
        });
      } catch {
        throw new RelayError("image_quota", 503, "storage");
      }
      if (written !== null) {
        return { quotaKey: current.quotaKey, ym, batchImages, batchBytes, at };
      }
    }
    throw new RelayError("image_quota", 503, "contention");
  }

  async function uploadImages(images, at) {
    if (!images.length) return { keys: [], urls: [] };
    if (!validImageOrigin) throw new RelayError("image_quota", 503, "unconfigured");
    const d = new Date(at);
    const ym = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`;
    await reserveMonthlyImageQuota(images, ym, at);
    const keys = [];
    const urls = [];
    try {
      for (const image of images) {
        const suffix = `${ym}/${randomHex16()}.${image.ext}`;
        const r2Key = IMAGE_KEY_PREFIX + suffix;
        await imageStore.put(r2Key, image.bytes, {
          httpMetadata: {
            contentType: image.mime,
            cacheControl: IMAGE_CACHE_CONTROL,
          },
        });
        keys.push(r2Key);
        urls.push(`${validImageOrigin}${IMAGE_ROUTE_PREFIX}${suffix}`);
      }
      return { keys, urls };
    } catch {
      await deleteImages(keys);
      throw new RelayError("image_upload", 0, "storage");
    }
  }

  function isDefiniteGithubRejection(failure) {
    return failure instanceof RelayError && (
      failure.kind === "paused"
      || failure.kind === "redirect"
      || (failure.kind === "http" && failure.status >= 400 && failure.status < 500 && failure.status !== 408)
    );
  }

  async function serveImage(request, info, rawSuffix, context = {}) {
    const match = IMAGE_PATH_PATTERN.exec(rawSuffix);
    if (!match || match[0] !== rawSuffix) return error(404, "invalid");
    if (request.method !== "GET" && request.method !== "HEAD") {
      return error(405, "invalid", { Allow: "GET, HEAD" });
    }
    if (!imageStore || typeof imageStore.get !== "function") return error(404, "invalid");

    const key = await hashAddress(info);
    const at = now();
    const reservation = reserveImageRead(key, at);
    if (reservation.retry) return limited(reservation.retry);

    const r2Key = IMAGE_KEY_PREFIX + rawSuffix;
    if (mem404Has(r2Key, at)) return error(404, "invalid");
    const memHit = memCacheGet(r2Key, at);
    if (memHit) {
      if (matchesETag(request.headers.get("if-none-match"), memHit.etag)) {
        return new Response(null, { status: 304, headers: memHit.headers });
      }
      return new Response(request.method === "HEAD" ? null : memHit.bytes, { status: 200, headers: memHit.headers });
    }

    const cacheKey = new Request(`https://image-cache.internal${IMAGE_ROUTE_PREFIX}${rawSuffix}`, { method: "GET" });
    if (imageCache && typeof imageCache.match === "function") {
      let cached = null;
      try {
        cached = await imageCache.match(cacheKey);
      } catch {
        cached = null;
      }
      if (cached) {
        if (cached.status === 404) {
          if (cached.body && typeof cached.body.cancel === "function") void cached.body.cancel().catch(() => {});
          return error(404, "invalid");
        }
        if (cached.status === 200) {
          const cachedHeaders = new Headers(cached.headers);
          if (matchesETag(request.headers.get("if-none-match"), cachedHeaders.get("etag"))) {
            if (cached.body && typeof cached.body.cancel === "function") void cached.body.cancel().catch(() => {});
            return new Response(null, { status: 304, headers: cachedHeaders });
          }
          if (request.method === "HEAD") {
            if (cached.body && typeof cached.body.cancel === "function") void cached.body.cancel().catch(() => {});
            return new Response(null, { status: 200, headers: cachedHeaders });
          }
          return new Response(cached.body, { status: 200, headers: cachedHeaders });
        }
      }
    }

    const originMinute = reserveImageOriginReadMinute("global", at);
    if (originMinute.retry) return limited(originMinute.retry);
    const originDay = reserveImageOriginReadDay("global", at);
    if (originDay.retry) {
      originMinute.release();
      return limited(originDay.retry);
    }

    const ext = match[3];
    let object;
    try {
      object = request.method === "HEAD" && typeof imageStore.head === "function"
        ? await imageStore.head(r2Key) : await imageStore.get(r2Key);
    } catch {
      throw new RelayError("image_read", 0, "storage");
    }
    if (!object) {
      mem404Put(r2Key, now());
      if (imageCache && typeof imageCache.put === "function") {
        scheduleBackground(context, imageCache.put(cacheKey, new Response(null, {
          status: 404,
          headers: { "Cache-Control": IMAGE_NOT_FOUND_CACHE_CONTROL },
        })));
      }
      return error(404, "invalid");
    }

    const etag = object.httpEtag
      || (typeof object.etag === "string" && object.etag ? `"${object.etag.replace(/^"+|"+$/g, "")}"` : null);
    const headers = {
      "Content-Type": EXT_TO_MIME[ext],
      "Cache-Control": IMAGE_CACHE_CONTROL,
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      ...(etag ? { ETag: etag } : {}),
      ...(Number.isSafeInteger(object.size) && object.size >= 0 ? { "Content-Length": String(object.size) } : {}),
    };
    if (matchesETag(request.headers.get("if-none-match"), etag)) {
      if (object.body && typeof object.body.cancel === "function") void object.body.cancel().catch(() => {});
      return new Response(null, { status: 304, headers });
    }
    if (request.method === "HEAD") {
      if (object.body && typeof object.body.cancel === "function") void object.body.cancel().catch(() => {});
      return new Response(null, { status: 200, headers });
    }
    let body = object.body !== undefined ? object.body
      : typeof object.arrayBuffer === "function" ? await object.arrayBuffer() : null;
    if (body === null) return error(404, "invalid");
    if (body instanceof Uint8Array && body.byteLength <= IMAGE_MEM_CACHE_MAX_ITEM_BYTES) {
      memCachePut(r2Key, new Uint8Array(body), headers, etag, now());
    } else if (Number.isSafeInteger(object.size) && object.size <= IMAGE_MEM_CACHE_MAX_ITEM_BYTES) {
      const buf = new Uint8Array(await new Response(body).arrayBuffer());
      memCachePut(r2Key, buf, headers, etag, now());
      body = buf;
    }
    const response = new Response(body, { status: 200, headers });
    if (imageCache && typeof imageCache.put === "function") {
      scheduleBackground(context, imageCache.put(cacheKey, response.clone()));
    }
    return response;
  }

  async function createIssue(payload, info) {
    const key = await hashAddress(info);
    const at = now();
    const { entry, retry } = reserveCreate(key, at);
    if (!entry) return limited(retry);

    const imageUpload = payload.images.length ? reserveImageUploadAddress(key, at) : null;
    if (imageUpload?.retry) {
      releasePendingCreate(key, entry);
      return limited(imageUpload.retry);
    }

    let uploadedKeys = [];
    try {
      const globalRetry = await checkGlobalCreateQuota(at);
      if (globalRetry) {
        imageUpload?.release();
        return limited(globalRetry);
      }

      const uploaded = payload.images.length
        ? await uploadImages(payload.images, at)
        : { keys: [], urls: [] };
      uploadedKeys = uploaded.keys;

      const content = issueContent(payload, uploaded.urls, categories, feedbackLabel);
      if (payload.schema === 2) {
        content.body += `\n\n${REPLY_NOTICE}\n<!-- orbit-feedback-reply:v1 sha256=${await replyHash(payload.replyKey)} -->`;
      }
      const { data: issue, status } = await githubJson(
        "create", `https://api.github.com/repos/${repo}/issues`, "POST", content,
      );
      if (!positiveInteger(issue?.number)) {
        throw new RelayError("create", status, "bad_body");
      }
      entry.successes.push(now());
      return json(201, {
        number: issue.number,
        url: `https://github.com/${repo}/issues/${issue.number}`,
        ...(payload.schema === 2 ? { replyAccess: true } : {}),
      });
    } catch (failure) {
      if (failure instanceof RelayError && (
        failure.stage === "image_quota"
        || failure.stage === "image_upload"
        || isDefiniteGithubRejection(failure)
      )) {
        imageUpload?.release();
      }
      if (isDefiniteGithubRejection(failure)) {
        await deleteImages(uploadedKeys);
      }
      throw failure;
    } finally {
      releasePendingCreate(key, entry);
    }
  }

  async function supplement(payload, info) {
    const key = await hashAddress(info);
    const attempt = reserveSupplementAttempt(key, now());
    if (attempt.retry) return limited(attempt.retry);

    const number = payload.number;
    const previous = supplementLocks.get(number) ?? Promise.resolve();
    let unlock;
    const current = new Promise((resolve) => {
      unlock = resolve;
    });
    supplementLocks.set(number, current);
    await previous;

    try {
      const { data: issue, status } = await githubJson(
        "supplement_issue", issueURL(number), "GET", undefined, { allowMissing: true },
      );
      if (!availableIssue(issue, "supplement_issue", status)) return error(403, "denied");
      if (issue.state !== "open" || issue.locked || issue.comments >= 100) return error(409, "closed");

      const marker = replyMarker(issue.body);
      if (!marker || !await equalHash(marker, await replyHash(payload.replyKey))) {
        return error(403, "denied");
      }

      const { comments } = await commentsFor(number, "supplement_comments");
      const marked = comments.filter(
        (comment) => maintainerIdSet.has(comment.user?.id) && comment.body?.startsWith(SUPPLEMENT_PREFIX),
      );
      const duplicate = marked.find(
        (comment) => comment.body.startsWith(`${SUPPLEMENT_PREFIX}request=${payload.requestId} -->`),
      );
      if (duplicate) {
        return json(200, { number, commentId: commentId(duplicate, "supplement_comments"), duplicate: true });
      }

      const at = now();
      const recent = new Map();
      for (const comment of marked) {
        const time = commentTime(comment.created_at, "supplement_comments");
        if (time > at - DAY) recent.set(commentId(comment, "supplement_comments"), time);
      }
      if (recent.size >= 6) {
        return limited(Math.max(1, Math.ceil((Math.min(...recent.values()) + DAY - at) / 1000)));
      }

      const address = reserveSupplementAddress(key, now());
      if (address.retry) return limited(address.retry);
      const global = reserveSupplementGlobal("global", now());
      if (global.retry) {
        address.release();
        return limited(global.retry);
      }
      const imageUpload = payload.images.length ? reserveImageUploadAddress(key, now()) : null;
      if (imageUpload?.retry) {
        address.release();
        global.release();
        return limited(imageUpload.retry);
      }

      let uploadedKeys = [];
      try {
        const uploaded = payload.images.length
          ? await uploadImages(payload.images, at)
          : { keys: [], urls: [] };
        uploadedKeys = uploaded.keys;
        const { data: comment, status: createdStatus } = await githubJson(
          "supplement_create", issueURL(number) + "/comments", "POST", supplementContent(payload, uploaded.urls),
        );
        const id = commentId(comment, "supplement_create", createdStatus);
        replyCache.delete(number);
        return json(201, { number, commentId: id, duplicate: false });
      } catch (failure) {
        if (failure instanceof RelayError && (
          failure.stage === "image_quota"
          || failure.stage === "image_upload"
          || isDefiniteGithubRejection(failure)
        )) {
          address.release();
          global.release();
          imageUpload?.release();
          await deleteImages(uploadedKeys);
        }
        throw failure;
      }
    } finally {
      unlock();
      if (supplementLocks.get(number) === current) supplementLocks.delete(number);
    }
  }

  const allowedPostRoutes = new Set([
    "/feedback",
    "/feedback/with-images",
    "/feedback/replies",
    "/feedback/supplement",
    "/feedback/supplement/with-images",
  ]);

  return async (request, info, context = {}) => {
    let isImageRoute = false;
    try {
      const path = new URL(request.url).pathname;
      if (path.startsWith(IMAGE_ROUTE_PREFIX)) {
        isImageRoute = true;
        return await serveImage(request, info, path.slice(IMAGE_ROUTE_PREFIX.length), context);
      }
      if (path === "/health") {
        return request.method === "GET" ? json(200, { ok: true }) : error(405, "invalid", { Allow: "GET" });
      }
      if (!allowedPostRoutes.has(path)) return error(404, "invalid");
      if (request.method !== "POST") return error(405, "invalid", { Allow: "POST" });

      const { payload, failure } = await readPayload(request, path);
      if (failure) return failure;
      if (path === "/feedback/replies") {
        const paused = pauseSeconds();
        if (paused) return error(503, "unavailable", { "Retry-After": String(paused) });
        return await replies(payload, info);
      }
      if (disabled || typeof token !== "string" || !token) return error(503, "disabled");
      if (payload.images.length && (imagesDisabled || !imageStore || typeof imageStore.put !== "function" || !validImageOrigin)) {
        return error(503, "images_unavailable");
      }
      const paused = pauseSeconds();
      if (paused) return error(503, "unavailable", { "Retry-After": String(paused) });

      if (path === "/feedback/supplement" || path === "/feedback/supplement/with-images") {
        return await supplement(payload, info);
      }
      return await createIssue(payload, info);
    } catch (failure) {
      logFailure(failure);
      if (failure instanceof RelayError && failure.stage === "image_quota") {
        return error(503, "images_unavailable");
      }
      let paused = 0;
      try {
        if (!isImageRoute) paused = pauseSeconds();
      } catch {
        // 保持异常返回值脱敏。
      }
      if (paused) return error(503, "unavailable", { "Retry-After": String(paused) });
      const response = error(502, "unavailable");
      if (isImageRoute) response.headers.set("X-Content-Type-Options", "nosniff");
      return response;
    }
  };
}
