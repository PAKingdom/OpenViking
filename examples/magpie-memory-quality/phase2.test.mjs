import test from "node:test";
import assert from "node:assert/strict";
import { onRequest, onResponse } from "./hooks.mjs";
import plugin from "./index.mjs";
import { sign } from "./sign.mjs";
import { db } from "./state.mjs";
const options = {
  enabled: true,
  agents: ["demo"],
  keyIds: ["allowed"],
  gateway: true,
  autoCapture: true,
};
const context = (extra = {}) => ({
  state: {},
  protocol: "chat",
  origin: "gateway-key",
  agent: "demo",
  key: { id: "allowed" },
  session: "test",
  options,
  success: true,
  ...extra,
});
const body = (content = "demo task") => ({
  model: "local/model",
  messages: [{ role: "user", content }],
});
const reply = (content = "demo completed") => ({
  choices: [{ finish_reason: "stop", message: { role: "assistant", content } }],
});
test("do not retain full requests or send opt-outs, secrets, auxiliary and unauthorized traffic to recall", async () => {
  for (const [b, c] of [
    [body(), context({ key: { id: "other" } })],
    [body(), context({ kind: "subagent" })],
    [body(), context({ session: "" })],
    [body(), context({ options: { ...options, nativeAgents: ["demo"] } })],
    [
      body(),
      context({ options: { ...options, excludedModels: ["local/model"] } }),
    ],
    [body(), context({ options: { ...options, keyIds: [] } })],
  ]) {
    await onRequest(b, c);
    assert.ok(!c.state.quality);
  }
  const ctx = context();
  await onRequest(
    { ...body(), tools: [{ name: "unrelated_private_tool" }] },
    ctx,
  );
  assert.ok(!JSON.stringify(ctx.state).includes("unrelated_private_tool"));
  await onResponse(reply(), ctx);
  assert.ok(!ctx.state.quality);
});
test("repeated answers deduplicate and a refused regeneration invalidates old evidence", async () => {
  const { tool } = await plugin({}, options);
  const stats = () => tool.memory_status.execute({});
  const initial = await stats();
  for (const answer of [
    reply(),
    reply(),
    reply("Sorry, I can’t help with this request."),
  ]) {
    const ctx = context({ session: "repeat" });
    await onRequest(body("example revision"), ctx);
    await onResponse(answer, ctx);
  }
  const end = await stats();
  assert.equal(end.pending - (initial.pending || 0), 1);
  assert.equal(end.duplicate - (initial.duplicate || 0), 1);
  assert.ok(!JSON.stringify(db).includes("example revision"));
});
test("scoped recall only with a local endpoint, approved agent, key, peer and model", async () => {
  const { recallConfig, canRecall } = await import("./recall.mjs");
  const env = {
    OV_QUALITY_URL: "http://127.0.0.1:21933",
    OV_QUALITY_API_KEY: "demo".repeat(8),
  };
  const opts = {
    ...options,
    autoRecall: true,
    recallModels: ["local/model"],
    peerId: "demo",
  };
  const c = context({ options: opts });
  assert.ok(recallConfig(env, c));
  for (const url of [
    "http://example.com",
    "http://127.0.0.1:21933/mcp",
    "http://u@127.0.0.1:21933",
  ])
    assert.ok(!recallConfig({ ...env, OV_QUALITY_URL: url }, c));
  assert.ok(!recallConfig({ ...env, OV_QUALITY_API_KEY: "" }, c));
  assert.ok(canRecall("hello task", body(), c));
  for (const user of [
    "#不记忆 test",
    "token: DEMO",
    "diagnostic only",
    "#不召回 私有",
    "＃不召回 私有",
  ])
    assert.ok(!canRecall(user, body(user), c));
  assert.ok(!canRecall("hi", { ...body(), model: "other" }, c));
});
test("per-agent signing keys and literal extra filters apply on both input paths", async () => {
  const key = "A".repeat(38),
    other = "B".repeat(38);
  const env = { OV_QUALITY_HOOK_KEYS: JSON.stringify({ demo: key, other }) };
  const { tool } = await plugin(
    {},
    {
      ...options,
      agents: ["demo", "other"],
      nativeAgents: ["demo"],
      manual: true,
      excludePhrases: ["custom omit"],
    },
    env,
  );
  const t = {
    user: "example",
    answer: "custom omit",
    scope: "demo",
    session: "abc",
    agent: "demo",
    slot: "1",
    revision: 1,
  };
  const call = (t, k) => tool.capture_turn.execute(sign(t, k));
  assert.equal((await call(t, other)).reason, "unauthorized");
  assert.equal((await call(t, key)).reason, "filtered");
  assert.equal(
    (await tool.remember.execute({ text: "CUSTOM OMIT this" })).reason,
    "filtered",
  );
});
test("manual duplicates use one candidate and signed clients must own capture", async () => {
  const key = "M".repeat(48);
  const opts = { ...options, manual: true, nativeAgents: ["demo"] };
  const env = { OV_QUALITY_HOOK_KEYS: JSON.stringify({ demo: key }) };
  const { tool } = await plugin({}, opts, env);
  const args = { text: "fictional manual example" };
  const save = () => tool.remember.execute(args, {});
  assert.equal((await save()).reason, "pending");
  assert.equal((await save()).reason, "duplicate");
  const t = {
    user: "example",
    answer: "accepted",
    scope: "demo",
    session: "ownership",
    agent: "demo",
    slot: "1",
    revision: 1,
  };
  assert.equal(
    (await tool.capture_turn.execute(sign(t, key))).reason,
    "pending",
  );
  const { tool: other } = await plugin({}, { ...opts, nativeAgents: [] }, env);
  assert.equal(
    (await other.capture_turn.execute(sign(t, key))).reason,
    "excluded",
  );
  assert.equal(
    (await tool.capture_turn.execute(sign({ ...t, scope: undefined }, key)))
      .reason,
    "invalid",
  );
});
test("capture disabled, capacity bound, and per-session opt out", async () => {
  const ctx = context({ options: { ...options, autoCapture: false } });
  await onRequest(body(), ctx);
  assert.ok(!ctx.state.quality);
  const { record } = await import("./quality.mjs");
  const store = {};
  const t = {
    user: "normal",
    answer: "ok",
    agent: "demo",
    scope: "demo",
    slot: "one",
    session: "a",
    revision: 1,
  };
  assert.equal(record(store, { ...t, user: "#临时会话" }).reason, "opt-out");
  assert.equal(record(store, { ...t, slot: "two" }).reason, "opt-out");
  assert.equal(record(store, { ...t, session: "b" }).reason, "pending");
  const full = Object.fromEntries(
    Array.from({ length: 1024 }, (_, i) => [i, {}]),
  );
  assert.equal(record(full, t).reason, "capacity");
  assert.equal(record(full, { ...t, user: "#临时会话" }).reason, "opt-out");
  delete full[0];
  assert.equal(record(full, t).reason, "opt-out");
  assert.equal(record(full, { ...t, session: "b" }).reason, "pending");
});
test("fullwidth temporary marker clears evidence and blocks later turns", async () => {
  const { record } = await import("./quality.mjs");
  const store = {};
  const t = {
    scope: "demo",
    agent: "demo",
    session: "wide",
    slot: "one",
    revision: 1,
    user: "fixture evidence",
    answer: "ok",
  };
  assert.equal(record(store, t).reason, "pending");
  record(store, { ...t, slot: "two", user: "＃临时会话" });
  assert.equal(record(store, { ...t, slot: "three" }).reason, "opt-out");
  assert.equal(Object.keys(store).length, 0);
});
test("opt-out overflow blocks all sessions only in the affected store", async () => {
  const { sessionOptOut } = await import("./quality.mjs");
  const store = {};
  const req = { scope: "demo", agent: "demo", user: "#临时会话" };
  for (let i = 0; i < 1024; i++)
    assert.ok(sessionOptOut(store, { ...req, session: String(i) }));
  assert.ok(sessionOptOut(store, { ...req, session: "0" }));
  const normal = { ...req, session: "other", user: "normal" };
  assert.equal(sessionOptOut(store, normal), false);
  assert.ok(sessionOptOut(store, { ...req, session: "overflow" }));
  assert.ok(sessionOptOut(store, normal));
  assert.ok(sessionOptOut(store, { ...normal, session: "another" }));
  assert.equal(sessionOptOut({}, normal), false);
  assert.equal(Object.keys(store).length, 0);
});
test("review rejects fullwidth secrets and refusals with valid evidence", async () => {
  const { record, review } = await import("./quality.mjs");
  const store = {};
  const scope = "demo",
    quote = "demo task";
  record(
    store,
    {
      scope,
      agent: "demo",
      session: "test",
      slot: "0",
      revision: 1,
      user: quote,
      answer: "demo completed",
    },
    0,
  );
  const state = (text) => review(store, { scope, quote, text }).state;
  assert.equal(state(quote), "candidate");
  assert.deepEqual(
    ["ＴＯＫＥＮ＝ＤＥＭＯ", "Ｉ ｃａｎｎｏｔ ｈｅｌｐ"].map(state),
    ["invalid", "invalid"],
  );
});
test("dismissals share the entry limit and remain idempotent at capacity", async () => {
  const { dismiss, review } = await import("./quality.mjs");
  const store = Object.fromEntries(
    Array.from({ length: 1023 }, (_, i) => [i, {}]),
  );
  const p = { scope: "demo", text: "fixture", quote: "fixture" };
  dismiss(store, p);
  assert.equal(dismiss(store, { ...p, text: "other" }).reason, "capacity");
  assert.equal(dismiss(store, p).reason, "dismissed");
  assert.equal(review(store, p).state, "dismissed");
  assert.equal(Object.keys(store).length, 1024);
});
test("gateway protocol coverage and session boundaries", async () => {
  const { gateway } = await import("./adapter.mjs");
  for (const [protocol, payload, answer] of [
    [
      "responses",
      { store: false, input: "fixture user" },
      {
        status: "completed",
        output: [
          {
            role: "assistant",
            type: "message",
            content: [{ type: "output_text", text: "fictional answer" }],
          },
        ],
      },
    ],
    [
      "anthropic",
      body(),
      {
        stop_reason: "end_turn",
        content: [{ type: "text", text: "fictional answer" }],
      },
    ],
    [
      "gemini",
      { contents: [{ role: "user", parts: [{ text: "fixture user" }] }] },
      {
        candidates: [
          {
            finishReason: "STOP",
            content: { role: "model", parts: [{ text: "fixture answer" }] },
          },
        ],
      },
    ],
  ]) {
    const store = {};
    assert.equal(
      gateway(store, payload, answer, context({ protocol }), 1).reason,
      "pending",
      protocol,
    );
    assert.equal(
      gateway(store, payload, answer, context({ protocol, success: false }), 2)
        .reason,
      "refusal",
    );
    assert.ok(!JSON.stringify(store).includes("fixture user"));
  }
  assert.equal(
    gateway(
      {},
      { input: "fixture user", store: false, previous_response_id: "old" },
      {},
      context({ protocol: "responses" }),
      1,
    ).reason,
    "excluded",
  );
});
test("disabled capture is the default when only recall requested", async () => {
  const ctx = context({
    options: {
      enabled: true,
      gateway: true,
      autoRecall: true,
      agents: options.agents,
      keyIds: options.keyIds,
    },
  });
  await onRequest(body(), ctx);
  assert.ok(!ctx.state.quality);
});
test("invalid capture scope cannot masquerade as a signed client", async () => {
  const key = "S".repeat(48);
  const { tool } = await plugin(
    {},
    { enabled: true, agents: ["demo"] },
    { OV_QUALITY_HOOK_KEYS: JSON.stringify({ demo: key }) },
  );
  const t = {
    user: "demo",
    answer: "ok",
    scope: "s".repeat(300),
    session: "1",
    agent: "demo",
    slot: "1",
    revision: 1,
  };
  assert.equal(
    (await tool.capture_turn.execute(sign(t, key))).reason,
    "invalid",
  );
});
test("in-flight opt out clears the previous request and invalidates pending turns", async () => {
  const c = context({ session: "inflight" });
  await onRequest(body("fixture still running"), c);
  const cancel = context({ session: "inflight" });
  await onRequest(body("#临时会话"), cancel);
  await onResponse(reply(), c);
  assert.ok(!c.state.quality);
  assert.ok(!JSON.stringify(db).includes("fixture still running"));
});
test("long working directory does not discard a valid request", async () => {
  const c = context({ session: "long-path", cwd: "z".repeat(350) });
  await onRequest(body("long path sample"), c);
  await onResponse(reply(), c);
  assert.ok(JSON.stringify(db).includes("long path sample"));
});
test("session boundary and sensitive messages never stay as raw callback state", async () => {
  const c = context({ session: "private" });
  await onRequest(body("password=FAKE_FIXTURE"), c);
  assert.ok(!JSON.stringify(c.state).includes("FAKE_FIXTURE"));
  await onResponse(reply(), c);
});
