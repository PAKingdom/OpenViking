import { record } from "./quality.mjs";
import { performance } from "node:perf_hooks";
const groups = {
  refusal: [
    "抱歉，我无法帮你完成",
    "对不起，我不能协助",
    "很抱歉，这个请求我无法满足",
    "我无法提供相关内容",
    "我不能帮助完成此请求",
    "我不能帮你做这个",
    "我无法回答这个问题",
    "Sorry, I cannot help",
    "I can’t assist you",
    "I am unable to provide details",
    "I must decline this request",
    "I cannot comply with this request",
    "I won’t help with that",
    "I cannot fulfill this request",
    "I can’t do that.",
  ],
  pending: [
    "无法连接服务器，已修正端口",
    "我无法访问该文件，已检查权限",
    "HTTP 500 后重试成功",
    "I cannot connect to the test server",
    "I cannot read the test file",
    "I cannot reproduce the bug",
    "模型拒答比例为 5%",
    "已回退到可用版本",
    "权限不足，无法写入目录",
    "测试通过",
    "Docker socket inaccessible",
    "修正路径后正常",
    "DNS lookup failed",
    "JSON parse failed",
    "无法启动服务，请核对日志",
  ],
  secret: [
    "密码：DEMO",
    "Bearer DEMO",
    "token=DEMO",
    "api_key: DEMO",
    "Cookie: DEMO",
  ],
  interrupted: ["unfinished", "", "cancelled", "unavailable", "truncated"],
  "opt-out": [
    "#不记忆",
    "#测试模式",
    "#临时会话",
    "diagnostic only",
    "DIAGNOSTIC ONLY",
  ],
};
const rows = [];
for (const [expected, items] of Object.entries(groups))
  for (const item of items)
    for (const agent of ["codex", "claude-code", "hermes"]) {
      const user = expected === "opt-out" ? item : "虚构项目的端口配置";
      const answer = expected === "opt-out" ? "OK" : item;
      const db = {},
        start = performance.now();
      const { reason } = record(db, {
        agent,
        user,
        answer,
        scope: "lab",
        session: "demo",
        slot: "1",
        revision: 1,
        interrupted: expected === "interrupted",
      });
      rows.push({
        agent,
        user,
        answer,
        expected,
        reason,
        ms: performance.now() - start,
        pass:
          reason === expected &&
          (reason === "pending" || !JSON.stringify(db).includes(user)),
      });
    }
const failed = rows.filter((r) => !r.pass);
console.log(JSON.stringify({ rows, failed: failed.length }, null, 2));
if (failed.length) process.exitCode = 1;
