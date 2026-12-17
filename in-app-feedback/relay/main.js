// Deno Deploy 入口（纯文字提交、回复轮询与幂等补充备线；导入模块时不启动服务）。
import { createHandler } from "./handler.js";

if (typeof Deno !== "undefined" && import.meta.main) {
  const rawMaintainers = Deno.env.get("FEEDBACK_MAINTAINER_IDS");
  const maintainerIds = typeof rawMaintainers === "string" && rawMaintainers.trim()
    ? rawMaintainers.split(/[\s,;]+/).map((s) => Number(s.trim())).filter((n) => Number.isSafeInteger(n) && n > 0)
    : undefined;

  const handler = createHandler({
    token: Deno.env.get("FEEDBACK_GITHUB_TOKEN")?.trim(),
    repo: Deno.env.get("FEEDBACK_REPO")?.trim() || undefined,
    feedbackLabel: Deno.env.get("FEEDBACK_LABEL")?.trim() || undefined,
    ...(maintainerIds?.length ? { maintainerIds } : {}),
    disabled: Deno.env.get("FEEDBACK_DISABLED") === "1",
    addressCreateLimit: 10,
    globalHourLimit: 80,
    globalDayLimit: 600,
    replyReadAddressLimit: 60,
  });
  Deno.serve((request, info) => handler(request, info.remoteAddr?.hostname));
}
