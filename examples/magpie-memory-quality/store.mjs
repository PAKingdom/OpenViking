import { validEvidence } from "./quality.mjs";
function discardStale(rows) {
  for (const [id, row] of Object.entries(rows)) {
    // Identical retries only suspend the ticket; edits replace its evidence.
    if (!row.dependencies || validEvidence(rows, row, { allowReserved: true }))
      continue;
    for (const link of row.dependencies) {
      const source = rows[link.id];
      if (source?.state === "evidence" && source.ticket === link.ticket)
        delete source.organized;
    }
    delete rows[id];
  }
}
import { createRequire } from "node:module";
import {
  createHash,
  createCipheriv,
  createDecipheriv,
  randomBytes,
} from "node:crypto";
import { mkdirSync, lstatSync, chmodSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { loadDenied, loadPrivacy, savePrivacy } from "./quality.mjs";
import { db, report } from "./state.mjs";
const require = createRequire(import.meta.url);
function connect(file) {
  const sql = process.versions.bun
    ? new (require("bun:sqlite").Database)(file, { create: true })
    : new (require("node:sqlite").DatabaseSync)(file);
  return sql;
}
function seal(key, aad, data) {
  const iv = randomBytes(12),
    cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(aad);
  const text = Buffer.concat([
    cipher.update(JSON.stringify(data), "utf8"),
    cipher.final(),
  ]);
  return Buffer.concat([iv, cipher.getAuthTag(), text]).toString("base64");
}
function open(key, aad, encoded) {
  const bytes = Buffer.from(encoded, "base64"),
    cipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(0, 12));
  cipher.setAAD(aad);
  cipher.setAuthTag(bytes.subarray(12, 28));
  return JSON.parse(
    Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString(
      "utf8",
    ),
  );
}
// Keep verification and mutation in one short, synchronous, cross-process transaction.
export function transact(env, fn) {
  const {
    OV_QUALITY_DIR: dir,
    OV_QUALITY_STORE_KEY: hex,
    OV_QUALITY_OWNER: owner,
  } = env;
  if (
    !dir ||
    !isAbsolute(dir) ||
    !/^[-A-Za-z0-9_]{1,80}$/.test(owner || "") ||
    !/^([a-f0-9]{64})$/i.test(hex || "")
  )
    throw Error("invalid storage configuration");
  const key = Buffer.from(hex, "hex"),
    aad = createHash("sha256")
      .update(
        JSON.stringify([
          "ov-quality/v1",
          owner,
          env.OV_QUALITY_URL,
          env.OV_QUALITY_API_KEY,
        ]),
      )
      .digest();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (
    !info.isDirectory() ||
    (process.platform !== "win32" && info.mode & 0o077)
  )
    throw Error("private directory required");
  const file = join(dir, "pool.sqlite");
  if (lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink())
    throw Error("invalid store");
  const sql = connect(file);
  try {
    if (process.platform !== "win32") chmodSync(file, 0o600);
    sql.exec(
      "PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL; BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS vault (id INTEGER PRIMARY KEY, value TEXT NOT NULL)",
    );
    const prev = sql.prepare("SELECT value FROM vault WHERE id=1").get();
    const data = prev
      ? open(key, aad, prev.value)
      : { rows: {}, clock: 0, privacy: null };
    loadPrivacy(data.rows, data.privacy);
    loadDenied(data.rows, data.denied || []);
    const now = Date.now();
    for (const [id, row] of Object.entries(data.rows)) {
      if (
        typeof row.at === "number" &&
        now - row.at >= 30 * 86400000 &&
        row.state !== "sending"
      )
        delete data.rows[id];
    }
    discardStale(data.rows);
    const result = fn(data.rows, data);
    discardStale(data.rows);
    const decision = result?.reason;
    if (["refusal", "secret", "duplicate"].includes(decision)) {
      data.stats ??= {};
      data.stats[decision] = (data.stats[decision] ?? 0) + 1;
    }
    if (
      ["purged", "approved", "dismissed", "published"].includes(result?.state)
    ) {
      data.history ??= [];
      data.history.unshift({
        at: Date.now(),
        action: result.state,
        agent: result.agent ?? "operator",
      });
      data.history.length = Math.min(100, data.history.length);
    }
    if (result?.then) throw Error("async transaction");
    data.privacy = savePrivacy(data.rows);
    sql
      .prepare("INSERT OR REPLACE INTO vault VALUES (1,?)")
      .run(seal(key, aad, data));
    sql.exec("COMMIT");
    return result;
  } finally {
    sql.close();
  }
}
export function useStore(options, env, fn) {
  if (options.persist !== true) return fn(db, null);
  try {
    return transact(env, (rows, data) => {
      data.policy = { excludePhrases: options.excludePhrases ?? [] };
      return fn(rows, data);
    });
  } catch {
    return { reason: "storage-error" };
  }
}
export function submit(options, env, fn) {
  return report(useStore(options, env, fn));
}
