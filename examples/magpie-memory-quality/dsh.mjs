import { deliver } from "./client.mjs";

export function apply(ctx) {
  setup(ctx);
}

function text(message) {
  if (!Array.isArray(message?.content)) return "";
  return message.content
    .filter((part) => part?.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("\n").trim();
}

function answer(data, turn) {
  const message = data?.message;
  if (data?.turn !== turn || data.interrupted || message?.role !== "assistant") return "";
  if (!Array.isArray(message.content) || message.content.some((p) => p?.type === "tool-call")) return "";
  // DSH packs deltas, but preserves the finish as a raw chunk record.
  const last = Array.isArray(data.stream) && data.stream.at(-1);
  if (last?.type !== "chunk" || last.chunk?.type !== "finish" || last.chunk.reason?.kind !== "stop") return "";
  return text(message);
}

export function setup(ctx, send = deliver) {
  const turns = new WeakMap();
  const pending = new WeakMap();
  ctx.on("session/event", (session, { type, data, seq }) => {
    if (typeof session?.id !== "string" || !session.id.trim() || session.header?.origin === "subagent") return;
    if (!Number.isSafeInteger(seq) || seq < 0) {
      turns.delete(session);
      return;
    }
    if (type === "turn/start") {
      turns.delete(session);
      if (Number.isSafeInteger(data?.turn) && data.turn >= 0)
        turns.set(session, { turn: data.turn, seq });
      return;
    }
    const current = turns.get(session);
    if (!current) return;
    if (seq !== current.seq + 1) {
      turns.delete(session);
      return;
    }
    current.seq = seq;
    if (type === "user/message" && data?.role === "user" && data.source?.kind === "user") {
      current.answer = "";
      current.user = [current.user, text(data)].filter(Boolean).join("\n\n");
    }
    if (["step/start", "assistant/attempt", "tool/call", "tool/result"].includes(type)) current.answer = "";
    if (type === "assistant/message") current.answer = answer(data, current.turn);
    if (type !== "turn/end") return;
    turns.delete(session);
    if (data?.turn !== current.turn || data.reason?.kind !== "completed" || !current.user || !current.answer) return;
    // DSH sequences are zero-based. Replaying an event must keep its revision.
    if (seq === Number.MAX_SAFE_INTEGER) return;
    const revision = seq + 1;
    const turn = {
      agent: "dsh", session: session.id, slot: String(current.turn), revision,
      user: current.user, answer: current.answer, provisional: true,
    };
    const previous = pending.get(session) ?? Promise.resolve();
    pending.set(session, previous.then(() => send(turn)).catch(() => {
      // Never pass transport errors or conversation text to the host.
      ctx.logger?.warn?.("[magpie-quality:dsh] capture delivery failed");
    }));
  });
  ctx.on("session/flush", async (session) => {
    await pending.get(session);
  });
}