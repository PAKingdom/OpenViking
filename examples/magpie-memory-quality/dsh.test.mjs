import assert from "node:assert/strict";
import test from "node:test";
import { apply, setup } from "./dsh.mjs";

const text = (text) => ({ type: "text", text });
const user = (value, kind = "user") => ({
  role: "user", source: { kind }, content: [text(value)],
});
const finish = (kind) => ({ type: "chunk", time: 10, chunk: { type: "finish", reason: { kind } } });
const reply = (value, turn = 1) => ({
  turn, step: 1, stream: [finish("stop")], message: { role: "assistant", content: [text(value)] },
});
const end = (turn = 1, kind = "completed") => ({ turn, reason: { kind } });

function preStep(recall, env = { OVQ_RECALL: "1" }, timeoutMs = 1000) {
  const handlers = new Map();
  setup({ on: (name, fn, options) => handlers.set(name, { fn, options }) },
    async () => {}, recall, { env, timeoutMs, createUserMessage: message => ({ role: "user", ...message }) });
  return handlers.get("agent/pre-step");
}

test("pre-step appends plugin recall after next and preserves decision metadata", async () => {
  const calls = [];
  const hook = preStep(async (...args) => { calls.push(args); return "context"; });
  assert.deepEqual(hook?.options, { prepend: true });
  const messages = [user("one"), user("noise", "plugin:x"), user("time", "time-context"),
    user("tool", "tool"), reply("draft").message, user("two")];
  const decision = { kind: "enter", messages, startsRequestSeries: true };
  const result = await hook.fn({ agent: { session: { id: "s" } } }, async () => {
    assert.deepEqual(calls, []);
    return decision;
  });
  assert.deepEqual(calls, [["dsh", "s", "one\n\ntwo"]]);
  assert.equal(messages.length, 6);
  assert.deepEqual(result, { ...decision, messages: [...messages, {
    role: "user", content: [text("context")],
    source: { kind: "plugin:openviking-memory", plugin: "openviking-memory", form: "recall" },
  }] });
});

test("pre-step skips opt-outs, children, aborted steps and non-user batches", async () => {
  let calls = 0;
  const recall = async () => { calls++; return "context"; };
  for (const flag of [undefined, "true", "0", true])
    assert.equal(preStep(recall, { OVQ_RECALL: flag }), undefined);
  const { fn } = preStep(recall);
  for (const [session, signal, kind = "enter", messages = [user("ask")]] of [
    [{ id: "child", header: { origin: "subagent" } }], [{ id: " " }],
    [{ id: "s" }, AbortSignal.abort()], [{ id: "s" }, undefined, "skip"],
    [{ id: "s" }, undefined, "enter", [user("plugin", "plugin:x"), user(" ")]],
  ]) {
    const decision = { kind, messages };
    assert.equal(await fn({ agent: { session }, signal }, async () => decision), decision);
  }
  assert.equal(calls, 0);
});

test("pre-step drops failed, empty, late and revoked recall", async () => {
  const decision = { kind: "enter", messages: [user("ask")] };
  const agent = { session: { id: "s" } };
  for (const mode of ["failure", "empty", "timeout", "abort", "off"]) {
    const controller = new AbortController();
    const env = { OVQ_RECALL: "1" };
    const { fn } = preStep(async () => {
      if (mode === "failure") throw new Error("private");
      if (mode === "empty") return "";
      if (mode === "timeout") return new Promise(() => {});
      if (mode === "abort") controller.abort();
      if (mode === "off") env.OVQ_RECALL = "0";
      return "context";
    }, env, 10);
    assert.equal(await fn({ agent, signal: controller.signal }, async () => decision), decision);
  }
});

function fixture(send) {
  const handlers = new Map();
  const calls = [];
  const ctx = { on: (name, fn) => handlers.set(name, fn) };
  setup(ctx, send ?? (async (...args) => { calls.push(args); return "pending"; }));
  function session(id, header = {}) {
    const session = { id, header };
    let next = 0;
    return {
      emit(type, data, seq) {
        if (arguments.length < 3) seq = next;
        next = seq + 1;
        return handlers.get("session/event")(session, { type, data, seq });
      },
      flush: () => handlers.get("session/flush")(session),
    };
  }
  return { session, calls };
}

for (const [name, seq] of [
  ["gap", [0, 2, 3, 4]],
  ["reordered events", [0, 2, 1, 3]],
  ["missing seq", [0, undefined, 2, 3]],
  ["missing start seq", [undefined, 1, 2, 3]],
  ["missing final answer after a draft", [0, 1, 2, 4]],
]) {
  test(`DSH skips capture on ${name}`, async () => {
    const { session, calls } = fixture();
    const { emit, flush } = session("s");
    emit("turn/start", { turn: 1 }, seq[0]);
    emit("user/message", user("prompt"), seq[1]);
    emit("assistant/message", reply("draft"), seq[2]);
    emit("turn/end", end(), seq[3]);
    await flush();
    assert.deepEqual(calls, []);
  });
}

