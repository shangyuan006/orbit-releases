import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createHandler, DEFAULT_CATEGORIES } from "../handler.js";
import worker from "../worker.js";

const VALID_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);

const VALID_JPEG = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46,
  0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0xff, 0xd9,
]);

const VALID_WEBP = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00,
  0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

function b64(bytes) {
  return Buffer.from(bytes).toString("base64");
}

function makeReplyKey() {
  return randomBytes(32).toString("base64url");
}

function expectedMarkerHash(replyKey) {
  return createHash("sha256")
    .update("orbit/feedback/reply/v1\0" + replyKey, "utf8")
    .digest("hex");
}

function makeMemoryR2({ simulateFirstCasConflict = false } = {}) {
  const objects = new Map();
  let seq = 1;
  let conflictedOnce = false;
  return {
    objects,
    async get(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        body: new Uint8Array(entry.bytes),
        size: entry.bytes.byteLength,
        etag: entry.etag,
        httpEtag: `"${entry.etag}"`,
        async text() {
          return new TextDecoder().decode(entry.bytes);
        },
        async arrayBuffer() {
          return entry.bytes.slice().buffer;
        },
      };
    },
    async head(key) {
      const entry = objects.get(key);
      if (!entry) return null;
      return {
        size: entry.bytes.byteLength,
        etag: entry.etag,
        httpEtag: `"${entry.etag}"`,
      };
    },
    async put(key, value, options = {}) {
      const current = objects.get(key);
      if (options.onlyIf?.etagDoesNotMatch === "*" && current) return null;
      if (options.onlyIf?.etagMatches !== undefined) {
        if (!current || current.etag !== options.onlyIf.etagMatches) return null;
        if (simulateFirstCasConflict && !conflictedOnce) {
          conflictedOnce = true;
          return null;
        }
      }
      const bytes = value instanceof Uint8Array
        ? new Uint8Array(value)
        : new Uint8Array(await new Response(value).arrayBuffer());
      const etag = `etag-${seq++}`;
      objects.set(key, { bytes, etag, httpMetadata: options.httpMetadata || {} });
      return { etag, httpEtag: `"${etag}"` };
    },
    async delete(key) {
      objects.delete(key);
    },
  };
}

function jsonRequest(path, body, method = "POST", headers = {}) {
  return new Request(`https://relay.example${path}`, {
    method,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
    body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body),
  });
}

