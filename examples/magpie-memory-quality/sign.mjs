import { createHmac, timingSafeEqual } from "node:crypto";
function mac(body, ts, key) {
  return createHmac("sha256", key)
    .update(`ov-quality/1|${ts}|${body}`)
    .digest();
}
export function sign(turn, key, ts = Date.now()) {
  const body = JSON.stringify(turn);
  return { body, ts, signature: mac(body, ts, key).toString("hex") };
}
export function verify(args, key) {
  const { body, ts, signature } = args;
  if (
    typeof key !== "string" ||
    key.length < 32 ||
    !Number.isSafeInteger(ts) ||
    Math.abs(ts - Date.now()) > 60000 ||
    typeof body !== "string" ||
    body.length > 65000 ||
    typeof signature !== "string" ||
    !/^([a-f0-9]{64})$/.test(signature)
  )
    return null;
  if (!timingSafeEqual(mac(body, ts, key), Buffer.from(signature, "hex")))
    return null;
  try {
    return JSON.parse(body);
  } catch {
    return null;
  }
}
