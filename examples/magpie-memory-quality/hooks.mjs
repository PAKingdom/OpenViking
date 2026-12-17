import { sessionOptOut, exclude, record } from "./quality.mjs";
import { recall } from "./recall.mjs";
import { prepare, finish } from "./adapter.mjs";
import { db, report } from "./state.mjs";
let sequence = 0;
export async function onRequest(body, ctx) {
  if (ctx.options?.enabled !== true || ctx.options?.gateway !== true) return;
  const req = prepare(body, ctx, ++sequence);
  if (!req) return;
  if (sessionOptOut(db, req)) {
    report({ reason: "opt-out" });
    return;
  }
  if (exclude(req.user, ctx.options) || req.user.length > 24000) {
    if (ctx.options.autoCapture === true)
      report(
        record(db, { ...req, answer: "[excluded]" }, Date.now(), ctx.options),
      );
    return;
  }
  ctx.state ||= {};
  if (ctx.options.autoCapture === true) ctx.state.quality = req;
  return recall(body, ctx, req);
}
export async function onResponse(reply, ctx) {
  const req = ctx.state?.quality;
  if (!req) return;
  try {
    report(finish(db, req, reply, ctx));
  } finally {
    delete ctx.state.quality;
  }
}