function makeGitHubMock(initialIssues = []) {
  const issues = new Map();
  const comments = new Map();
  let nextIssue = 100;
  let nextComment = 1000;
  const calls = [];
  let forceCreateStatus = null;
  let forceNextResponse = null;

  for (const item of initialIssues) {
    issues.set(item.number, { ...item });
    comments.set(item.number, [...(item.commentList || [])]);
  }

  const fetch = async (url, init = {}) => {
    calls.push({ url, method: init.method || "GET", headers: init.headers || {}, body: init.body });
    if (forceNextResponse) {
      const next = forceNextResponse;
      forceNextResponse = null;
      return next;
    }

    const parsed = new URL(url);
    if (parsed.pathname === "/search/issues") {
      return new Response(JSON.stringify({ total_count: 0, incomplete_results: false }), {
        status: 200,
        headers: { "content-type": "application/json", "x-ratelimit-remaining": "4900" },
      });
    }

    if (parsed.pathname === "/repos/shangyuan006/orbit-releases/issues" && init.method === "POST") {
      if (forceCreateStatus !== null) {
        const st = forceCreateStatus;
        forceCreateStatus = null;
        return new Response(JSON.stringify({ message: "forced" }), { status: st });
      }
      const payload = JSON.parse(init.body);
      const number = nextIssue++;
      issues.set(number, {
        number,
        title: payload.title,
        body: payload.body,
        labels: payload.labels.map((name) => ({ name })),
        state: "open",
        locked: false,
        comments: 0,
      });
      comments.set(number, []);
      return new Response(JSON.stringify({ number }), {
        status: 201,
        headers: { "content-type": "application/json", "x-ratelimit-remaining": "4900" },
      });
    }

    const issueMatch = /^\/repos\/shangyuan006\/orbit-releases\/issues\/(\d+)$/.exec(parsed.pathname);
    if (issueMatch) {
      const num = Number(issueMatch[1]);
      const issue = issues.get(num);
      if (!issue) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      if (init.headers?.["If-None-Match"] === `W/"issue-${num}-v1"`) {
        return new Response(null, { status: 304, headers: { etag: `W/"issue-${num}-v1"`, "x-ratelimit-remaining": "4900" } });
      }
      return new Response(JSON.stringify(issue), {
        status: 200,
        headers: { etag: `W/"issue-${num}-v1"`, "content-type": "application/json", "x-ratelimit-remaining": "4900" },
      });
    }

    const commentsMatch = /^\/repos\/shangyuan006\/orbit-releases\/issues\/(\d+)\/comments$/.exec(parsed.pathname);
    if (commentsMatch) {
      const num = Number(commentsMatch[1]);
      if (!issues.has(num)) return new Response(JSON.stringify({ message: "Not Found" }), { status: 404 });
      if (init.method === "POST") {
        const payload = JSON.parse(init.body);
        const id = nextComment++;
        const comment = {
          id,
          body: payload.body,
          user: { id: 86616346 },
          created_at: "2026-12-17T12:00:00Z",
          updated_at: "2026-12-17T12:00:00Z",
        };
        comments.get(num).push(comment);
        issues.get(num).comments++;
        return new Response(JSON.stringify(comment), {
          status: 201,
          headers: { "content-type": "application/json", "x-ratelimit-remaining": "4900" },
        });
      }
      return new Response(JSON.stringify(comments.get(num)), {
        status: 200,
        headers: { etag: `W/"comments-${num}-v1"`, "content-type": "application/json", "x-ratelimit-remaining": "4900" },
      });
    }

    throw new Error(`Unhandled mock URL: ${url}`);
  };

  return {
    issues,
    comments,
    calls,
    fetch,
    setForceCreateStatus(code) { forceCreateStatus = code; },
    setForceNextResponse(resp) { forceNextResponse = resp; },
  };
}

test("导出默认分类与基础路由/方法校验", async () => {
  assert.deepEqual(Object.keys(DEFAULT_CATEGORIES), ["connection", "chat", "console", "ui", "other"]);
  const handler = createHandler({ token: "test-relay-token" });

  const health = await handler(new Request("https://relay.example/health"));
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });

  const wrongHealthMethod = await handler(new Request("https://relay.example/health", { method: "POST" }));
  assert.equal(wrongHealthMethod.status, 405);
  assert.equal(wrongHealthMethod.headers.get("Allow"), "GET");

  const notFound = await handler(new Request("https://relay.example/unknown", { method: "POST" }));
  assert.equal(notFound.status, 404);

  const wrongPostMethod = await handler(new Request("https://relay.example/feedback", { method: "GET" }));
  assert.equal(wrongPostMethod.status, 405);
  assert.equal(wrongPostMethod.headers.get("Allow"), "POST");
});

test("输入严格校验与流式字节超限拦截", async () => {
  const gh = makeGitHubMock();
  const handler = createHandler({ token: "test-relay-token", fetch: gh.fetch });

  const badMime = await handler(new Request("https://relay.example/feedback", {
    method: "POST",
    headers: { "content-type": "text/plain" },
    body: "{}",
  }));
  assert.equal(badMime.status, 400);

  const badLength = await handler(jsonRequest("/feedback", {
    schema: 1, category: "chat", description: "测试描述内容至少五字", diagnostics: null, appVersion: "2.4.0",
  }, "POST", { "content-length": "40000" }));
  assert.equal(badLength.status, 413);

  const streamTooLarge = await handler(jsonRequest("/feedback", {
    schema: 1, category: "chat", description: "A".repeat(35000), diagnostics: null, appVersion: "2.4.0",
  }));
  assert.equal(streamTooLarge.status, 413);

  const extraField = await handler(jsonRequest("/feedback", {
    schema: 1, category: "chat", description: "正常描述长度足够", diagnostics: null, appVersion: "2.4.0", extra: 1,
  }));
  assert.equal(extraField.status, 400);

  const badKey = await handler(jsonRequest("/feedback", {
    schema: 2, category: "chat", description: "正常描述长度足够", diagnostics: null, appVersion: "2.4.0",
    replyKey: "A".repeat(42) + "B", // 末位包含非零填充位（非 canonical base64url）
  }));
  assert.equal(badKey.status, 400);

  assert.equal(gh.calls.length, 0);
});

