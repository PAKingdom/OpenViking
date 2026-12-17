import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { spawnSync } from "node:child_process";
import plugin from "./index.mjs";
import { sign } from "./sign.mjs";
function fixture(t) {
  const dir = mkdtempSync(join(process.cwd(), ".tmp-ovq-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = {
    OV_QUALITY_DIR: dir,
    OV_QUALITY_STORE_KEY: randomBytes(32).toString("hex"),
    OV_QUALITY_OWNER: "lab",
    OV_QUALITY_URL: "http://127.0.0.1:21933",
    OV_QUALITY_API_KEY: "synthetic-fixture-key",
    OV_QUALITY_HOOK_KEYS: JSON.stringify({
      demo: randomBytes(32).toString("hex"),
    }),
  };
  const opts = { enabled: true, persist: true, manual: true, agents: ["demo"] };
  return { dir, env, opts };
}
const example = "Synthetic amber trees use port 4481";
const turn = {
  agent: "demo",
  session: "s1",
  slot: "1",
  scope: "lab",
  revision: 1,
  user: example,
  answer: "tested",
};
test("persistent mode fails closed when missing key, retains encrypted candidates across processes", async (t) => {
  const { env, opts, dir } = fixture(t);
  const call = async (e) =>
    (await plugin({}, opts, e)).tool.remember.execute({ text: example });
  assert.equal((await call({})).reason, "storage-error");
  assert.equal((await call(env)).reason, "pending");
  assert.equal(
    (
      await call({
        ...env,
        OV_QUALITY_STORE_KEY: randomBytes(32).toString("hex"),
      })
    ).reason,
    "storage-error",
  );
  assert.equal(
    (await call({ ...env, OV_QUALITY_OWNER: "unrelated" })).reason,
    "storage-error",
  );
  assert.equal((await call(env)).reason, "duplicate");
  const files = readdirSync(dir);
  assert.ok(files.length);
  for (const f of files)
    assert.ok(!readFileSync(join(dir, f)).includes(example));
  const result = spawnSync(process.execPath, ["review.mjs", "list"], {
    env: { ...process.env, ...env },
    encoding: "utf8",
  });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout)[0].user, example);
});
import { transact } from "./store.mjs";
import * as review from "./review.mjs";
import { record, sessionOptOut } from "./quality.mjs";
test("reject across sessions, scoped suppression and expiration", (t) => {
  const { env } = fixture(t);
  const put = (a) =>
    transact(env, (r) => record(r, { ...turn, ...a }, Date.now() - 1800001));
  put({});
  put({ session: "s2" });
  const rows = transact(env, review.list);
  assert.equal(rows[0].sources, 2);
  assert.equal(review.decide(env, "reject", rows[0].ticket).state, "dismissed");
  assert.equal(transact(env, review.list).length, 0);
  assert.equal(put({ session: "s3" }).reason, "dismissed");
  assert.equal(put({ scope: "other" }).reason, "pending");
  transact(env, (r) => record(r, { ...turn, scope: "old" }, 0));
  assert.equal(transact(env, review.list).length, 1);
});
test("only reviewed revision can be approved, edits are rechecked, publish is off by default", async (t) => {
  const { env } = fixture(t);
  transact(env, (r) => record(r, turn));
  const old = transact(env, review.list)[0];
  transact(env, (r) =>
    record(r, { ...turn, user: "new content", revision: 2 }),
  );
  assert.throws(() => review.decide(env, "approve", old.ticket, "old content"));
  const row = transact(env, review.list)[0];
  assert.throws(() =>
    review.decide(env, "approve", row.ticket, "ＴＯＫＥＮ＝ＤＥＭＯ"),
  );
  assert.equal(
    review.decide(env, "approve", row.ticket, "revised content").state,
    "approved",
  );
  const approved = transact(env, review.list)[0];
  assert.equal(approved.text, "revised content");
  assert.ok(!approved.user);
  await assert.rejects(review.publish(env, approved.ticket));
});
test("gateway opt out survives new database handles, storage errors never allow recall", async (t) => {
  const { env } = fixture(t);
  transact(env, (r) => sessionOptOut(r, { ...turn, user: "#临时会话" }));
  assert.equal(transact(env, (r) => record(r, turn)).reason, "opt-out");
  const bad = { ...env, OV_QUALITY_STORE_KEY: "wrong" };
  assert.throws(() => transact(bad, review.list));
});
import { onRequest, onResponse } from "./hooks.mjs";
function gatewayFixture(t) {
  const { env, opts } = fixture(t);
  const ctx = {
    protocol: "chat",
    agent: "demo",
    origin: "gateway-key",
    key: { id: "unit" },
    session: "gateway",
    state: {},
    success: true,
    options: { ...opts, gateway: true, autoCapture: true, keyIds: ["unit"] },
  };
  const body = { messages: [{ role: "user", content: example }] };
  const reply = {
    choices: [
      {
        finish_reason: "stop",
        message: { role: "assistant", content: "tested" },
      },
    ],
  };
  return { env, ctx, body, reply };
}
test("changed gateway input withdraws approval before any response", async (t) => {
  const { env, ctx, body, reply } = gatewayFixture(t);
  await onRequest(body, ctx, env);
  await onResponse(reply, ctx, env);
  const [old] = transact(env, review.list);
  const approved = review.decide(env, "approve", old.ticket, example);
  body.messages[0].content = "replacement input";
  await onRequest(body, ctx, env);
  assert.throws(() => review.claim(env, approved.ticket), /stale ticket/);
  assert.deepEqual(transact(env, review.list), []);
  assert.doesNotMatch(transact(env, (r) => JSON.stringify(r)), /replacement input|amber trees/);
  await onResponse(reply, ctx, env);
  assert.equal(transact(env, review.list)[0].user, "replacement input");
});
test("missing newer callback still fences an older gateway response", async (t) => {
  const { env, ctx, body, reply } = gatewayFixture(t);
  await onRequest(body, ctx, env);
  body.messages[0].content = "changed";
  await onRequest(body, { ...ctx, state: {} }, env);
  await onResponse(reply, ctx, env);
  assert.deepEqual(transact(env, review.list), []);
});
test("identical regeneration suspends approval until the exact reply repeats", async (t) => {
  const { env, ctx, body, reply } = gatewayFixture(t);
  await onRequest(body, ctx, env);
  await onResponse(reply, ctx, env);
  const [old] = transact(env, review.list);
  const approved = review.decide(env, "approve", old.ticket, "edited");
  await onRequest(body, ctx, env);
  assert.throws(() => review.claim(env, approved.ticket), /stale ticket/);
  await onResponse(reply, ctx, env);
  assert.equal(review.claim(env, approved.ticket).content, "edited");
  body.messages[0].content = "changed during send";
  await onRequest(body, ctx, env);
  await onResponse(reply, ctx, env);
  assert.ok(review.claim(env, approved.ticket, true).uri);
});
test("gateway recall uses the explicitly supplied environment", async (t) => {
  const { ctx, env, body } = gatewayFixture(t);
  body.model = "synthetic";
  Object.assign(ctx.options, { autoRecall: true, recallModels: [body.model], peerId: "lab" });
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw Error("offline"); });
  await onRequest(body, ctx, env);
  assert.equal(fetch.mock.callCount(), 1);
});
test("gateway and operator share state after reload, error blocks capture", async (t) => {
  const { env, ctx, body, reply } = gatewayFixture(t);
  await onRequest(body, ctx, env);
  await onResponse(reply, ctx, env);
  const all = transact(env, review.list);
  assert.equal(all.length, 1);
  assert.equal(all[0].user, example);
  await onRequest(body, ctx, { ...env, OV_QUALITY_STORE_KEY: "bad" });
  assert.ok(!ctx.state.quality);
});
test("only exact content plus recognized OV v1 footer passes", () => {
  const tail = '\n\n<!-- MEMORY_FIELDS\n{\n  "version": 1\n}\n-->';
  assert.ok(review.matches(example + tail, example));
  assert.ok(review.matches(example, example));
  for (const x of [
    example + "!" + tail,
    example + tail + "extra",
    example + tail.replace("1", "2"),
    example + tail.replace("1", '1,"other":true'),
  ])
    assert.ok(!review.matches(x, example));
});
test("rejection preserves revision fences and does not restore withdrawn text", (t) => {
  const { env } = fixture(t);
  const put = (x) => transact(env, (r) => record(r, { ...turn, ...x }));
  put({ revision: 3 });
  review.decide(env, "reject", transact(env, review.list)[0].ticket);
  assert.equal(put({ revision: 2, user: "older version" }).reason, "stale");
  assert.equal(transact(env, review.list).length, 0);
});
test("operator publication claim cannot be rejected or reused as a new approval", (t) => {
  const { env } = fixture(t);
  transact(env, (r) => record(r, turn));
  const item = transact(env, review.list)[0];
  const a = review.decide(env, "approve", item.ticket, example);
  const started = review.claim(env, a.ticket);
  assert.equal(transact(env, review.list)[0].state, "sending");
  assert.throws(() => review.decide(env, "reject", a.ticket));
  assert.throws(() => review.claim(env, a.ticket));
  assert.equal(review.claim(env, a.ticket, true).uri, started.uri);
});
test("ciphertext corruption fails closed without resetting pending records", async (t) => {
  const { env, dir } = fixture(t);
  transact(env, (r) => record(r, turn));
  const { DatabaseSync } = await import("node:sqlite");
  const sql = new DatabaseSync(join(dir, "pool.sqlite"));
  try {
    sql.exec("UPDATE vault SET value='tampered'");
    assert.throws(() => transact(env, review.list));
    assert.equal(
      sql.prepare("SELECT value FROM vault").get().value,
      "tampered",
    );
  } finally {
    sql.close();
  }
});
test("two operator processes may only approve once", async (t) => {
  const { env } = fixture(t);
  transact(env, (r) => record(r, turn));
  const item = transact(env, review.list)[0];
  const { spawn } = await import("node:child_process");
  const run = () =>
    new Promise((resolve, reject) => {
      const c = spawn(
        process.execPath,
        ["review.mjs", "approve", item.ticket],
        {
          env: { ...process.env, ...env },
          stdio: ["pipe", "ignore", "ignore"],
        },
      );
      c.once("error", reject);
      c.once("exit", resolve);
      c.stdin.end(example);
    });
  assert.deepEqual((await Promise.all([run(), run()])).sort(), [0, 1]);
  assert.equal(transact(env, review.list)[0].state, "approved");
});
test("an uncertain send survives expiry and opt-out without retrying or exposing its text", (t) => {
  const { env } = fixture(t);
  transact(env, (r) => record(r, turn));
  const a = review.decide(
    env,
    "approve",
    transact(env, review.list)[0].ticket,
    example,
  );
  review.claim(env, a.ticket);
  transact(env, (r) => {
    Object.values(r)[0].at = 0;
    sessionOptOut(r, { ...turn, user: "#临时会话" });
  });
  const item = transact(env, review.list)[0];
  assert.equal(item.state, "sending");
  assert.equal(item.text, undefined);
  assert.throws(() => review.claim(env, a.ticket));
  assert.ok(review.claim(env, a.ticket, true).uri);
});
test("identical stable input across two sessions is corroborated but never auto-published", (t) => {
  const { env } = fixture(t);
  transact(env, (r) => {
    for (const session of ["a", "b"])
      record(r, { ...turn, session }, Date.now() - 1800001);
  });
  assert.ok(
    transact(env, review.list).every(
      (x) => x.sources === 2 && x.state === "pending",
    ),
  );
  const [first] = transact(env, review.list);
  review.decide(env, "approve", first.ticket, "edited");
  assert.deepEqual(transact(env, review.list).map((x) => x.sources), [2, 2]);
});
