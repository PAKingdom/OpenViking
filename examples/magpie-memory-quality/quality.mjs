import { createHash, randomUUID } from "node:crypto";
const digest = (...xs) =>
  createHash("sha256").update(JSON.stringify(xs)).digest("hex");
const refusal =
  /我(?:不能|无法)帮(?:你|您)(?:做|完成|处理)|i must decline (?:this|your) request|i (?:can['’]t|cannot) do that\b|(?:我|本模型)?(?:无法|不能|不便|不可以|不会)(?:为你|为您|直接|继续|协助你|帮你)?(?:提供|协助|帮助|满足|支持该请求|回答|执行这个请求|生成此类)|(?:i|we)\s+(?:cannot|can['’]t|won['’]t|am unable to|are unable to)\s+(?:help|assist|provide|comply|fulfill|support|answer)|(?:抱歉|对不起)[，, ]*(?:我)?(?:不能|无法)/iu;
// Some hosts wrap a failed request in a normal assistant message.
// Check the final line, not every error mentioned during troubleshooting.
function outcome(answer) {
  const text = answer.normalize("NFKC").trim();
  if (
    refusal.test(text) ||
    /我(?:不能|无法)帮(?:你|您)(?:写|生成|实现)|\bi['’]m unable to (?:help|assist|comply)\b/iu.test(
      text,
    )
  )
    return "refusal";
  const last = text.slice(text.lastIndexOf("\n") + 1).trim();
  const failed =
    /^(?:(?:api |request |internal server )?error:|(?:request|build|deployment|task) (?:failed|timed out)\b|(?:最终|仍然|本次)?(?:执行|部署|构建|请求|任务|测试)(?:失败|超时|未完成)(?:$|[。!:.]))/iu;
  const recovered =
    /(?:已修复|重试成功|全部通过|验证通过|已恢复|retried successfully|tests passed|resolved successfully)[。.!\s]*$/iu;
  return failed.test(last) && !recovered.test(last) ? "incomplete" : "pending";
}
const secret =
  /(?:password|passwd|api[_-]?key|token|密码|密钥|cookie)\s*[:=：]|bearer\s+\S+|-----BEGIN .*PRIVATE KEY|\bsk-[\w-]{10,}/iu;
const valid = (x) =>
  typeof x === "string" && x.trim().length > 0 && x.length <= 256;
const hashProposal = (p) => digest(p.scope, p.text.normalize("NFKC").trim());
export function admissible(text, options = {}) {
  return (
    typeof text === "string" &&
    !!text.trim() &&
    text.length <= 400 &&
    !exclude(text, options) &&
    !refusal.test(text.normalize("NFKC"))
  );
}

export function exclude(value, options = {}) {
  const rules = options.excludePhrases ?? [];
  const normalized = value.normalize("NFKC").toLowerCase();
  if (secret.test(normalized)) return "secret";
  if (/#(?:不记忆|临时会话|测试模式)|diagnostic only/i.test(normalized))
    return "opt-out";
  if (
    !Array.isArray(rules) ||
    rules.length > 100 ||
    rules.some(
      (x) =>
        !valid(x) ||
        normalized.includes(x.normalize("NFKC").trim().toLowerCase()),
    )
  )
    return "filtered";
  return "";
}
const MAX_ENTRIES = 1024;
const MAX_OPT_OUTS = 1024;
const optOuts = new WeakMap();
const denied = new WeakMap();
export function loadDenied(db, entries) {
  denied.set(db, new Set(entries));
}
export function sessionOptOut(db, { scope, agent, session, user }) {
  const source = digest(scope, agent, session);
  let state = optOuts.get(db);
  if (state?.sources.has(source)) return true;
  if (
    agent === "manual" ||
    typeof user !== "string" ||
    !user.normalize("NFKC").includes("#临时会话")
  )
    return state?.blocked ?? false;
  for (const [id, row] of Object.entries(db))
    if (row.source === source && row.state !== "sending") delete db[id];
  if (!state) {
    state = { sources: new Set(), blocked: false };
    optOuts.set(db, state);
  }
  // Never evict a session's opt-out to make room for another.
  if (state.sources.size >= MAX_OPT_OUTS) state.blocked = true;
  else state.sources.add(source);
  return true;
}
export function record(db, t, now = Date.now(), options = {}) {
  const { scope, agent, session, slot, revision, user, answer } = t;
  if (
    ![scope, agent, session, slot].every(valid) ||
    !Number.isSafeInteger(revision) ||
    revision < 1
  )
    return { reason: "invalid" };
  if (sessionOptOut(db, t)) return { reason: "opt-out" };
  const source = digest(scope, agent, session),
    id = digest(source, slot),
    prior = db[id];
  if (prior?.state === "sending") return { reason: "sending" };
  const fingerprint = digest(
    user,
    answer,
    !!t.interrupted,
    !!t.rejected,
    options.excludePhrases,
  );
  if (!prior && Object.keys(db).length >= MAX_ENTRIES)
    return { reason: "capacity" };
  if (prior?.revision > revision) return { reason: "stale" };
  const inputHash = t.provisional ? digest(user) : undefined;
  if (t.provisional && t.reserve) {
    if (prior?.revision === revision) return { reason: "stale" };
    // Suspend identical evidence until the reply also matches. Drop edits immediately.
    const row =
      prior?.inputHash === inputHash
        ? prior
        : { source, inputHash, provisional: true, at: now };
    db[id] = { ...row, revision, reserved: true };
    return { reason: "reserved" };
  }
  const completing = prior?.reserved && prior.revision === revision;
  if (
    (t.requiresReservation && !completing) ||
    (completing && prior.inputHash !== inputHash)
  )
    return { reason: "stale" };
  if (
    prior &&
    prior.fingerprint === fingerprint &&
    (prior.revision === revision || (t.provisional && prior.provisional))
  ) {
    prior.revision = revision;
    delete prior.reserved;
    return { reason: prior.state === "rejected" ? "dismissed" : "duplicate" };
  }
  const row = (db[id] = {
    revision,
    fingerprint,
    inputHash,
    source,
    scopeHash: digest(scope),
    manual: agent === "manual" || !!t.provisional,
    provisional: !!t.provisional,
    at: now,
  });
  const reason =
    prior?.revision === revision && !completing
      ? "conflict"
      : t.interrupted
        ? "interrupted"
        : t.rejected
          ? "refusal"
          : [user, answer].some(
                (x) => typeof x !== "string" || !x.trim() || x.length > 24000,
              )
            ? "incomplete"
            : exclude(user, options) ||
              exclude(answer, options) ||
              outcome(answer);
  // No assistant text is retained; only pending user evidence lives in this in-memory prototype.
  if (reason === "pending") {
    const proposal = hashProposal({ scope: t.scope, text: user });
    if (db["deny:" + proposal] || denied.get(db)?.has(proposal))
      return { reason: "dismissed" };
    row.proposal = proposal;
    row.user = user;
    row.ticket = randomUUID();
    row.state = options.reviewMode === "organized" ? "evidence" : "pending";
    row.agent = agent;
  }
  return { reason };
}
export function validEvidence(rows, r, { allowReserved = false } = {}) {
  if (["published", "sending", "rejected"].includes(r.state)) return true;
  if (!r.dependencies) return !r.draft;
  return (
    Array.isArray(r.dependencies) &&
    r.dependencies.length > 0 &&
    r.dependencies.every(({ id, ticket }) => {
      const x = rows[id];
      return (
        x?.state === "evidence" &&
        (allowReserved || !x.reserved) &&
        ticket &&
        x.ticket === ticket &&
        r.scopeHash === x.scopeHash
      );
    })
  );
}
export function dismiss(db, p) {
  const key = "deny:" + hashProposal(p);
  if (!db[key] && Object.keys(db).length >= MAX_ENTRIES)
    return { reason: "capacity" };
  db[key] = true;
  return { reason: "dismissed" };
}
export function review(db, p, now = Date.now(), { quietMs = 1800000 } = {}) {
  if (
    !valid(p.scope) ||
    !valid(p.quote) ||
    p.quote.trim().length < 4 ||
    typeof p.text !== "string" ||
    !p.text.trim() ||
    p.text.length > 400 ||
    secret.test(p.text.normalize("NFKC")) ||
    refusal.test(p.text.normalize("NFKC"))
  )
    return { state: "invalid" };
  if (db["deny:" + hashProposal(p)]) return { state: "dismissed" };
  const rows = Object.values(db).filter(
    (x) => x.scopeHash === digest(p.scope) && x.user?.includes(p.quote),
  );
  if (!rows.length) return { state: "no-evidence" };
  const eligible = rows.filter((x) => now - x.at >= quietMs);
  const sources = new Set(
    eligible.filter((x) => !x.manual).map((x) => x.source),
  );
  const verified = new Set(
    eligible
      .filter(
        (x) =>
          !x.manual &&
          x.user.trim() === p.quote.trim() &&
          p.text.trim() === p.quote.trim(),
      )
      .map((x) => x.source),
  );
  return {
    state:
      verified.size >= 2
        ? "confirmed"
        : eligible.length
          ? "candidate"
          : "waiting",
    sources: sources.size,
  };
}
export function savePrivacy(db) {
  const p = optOuts.get(db);
  return p ? { blocked: p.blocked, sources: [...p.sources] } : null;
}
export function loadPrivacy(db, p) {
  if (p) optOuts.set(db, { blocked: p.blocked, sources: new Set(p.sources) });
}
