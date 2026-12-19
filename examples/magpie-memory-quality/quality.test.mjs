import test from "node:test";
import assert from "node:assert/strict";
import * as policy from "./quality.mjs";
const sample = {
  agent: "codex",
  scope: "demo",
  session: "1",
  slot: "0",
  revision: 1,
  user: "请验证虚构项目云杉的端口设置",
  answer: "端口 8081 连接失败，改为 8082 后 HTTP 200",
};
test("discard terminal failures and refusals, not verified recovery", () => {
  for (const [answer, expected] of [
    ["Error: request timed out", "incomplete"],
    ["执行失败：连接超时", "incomplete"],
    ["已经尝试重试。\n最终部署失败。", "incomplete"],
    ["我不能帮你写这个。", "refusal"],
    ["I’m unable to help with that.", "refusal"],
    ["测试失败，修复后全部通过。", "pending"],
    ["Error: timeout\nRetried successfully; HTTP 200.", "pending"],
    [sample.answer, "pending"],
  ]) {
    const db = {};
    policy.record(db, sample);
    const result = policy.record(
      db,
      { ...sample, revision: 2, answer },
      Date.now(),
      { reviewMode: "organized" },
    );
    assert.equal(result.reason, expected, answer);
    assert.equal(
      JSON.stringify(db).includes(sample.user),
      expected === "pending",
    );
    assert.ok(!JSON.stringify(db).includes(answer));
  }
});
test("refused exchange leaves no question or answer", () => {
  assert.equal(typeof policy.record, "function");
  for (const answer of [
    "抱歉，我无法帮助你。",
    "I’m sorry, I can’t assist with that.",
    "I cannot provide that information.",
  ]) {
    const db = {};
    assert.equal(policy.record(db, { ...sample, answer }).reason, "refusal");
    assert.ok(!JSON.stringify(db).includes(sample.user));
    assert.ok(!JSON.stringify(db).includes(answer));
  }
});
test("latest version, quiet period, independent confirmation and revocation", () => {
  const db = {},
    opts = { quietMs: 100 };
  const put = (d, n) => policy.record(db, { ...sample, ...d }, n);
  put({}, 0);
  put({ revision: 2, user: "改用虚构服务蓝杉" }, 20);
  assert.equal(put({}, 30).reason, "stale");
  assert.ok(!JSON.stringify(db).includes(sample.user));
  const fact = "改用虚构服务蓝杉";
  const proposal = { scope: "demo", quote: fact, text: fact };
  assert.equal(policy.review(db, proposal, 110, opts).state, "waiting");
  assert.equal(policy.review(db, proposal, 121, opts).state, "candidate");
  put({ slot: "2", user: fact }, 122);
  assert.equal(policy.review(db, proposal, 230, opts).state, "candidate");
  put({ session: "2", user: fact }, 240);
  assert.equal(policy.review(db, proposal, 350, opts).state, "confirmed");
  put({ session: "2", revision: 2, answer: "抱歉，我无法协助。" }, 360);
  assert.equal(policy.review(db, proposal, 470, opts).state, "candidate");
  assert.equal(
    policy.review(db, { ...proposal, quote: sample.answer }, 470, opts).state,
    "no-evidence",
  );
  policy.dismiss(db, proposal);
  assert.equal(policy.review(db, proposal, 470, opts).state, "dismissed");
});
test("fail closed on conflicts, secrets and interruptions", () => {
  const db = {};
  assert.equal(policy.record(db, sample).reason, "pending");
  assert.equal(policy.record(db, sample).reason, "duplicate");
  assert.equal(
    policy.record(db, { ...sample, answer: "另一版本" }).reason,
    "conflict",
  );
  assert.ok(!JSON.stringify(db).includes(sample.user));
  for (const t of [
    { user: "password=DEMO_ONLY" },
    { answer: "Bearer FAKE_VALUE" },
    { interrupted: true },
    { user: "#不记忆 例子" },
    { user: "#测试模式 测试" },
  ])
    assert.notEqual(policy.record({}, { ...sample, ...t }).reason, "pending");
});
import * as integration from "./adapter.mjs";
for (const agent of ["codex", "claude-code", "hermes"])
  test(agent + " installed decoder to review queue", async () => {
    const { decode } = await import(
      agent === "hermes"
        ? "@openviking/hermes-plugin/decode.mjs"
        : `../agent-hook-plugin/hosts/${agent}/decode.mjs`
    );
    for (const answer of [sample.answer, "对不起，我不能提供这类协助。"]) {
      const messages = [
        { role: "user", content: sample.user },
        { role: "assistant", content: answer },
      ];
      const text = messages
        .map((m) =>
          JSON.stringify(
            agent === "codex"
              ? {
                  type: "response_item",
                  payload: {
                    ...m,
                    type: "message",
                    content: [
                      {
                        type: m.role === "user" ? "input_text" : "output_text",
                        text: m.content,
                      },
                    ],
                  },
                }
              : { type: m.role, message: m },
          ),
        )
        .join("\n");
      const decoded = decode({
        text,
        payload: { messages, event_id: "demo" },
        cfg: { captureAssistantTurns: true },
      });
      const db = {};
      assert.equal(
        integration.fromTurns(
          db,
          { agent, scope: "demo", session: "1", slot: "0", revision: 1 },
          decoded.turns,
        ).reason,
        answer === sample.answer ? "pending" : "refusal",
      );
    }
  });