test("Schema 2 创建（含 +build 版本号、标题转义、动态围栏与凭证摘要）", async () => {
  const gh = makeGitHubMock();
  const handler = createHandler({ token: "test-relay-token", fetch: gh.fetch });
  const replyKey = makeReplyKey();

  const res = await handler(jsonRequest("/feedback", {
    schema: 2,
    category: "connection",
    description: "@bot #123 首行测试\n```\n伪造代码块结束\n```",
    diagnostics: "Orbit 2.4.0+92\nNoise NK ok",
    appVersion: "2.4.0+92",
    replyKey,
  }), "203.0.113.10");

  assert.equal(res.status, 201);
  const body = await res.json();
  assert.equal(body.number, 100);
  assert.equal(body.url, "https://github.com/shangyuan006/orbit-releases/issues/100");
  assert.equal(body.replyAccess, true);

  const created = gh.issues.get(100);
  assert.equal(created.title, "[程序内反馈] 连接与保活：＠bot ＃123 首行测试");
  assert.match(created.body, /````\n@bot #123 首行测试/);
  assert.ok(created.body.endsWith(`<!-- orbit-feedback-reply:v1 sha256=${expectedMarkerHash(replyKey)} -->`));
});

test("截图托管：魔数校验、CAS 月配额、422 回滚删图与安全访问", async () => {
  const gh = makeGitHubMock();
  const r2 = makeMemoryR2({ simulateFirstCasConflict: true });

  // 未配置 imageBaseUrl 时必须返回 503 images_unavailable
  const noOriginHandler = createHandler({ token: "test-relay-token", fetch: gh.fetch, imageStore: r2 });
  const blockedNoOrigin = await noOriginHandler(jsonRequest("/feedback/with-images", {
    schema: 1, category: "ui", description: "截图无法上传测试", diagnostics: null, appVersion: "2.4.0",
    images: [{ mime: "image/png", data: b64(VALID_PNG) }],
  }));
  assert.equal(blockedNoOrigin.status, 503);
  assert.deepEqual(await blockedNoOrigin.json(), { error: "images_unavailable" });

  let nowMs = Date.UTC(2026, 11, 17, 12, 0, 0);
  const handler = createHandler({
    token: "test-relay-token",
    fetch: gh.fetch,
    now: () => nowMs,
    imageStore: r2,
    imageBaseUrl: "https://fb.example.com",
    monthlyImageCountLimit: 3,
  });

  // 伪造 PNG 魔数必须被拒绝
  const fakePng = await handler(jsonRequest("/feedback/with-images", {
    schema: 1, category: "ui", description: "伪造图片字节测试", diagnostics: null, appVersion: "2.4.0",
    images: [{ mime: "image/png", data: b64(Buffer.from("not-a-real-png-at-all-123456")) }],
  }), "198.51.100.1");
  assert.equal(fakePng.status, 400);

  // GitHub 返回 422 时，已上传的 R2 图片必须被回滚清理
  gh.setForceCreateStatus(422);
  const failedCreate = await handler(jsonRequest("/feedback/with-images", {
    schema: 1, category: "ui", description: "创建失败回滚删图测试", diagnostics: null, appVersion: "2.4.0",
    images: [{ mime: "image/jpeg", data: b64(VALID_JPEG) }],
  }), "198.51.100.1");
  assert.equal(failedCreate.status, 502);
  const imgKeysAfterRollback = [...r2.objects.keys()].filter((k) => k.startsWith("img/v1/"));
  assert.equal(imgKeysAfterRollback.length, 0);

  // 正常提交 PNG + WebP（触发一次 CAS 重试并成功）
  const okRes = await handler(jsonRequest("/feedback/with-images", {
    schema: 2, category: "ui", description: "正常多图反馈提交测试", diagnostics: null, appVersion: "2.4.0",
    replyKey: makeReplyKey(),
    images: [
      { mime: "image/png", data: b64(VALID_PNG) },
      { mime: "image/webp", data: b64(VALID_WEBP) },
    ],
  }), "198.51.100.2");
  assert.equal(okRes.status, 201);
  const issueBody = gh.issues.get(100).body;
  const imgMatches = [...issueBody.matchAll(/https:\/\/fb\.example\.com(\/images\/v1\/[^\)]+)/g)];
  assert.equal(imgMatches.length, 2);

  // 图片 GET / HEAD / 304 / LRU 缓存命中 / 安全头 / 非法路径
  const imgPath = imgMatches[0][1];
  const imgGet = await handler(new Request(`https://fb.example.com${imgPath}`), "198.51.100.3");
  assert.equal(imgGet.status, 200);
  assert.equal(imgGet.headers.get("Content-Type"), "image/png");
  assert.equal(imgGet.headers.get("Content-Security-Policy"), "default-src 'none'; sandbox");
  assert.equal(imgGet.headers.get("X-Content-Type-Options"), "nosniff");
  assert.deepEqual(new Uint8Array(await imgGet.arrayBuffer()), VALID_PNG);

  // 再次读取同一图片应命中 Isolate 内存缓存，不再调用 r2.get
  const origGet = r2.get.bind(r2);
  let r2GetCalls = 0;
  r2.get = async (k) => { r2GetCalls++; return origGet(k); };
  const imgCachedGet = await handler(new Request(`https://fb.example.com${imgPath}`), "198.51.100.3");
  assert.equal(imgCachedGet.status, 200);
  assert.equal(r2GetCalls, 0);
  r2.get = origGet;

  const imgHead = await handler(new Request(`https://fb.example.com${imgPath}`, { method: "HEAD" }), "198.51.100.3");
  assert.equal(imgHead.status, 200);
  assert.equal((await imgHead.arrayBuffer()).byteLength, 0);

  const img304 = await handler(new Request(`https://fb.example.com${imgPath}`, {
    headers: { "if-none-match": imgGet.headers.get("ETag") },
  }), "198.51.100.3");
  assert.equal(img304.status, 304);

  const badImgPath = await handler(new Request("https://fb.example.com/images/v1/../secret.png"));
  assert.equal(badImgPath.status, 404);

  // 超过月度图片总配额（前面预占了 1 + 2 = 3 张，已满）
  const overQuota = await handler(jsonRequest("/feedback/with-images", {
    schema: 1, category: "ui", description: "超出月度配额测试", diagnostics: null, appVersion: "2.4.0",
    images: [{ mime: "image/png", data: b64(VALID_PNG) }],
  }), "198.51.100.4");
  assert.equal(overQuota.status, 503);
  assert.deepEqual(await overQuota.json(), { error: "images_unavailable" });
});

