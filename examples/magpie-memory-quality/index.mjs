import { captureNative } from "./native.mjs";
import { useStore } from "./store.mjs";
import { sessionOptOut, exclude } from "./quality.mjs";
import { lookupNative } from "./recall.mjs";
function authenticate(args, env) {
  let turn = null;
  try {
    const keys = JSON.parse(env.OV_QUALITY_HOOK_KEYS || "{}");
    const id = JSON.parse(args.body)?.agent;
    if (
      typeof id === "string" &&
      Object.hasOwn(keys, id) &&
      Object.values(keys).filter((k) => k === keys[id]).length === 1
    )
      turn = verify(args, keys[id]);
  } catch {
    return null;
  }
  return turn;
}
import { submit } from "./store.mjs";
import { record } from "./quality.mjs";
import { verify } from "./sign.mjs";
import { counts, report } from "./state.mjs";
import { createHash } from "node:crypto";
import { createOrganizerScheduler } from "./organizer-scheduler.mjs";
import { runJob } from "./organize.mjs";

const organizer = createOrganizerScheduler({
  runJob,
  onError: () => {},
});
const str = { type: "string", minLength: 1, maxLength: 65000 };
function tool(description, properties, execute) {
  return {
    description,
    args: {
      type: "object",
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
    execute,
  };
}
export default async function plugin(input, options = {}, env = process.env) {
  if (options.enabled !== true) return { tool: {} };
  organizer.schedule(env, options);
  return {
    tool: {
      ...(Array.isArray(options.nativeRecallAgents) &&
      options.nativeRecallAgents.length
        ? {
            recall_context: tool(
              "Signed native prompt only. Reads reviewed OpenViking context.",
              { body: str, ts: { type: "integer" }, signature: str },
              async (args) => {
                const t = authenticate(args, env),
                  empty = { context: "" };
                if (
                  !t ||
                  t.purpose !== "recall-v1" ||
                  !["hermes", "dsh", "codex", "claude-code"].includes(
                    t.agent,
                  ) ||
                  !options.nativeRecallAgents.includes(t.agent) ||
                  !Array.isArray(options.agents) ||
                  !options.agents.includes(t.agent) ||
                  !Array.isArray(options.nativeAgents) ||
                  !options.nativeAgents.includes(t.agent) ||
                  ![t.session, t.scope].every(
                    (x) => typeof x === "string" && x.trim() && x.length <= 256,
                  ) ||
                  typeof t.user !== "string" ||
                  !t.user.trim() ||
                  t.user.length > 4096
                )
                  return empty;
                const req = {
                  agent: t.agent,
                  scope:
                    "hook:" +
                    createHash("sha256").update(t.scope).digest("hex"),
                  session: t.session,
                  user: t.user,
                };
                const allowed = () =>
                  useStore(
                    options,
                    env,
                    (rows) => !sessionOptOut(rows, req),
                  ) === true;
                if (
                  !allowed() ||
                  exclude(t.user, options) ||
                  t.user.normalize("NFKC").includes("#不召回")
                )
                  return empty;
                const context = await lookupNative(t.user, options, env);
                return context && allowed() ? { context } : empty;
              },
            ),
          }
        : {}),
      capture_turn: tool(
        "Signed hook input only. Native mode sends admitted turns to OpenViking.",
        { body: str, ts: { type: "integer" }, signature: str },
        async (args) => {
          const turn = authenticate(args, env);
          if (turn?.purpose !== undefined) return report({ reason: "invalid" });
          if (!turn) return report({ reason: "unauthorized" });
          if (
            !Array.isArray(options.agents) ||
            !options.agents.includes(turn.agent) ||
            turn.agent === "manual" ||
            (options.gateway === true &&
              options.autoCapture === true &&
              (!Array.isArray(options.nativeAgents) ||
                !options.nativeAgents.includes(turn.agent)))
          )
            return report({ reason: "excluded" });
          if (
            typeof turn.scope !== "string" ||
            turn.scope.length > 256 ||
            !turn.scope.trim() ||
            typeof turn.session !== "string" ||
            typeof turn.slot !== "string"
          )
            return report({ reason: "invalid" });
          if (options.reviewMode === "native")
            return report(await captureNative(turn, options, env));
          const result = submit(options, env, (db) =>
            record(
              db,
              {
                ...turn,
                scope:
                  "hook:" +
                  createHash("sha256").update(turn.scope).digest("hex"),
              },
              Date.now(),
              options,
            ),
          );
          if (result?.reason === "pending") organizer.schedule(env, options);
          return result;
        },
      ),
      remember: tool(
        "Submit a manual suggestion for review, never writes directly.",
        { text: str },
        async ({ text }) => {
          if (typeof text !== "string" || !text.trim() || text.length > 24000)
            return report({ reason: "invalid" });
          if (options.manual !== true) return report({ reason: "disabled" });
          return submit(options, env, (db) =>
            record(
              db,
              {
                user: text,
                answer: text,
                agent: "manual",
                session: createHash("sha256").update(text).digest("hex"),
                scope: "unverified",
                slot: "0",
                revision: 1,
              },
              Date.now(),
              options,
            ),
          );
        },
      ),
      memory_status: tool("Aggregate decisions only.", {}, async () => ({
        ...counts,
      })),
    },
  };
}
