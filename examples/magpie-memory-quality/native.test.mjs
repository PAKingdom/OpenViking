import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { randomBytes } from "node:crypto";
import plugin from "./index.mjs";
import { sign } from "./sign.mjs";
import { transact } from "./store.mjs";
function setup(t) {
  const dir = mkdtempSync(".native-");
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const agents = ["hermes", "codex", "claude-code", "dsh"];
  const keys = Object.fromEntries(
    agents.map((a) => [a, randomBytes(32).toString("hex")]),
  );
  const env = {
    OV_QUALITY_OWNER: "lab",
    OV_QUALITY_DIR: process.cwd() + "/" + dir,
    OV_QUALITY_STORE_KEY: randomBytes(32).toString("hex"),
    OV_QUALITY_HOOK_KEYS: JSON.stringify(keys),
    OV_QUALITY_URL: "http://127.0.0.1:21933",
    OV_QUALITY_API_KEY: "fixture",
  };
  const options = {
    enabled: true,
    persist: true,
    reviewMode: "native",
    agents,
    nativeAgents: agents,
    peerId: "lab",
  };
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, req) => {
    assert.equal(req.redirect, "error");
    const id = url.split("/").at(-3);
    calls.push({ url, ...JSON.parse(req.body) });
    return Response.json({
      status: "ok",
      result: { session_id: id, added: JSON.parse(req.body).messages.length },
    });
  });
  async function send(i, extra = {}) {
    const turn = {
      scope: "lab",
      agent: "codex",
      session: "one",
      revision: 1,
      slot: String(i),
      user: "question " + i,
      answer: "result " + i,
      provisional: true,
      ...extra,
    };
    return (await plugin({}, options, env)).tool.capture_turn.execute(
      sign(turn, keys[turn.agent]),
    );
  }
  return { send, calls, env, agents };
}
test("native 1234 [refused 5] 6: no history replay or candidate writes", async (t) => {
  const { send, calls, env, agents } = setup(t);
  for (const agent of agents) {
    for (let i = 1; i <= 6; i++)
      await send(i, {
        agent,
        ...(i === 5 ? { answer: "抱歉，我不能提供帮助。" } : {}),
      });
    const slice = calls.splice(0);
    assert.deepEqual(
      slice.map((x) => x.messages[0].content),
      [1, 2, 3, 4, 6].map((i) => "question " + i),
    );
    assert.equal(new Set(slice.map((x) => x.url)).size, 1);
    assert.ok(!JSON.stringify(slice).includes("抱歉"));
  }
  assert.equal((await send(1)).reason, "duplicate");
  assert.equal(calls.length, 0);
  transact(env, (rows, data) => {
    assert.deepEqual(rows, {});
    assert.ok(!JSON.stringify(data).includes("question"));
  });
});
test("ambiguous native write still blocks replay after 30 days", async (t) => {
  const { send } = setup(t);
  const start = Date.now();
  const clock = t.mock.method(Date, "now", () => start);
  globalThis.fetch.mock.mockImplementationOnce(async () =>
    Response.json({ status: "ok", result: {} }),
  );
  assert.equal((await send(1)).reason, "unconfirmed");
  assert.equal((await send(2)).reason, "pending");
  clock.mock.mockImplementation(() => start + 30 * 86400000);
  assert.equal((await send(2)).reason, "duplicate");
  clock.mock.mockImplementation(() => start + 31 * 86400000);
  assert.equal((await send(1)).reason, "unconfirmed");
  assert.equal(globalThis.fetch.mock.callCount(), 2);
  assert.equal((await send(2)).reason, "pending");
});
test("skip failures, allow corrected refusal, ignore replay and temporary sessions", async (t) => {
  const { send, calls } = setup(t);
  await send(1, { answer: "Error: timed out" });
  await send(2, { rejected: true });
  await send(3, { interrupted: true });
  await send(4, { user: "password=fixture" });
  assert.equal(calls.length, 0);
  await send(2, { revision: 2 });
  await send(2, { revision: 3 });
  await send(5, { user: "#临时会话" });
  await send(6);
  assert.equal(calls.length, 1);
});
test("only an independent verified step survives a refused parent", async (t) => {
  const { send, calls } = setup(t);
  const verifiedSteps = [
    {
      id: "build",
      verified: true,
      status: "success",
      summary: "Build verified.",
    },
    { id: "test", verified: false, status: "success", summary: "unverified" },
  ];
  await send(5, { rejected: true, answer: "refusal", verifiedSteps });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].messages.length, 1);
  assert.equal(calls[0].messages[0].content, "Build verified.");
  assert.equal(calls[0].messages[0].role, "assistant");
  await send(6, { rejected: true, user: "#不记忆", verifiedSteps });
  assert.equal(calls.length, 1);
});
