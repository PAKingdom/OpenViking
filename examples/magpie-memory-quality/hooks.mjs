import { sessionOptOut, exclude, record } from "./quality.mjs";
import { recall } from "./recall.mjs";
import { prepare, finish } from "./adapter.mjs";
import { report } from "./state.mjs";
import { submit, useStore } from "./store.mjs";
let sequence = 0;
export async function onRequest(body, ctx, env = process.env) {
  const options = ctx.options;
  if (options?.enabled !== true || options.gateway !== true) return;
  const req = prepare(body, ctx, ++sequence);
  if (!req) return;
  const decision = useStore(options, env, (rows, data) => {
    if (sessionOptOut(rows, req)) return { reason: "opt-out" };
    if (data) req.revision = ++data.clock;
    if (exclude(req.user, options) || req.user.length > 24000)
      return options.autoCapture === true
        ? record(rows, { ...req, answer: "[excluded]" }, Date.now(), options)
        : { reason: "excluded" };
    if (options.autoCapture === true) {
      const result = record(rows, { ...req, reserve: true }, Date.now(), options);
      if (result.reason !== "reserved") return result;
      req.requiresReservation = true;
    }
    return null;
  });
  if (decision) {
    report(decision);
    return;
  }
  ctx.state ||= {};
  if (options.autoCapture === true) ctx.state.quality = req;
  return recall(body, ctx, req, env);
}
export async function onResponse(reply, ctx, env = process.env) {
  const req = ctx.state?.quality;
  if (!req) return;
  try {
    submit(ctx.options, env, (rows) => finish(rows, req, reply, ctx));
  } finally {
    delete ctx.state.quality;
  }
}
