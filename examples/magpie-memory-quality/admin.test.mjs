import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import plugin from "./index.mjs";
import { transact } from "./store.mjs";
test("operator decisions retain metadata only and stale tickets cannot be used", async (t) => {
  const { env, call, run } = fixture(t);
  const { tool } = await plugin(
    {},
    { enabled: true, persist: true, manual: true },
    env,
  );
  for (const text of [
    "fictional note",
    "fictional note",
    "I cannot help with that",
    "token: DEMO",
  ])
    await tool.remember.execute({ text });
  const first = call({ action: "snapshot" });
  const ticket = first.items[0].ticket;
  const a = call({ action: "approve", ticket, text: "approved example" });
  assert.equal(a.state, "approved");
  for (const bad of [
    { action: "reject", ticket },
    { action: "publish", ticket: a.ticket },
    { action: "snapshot", filter: "bad" },
    { action: "snapshot", env },
    { action: "remember", text: "fictional note" },
  ]) {
    const out = run(bad);
    assert.notEqual(out.status, 0);
    assert.equal(out.stdout, "");
    assert.ok(!out.stderr.includes("fictional"));
  }
  assert.equal(call({ action: "reject", ticket: a.ticket }).state, "dismissed");
  assert.equal(call({ action: "purge" }).state, "purged");
  const end = call({ action: "snapshot" });
  assert.equal(end.total, 0);
  assert.equal(end.counts.refusal, 1);
  assert.equal(end.counts.secret, 1);
  assert.equal(end.counts.duplicate, 1);
  assert.ok(end.history.some((x) => x.action === "approved"));
  assert.ok(!JSON.stringify(end).includes("fictional"));
});
function fixture(t) {
  const dir = mkdtempSync(join(process.cwd(), ".tmp-ovq-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    OV_QUALITY_STORE_KEY: randomBytes(32).toString("hex"),
    OV_QUALITY_DIR: dir,
    OV_QUALITY_OWNER: "example",
  };
  const run = (params) =>
    spawnSync(process.execPath, ["admin.mjs"], {
      encoding: "utf8",
      env: { ...env, PATH: process.env.PATH },
      input: JSON.stringify(params),
    });
  const call = (params) => {
    const r = run(params);
    assert.equal(r.status, 0, r.stderr);
    return JSON.parse(r.stdout);
  };
  return { env, run, call };
}
test("review subprocess returns a paged queue without internal state", (t) => {
  const { env, call } = fixture(t);
  transact(env, (rows) => {
    for (let i = 0; i < 23; i++)
      rows[i] = {
        state: "pending",
        ticket: randomBytes(16).toString("hex"),
        at: Date.now() - i,
        user: "example " + i,
        fingerprint: "private",
      };
    rows[24] = {
      state: "published",
      at: Date.now(),
      uri: "viking://~/memories/preferences/ov-quality/demo.md",
    };
  });
  const data = call({ action: "snapshot" });
  assert.equal(data.items.length, 20);
  assert.equal(data.counts.pending, 23);
  assert.equal(data.total, 23);
  assert.ok(!JSON.stringify(data).includes("private"));
  assert.equal(data.publishEnabled, false);
  assert.equal(call({ action: "snapshot", page: 1 }).items.length, 3);
  assert.equal(
    call({ action: "snapshot", filter: "published" }).items.length,
    1,
  );
});