test("only a completed turn sends a single provisional DSH pair", async () => {
  assert.equal(typeof apply, "function");
  const { session, calls } = fixture();
  const { emit, flush } = session("im:a");
  emit("turn/start", { turn: 1 });
  emit("user/message", user("question"));
  emit("assistant/message", reply("answer"));
  await flush();
  assert.deepEqual(calls, []);
  assert.equal(emit("turn/end", end()), undefined);
  emit("turn/end", end());
  await flush();
  assert.deepEqual(calls, [[{
    agent: "dsh", session: "im:a", slot: "1", revision: 4,
    user: "question", answer: "answer", provisional: true,
  }]]);
});

test("filters children, synthetic prompts, tool exchanges and private reasoning", async () => {
  const { session, calls } = fixture();
  for (const { emit, flush } of [session("child", { origin: "subagent" }), session("main")]) {
    emit("turn/start", { turn: 1 });
    emit("user/message", user("one"));
    emit("user/message", user("two"));
    for (const kind of ["plugin", "plugin:memory", "time-context", "tool"])
      emit("user/message", user("noise", kind));
    emit("assistant/message", reply("checking"));
    emit("tool/call", { callId: "c1" });
    emit("tool/result", { message: user("output", "tool") });
    const final = reply("final");
    final.message.content.unshift({ type: "thinking", text: "private" });
    emit("assistant/message", final);
    emit("turn/end", end());
    await flush();
  }
  assert.deepEqual(calls.map(([t]) => [t.session, t.user, t.answer]), [["main", "one\n\ntwo", "final"]]);
});

test("never falls back to intermediate text on failed or incomplete turns", async () => {
  const { session, calls } = fixture();
  const { emit, flush } = session("s");
  for (const [last, close = end()] of [
    [reply("draft"), end(1, "aborted")],
    [reply("draft"), end(1, "blocked")],
    [reply("draft"), end(1, "error")],
    [reply("draft"), {}],
    [reply("draft"), end(2)],
    [reply("wrong turn", 2)],
    [{ ...reply("missing finish"), stream: [] }],
    [{ ...reply("partial"), interrupted: true }],
    [{ ...reply("cut"), stream: [finish("length")] }],
    [{ ...reply(""), message: user("tool result", "tool") }],
    [{ ...reply("draft"), message: { role: "assistant", content: [text("draft"), { type: "tool-call" }] } }],
  ]) {
    emit("turn/start", { turn: 1 });
    emit("user/message", user("prompt"));
    emit("assistant/message", reply("intermediate"));
    emit("assistant/message", last);
    emit("turn/end", close);
  }
  for (const type of ["tool/call", "tool/result", "step/start"]) {
    emit("turn/start", { turn: 1 });
    emit("user/message", user("prompt"));
    emit("assistant/message", reply("draft"));
    emit(type, { turn: 1 });
    emit("turn/end", end());
  }
  await flush();
  assert.deepEqual(calls, []);
});

test("flush drains ordered sends per session and isolates delivery failures", async () => {
  const gate = Promise.withResolvers();
  const seen = [];
  const { session } = fixture(async ({ session, slot, revision }) => {
    seen.push([session, slot, revision]);
    if (session === "a" && slot === "1") {
      await gate.promise;
      throw new Error("offline");
    }
    return "pending";
  });
  const a = session("a"), b = session("b");
  function complete({ emit }, turn) {
    emit("turn/start", { turn });
    emit("user/message", user("prompt"));
    emit("assistant/message", reply("final", turn));
    emit("turn/end", end(turn));
  }
  complete(a, 1);
  complete(a, 2);
  complete(b, 0);
  await b.flush();
  const before = seen.slice();
  gate.resolve();
  await a.flush();
  assert.deepEqual(before, [["a", "1", 4], ["b", "0", 4]]);
  assert.deepEqual(seen.at(-1), ["a", "2", 8]);
});

test("invalid identifiers and unanswered follow-ups fail closed", async () => {
  const { session, calls } = fixture();
  for (const [id, turn, seq] of [["", 1, 5], [42, 1, 5], ["s", -1, 5],
    ["s", 1, Number.MAX_SAFE_INTEGER], ["s", 1, null]]) {
    const { emit, flush } = session(id);
    emit("turn/start", { turn }, seq === null ? 0 : seq - 3);
    emit("user/message", user("question"));
    emit("assistant/message", reply("answer", turn));
    emit("turn/end", end(turn), seq);
    await flush();
  }
  const { emit, flush } = session("s");
  emit("turn/start", { turn: 1 });
  emit("user/message", user("question"));
  emit("assistant/message", reply("previous"));
  emit("user/message", user("follow-up"));
  emit("turn/end", end());
  await flush();
  assert.deepEqual(calls, []);
});
