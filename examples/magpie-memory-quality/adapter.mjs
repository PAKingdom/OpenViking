import { createHash } from "node:crypto";
import { record } from "./quality.mjs";
import {
  captureMessages,
  completedReply,
  rejectedReply,
} from "@openviking/magpie-plugin/capture-messages.mjs";
import {
  describeConversation,
  isAuxiliaryRequest,
} from "@openviking/magpie-plugin/conversation.mjs";

export function fromTurns(db, meta, turns) {
  const start = turns.findLastIndex(
    (m) => m.role === "user" && !m.payload?.tool_call_id,
  );
  const user = turns[start]?.content;
  const answer = turns
    .slice(start + 1)
    .filter((m) => m.role === "assistant")
    .map((m) => m.content)
    .join("\n");
  return record(db, {
    ...meta,
    user,
    answer,
    interrupted: !!meta.interrupted || turns.at(-1)?.role !== "assistant",
  });
}
const text = (m) =>
  m?.parts
    .filter((p) => p.type === "text")
    .map((p) => p.text)
    .join("\n");
export function prepare(body, ctx, revision) {
  const { options = {}, key, agent, session, protocol } = ctx;
  if (
    !session?.trim() ||
    !agent ||
    !key?.id ||
    !Array.isArray(options.agents) ||
    !options.agents.includes(agent) ||
    !Array.isArray(options.keyIds) ||
    !options.keyIds.includes(key.id) ||
    !["magpie-key", "gateway-key"].includes(ctx.origin) ||
    isAuxiliaryRequest(body, ctx)
  )
    return null;
  const { nativeAgents = [], excludedModels = [] } = options;
  if (
    !Array.isArray(nativeAgents) ||
    nativeAgents.includes(agent) ||
    !Array.isArray(excludedModels) ||
    excludedModels.includes(body.model) ||
    excludedModels.includes(ctx.model) ||
    [body.model, ctx.model].some((m) =>
      /^group\/ov-(memory|embedding)$/i.test(m),
    )
  )
    return null;
  const c = describeConversation(body, protocol);
  if (!c?.fresh) return null;
  const user = text(captureMessages([c.messages[c.latest]], protocol, {})?.[0]);
  if (!user) return null;
  return {
    scope:
      "gateway:" +
      createHash("sha256")
        .update(JSON.stringify([key.id, agent, ctx.cwd || ""]))
        .digest("hex"),
    session,
    slot: String(c.users.length),
    agent,
    revision,
    user,
    provisional: true,
  };
}
export function finish(db, req, reply, ctx) {
  const protocol = ctx.protocol;
  const rejected =
    rejectedReply(reply, ctx) ||
    Boolean(reply?.choices?.[0]?.message?.refusal) ||
    Boolean(
      reply?.output?.some?.((x) =>
        x.content?.some?.((p) => p.type === "refusal"),
      ),
    );
  const final = ctx.success && completedReply(reply, protocol);
  const answer = final
    ? captureMessages(final, protocol, {})
        ?.filter((m) => m.role === "assistant")
        .map(text)
        .join("\n")
    : "";
  return record(db, { ...req, answer, rejected }, Date.now(), ctx.options);
}
export function gateway(db, body, reply, ctx, revision) {
  const req = prepare(body, ctx, revision);
  return req ? finish(db, req, reply, ctx) : { reason: "excluded" };
}
