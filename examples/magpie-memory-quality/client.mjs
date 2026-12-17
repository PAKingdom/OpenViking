import { sign } from "./sign.mjs";
import { createHash, randomUUID } from "node:crypto";
const agents = ["codex", "claude-code", "hermes", "dsh"];
async function exchange(turn, env, send, name) {
  const { OVQ_SCOPE: scope, OVQ_SIGN_KEY: key, OVQ_HUB_TOKEN: token } = env;
  if (
    !agents.includes(turn.agent) ||
    !scope?.trim() ||
    scope.length > 256 ||
    !token?.trim() ||
    !key ||
    key.length < 32
  )
    throw Error("missing client configuration");
  const args = sign({ ...turn, scope }, key);
  if (args.body.length > 65000) throw Error("oversize turn");
  const id = randomUUID();
  const res = await send("http://127.0.0.1:3425/mcp/magpie/hub", {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(5000),
    headers: {
      authorization: `Bearer ${token}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  if (!res.ok) throw Error("Hub unavailable");
  const data = await res.json();
  if (data.id !== id || data.error || data.result?.isError)
    throw Error("Hub rejected call");
  return JSON.parse(data.result.content[0].text);
}
export async function nativeRecall(
  agent,
  session,
  user,
  env = process.env,
  send = fetch,
) {
  if (
    env.OVQ_RECALL !== "1" ||
    typeof session !== "string" ||
    !session.trim() ||
    typeof user !== "string" ||
    !user.trim()
  )
    return "";
  const normalized = user.normalize("NFKC");
  if (normalized.includes("#临时会话")) user = "#临时会话";
  else if (user.length > 4096 || /#(?:不召回|不记忆|测试模式)/.test(normalized))
    return "";
  try {
    const { context } = await exchange(
      { agent, session, user, purpose: "recall-v1" },
      env,
      send,
      "ov-quality__recall_context",
    );
    return typeof context === "string" && context.length <= 8500 ? context : "";
  } catch {
    return "";
  }
}
export async function deliver(turn, env = process.env, send = fetch) {
  const { reason } = await exchange(
    turn,
    env,
    send,
    "ov-quality__capture_turn",
  );
  if (
    ![
      "pending",
      "duplicate",
      "stale",
      "conflict",
      "dismissed",
      "incomplete",
      "interrupted",
      "refusal",
      "filtered",
      "secret",
      "opt-out",
    ].includes(reason)
  )
    throw Error("capture not acknowledged");
  return reason;
}
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { decode as cx } from "../agent-hook-plugin/hosts/codex/decode.mjs";
import { decode as cc } from "../agent-hook-plugin/hosts/claude-code/decode.mjs";
import { decode as hermes } from "@openviking/hermes-plugin/decode.mjs";
async function transcript(file, base) {
  if (
    !base ||
    !path.isAbsolute(base) ||
    !path.isAbsolute(file) ||
    !file.endsWith(".jsonl")
  )
    throw Error("invalid path");
  const root = await fs.realpath(base),
    target = await fs.realpath(file),
    rel = path.relative(root, target);
  if (
    !rel ||
    rel.startsWith("..") ||
    path.isAbsolute(rel) ||
    !target.endsWith(".jsonl")
  )
    throw Error("outside transcript directory");
  const fd = await fs.open(target, "r");
  try {
    const stat = await fd.stat();
    if (!stat.isFile() || stat.size > 16 * 1024 * 1024)
      throw Error("unsupported transcript");
    return await fd.readFile("utf8");
  } finally {
    await fd.close();
  }
}
export async function decodeHook(agent, p, env = process.env) {
  const session = p.session_id;
  if (
    typeof session !== "string" ||
    !session.trim() ||
    session.length > 256 ||
    p.agent_transcript_path ||
    p.agent_id ||
    p.interrupted ||
    p.aborted
  )
    return null;
  let turns, slot, answer;
  if (agent === "hermes") {
    if (
      !Array.isArray(p.messages) ||
      p.messages.filter((m) => m?.role === "user").length !== 1 ||
      p.messages[0]?.role !== "user"
    )
      return null;
    const last = p.messages.at(-1);
    if (
      last?.role !== "assistant" ||
      last.tool_calls?.length ||
      last.refusal ||
      (last.finish_reason && !["stop", "end_turn"].includes(last.finish_reason))
    )
      return null;
    turns = hermes({ payload: p }).turns;
    answer = turns.at(-1)?.content;
    // Event IDs change on retry. Without history, conservatively coalesce identical inputs per session.
    slot =
      p.message_start ??
      (p.message_ids?.[0] ||
        "fallback:" +
          createHash("sha256")
            .update(JSON.stringify([session, turns[0]?.content]))
            .digest("hex"));
  } else if (["codex", "claude-code"].includes(agent)) {
    answer = p.last_assistant_message;
    if (
      p.hook_event_name !== "Stop" ||
      typeof answer !== "string" ||
      !answer.trim()
    )
      return null;
    const text = await transcript(p.transcript_path, env.OVQ_TRANSCRIPT_ROOT);
    let records;
    try {
      records = text
        .split("\n")
        .filter((x) => x.trim())
        .map((x) => JSON.parse(x));
    } catch {
      return null;
    }
    if (
      records.some(
        (r) =>
          !r ||
          (r.sessionId && r.sessionId !== session) ||
          (r.type === "session_meta" && r.payload?.id !== session),
      )
    )
      return null;
    let segment = text;
    if (agent === "codex") {
      const last = records.findLastIndex((r) => r.type === "turn_context");
      if (last >= 0) {
        const id = records[last].payload?.turn_id;
        if (p.turn_id && id !== p.turn_id) return null;
        const latest = records.slice(last);
        if (
          !latest.some(
            (r) =>
              r.payload?.role === "user" || r.payload?.type === "user_message",
          )
        )
          return null;
        segment = latest.map((r) => JSON.stringify(r)).join("\n");
        slot = id || records.filter((r) => r.type === "turn_context").length;
      }
    }
    turns = (agent === "codex" ? cx : cc)({
      text: segment,
      payload: p,
      cfg: {},
    }).turns;
    slot ??= p.turn_id || String(turns.filter(human).length);
  } else return null;
  const user = turns.findLast(human)?.content;
  if (!user || !answer?.trim() || slot == null) return null;
  return {
    agent,
    session,
    slot: String(slot),
    revision: Date.now(),
    user,
    answer,
    provisional: true,
  };
}
export async function promptOutput(agent, p, lookup = nativeRecall) {
  if (
    p.agent_id ||
    p.agent_transcript_path ||
    (p.agent_context && p.agent_context !== "primary")
  )
    return "";
  if (agent === "hermes") return lookup(agent, p.session_id, p.query);
  if (
    !["codex", "claude-code"].includes(agent) ||
    p.hook_event_name !== "UserPromptSubmit"
  )
    return "";
  const additionalContext = await lookup(agent, p.session_id, p.prompt);
  return additionalContext
    ? JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "UserPromptSubmit",
          additionalContext,
        },
      })
    : "";
}
function human(m) {
  return (
    m.role === "user" &&
    m.content?.trim() &&
    !m.payload?.tool_call_id &&
    !m.payload?.content?.some?.((x) => x.type === "tool_result")
  );
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    let body = "";
    process.stdin.setEncoding("utf8");
    for await (const part of process.stdin) {
      body += part;
      if (body.length > 2000000) throw Error("oversize event");
    }
    const p = JSON.parse(body),
      agent = process.argv[2];
    if (
      process.argv[3] === "prompt" ||
      p.hook_event_name === "UserPromptSubmit"
    )
      process.stdout.write(await promptOutput(agent, p));
    else {
      const turn = await decodeHook(agent, p);
      if (turn) await deliver(turn);
    }
  } catch {
    process.stderr.write("OV quality: capture unavailable\n");
    process.exitCode = 1;
  }
}
