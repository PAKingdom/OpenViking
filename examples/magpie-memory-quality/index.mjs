import { record } from "./quality.mjs";
import { verify } from "./sign.mjs";
import { db, counts, report } from "./state.mjs";
import { randomUUID } from "node:crypto";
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
          const turn = verify(args, env.OV_QUALITY_SIGNING_KEY);
          if (!turn) return report({ reason: "unauthorized" });
          if (
            !Array.isArray(options.agents) ||
            !options.agents.includes(turn.agent)
          )
            return report({ reason: "excluded" });
          return report(record(db, turn));
        },
      ),
      remember: tool(
        "Submit a manual suggestion for review, never writes directly.",
        { text: str },
        async ({ text }) => {
          if (options.manual !== true) return report({ reason: "disabled" });
          return report(
            record(db, {
              user: text,
              answer: text,
              agent: "manual",
              session: randomUUID(),
              scope: "unverified",
              slot: "0",
              revision: 1,
            }),
          );
        },
      ),
      memory_status: tool("Aggregate decisions only.", {}, async () => ({
        ...counts,
      })),
    },
  };
}
