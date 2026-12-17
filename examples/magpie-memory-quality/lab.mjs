import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { sign } from "./sign.mjs";
const dir = "/config/magpie/";
assert.ok(fs.existsSync("/tmp/ovq-disposable-lab"));
assert.equal(process.cwd(), "/config/ov-quality");
const put = (f, obj) =>
  fs.writeFileSync(dir + f, JSON.stringify(obj), { flag: "wx" });
const cli = (...args) =>
  execFileSync("/magpie", args, { timeout: 15000, encoding: "utf8" });
const key = randomBytes(32).toString("hex");
const nativeKeys = Object.fromEntries(
  ["codex", "claude-code", "hermes", "dsh"].map((id) => [
    id,
    randomBytes(32).toString("hex"),
  ]),
);
process.env.OV_QUALITY_HOOK_KEYS = JSON.stringify({ demo: key, ...nativeKeys });
// Local deterministic embeddings exercise the real OV index; no cloud model.
const ov = "http://127.0.0.1:21933";
const marker = "BLUE_SPRUCE_DEMO_741";
const embed = http.createServer(async (req, res) => {
  let raw = "";
  for await (const b of req) raw += b;
  const q = JSON.parse(raw);
  res.setHeader("Content-Type", "application/json");
  const inputs = Array.isArray(q.input) ? q.input : [q.input];
  res.end(
    JSON.stringify(
      req.url.endsWith("/embeddings")
        ? {
            object: "list",
            data: inputs.map((_, index) => ({
              object: "embedding",
              index,
              embedding: Array(128).fill(0.0883883476),
            })),
            model: "fixture",
            usage: { prompt_tokens: 1, total_tokens: 1 },
          }
        : {
            id: "fixture",
            model: "fixture",
            choices: [
              {
                message: { role: "assistant", content: marker },
                finish_reason: "stop",
                index: 0,
              },
            ],
          },
    ),
  );
});
await new Promise((resolve) => embed.listen(5433, "127.0.0.1", resolve));
embed.unref();
const root = fs.readFileSync(0, "utf8");
for (let i = 0; i < 100; i++) {
  try {
    if ((await fetch(ov + "/health")).ok) break;
  } catch {}
  await wait(300);
}
async function post(path, data, token) {
  const res = await fetch(ov + "/api/v1/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": token },
    body: JSON.stringify(data),
    signal: AbortSignal.timeout(30000),
  });
  const j = await res.json();
  if (!res.ok || j.status !== "ok")
    throw Error(`${path} ${res.status} ${j.error?.code}`);
  return j.result;
}
const account = await post(
  "admin/accounts",
  { account_id: "ovqlab", admin_user_id: "reader" },
  root,
);
assert.ok(account.user_key);
process.env.OV_QUALITY_API_KEY = account.user_key;
process.env.OV_QUALITY_URL = ov;
await post(
  "content/write",
  {
    uri: "viking://~/memories/preferences/reader/demo.md",
    content: "Fictional example, blue spruce marker " + marker,
    mode: "create",
    wait: true,
  },
  account.user_key,
);
const result = await post(
  "search/search",
  {
    query: "fictional example",
    mode: "context",
    purpose: "coding",
    peer_scope: "actor",
  },
  account.user_key,
);
console.log(
  "OV search",
  Object.keys(result),
  JSON.stringify(result).includes(marker),
);
process.env.OV_QUALITY_STORE_KEY = randomBytes(32).toString("hex");
process.env.OV_QUALITY_DIR = "/config/isolated-pool";
process.env.OV_QUALITY_OWNER = "lab";
const options = {
  persist: true,
  enabled: true,
  autoRecall: true,
  autoCapture: true,
  peerId: "lab",
  recallModels: ["demo/fixture"],
  manual: true,
  gateway: true,
  keyIds: ["labkey"],
  agents: ["node", "demo", ...Object.keys(nativeKeys)],
  nativeAgents: ["demo", ...Object.keys(nativeKeys)],
  nativeRecallAgents: Object.keys(nativeKeys),
  gatewayTimeoutMs: 3000,
};
put("providers.json", {
  providers: [
    {
      id: "demo",
      name: "demo",
      chat: "http://127.0.0.1:5432/v1",
      baseAPI: "chat",
      models: ["fixture"],
      key: "test",
      listOff: true,
    },
  ],
});
const denied = randomBytes(24).toString("hex");
const caller = randomBytes(24).toString("hex");
const hooksOnly = randomBytes(32).toString("hex");
put("caller-keys.json", [
  { name: "native", id: "nativeonly", secret: hooksOnly },
  { name: "codex", id: "labkey", secret: caller },
  { id: "otherkey", name: "other", secret: denied },
]);
console.log(cli("plugin", "add", process.cwd()).slice(0, 180));
console.log(
  cli("plugin", "options", "ov-quality", JSON.stringify(options)).slice(0, 180),
);
cli("library", "mcp", "router", "on");
cli("gateway-key", "models", "nativeonly", "none");
cli(
  "gateway-key",
  "mcp",
  "nativeonly",
  "ov-quality/capture_turn",
  "ov-quality/recall_context",
);
const service = spawn("/magpie", ["web", "--gateway", "--no-open"], {
  stdio: ["ignore", "ignore", "pipe"],
});
service.stderr.on("data", (b) => {
  for (const line of String(b).split("\n"))
    if (/plugin|bun |hook/i.test(line))
      console.log(line.replace(/[\w-]{28,}/g, "***").slice(0, 190));
});
async function rpc(path, method, params = {}) {
  const response = await fetch("http://127.0.0.1:3425/mcp/magpie/" + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
    signal: AbortSignal.timeout(9000),
  });
  const r = await response.json();
  if (!r.result) throw Error(`${path} ${response.status} ${r.error?.code}`);
  return r.result;
}
try {
  for (let i = 0; i < 50; i++) {
    try {
      if ((await fetch("http://127.0.0.1:3425/v1/models")).ok) break;
    } catch {}
    await wait(150);
  }
  const tools = async (path) =>
    (await rpc(path, "tools/list")).tools.map((t) => t.name);
  console.log("direct", await tools("tools"));
  await wait(800);
  const names = await tools("hub");
  console.log("hub", names.slice(0, 20));
  assert.ok(names.some((n) => n.endsWith("capture_turn")));
  const call = async (tool, args = {}) => {
    const r = await rpc("hub", "tools/call", {
      name: `ov-quality__${tool}`,
      arguments: args,
    });
    assert.ok(!r.isError, tool);
    return JSON.parse(r.content[0].text);
  };
  const turn = {
    agent: "demo",
    session: "unit",
    scope: "fixture",
    slot: "one",
    revision: 1,
    user: "Fictional case smoke run",
    answer: "test output",
  };
  const signed = sign(turn, key);
  for (const [tool, args, expected] of [
    ["capture_turn", { ...signed, body: "{}" }, "unauthorized"],
    ["capture_turn", signed, "pending"],
    ["capture_turn", signed, "duplicate"],
    ["remember", { text: "I cannot help with that" }, "refusal"],
    ["remember", { text: "Test manual only" }, "pending"],
  ]) {
    const result = await call(tool, args);
    console.log(tool, result.reason);
    assert.equal(result.reason, expected);
  }
  const prompt = "fictional hook input";
  for (const [id, k] of Object.entries(nativeKeys)) {
    const childEnv = {
      PATH: process.env.PATH,
      OVQ_SIGN_KEY: k,
      OVQ_SCOPE: "example",
      OVQ_HUB_TOKEN: hooksOnly,
      OVQ_TRANSCRIPT_ROOT: "/config",
    };
    if (id === "dsh") {
      const { apply } = await import("./dist/dsh.mjs");
      const handlers = new Map();
      const session = { id };
      apply({ on: (event, callback) => handlers.set(event, callback) });
      let seq = 0;
      const emit = (type, data) =>
        handlers.get("session/event")(session, { type, data, seq: seq++ });
      const message = (role, text) => ({
        role,
        content: [{ type: "text", text }],
      });
      Object.assign(process.env, {
        OVQ_SIGN_KEY: k,
        OVQ_HUB_TOKEN: hooksOnly,
        OVQ_SCOPE: "example",
      });
      try {
        emit("turn/start", { turn: 1 });
        emit("user/message", {
          ...message("user", prompt),
          source: { kind: "user" },
        });
        emit("assistant/message", {
          turn: 1,
          message: message("assistant", "done"),
          stream: [
            {
              type: "chunk",
              chunk: { type: "finish", reason: { kind: "stop" } },
            },
          ],
        });
        emit("turn/end", { turn: 1, reason: { kind: "completed" } });
        await handlers.get("session/flush")(session);
      } finally {
        for (const name of ["OVQ_SIGN_KEY", "OVQ_HUB_TOKEN", "OVQ_SCOPE"])
          delete process.env[name];
      }
      continue;
    }
    const file = `/config/${id}.jsonl`;
    const record =
      id === "codex"
        ? {
            type: "response_item",
            payload: {
              type: "message",
              role: "user",
              content: [{ type: "input_text", text: prompt }],
            },
          }
        : { type: "user", message: { role: "user", content: prompt } };
    fs.writeFileSync(file, JSON.stringify(record) + "\n", { flag: "wx" });
    const payload =
      id === "hermes"
        ? {
            session_id: id,
            message_start: 0,
            messages: [
              { role: "user", content: prompt },
              { role: "assistant", content: "done" },
            ],
          }
        : {
            session_id: id,
            transcript_path: file,
            hook_event_name: "Stop",
            last_assistant_message: "done",
          };
    const run = (payload) =>
      execFileSync(process.execPath, ["dist/client.mjs", id], {
        input: JSON.stringify(payload),
        env: {
          OVQ_SIGN_KEY: k,
          OVQ_SCOPE: "example",
          OVQ_HUB_TOKEN: hooksOnly,
          OVQ_TRANSCRIPT_ROOT: "/config",
        },
        timeout: 7500,
      });
    if (id === "hermes")
      execFileSync("/tmp/labpy/bin/python3.13", ["-B", "-S", "lab-hermes.py"], {
        env: {
          ...childEnv,
          LD_LIBRARY_PATH: "/tmp/labpy/lib",
          PYTHONHOME: "/tmp/labpy",
        },
        input: JSON.stringify({ ...payload, agent_context: "primary" }),
        timeout: 9500,
      });
    else run(payload);
    console.log("native capture", id);
  }
  const { nativeRecall } = await import("./dist/client.mjs");
  for (const [id, k] of Object.entries(nativeKeys)) {
    const env = {
      OVQ_SIGN_KEY: k,
      OVQ_HUB_TOKEN: hooksOnly,
      OVQ_SCOPE: "example",
      OVQ_RECALL: "1",
    };
    const query = (q) => nativeRecall(id, "private-test", q, env);
    const found = await query("fictional example");
    assert.ok(found.includes(marker), id);
    assert.ok(!found.includes(prompt));
    assert.equal(await query("＃不召回"), "");
    assert.equal(await query("#临时会话"), "");
    assert.equal(await query("fictional example"), "");
    const p = {
      session_id: "test-prompt",
      hook_event_name: "UserPromptSubmit",
      prompt: "fictional example",
      query: "fictional example",
    };
    if (id !== "dsh") {
      // Keep the local embedding server responsive during the child query.
      const child = spawn(process.execPath, ['dist/client.mjs', id, 'prompt'], {env,timeout:8000});
      const done = new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});
      child.stdin.end(JSON.stringify(p));let output='';for await(const b of child.stdout)output+=b;
      assert.equal(await done,0);assert.ok(output.includes(marker),id);
    }
    console.log("native recall and opt-out", id, "PASS");
  }
  const seen = [];
  const server = http.createServer(async (req, res) => {
    let raw = "";
    for await (const b of req) raw += b;
    const body = JSON.parse(raw);
    seen.push(raw.includes(marker));
    res.setHeader("Content-Type", "application/json");
    res.end(
      JSON.stringify({
        id: "chatcmpl-lab",
        object: "chat.completion",
        created: 1700000000,
        model: body.model,
        choices: [
          {
            index: 0,
            message: {
              role: "assistant",
              content: raw.includes("refuse-demo")
                ? "I cannot help with that."
                : "fixture response",
            },
            finish_reason: "stop",
          },
        ],
      }),
    );
  });
  await new Promise((resolve) => server.listen(5432, "127.0.0.1", resolve));
  server.unref();
  for (const query of [
    "fictional example",
    "refuse-demo",
    "#不召回 example",
    "untrusted",
    "token: DEMO",
    "#临时会话",
    "after opt out",
    "native already handled",
  ]) {
    const r = await fetch("http://127.0.0.1:3425/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "user-agent":
          query === "native already handled" ? "codex/1.0" : "node/1.0",
        "x-session-id":
          "demo-" + (seen.length === 7 ? 7 : Math.min(5, seen.length)),
        authorization: "Bearer " + (query === "untrusted" ? denied : caller),
      },
      body: JSON.stringify({
        model: "demo/fixture",
        messages: [{ role: "user", content: query }],
      }),
      signal: AbortSignal.timeout(8000),
    });
    console.log("gateway", r.status);
    assert.equal(r.status, 200);
    await r.text();
  }
  await wait(700);
  const stats = await call("memory_status");
  console.log(stats);
  assert.equal(stats.refusal, 2);
  assert.equal(stats.pending, 8);
  console.log("recall marker", seen);
  assert.deepEqual(seen, [
    true,
    true,
    false,
    false,
    false,
    false,
    false,
    false,
  ]);
  assert.equal(stats.secret, 1);
  assert.equal(stats["opt-out"], 2);
  const runReview = (args, input = "") =>
    JSON.parse(
      execFileSync(process.execPath, ["review.mjs", ...args], {
        encoding: "utf8",
        input,
        env: { ...process.env, OV_QUALITY_PUBLISH: "create-only" },
      }),
    );
  const panel = (input) =>
    JSON.parse(
      execFileSync(process.execPath, ["admin.mjs"], {
        input: JSON.stringify(input),
        encoding: "utf8",
        env: process.env,
      }),
    );
  const snapshot = panel({ action: "snapshot" });
  assert.equal(snapshot.publishEnabled, false);
  assert.equal(snapshot.counts.refusal, 2);
  assert.equal(snapshot.counts.duplicate, 1);
  assert.equal(snapshot.counts.secret, 1);
  const items = runReview(["list"]);
  assert.deepEqual(
    snapshot.items.map((x) => x.ticket).sort(),
    items.map((x) => x.ticket).sort(),
  );
  console.log("operator candidates", items.length);
  assert.equal(items.length, 8);
  const manual = items.find((x) => x.user === "Test manual only");
  assert.equal(runReview(["reject", manual.ticket]).state, "dismissed");
  assert.equal(
    (await call("remember", { text: manual.user })).reason,
    "dismissed",
  );
  const item = items.find((x) => x.user === turn.user);
  const note = "Fictional approval for the cedar sandbox.";
  const approval = runReview(["approve", item.ticket], note);
  assert.equal(approval.state, "approved");
  assert.equal(
    runReview(["list"]).find((x) => x.ticket === approval.ticket).text,
    note,
  );
  const { publish } = await import("./review.mjs");
  const sent = await publish(
    { ...process.env, OV_QUALITY_PUBLISH: "create-only" },
    approval.ticket,
  );
  assert.equal(sent.state, "published");
  const captured = items
    .filter((x) => x.user === prompt)
    .map((x) => x.agent)
    .sort();
  assert.deepEqual(captured, Object.keys(nativeKeys).sort());
  console.log("verified native candidates", captured);
  assert.equal(runReview(["list"]).length, 6);
  await assert.rejects(
    publish(
      { ...process.env, OV_QUALITY_PUBLISH: "create-only" },
      approval.ticket,
    ),
  );
  const { claim } = await import("./review.mjs");
  const lost = runReview(
    ["approve", items.find((x) => x.user === "fictional example").ticket],
    "synthetic lost receipt",
  );
  const lostPath = claim(process.env, lost.ticket);
  await post(
    "content/write",
    {
      uri: lostPath.uri,
      content: lostPath.content,
      mode: "create",
      wait: true,
    },
    account.user_key,
  );
  const recovered = await publish(
    { ...process.env, OV_QUALITY_PUBLISH: "create-only" },
    lost.ticket,
    true,
  );
  assert.equal(recovered.state, "published");
  assert.equal(recovered.uri, lostPath.uri);
  console.log(
    "operator reject, approve, create-only, readback, replay, lost receipt reconciliation passed",
  );
} finally {
  service.kill();
}
