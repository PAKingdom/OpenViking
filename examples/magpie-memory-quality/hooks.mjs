import { gateway } from "./adapter.mjs";
import { db, report } from "./state.mjs";
let sequence = 0;
export async function onRequest(body, ctx) {
  if (ctx.options?.enabled !== true || ctx.options?.gateway !== true) return;
  ctx.state ||= {};
  ctx.state.quality = { body, revision: ++sequence };
}
export async function onResponse(reply, ctx) {
  const req = ctx.state?.quality;
  if (!req) return;
  try {
    report(gateway(db, req.body, reply, ctx, req.revision));
  } finally {
    delete ctx.state.quality;
  }
}