test("批量回复拉取：过滤作者、合并重复单 canonical、水位与读取预算", async () => {
  const key = makeReplyKey();
  const gh = makeGitHubMock([
    {
      number: 10,
      state: "closed",
      locked: false,
      comments: 3,
      labels: [{ name: "in-app-feedback" }],
      body: `desc\n<!-- orbit-feedback-reply:v1 sha256=${expectedMarkerHash(key)} -->`,
      commentList: [
        {
          id: 101, user: { id: 999999 },
          body: "无关路人评论应被忽略",
          created_at: "2026-12-17T01:00:00Z", updated_at: "2026-12-17T01:00:00Z",
        },
        {
          id: 102, user: { id: 41898282 },
          body: "<!-- orbit-feedback-triage:v1 -->\n自动分诊：已收到。",
          created_at: "2026-12-17T02:00:00Z", updated_at: "2026-12-17T02:00:00Z",
        },
        {
          id: 103, user: { id: 86616346 },
          body: "<!-- orbit-feedback-supplement:v1 request=11111111-1111-4111-8111-111111111111 -->\n用户补充自身不回显",
          created_at: "2026-12-17T03:00:00Z", updated_at: "2026-12-17T03:00:00Z",
        },
        {
          id: 104, user: { id: 86616346 },
          body: "```\n<!-- orbit-feedback-canonical: 999 -->\n```\n<!-- orbit-feedback-canonical: 20 -->\n此单合并到主单处理。",
          created_at: "2026-12-17T04:00:00Z", updated_at: "2026-12-17T04:00:00Z",
        },
      ],
    },
    {
      number: 20,
      state: "open",
      locked: false,
      comments: 1,
      labels: [],
      body: "主单",
      commentList: [
        {
          id: 201, user: { id: 86616346 },
          body: "主单维护者回复：v2.5.0 已修复。",
          created_at: "2026-12-17T05:00:00Z", updated_at: "2026-12-17T05:00:00Z",
        },
      ],
    },
    {
      number: 30,
      state: "open",
      locked: false,
      comments: 0,
      labels: [], // 缺少反馈标签 -> unavailable
      body: "普通 issue",
      commentList: [],
    },
  ]);

  let nowMs = Date.UTC(2026, 11, 17, 6, 0, 0);
  const handler = createHandler({ token: "test-relay-token", fetch: gh.fetch, now: () => nowMs, replyReadBudget: 10 });

  const res = await handler(jsonRequest("/feedback/replies", { schema: 1, numbers: [10, 30, 999] }), "192.0.2.1");
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.items.length, 3);

  const item10 = data.items[0];
  assert.equal(item10.status, "ok");
  assert.equal(item10.state, "open"); // 由已合并的 open 主单 #20 决定状态
  assert.equal(item10.canSupplement, false);
  assert.deepEqual(item10.comments.map((c) => [c.id, c.author, c.text]), [
    ["102", "automation", "自动分诊：已收到。"],
    ["104", "maintainer", "```\n<!-- orbit-feedback-canonical: 999 -->\n```\n此单合并到主单处理。"],
    ["201", "maintainer", "主单维护者回复：v2.5.0 已修复。"],
  ]);

  assert.deepEqual(data.items[1], { number: 30, status: "unavailable" });
  assert.deepEqual(data.items[2], { number: 999, status: "unavailable" });

  // 10 分钟内命中缓存，不产生新增上游请求
  const callsBeforeCache = gh.calls.length;
  const cachedRes = await handler(jsonRequest("/feedback/replies", { schema: 1, numbers: [10] }), "192.0.2.1");
  assert.equal(cachedRes.status, 200);
  assert.equal(gh.calls.length, callsBeforeCache);

  // 水位 < 1000 后，未缓存条目返回 error，已缓存条目仍可返回
  gh.setForceNextResponse(new Response(JSON.stringify({ message: "Not Found" }), {
    status: 404,
    headers: { "x-ratelimit-remaining": "500", "x-ratelimit-reset": String(Math.floor((nowMs + 1800000) / 1000)) },
  }));
  const triggerWm = await handler(jsonRequest("/feedback/replies", { schema: 1, numbers: [405] }), "192.0.2.1");
  assert.equal((await triggerWm.json()).items[0].status, "unavailable");

  const watermarkRes = await handler(jsonRequest("/feedback/replies", { schema: 1, numbers: [10, 404] }), "192.0.2.1");
  const wmData = await watermarkRes.json();
  assert.equal(wmData.items[0].status, "ok");
  assert.equal(wmData.items[1].status, "error");

  // 读取预算耗尽后，仅阻止未命中的新上游请求
  const budgetHandler = createHandler({ token: "test-relay-token", fetch: gh.fetch, now: () => nowMs, replyReadBudget: 1 });
  const budgetRes = await budgetHandler(jsonRequest("/feedback/replies", { schema: 1, numbers: [10] }), "192.0.2.2");
  const bItem = (await budgetRes.json()).items[0];
  assert.equal(bItem.status, "error");
});

