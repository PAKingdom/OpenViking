import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { transact } from "./store.mjs";
function fixture(t) {
  const dir = mkdtempSync(join(process.cwd(), ".tmp-ovq-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    OV_QUALITY_DIR: dir,
    OV_QUALITY_OWNER: "lab",
    OV_QUALITY_STORE_KEY: randomBytes(32).toString("hex"),
    OVQ_ORGANIZE: "1",
    OVQ_EDITOR_KEY: randomBytes(32).toString("hex"),
  };
  transact(env, (r) => {
    for (const [id, user] of Object.entries({
      a: "请用中文答复",
      b: "我的偏好是用中文答复",
      c: "其他项目",
    }))
      r[id] = {
        state: "evidence",
        agent: "codex",
        scopeHash: id === "c" ? "other" : "fixture",
        source: "test",
        ticket: randomUUID(),
        at: Date.now() - 2000000,
        user,
      };
  });
  return env;
}
const suggestion = {
  draft: "用户偏好中文回复。",
  quotes: [
    { index: 0, quote: "请用中文答复" },
    { index: 1, quote: "用中文答复" },
  ],
};
const result = (items) =>
  Response.json({
    choices: [
      {
        finish_reason: "stop",
        message: { content: JSON.stringify({ items }) },
      },
    ],
  });
test("isolated model request groups evidence without sending identifiers or writing OV", async (t) => {
  const { organize } = await import("./organize.mjs"),
    env = fixture(t);
  let calls = 0;
  const send = async (url, opt) => {
    calls++;
    assert.equal(url, "http://127.0.0.1:3425/v1/chat/completions");
    assert.equal(opt.redirect, "error");
    const body = JSON.parse(opt.body);
    assert.equal(body.model, "group/ov-memory");
    assert.deepEqual(JSON.parse(body.messages[1].content), [
      "请用中文答复",
      "我的偏好是用中文答复",
    ]);
    return result([suggestion, suggestion]);
  };
  assert.equal(
    (await organize({ ...env, OVQ_ORGANIZE: "0" }, send)).state,
    "disabled",
  );
  assert.equal(calls, 0);
  assert.equal((await organize(env, send)).added, 1);
  const rows = transact(env, (r) =>
    Object.values(r).filter((x) => x.state === "pending"),
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].dependencies.length, 2);
  assert.equal(rows[0].draft, suggestion.draft);
});
test("invalid quotes, secrets and changed input cannot become review rows", async (t) => {
  const { organize } = await import("./organize.mjs"),
    env = fixture(t);
  for (const bad of [
    { ...suggestion, draft: "ＴＯＫＥＮ＝ＤＥＭＯ" },
    { ...suggestion, quotes: [{ index: 1, quote: "虚假证据" }] },
  ])
    await assert.rejects(organize(env, async () => result([bad])));
  const status = await organize(env, async () => {
    transact(env, (r) => delete r.a);
    return result([suggestion]);
  });
  assert.equal(status.state, "stale");
  assert.ok(
    !transact(env, (r) => Object.values(r).some((x) => x.state === "pending")),
  );
});
test("scheduled job requires active B policy, filters newly excluded items and drops obsolete derived text", async (t) => {
  const { runJob } = await import("./organize.mjs");
  const env = fixture(t);
  let calls = 0;
  const send = async () => {
    calls++;
    return result([suggestion]);
  };
  const cfg = {
    enabled: true,
    reviewMode: "organized",
    persist: true,
    excludePhrases: [],
  };
  assert.equal(
    (await runJob(env, { ...cfg, enabled: false }, send)).state,
    "disabled",
  );
  assert.equal(calls, 0);
  assert.equal((await runJob(env, cfg, send)).added, 1);
  transact(env, (r) => {
    delete r.a;
  });
  assert.equal(
    transact(env, (r) => Object.values(r).filter((x) => x.draft).length),
    0,
  );
  assert.equal(
    (await runJob(env, { ...cfg, excludePhrases: ["其他项目", "中文"] }, send))
      .state,
    "idle",
  );
  assert.equal(calls, 1);
});
