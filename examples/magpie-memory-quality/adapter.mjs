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
export function gateway(db, body, reply, ctx, revision) {
  const { options = {}, key, agent, session, protocol } = ctx;
  if (
    !session ||
    !Array.isArray(options.agents) ||
    !options.agents.includes(agent) ||
    !key?.id ||
    !Array.isArray(options.keyIds) ||
    !options.keyIds.includes(key.id) ||
    !["magpie-key", "gateway-key"].includes(ctx.origin) ||
    isAuxiliaryRequest(body, ctx)
  )
    return { reason: "excluded" };
  const c = describeConversation(body, protocol);
  if (!c?.fresh) return { reason: "ambiguous" };
  const user = text(captureMessages([c.messages[c.latest]], protocol, {})?.[0]);
  const rejected = rejectedReply(reply, ctx);
  const final = ctx.success && completedReply(reply, protocol);
  const answer = final
    ? text(captureMessages(final, protocol, {})?.at(-1))
    : "";
  // A derived position is provisional. Never publish it automatically.
  return record(db, {
    scope: JSON.stringify([key.id, agent, ctx.cwd || ""]),
    session,
    slot: String(c.users.length),
    agent,
    revision,
    user,
    answer,
    rejected,
  });
}
