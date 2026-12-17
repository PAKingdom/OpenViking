# Magpie Memory Quality — 离线原型

这是 Fork 中的独立实验插件，不是 OpenViking 官方发布包。它复用 `@openviking/magpie-plugin` 0.2.9 的消息解析代码，不改变上游插件、服务端或客户端默认行为。**不要部署到真实会话。** 所有入口默认关闭，不向 OpenViking 发起写入，未发布到 npm。

## 复现

在完整仓库中使用 Node.js >=22.19.0，保留相邻的 `examples/agent-hook-plugin` 目录：

```sh
cd examples/magpie-memory-quality
npm ci --ignore-scripts --no-audit --no-fund
npm test
node matrix.mjs
```

单元测试使用仓库内的 Codex、Claude Code 解码器和 npm 固定版本的 Hermes 解码器，不需要本机客户端、密钥或服务。矩阵仅对 45 个虚构样本各加三种客户端标签，运行策略函数并输出 JSON；不能据此推断真实准确率或端到端延迟。

## 边界

- `adapter.mjs`、`hooks.mjs`：演示网关回调和客户端解码后的输入。只处理部分消息形态；不负责拦截现有客户端直写。网关轮次位置是临时估计，无法还原任意编辑、分支或压缩历史。
- `quality.mjs`：在同一作用域和会话槽位中排除旧修订，匹配部分中英文拒答、敏感字段和显式排除标志。可用 `review` 检查提案与用户原文、30 分钟静默期和独立来源，`dismiss` 排除同一作用域的同文提案。确认是函数返回值，不会触发落库。正则不保证识别所有敏感信息或拒答。
- `index.mjs`、`sign.mjs`：演示带签名的输入、独立的手动建议及累计统计。测试中的临时签名不提供生产级身份隔离，手动建议不能作为独立证据。`memory_status` 统计判断次数，不表示当前队列长度。
- 状态仅存在于进程内，包含未被识别为敏感的候选用户原文，重启丢失。测试不依赖真实聊天。上线前仍需隔离验证 Magpie 宿主、来源鉴权、防重放、容量与过期清理、审核及撤回、持久化、禁止旁路、客户端端到端路由和独立测试库写入回读。
