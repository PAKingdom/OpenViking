import { createHash } from "node:crypto";
import { record, sessionOptOut, admissible, exclude } from "./quality.mjs";
import { useStore } from "./store.mjs";
import { recallConfig } from "./recall.mjs";
const hash = (...parts) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");
// Only signed final turns. No history, instructions from other turns or raw tool output.
export async function captureNative(t, options, env) {
  const cfg = recallConfig(env, { options });
  if (
    !cfg ||
    !options.persist ||
    (options.gateway && options.autoCapture) ||
    !Array.isArray(options.nativeAgents) ||
    !options.nativeAgents.includes(t.agent) ||
    !["codex", "hermes", "claude-code", "dsh"].includes(t.agent) ||
    t.reserve ||
    t.requiresReservation
  )
    return { reason: "invalid" };
  t = {
    ...t,
    scope: "hook:" + createHash("sha256").update(t.scope).digest("hex"),
  };
  const sid = "ovq-" + hash(t.scope, t.agent, t.session).slice(0, 40);
  const id = hash(sid, t.slot);
  let steps = [];
  const claim = useStore(options, env, (rows, data) => {
    if (!data) return { reason: "invalid" };
    if (sessionOptOut(rows, t)) return { reason: "opt-out" };
    // Use the same admission rules without persisting text or generating a review row.
    const decision = record(Object.create(null), t, Date.now(), options);
    if (decision.reason === "invalid") return decision;
    if (
      decision.reason === "refusal" &&
      Array.isArray(t.verifiedSteps) &&
      t.verifiedSteps.length <= 20 &&
      typeof t.user === "string" &&
      t.user.trim() &&
      !exclude(t.user, options) &&
      typeof t.answer === "string" &&
      !exclude(t.answer, options)
    ) {
      const ids = new Set();
      for (const step of t.verifiedSteps) {
        if (
          step?.verified !== true ||
          step.status !== "success" ||
          typeof step.id !== "string" ||
          !/^[a-z0-9_-]{1,64}$/i.test(step.id) ||
          ids.has(step.id) ||
          !admissible(step.summary, options) ||
          step.summary.includes(t.user) ||
          record(
            {},
            { ...t, rejected: false, answer: step.summary },
            Date.now(),
            options,
          ).reason !== "pending"
        )
          continue;
        ids.add(step.id);
        steps.push({
          role: "assistant",
          content: step.summary,
          turn_id: hash(id, step.id),
          peer_id: cfg.peerId,
        });
      }
      if (steps.length) decision.reason = "pending";
    }
    const receipts = (data.nativeReceipts ??= {});
    const now = Date.now();
    for (const [k, v] of Object.entries(receipts))
      if (v.status !== "uncertain" && now - v.at > 30 * 86400000)
        delete receipts[k];
    const prev = receipts[id];
    if (prev?.status === "uncertain") return { reason: "unconfirmed" };
    if (
      prev?.status === "sent" &&
      !(
        prev.stepsOnly &&
        t.revision > prev.rev &&
        !steps.length &&
        decision.reason === "pending"
      )
    )
      return { reason: "duplicate" };
    if (prev && prev.rev >= t.revision) return { reason: "stale" };
    if (!prev && Object.keys(receipts).length >= 8192)
      return { reason: "capacity" };
    receipts[id] = {
      rev: t.revision,
      stepsOnly: !!steps.length,
      at: now,
      status: decision.reason === "pending" ? "uncertain" : "blocked",
    };
    return decision;
  });
  if (claim.reason !== "pending") return claim;
  const messages = steps.length
    ? steps
    : [
        { role: "user", content: t.user, turn_id: id },
        {
          role: "assistant",
          content: t.answer,
          turn_id: id,
          peer_id: cfg.peerId,
        },
      ];
  try {
    const res = await fetch(
      `${cfg.baseUrl}/api/v1/sessions/${sid}/messages/batch`,
      {
        method: "POST",
        redirect: "error",
        signal: AbortSignal.timeout(3500),
        headers: {
          "X-API-Key": cfg.apiKey,
          "content-type": "application/json",
        },
        body: JSON.stringify({ messages }),
      },
    );
    const out = await res.json();
    if (
      !res.ok ||
      out.status !== "ok" ||
      out.result?.session_id !== sid ||
      out.result?.added !== messages.length
    )
      return { reason: "unconfirmed" };
    return useStore(options, env, (_, data) => {
      data.nativeReceipts[id].status = "sent";
      return { reason: "pending", destination: "native-session" };
    });
  } catch {
    return { reason: "unconfirmed" };
  }
}