test("幂等补充：密钥验证、防伪造标记、重复 requestId 与 6 次/24h 上限", async () => {
  const key = makeReplyKey();
  const wrongKey = makeReplyKey();
  const r2 = makeMemoryR2();
  const gh = makeGitHubMock([
    {
      number: 50,
      state: "open",
      locked: false,
      comments: 1,
      labels: [{ name: "in-app-feedback" }],
      body: `问题描述\n<!-- orbit-feedback-reply:v1 sha256=${expectedMarkerHash(wrongKey)} -->\n尾部文字破坏末行位置`,
      commentList: [],
    },
    {
      number: 51,
      state: "open",
      locked: false,
      comments: 1,
      labels: [{ name: "in-app-feedback" }],
      body: `问题描述\n<!-- 请勿删除 -->\n<!-- orbit-feedback-reply:v1 sha256=${expectedMarkerHash(key)} -->`,
      commentList: [],
    },
    {
      number: 52,
      state: "closed",
      locked: false,
      comments: 1,
      labels: [{ name: "in-app-feedback" }],
      body: `已关闭单\n<!-- orbit-feedback-reply:v1 sha256=${expectedMarkerHash(key)} -->`,
      commentList: [],
    },
  ]);

  let nowMs = Date.UTC(2026, 11, 17, 8, 0, 0);
  const handler = createHandler({
    token: "test-relay-token",
    fetch: gh.fetch,
    now: () => nowMs,
    imageStore: r2,
    imageBaseUrl: "https://fb.example.com",
  });

  // 伪造在正文中间的凭证摘要必须返回 403
  const fakeMarkerRes = await handler(jsonRequest("/feedback/supplement", {
    schema: 1, number: 50, replyKey: wrongKey,
    requestId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    description: "尝试用伪造位置摘要补充", diagnostics: null, appVersion: "2.4.0",
  }), "198.51.100.10");
  assert.equal(fakeMarkerRes.status, 403);

  // 错误密钥返回 403
  const badSecretRes = await handler(jsonRequest("/feedback/supplement", {
    schema: 1, number: 51, replyKey: wrongKey,
    requestId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    description: "使用错误密钥补充", diagnostics: null, appVersion: "2.4.0",
  }), "198.51.100.10");
  assert.equal(badSecretRes.status, 403);

  // 已关闭 Issue 返回 409
  const closedRes = await handler(jsonRequest("/feedback/supplement", {
    schema: 1, number: 52, replyKey: key,
    requestId: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
    description: "对已关闭单尝试补充", diagnostics: null, appVersion: "2.4.0",
  }), "198.51.100.10");
  assert.equal(closedRes.status, 409);

  // 正常带图补充 + 幂等重试去重
  const reqId = "12345678-1234-4234-8234-123456789abc";
  const supOk = await handler(jsonRequest("/feedback/supplement/with-images", {
    schema: 1, number: 51, replyKey: key, requestId: reqId,
    description: "补充最新截图与日志", diagnostics: "log line", appVersion: "2.4.0",
    images: [{ mime: "image/png", data: b64(VALID_PNG) }],
  }), "198.51.100.10");
  assert.equal(supOk.status, 201);
  const supData = await supOk.json();
  assert.equal(supData.duplicate, false);

  const supDup = await handler(jsonRequest("/feedback/supplement", {
    schema: 1, number: 51, replyKey: key, requestId: reqId,
    description: "补充最新截图与日志", diagnostics: "log line", appVersion: "2.4.0",
  }), "198.51.100.10");
  assert.equal(supDup.status, 200);
  const dupData = await supDup.json();
  assert.equal(dupData.duplicate, true);
  assert.equal(dupData.commentId, supData.commentId);

  // 同一 Issue 24h 内最多 6 条补充，第 7 条返回 429
  for (let i = 2; i <= 6; i++) {
    const r = await handler(jsonRequest("/feedback/supplement", {
      schema: 1, number: 51, replyKey: key,
      requestId: `0000000${i}-0000-4000-8000-00000000000${i}`,
      description: `第 ${i} 次补充描述文本`, diagnostics: null, appVersion: "2.4.0",
    }), "198.51.100.10");
    assert.equal(r.status, 201);
  }
  const seventh = await handler(jsonRequest("/feedback/supplement", {
    schema: 1, number: 51, replyKey: key,
    requestId: "00000007-0000-4000-8000-000000000007",
    description: "第 7 次应触发 24h 限额", diagnostics: null, appVersion: "2.4.0",
  }), "198.51.100.10");
  assert.equal(seventh.status, 429);
  assert.ok(Number(seventh.headers.get("Retry-After")) > 0);
});

