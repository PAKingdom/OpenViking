import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import plugin from "./index.mjs";
import { verify } from "./sign.mjs";
const agent = "codex",
  session = "sample",
  user = "Fictional project uses cedar",
  answer = "Confirmed.";
const key = randomBytes(32).toString("hex");
const env = {
  OVQ_SCOPE: "lab",
  OVQ_SIGN_KEY: key,
  OVQ_HUB_TOKEN: "synthetic",
  OV_QUALITY_HOOK_KEYS: JSON.stringify({ codex: key }),
};
const turn = {
  agent,
  session,
  user,
  answer,
  slot: "1",
  revision: 1,
  provisional: true,
};
test("signed delivery uses one fixed local Hub route and returns only a decision", async () => {
  const { deliver } = await import("./client.mjs");
  const { tool } = await plugin(
    {},
    {
      enabled: true,
      agents: [agent],
      nativeAgents: [agent],
      gateway: true,
      autoCapture: true,
    },
    env,
  );
  let calls = 0;
  const send = async (url, opts) => {
    calls++;
    assert.equal(url, "http://127.0.0.1:3425/mcp/magpie/hub");
    assert.equal(opts.redirect, "error");
    assert.equal(opts.headers.authorization, "Bearer synthetic");
    const { id, params } = JSON.parse(opts.body);
    assert.equal(params.name, "ov-quality__capture_turn");
    assert.deepEqual(verify(params.arguments, key), { ...turn, scope: "lab" });
    const result = await tool.capture_turn.execute(params.arguments);
    return Response.json({
      id,
      jsonrpc: "2.0",
      result: { content: [{ type: "text", text: JSON.stringify(result) }] },
    });
  };
  assert.equal(await deliver(turn, env, send), "pending");
  assert.equal(await deliver(turn, env, send), "duplicate");
  await assert.rejects(deliver(turn, {}, send));
  assert.equal(calls, 2);
});
import fs from "node:fs";
import path from "node:path";
const stop = {
  session_id: session,
  hook_event_name: "Stop",
  last_assistant_message: answer,
};
test("Codex never borrows a prompt from an earlier turn_context", async (t) => {
  const { decodeHook } = await import("./client.mjs");
  const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-ovq-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "sample.jsonl");
  const prompt = (text) => ({
    type: "response_item",
    payload: { type: "message", role: "user", content: [{ type: "input_text", text }] },
  });
  const context = (turn_id) => ({ type: "turn_context", payload: { turn_id } });
  const decode = (latest, id) => {
    const records = [context("t1"), prompt(user), context(id), latest];
    fs.writeFileSync(file, records.map((r) => JSON.stringify(r)).join("\n"));
    return decodeHook("codex", { ...stop, transcript_path: file }, { OVQ_TRANSCRIPT_ROOT: root });
  };
  const filtered = prompt("tool output");
  filtered.payload.content = [{ type: "tool_result", content: "tool output" }];
  for (const [name, latest] of [["blank", prompt("  ")], ["filtered", filtered]])
    await t.test(name, async () => assert.equal(await decode(latest, "t2"), null));
  assert.equal((await decode(prompt("Fictional project uses maple"), "t2")).slot, "t2");
  assert.equal((await decode(prompt("Fictional project uses maple"))).slot, "2");
});
for (const name of ["codex", "claude-code"])
  test(
    name + " CLI and desktop Code envelopes use only human and final text",
    async (t) => {
      const { decodeHook } = await import("./client.mjs");
      const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-ovq-"));
      t.after(() => fs.rmSync(root, { recursive: true, force: true }));
      const file = path.join(root, "sample.jsonl");
      const records =
        name === "codex"
          ? [
              { type: "turn_context", payload: { turn_id: "t1" } },
              {
                type: "response_item",
                payload: {
                  type: "message",
                  role: "user",
                  content: [{ type: "input_text", text: user }],
                },
              },
            ]
          : [
              { type: "user", message: { role: "user", content: user } },
              {
                type: "user",
                isMeta: true,
                message: { role: "user", content: "ignore me" },
              },
              {
                type: "user",
                message: {
                  role: "user",
                  content: [
                    {
                      type: "tool_result",
                      content: "ignore tool",
                      tool_use_id: "z",
                    },
                  ],
                },
              },
            ];
      fs.writeFileSync(file, records.map((x) => JSON.stringify(x)).join("\n"));
      const p = { ...stop, turn_id: "t1", transcript_path: file };
      const result = await decodeHook(name, p, { OVQ_TRANSCRIPT_ROOT: root });
      assert.equal(result.user, user);
      assert.equal(result.answer, answer);
      assert.equal(result.provisional, true);
      assert.equal(
        await decodeHook(name, { ...p, agent_transcript_path: file }, {}),
        null,
      );
      await assert.rejects(
        decodeHook(name, p, {
          OVQ_TRANSCRIPT_ROOT: path.dirname(process.execPath),
        }),
      );
      assert.equal(
        await decodeHook(name, { ...p, last_assistant_message: "" }, {}),
        null,
      );
    },
  );
test("Hermes bridge drops tool output and requires completed assistant turn", async () => {
  const { decodeHook } = await import("./client.mjs");
  const messages = [
    { role: "user", content: user },
    { role: "tool", content: "ignore" },
    { role: "assistant", content: answer },
  ];
  const p = { session_id: session, message_start: 0, messages };
  const out = await decodeHook("hermes", p);
  const ended = await decodeHook("hermes", {
    ...p,
    messages: [messages[0], { ...messages.at(-1), finish_reason: "end_turn" }],
  });
  assert.equal(ended?.answer, answer);
  assert.equal(out.user, user);
  assert.equal(out.answer, answer);
  assert.equal(
    await decodeHook("hermes", { ...p, messages: messages.slice(0, 2) }),
    null,
  );
});
test("Hermes refuses to associate a tool result or multiple users with another answer", async () => {
  const { decodeHook } = await import("./client.mjs");
  for (const bad of [
    { role: "user", content: "unrelated" },
    { role: "user", content: "tool", tool_call_id: "x" },
  ]) {
    const messages = [
      { role: "user", content: user },
      bad,
      { role: "assistant", content: answer },
    ];
    assert.equal(
      await decodeHook("hermes", {
        session_id: session,
        message_start: 0,
        messages,
      }),
      null,
    );
  }
});
test("malformed or mismatched transcript cannot revive an earlier prompt", async (t) => {
  const { decodeHook } = await import("./client.mjs");
  const root = fs.mkdtempSync(path.join(process.cwd(), ".tmp-ovq-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const file = path.join(root, "sample.jsonl");
  const p = { ...stop, transcript_path: file };
  for (const end of [
    "{",
    JSON.stringify({
      type: "assistant",
      sessionId: "other",
      message: { role: "assistant", content: answer },
    }),
  ]) {
    fs.writeFileSync(
      file,
      JSON.stringify({
        type: "user",
        message: { role: "user", content: user },
      }) +
        "\n" +
        end,
    );
    assert.equal(
      await decodeHook("claude-code", p, { OVQ_TRANSCRIPT_ROOT: root }),
      null,
    );
  }
});
