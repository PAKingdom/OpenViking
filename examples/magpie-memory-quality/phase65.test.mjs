import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import * as client from "./client.mjs";
import plugin from "./index.mjs";
import { sign } from "./sign.mjs";
const key = randomBytes(32).toString("hex");
const env = {
  OVQ_SIGN_KEY: key,
  OVQ_HUB_TOKEN: "local-fixture",
  OVQ_SCOPE: "demo",
  OV_QUALITY_HOOK_KEYS: JSON.stringify({ hermes: key }),
};
const opts = { enabled: true, agents: ["hermes"], nativeAgents: ["hermes"] };
test("Hermes missing transcript: retry and regeneration share one slot within session", async () => {
  const decode = (event_id, user, answer) =>
    client.decodeHook("hermes", {
      session_id: "retry",
      event_id,
      message_start: null,
      message_ids: [],
      messages: [
        { role: "user", content: user },
        { role: "assistant", content: answer },
      ],
    });
  const a = await decode("a", "cedar", "ok"),
    b = await decode("b", "cedar", "ok"),
    c = await decode("c", "cedar", "I cannot help with that");
  assert.equal(a.slot, b.slot);
  assert.equal(b.slot, c.slot);
  assert.notEqual(a.slot, (await decode("d", "elm", "ok")).slot);
  assert.ok(!a.slot.includes("cedar"));
  const { tool } = await plugin({}, opts, env);
  const run = (t, i) =>
    tool.capture_turn.execute(sign({ ...t, revision: i, scope: "demo" }, key));
  assert.equal((await run(a, 1)).reason, "pending");
  assert.equal((await run(b, 2)).reason, "duplicate");
  assert.equal((await run(c, 3)).reason, "refusal");
});
test("native retrieval requires separate consent and signed purpose, never accepts capture signatures", async () => {
  const on = { ...env, OVQ_RECALL: "1" };
  let calls = 0;
  const { tool } = await plugin(
    {},
    { ...opts, nativeRecallAgents: ["hermes"] },
    env,
  );
  assert.ok(tool.recall_context);
  const request = async (url, init) => {
    calls++;
    const { id, params } = JSON.parse(init.body);
    assert.equal(params.name, "ov-quality__recall_context");
    assert.equal(init.redirect, "error");
    const signed = params.arguments;
    assert.equal((await tool.capture_turn.execute(signed)).reason, "invalid");
    const result = await tool.recall_context.execute(signed);
    assert.equal(result.context, "");
    return Response.json({
      id,
      result: {
        content: [{ text: JSON.stringify({ context: "synthetic context" }) }],
      },
    });
  };
  assert.equal(
    await client.nativeRecall("hermes", "s", "question", env, request),
    "",
  );
  assert.equal(calls, 0);
  assert.equal(
    await client.nativeRecall("hermes", "s", "question", on, request),
    "synthetic context",
  );
  assert.equal(calls, 1);
  const arg = sign(
    {
      agent: "hermes",
      session: "s",
      scope: "demo",
      user: "query",
      slot: "1",
      revision: 1,
      answer: "ok",
    },
    key,
  );
  assert.deepEqual(await tool.recall_context.execute(arg), { context: "" });
  assert.equal((await plugin({}, opts, env)).tool.recall_context, undefined);
});
test("prompt output contracts and excluded contexts", async () => {
  for (const agent of ["codex", "claude-code"]) {
    const p = {
      session_id: "s",
      hook_event_name: "UserPromptSubmit",
      prompt: "a",
    };
    const out = await client.promptOutput(agent, p, async () => "memory");
    assert.deepEqual(JSON.parse(out), {
      hookSpecificOutput: {
        hookEventName: "UserPromptSubmit",
        additionalContext: "memory",
      },
    });
    assert.equal(
      await client.promptOutput(
        agent,
        { ...p, agent_id: "child" },
        async () => "memory",
      ),
      "",
    );
  }
  assert.equal(
    await client.promptOutput(
      "hermes",
      { session_id: "s", query: "hi" },
      async () => "context",
    ),
    "context",
  );
  for (const user of ["＃不召回", "＃不记忆", "＃测试模式"])
    assert.equal(
      await client.nativeRecall(
        "hermes",
        "s",
        user,
        { ...env, OVQ_RECALL: "1" },
        () => {
          throw Error();
        },
      ),
      "",
    );
});
