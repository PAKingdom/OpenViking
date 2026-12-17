import { request } from "@openviking/magpie-plugin/http.mjs";
import {
  buildContextSearchBody,
  selectRecallContent,
} from "@openviking/magpie-plugin/shared/recall-core.mjs";
import {
  describeConversation,
  memoryBlock,
  replayContext,
} from "@openviking/magpie-plugin/conversation.mjs";
import { exclude } from "./quality.mjs";

export function recallConfig(env, ctx) {
  const baseUrl = env.OV_QUALITY_URL,
    apiKey = env.OV_QUALITY_API_KEY,
    peerId = ctx.options.peerId;
  if (
    typeof baseUrl !== "string" ||
    !/^http:\/\/(127\.0\.0\.1|host\.docker\.internal):21933$/.test(baseUrl) ||
    typeof apiKey !== "string" ||
    !apiKey.trim() ||
    typeof peerId !== "string" ||
    !/^[-a-zA-Z0-9_.]{1,128}$/.test(peerId)
  )
    return null;
  return {
    baseUrl,
    apiKey,
    peerId,
    timeoutMs: Math.min(
      2000,
      Math.max(100, (Number(ctx.options.gatewayTimeoutMs) || 1000) - 250),
    ),
    recallPeerScope: "actor",
    recallMaxTokensConfigured: true,
    recallMaxTokens: 800,
  };
}
export function canRecall(user, body, ctx) {
  const opts = ctx.options;
  return (
    opts.autoRecall === true &&
    Array.isArray(opts.recallModels) &&
    typeof body.model === "string" &&
    opts.recallModels.includes(body.model) &&
    (!ctx.model || body.model === ctx.model) &&
    typeof user === "string" &&
    user.length <= 4096 &&
    !user.normalize("NFKC").includes("#不召回") &&
    !exclude(user, opts)
  );
}
// Called only after prepare() checked the authenticated gateway key and agent.
export async function recall(body, ctx, req, env = process.env) {
  if (!canRecall(req.user, body, ctx)) return;
  const cfg = recallConfig(env, ctx);
  if (!cfg) {
    ctx.report?.("unbound", 0);
    return;
  }
  try {
    const result = await request(cfg, "/api/v1/search/search", {
      body: {
        ...buildContextSearchBody(cfg),
        query: req.user,
        query_expansion: "off",
        rewrite: "off",
      },
      signal: ctx.signal,
    });
    const content = selectRecallContent(result);
    if (!content || content.length > 8000 || exclude(content, ctx.options)) {
      ctx.report?.("empty", 0);
      return;
    }
    const c = describeConversation(body, ctx.protocol);
    const block = memoryBlock(content);
    const next = replayContext(body, ctx.protocol, c, {
      [c.anchors[c.latest]]: { block },
    });
    if (next) ctx.report?.("ready", Buffer.byteLength(block));
    return next;
  } catch {
    ctx.report?.("unavailable", 0);
  }
}
// Native hooks do not provide a reliable model id. Admission is by explicitly trusted client.
export async function lookupNative(query, options, env) {
  const cfg = recallConfig(env, { options });
  if (!cfg) return "";
  try {
    const result = await request(cfg, "/api/v1/search/search", {
      body: {
        ...buildContextSearchBody(cfg),
        query,
        query_expansion: "off",
        rewrite: "off",
      },
    });
    const content = selectRecallContent(result);
    return content && content.length <= 8000 && !exclude(content, options)
      ? memoryBlock(content)
      : "";
  } catch {
    return "";
  }
}
