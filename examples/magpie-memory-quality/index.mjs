import { submit } from "./store.mjs";
import { record } from "./quality.mjs";
import { verify } from "./sign.mjs";
import { counts, report } from "./state.mjs";
import { createHash } from "node:crypto";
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
  return {
    tool: {
      capture_turn: tool(
        "Signed hook input only. No production writes.",
        { body: str, ts: { type: "integer" }, signature: str },
        async (args) => {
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
            return report({ reason: "unauthorized" });
          }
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
          return submit(options, env, (db) =>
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
