// GUI subprocess only. No registration as a model tool, HTTP listener or shell.
import { transact } from "./store.mjs";
import { list, decide, publish } from "./review.mjs";
import { readFileSync } from "node:fs";
import { validEvidence } from "./quality.mjs";
function snapshot(env, { filter = "all", page = 0 }) {
  if (
    !["all", "pending", "approved", "sending", "published"].includes(filter) ||
    !Number.isSafeInteger(page) ||
    page < 0
  )
    throw Error();
  return transact(env, (rows, data) => {
    const counts = {
      evidence: 0,
      pending: 0,
      approved: 0,
      sending: 0,
      published: 0,
      rejected: 0,
      refusal: 0,
      secret: 0,
      duplicate: 0,
    };
    const active = list(rows);
    const completed = [];
    for (const row of Object.values(rows)) {
      if (row.reserved || !validEvidence(rows, row)) continue;
      if (row.state === "evidence" && !row.organized) counts.evidence++;
      if (row.state === "published") {
        const { agent, at, uri, revision, source, state } = row;
        completed.push({ agent, at, uri, revision, source, state });
      }
      if (
        ["pending", "approved", "sending", "published", "rejected"].includes(
          row.state,
        )
      )
        counts[row.state]++;
    }
    for (const k of ["refusal", "secret", "duplicate"])
      counts[k] = data.stats?.[k] ?? 0;
    const entries = (
      filter === "published"
        ? completed
        : active.filter((r) => filter === "all" || r.state === filter)
    ).sort((a, b) => b.at - a.at);
    const pageSize = 20;
    page = Math.min(
      page,
      Math.max(0, Math.ceil(entries.length / pageSize) - 1),
    );
    const publishEnabled =
      env.OV_QUALITY_PUBLISH === "create-only" &&
      !!env.OV_QUALITY_API_KEY?.trim() &&
      ["http://127.0.0.1:21933", "http://host.docker.internal:21933"].includes(
        env.OV_QUALITY_URL,
      );
    return {
      counts,
      total: entries.length,
      page,
      pageSize,
      items: entries.slice(page * pageSize, (page + 1) * pageSize),
      history: data.history ?? [],
      publishEnabled,
    };
  });
}
async function handle(env, p) {
  if (
    !p ||
    Array.isArray(p) ||
    typeof p !== "object" ||
    Object.keys(p).some(
      (k) => !["action", "ticket", "text", "page", "filter"].includes(k),
    )
  )
    throw Error();
  if (p.action === "snapshot") return snapshot(env, p);
  if (p.action === "purge") return transact(env, () => ({ state: "purged" }));
  if (typeof p.ticket !== "string" || !/^[\da-f-]{36}$/.test(p.ticket))
    throw Error();
  if (["approve", "reject"].includes(p.action))
    return decide(env, p.action, p.ticket, p.text);
  if (["publish", "reconcile"].includes(p.action))
    return publish(env, p.ticket, p.action === "reconcile");
  throw Error();
}
try {
  const input = readFileSync(0, "utf8");
  if (input.length > 8192) throw Error();
  process.stdout.write(
    JSON.stringify(await handle(process.env, JSON.parse(input))),
  );
} catch {
  process.stderr.write("Review request failed\n");
  process.exitCode = 1;
}
