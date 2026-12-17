import { transact } from "./store.mjs";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
import { randomUUID, createHash } from "node:crypto";
import { admissible, validEvidence } from "./quality.mjs";
const visible = (rows, r) =>
  r.ticket && !r.reserved && r.state !== "evidence" && validEvidence(rows, r);
import { request } from "@openviking/magpie-plugin/http.mjs";

// Operator-only entry point. No approval or content listing via MCP.
export function list(rows) {
  const all = Object.values(rows);
  return all
    .filter((r) => visible(rows, r))
    .map((r) => {
      const sources = new Set(
        all
          .filter(
            (x) =>
              x.proposal === r.proposal &&
              !x.manual &&
              ["pending", "approved", "sending", "published"].includes(
                x.state,
              ) &&
              Date.now() - x.at >= 1800000,
          )
          .map((x) => x.source),
      );
      return {
        ticket: r.ticket,
        state: r.state,
        user: r.user,
        ...(r.state === "pending" && r.draft ? { draft: r.draft } : {}),
        text: r.text,
        agent: r.agent,
        revision: r.revision,
        at: r.at,
        sources: sources.size,
        scopeHash: r.scopeHash,
        source: r.source,
      };
    });
}
function lookup(rows, ticket) {
  const r =
    typeof ticket === "string" &&
    ticket &&
    Object.values(rows).find((x) => x.ticket === ticket && visible(rows, x));
  if (!r) throw Error("stale ticket");
  return r;
}
export function decide(env, action, ticket, text) {
  return transact(env, (rows, data) => {
    const r = lookup(rows, ticket);
    if (action === "reject" && ["pending", "approved"].includes(r.state)) {
      if (
        Object.values(rows).some(
          (x) => x.proposal === r.proposal && x.state === "sending",
        )
      )
        throw Error("already sending");
      for (const x of Object.values(rows))
        if (x.proposal === r.proposal && x.ticket) {
          delete x.user;
          delete x.draft;
          delete x.text;
          delete x.ticket;
          x.state = "rejected";
        }
      data.denied ??= [];
      if (!data.denied.includes(r.proposal)) {
        if (data.denied.length >= 1024) throw Error("dismissal capacity");
        data.denied.push(r.proposal);
      }
      return { state: "dismissed" };
    }
    if (
      action !== "approve" ||
      r.state !== "pending" ||
      !admissible(text, data.policy)
    )
      throw Error("invalid approval");
    r.text = text.trim();
    delete r.user;
    delete r.draft;
    r.ticket = randomUUID();
    r.state = "approved";
    return { state: r.state, ticket: r.ticket };
  });
}
const hashText = (text) => createHash("sha256").update(text).digest("hex");
function checkHash(actual, expectedHash) {
  if (typeof actual !== "string") return false;
  if (hashText(actual) === expectedHash) return true;
  const body = actual.replace(
    /\n\n<!-- MEMORY_FIELDS\n\{\s*"version"\s*:\s*1\s*\}\n-->$/u,
    "",
  );
  return hashText(body) === expectedHash;
}
export function matches(actual, expected) {
  return checkHash(actual, hashText(expected));
}
export function claim(env, ticket, recover = false) {
  return transact(env, (rows, data) => {
    const r = lookup(rows, ticket);
    if (recover) {
      if (r.state !== "sending") throw Error("nothing to reconcile");
      return { uri: r.uri, expectedHash: r.expectedHash };
    }
    if (r.state !== "approved" || !admissible(r.text, data.policy))
      throw Error("approval required");
    const content = r.text;
    delete r.text;
    r.state = "sending";
    const hash = hashText(JSON.stringify([r.scopeHash, content]));
    r.uri = `viking://~/memories/preferences/ov-quality/${hash}.md`;
    r.expectedHash = hashText(content);
    return { uri: r.uri, content, expectedHash: r.expectedHash };
  });
}
export async function publish(env, ticket, recover = false) {
  if (
    env.OV_QUALITY_PUBLISH !== "create-only" ||
    !env.OV_QUALITY_API_KEY?.trim() ||
    !["http://127.0.0.1:21933", "http://host.docker.internal:21933"].includes(
      env.OV_QUALITY_URL,
    )
  )
    throw Error("publishing disabled");
  const cfg = { baseUrl: env.OV_QUALITY_URL, timeoutMs: 15000 };
  cfg.apiKey = env.OV_QUALITY_API_KEY;
  const { uri, content, expectedHash } = claim(env, ticket, recover);
  // Sending is an explicit irreversible boundary. A retry can only create the same path.
  const read = () =>
    request(
      cfg,
      "/api/v1/content/read?" + new URLSearchParams({ uri, raw: "true" }),
    );
  if (!recover)
    try {
      await request(cfg, "/api/v1/content/write", {
        body: { uri, content, mode: "create", wait: true },
      });
    } catch (err) {
      if (![409, 400].includes(err.status)) throw err;
    }
  if (!checkHash(await read(), expectedHash)) throw Error("readback mismatch");
  return transact(env, (rows) => {
    const r = lookup(rows, ticket);
    if (r.state !== "sending" || r.expectedHash !== expectedHash)
      throw Error("changed during publish");
    r.state = "published";
    r.at = Date.now();
    delete r.ticket;
    delete r.text;
    return { state: r.state, uri };
  });
}
if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const [action, ticket] = process.argv.slice(2);
  try {
    const env = process.env;
    const result =
      action === "list"
        ? transact(env, list)
        : action === "purge"
          ? transact(env, (rows) => ({ remaining: list(rows).length }))
          : ["publish", "reconcile"].includes(action)
            ? await publish(env, ticket, action === "reconcile")
            : decide(
                env,
                action,
                ticket,
                action === "approve" ? readFileSync(0, "utf8") : undefined,
              );
    console.log(JSON.stringify(result));
  } catch {
    console.error(
      "Review failed. Check storage, current ticket and permissions. If sending, verify the remote result before retrying.",
    );
    process.exitCode = 1;
  }
}
