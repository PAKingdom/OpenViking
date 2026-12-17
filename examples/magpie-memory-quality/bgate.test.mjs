import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { runInNewContext } from "node:vm";
import * as quality from "./quality.mjs";
import { transact } from "./store.mjs";
import { list, decide, claim } from "./review.mjs";

import { organize } from "./organize.mjs";
test("organized evidence -> suggestion -> human approval -> edit invalidates publication", async (t) => {
  const env = {
    ...fixture(t),
    OVQ_ORGANIZE: "1",
    OVQ_EDITOR_KEY: randomBytes(32).toString("hex"),
  };
  transact(env, (rows) => {
    quality.record(rows, turn, Date.now() - 1900000, {
      reviewMode: "organized",
    });
  });
  const draft = "Synthetic preference";
  const send = async () =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              items: [{ draft, quotes: [{ index: 0, quote: turn.user }] }],
            }),
          },
        },
      ],
    });
  assert.equal((await organize(env, send)).added, 1);
  const item = snapshot(env).items[0];
  assert.equal(item.draft, draft);
  assert.equal(item.user, turn.user);
  assert.throws(() => claim(env, item.ticket));
  const approved = decide(env, "approve", item.ticket, "edited preference");
  transact(env, (rows) => capture(rows, { revision: 2, user: "replacement" }));
  assert.equal(snapshot(env).total, 0);
  assert.throws(() => claim(env, approved.ticket));
});
test("same input retry suspends an edited approval without losing it", async (t) => {
  const env = {
    ...fixture(t),
    OVQ_ORGANIZE: "1",
    OVQ_EDITOR_KEY: randomBytes(32).toString("hex"),
  };
  const put = (changes) =>
    transact(env, (rows) =>
      quality.record(
        rows,
        { ...turn, provisional: true, ...changes },
        Date.now() - 2000000,
        { reviewMode: "organized" },
      ),
    );
  put({});
  await organize(env, async () =>
    Response.json({
      choices: [
        {
          finish_reason: "stop",
          message: {
            content: JSON.stringify({
              items: [
                {
                  draft: "Synthetic preference",
                  quotes: [{ index: 0, quote: turn.user }],
                },
              ],
            }),
          },
        },
      ],
    }),
  );
  const approved = decide(
    env,
    "approve",
    snapshot(env).items[0].ticket,
    "my edit",
  );
  assert.equal(put({ reserve: true, revision: 2 }).reason, "reserved");
  assert.equal(snapshot(env).total, 0);
  assert.throws(() => claim(env, approved.ticket));
  assert.equal(
    put({ requiresReservation: true, revision: 2 }).reason,
    "duplicate",
  );
  assert.equal(snapshot(env).items[0]?.text, "my edit");
  assert.equal(snapshot(env).items[0].ticket, approved.ticket);
  put({ reserve: true, revision: 3 });
  put({
    requiresReservation: true,
    revision: 3,
    answer: "I cannot help with that",
  });
  assert.equal(snapshot(env).total, 0);
  assert.throws(() => claim(env, approved.ticket));
});
const turn = {
  scope: "example",
  agent: "codex",
  session: "one",
  slot: "a",
  revision: 1,
  user: "Synthetic quote",
  answer: "Example acknowledgement",
};
function capture(rows, changes = {}) {
  quality.record(rows, { ...turn, ...changes }, Date.now(), {
    reviewMode: "organized",
  });
}
function fixture(t) {
  const dir = mkdtempSync(join(process.env.TMPDIR || tmpdir(), "bgate-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return {
    OV_QUALITY_STORE_KEY: randomBytes(32).toString("hex"),
    OV_QUALITY_DIR: dir,
    OV_QUALITY_OWNER: "example",
  };
}
function snapshot(env) {
  const result = spawnSync(process.execPath, ["admin.mjs"], {
    cwd: import.meta.dirname,
    env,
    encoding: "utf8",
    input: '{"action":"snapshot"}',
  });
  assert.equal(result.status, 0, result.stderr);
  return JSON.parse(result.stdout);
}

test("organized capture is counted but never reviewable directly", (t) => {
  const env = fixture(t);
  const ticket = transact(env, (rows) => {
    capture(rows);
    const [row] = Object.values(rows);
    assert.equal(row.state, "evidence");
    assert.equal(row.user, turn.user);
    assert.ok(row.ticket);
    assert.deepEqual(list(rows), []);
    quality.record(rows, { ...turn, slot: "ordinary" });
    assert.equal(list(rows)[0].state, "pending");
    return row.ticket;
  });
  for (const action of ["approve", "reject"])
    assert.throws(() => decide(env, action, ticket, "example"), /stale/);
  assert.throws(() => claim(env, ticket), /stale/);
  const { counts, total } = snapshot(env);
  assert.equal(counts.evidence, 1);
  assert.equal(counts.pending, 1);
  assert.equal(total, 1);
});