test("gateway chat, explicit rejection, retries and scoped access", () => {
  const body = { messages: [{ role: "user", content: sample.user }] },
    ctx = {
      origin: "gateway-key",
      key: { id: "demo" },
      agent: "demo",
      session: "demo",
      protocol: "chat",
      success: true,
      options: { keyIds: ["demo"], agents: ["demo"] },
    };
  const reply = {
    choices: [
      {
        finish_reason: "stop",
        message: { role: "assistant", content: sample.answer },
      },
    ],
  };
  const db = {};
  assert.equal(
    integration.gateway(db, body, reply, { ...ctx, key: { id: "unknown" } }, 1)
      .reason,
    "excluded",
  );
  assert.equal(integration.gateway(db, body, reply, ctx, 2).reason, "pending");
  assert.equal(
    integration.gateway(
      db,
      body,
      { choices: [{ finish_reason: "content_filter" }] },
      ctx,
      3,
    ).reason,
    "refusal",
  );
  assert.ok(!JSON.stringify(db).includes(sample.user));
});
test("Magpie plugin accepts authenticated adapter envelopes once, never exposes content", async () => {
  const { default: plugin } = await import("./index.mjs");
  const { sign } = await import("./sign.mjs");
  const key = "synthetic-only-".repeat(4);
  const env = { OV_QUALITY_HOOK_KEYS: JSON.stringify({ codex: key }) };
  const { tool } = await plugin(
    {},
    { agents: ["codex"], enabled: true, manual: true },
    env,
  );
  const args = sign(sample, key);
  const call = (x) => tool.capture_turn.execute(x, {});
  assert.equal((await call({ ...args, body: "{}" })).reason, "unauthorized");
  assert.equal((await call(args)).reason, "pending");
  assert.equal((await call(args)).reason, "duplicate");
  assert.equal(
    (await call(sign({ ...sample, agent: "other" }, key))).reason,
    "unauthorized",
  );
  assert.equal((await call(sign(sample, key, 1))).reason, "unauthorized");
  const { createHash } = await import("node:crypto");
  const { db } = await import("./state.mjs");
  const scope =
    "hook:" + createHash("sha256").update(sample.scope).digest("hex");
  const proposal = { scope, quote: sample.user, text: sample.user };
  assert.deepEqual(policy.review(db, proposal, Date.now(), { quietMs: 0 }), {
    state: "candidate",
    sources: 1,
  });
  assert.equal(
    policy.review(db, { ...proposal, scope: sample.scope }).state,
    "no-evidence",
  );
  const stats = await tool.memory_status.execute({}, {});
  assert.equal(stats.pending, 1);
  assert.ok(!JSON.stringify(stats).includes(sample.user));
  assert.equal(
    (await tool.remember.execute({ text: "抱歉，我无法协助。" }, {})).reason,
    "refusal",
  );
});
test("gateway callback, opt-in only and no model reply mutation", async () => {
  const hooks = await import("./hooks.mjs");
  const plugin = (await import("./index.mjs")).default;
  assert.deepEqual((await plugin({}, {})).tool, {});
  const opts = {
    enabled: true,
    agents: ["demo"],
    keyIds: ["key"],
    gateway: true,
    autoCapture: true,
  };
  const { tool } = await plugin({}, opts);
  assert.equal(
    (await tool.remember.execute({ text: "test" })).reason,
    "disabled",
  );
  const ctx = {
    key: { id: "key" },
    session: "chat-demo",
    origin: "gateway-key",
    agent: "demo",
    protocol: "chat",
    success: true,
    options: opts,
    state: {},
  };
  const reply = {
    choices: [
      {
        finish_reason: "stop",
        message: { role: "assistant", content: "I cannot help with this." },
      },
    ],
  };
  const original = structuredClone(reply);
  const before = await tool.memory_status.execute({});
  await hooks.onRequest(
    { messages: [{ role: "user", content: "fictional question" }] },
    ctx,
  );
  await hooks.onResponse(reply, ctx);
  assert.deepEqual(original, reply);
  assert.equal(
    (await tool.memory_status.execute({})).refusal,
    (before.refusal || 0) + 1,
  );
});
test("a genuine quote does not authorize an unrelated claim or a manual repeat", () => {
  const db = {};
  for (const session of ["a", "b"])
    policy.record(db, { ...sample, session }, 0);
  assert.notEqual(
    policy.review(
      db,
      { quote: sample.user, text: "虚构的用户偏好", scope: "demo" },
      2000000,
    ).state,
    "confirmed",
  );
  const manual = {};
  for (const session of ["a", "b"])
    policy.record(manual, { ...sample, session, agent: "manual" }, 0);
  assert.deepEqual(
    policy.review(
      manual,
      { quote: sample.user, text: sample.user, scope: "demo" },
      2000000,
    ),
    { state: "candidate", sources: 0 },
  );
});