test("熔断器、停用开关、脱敏日志与 Worker 入口集成", async () => {
  const logs = [];
  const gh = makeGitHubMock();
  const handler = createHandler({
    token: "test-secret-never-log",
    fetch: gh.fetch,
    log: (line) => logs.push(line),
    addressCreateLimit: 5,
  });

  // 上游返回 429 + Retry-After 触发熔断器
  gh.setForceNextResponse(new Response("rate limited", { status: 429, headers: { "retry-after": "120" } }));
  const firstFail = await handler(jsonRequest("/feedback", {
    schema: 1, category: "other", description: "触发上游熔断器测试", diagnostics: null, appVersion: "2.4.0",
  }), "203.0.113.55");
  assert.equal(firstFail.status, 503);
  assert.equal(firstFail.headers.get("Retry-After"), "120");

  // 熔断期间 /feedback/replies 立即拦截返回 503 且不发请求
  const callsBeforePaused = gh.calls.length;
  const pausedReplies = await handler(jsonRequest("/feedback/replies", { schema: 1, numbers: [1] }), "203.0.113.55");
  assert.equal(pausedReplies.status, 503);
  assert.equal(gh.calls.length, callsBeforePaused);

  // 确认脱敏日志不泄露 token、IP 或用户描述
  assert.ok(logs.every((entry) =>
    !entry.includes("test-secret-never-log")
    && !entry.includes("203.0.113.55")
    && !entry.includes("触发上游熔断器测试")));

  // disabled=true 时写入返回 503 disabled，但 /health 仍返回 200
  const disabledHandler = createHandler({ token: "test-relay-token", disabled: true, fetch: gh.fetch });
  assert.equal((await disabledHandler(new Request("https://relay.example/health"))).status, 200);
  const disabledPost = await disabledHandler(jsonRequest("/feedback", {
    schema: 1, category: "other", description: "停用开关拦截测试", diagnostics: null, appVersion: "2.4.0",
  }));
  assert.equal(disabledPost.status, 503);
  assert.deepEqual(await disabledPost.json(), { error: "disabled" });

  // 验证 worker.js 入口可读环境配置并正常响应 /health
  const workerHealth = await worker.fetch(
    new Request("https://feedback.example.com/health"),
    { FEEDBACK_REPO: "shangyuan006/orbit-releases", FEEDBACK_MAINTAINER_IDS: "86616346" },
    { waitUntil() {} },
  );
  assert.equal(workerHealth.status, 200);

  // 每地址每小时创建限流返回 429 + Retry-After
  const limitHandler = createHandler({ token: "test-relay-token", fetch: gh.fetch, addressCreateLimit: 1 });
  const c1 = await limitHandler(jsonRequest("/feedback", {
    schema: 1, category: "other", description: "第一次正常提交", diagnostics: null, appVersion: "2.4.0",
  }), "203.0.113.88");
  assert.equal(c1.status, 201);
  const c2 = await limitHandler(jsonRequest("/feedback", {
    schema: 1, category: "other", description: "第二次应触发限流", diagnostics: null, appVersion: "2.4.0",
  }), "203.0.113.88");
  assert.equal(c2.status, 429);
  assert.ok(Number(c2.headers.get("Retry-After")) > 0);

  // imagesDisabled=true 时带图投稿返回 503 images_unavailable
  const imgOff = createHandler({
    token: "test-relay-token", fetch: gh.fetch, imageStore: makeMemoryR2(),
    imageBaseUrl: "https://fb.example.com", imagesDisabled: true,
  });
  const offRes = await imgOff(jsonRequest("/feedback/with-images", {
    schema: 1, category: "ui", description: "图片总开关关闭测试", diagnostics: null, appVersion: "2.4.0",
    images: [{ mime: "image/png", data: b64(VALID_PNG) }],
  }));
  assert.equal(offRes.status, 503);
  assert.deepEqual(await offRes.json(), { error: "images_unavailable" });
});
