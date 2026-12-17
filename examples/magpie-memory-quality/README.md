# Magpie Memory Quality · 阶段 2

`0.2.0-dev` 是 OpenViking Fork 的实验插件。它复用 `@openviking/magpie-plugin` 0.2.9 的消息解析、查询构造和上下文封装。所有入口默认关闭。**仅用于隔离验证**。插件可查询 OpenViking 并将结果附到发往模型的请求中。采集仅进入内存候选池，插件不调用长期记忆写入或提交接口。

## 复现测试

在完整仓库中使用 Node.js >=22.19.0，保留相邻的 `examples/agent-hook-plugin` 目录。

```sh
cd examples/magpie-memory-quality
npm ci --ignore-scripts --no-audit --no-fund
npm test
node matrix.mjs
```

单元测试使用仓库内的 Codex、Claude Code 解码器及固定版本的 Hermes 解码器。矩阵包含 45 个虚构样本，每个使用三个客户端标签运行。它衡量规则回归，不衡量模型准确率。

`lab.py` 需要 Python 3、Docker、已有 Magpie 和 OpenViking 镜像，以及已验证的 Linux Bun 可执行文件。设置 `LAB_OV_IMAGE` 为本地 OpenViking 镜像 ID，`LAB_IMAGE` 为本地 Magpie 镜像 ID（默认读取名为 magpie 的容器的镜像 ID）。`LAB_BUN` 指向可供 docker cp 读取、文件名为 magpie-bun 的程序（默认取 magpie 容器内的 1.4.5）。运行 `python lab.py`。只使用可信的本地镜像和 Bun。脚本启动两个临时容器，共享断网的回环网络，不绑定生产卷、不发布端口，退出时移除测试容器及匿名卷。

测试在临时 OpenViking 创建一次性账户和一条虚构偏好。向量和模型回复由固定测试服务生成。真实 Magpie 执行 `plugin add`、`plugin options`、MCP Hub 调用及 Chat Completions 回调，断言上游收到的请求是否含召回标记。测试不使用真实用户密钥。Responses、Anthropic、Gemini 仅有解析器级测试。未验证生产网络权限、流式模型、多轮工具续接或客户端自动触发。

## 配置边界

- `enabled` 是总开关。`gateway` 启用网关回调，`autoCapture` 和 `autoRecall` 分别显式启用。要求稳定会话 ID、`agents` 及 `keyIds` 双白名单。身份信任以网关认证的密钥为准；Agent 标识只用于筛选。仅允许同一用户信任域，不能用此配置隔离多个用户。
- `nativeAgents` 指定原生 Hook 接管的客户端，网关对其同时跳过自动召回和采集。两条采集通道同时开启时，签名提交仅接受该列表中的 Agent。`excludedModels` 可额外排除模型，内置排除 `group/ov-memory` 和 `group/ov-embedding`。标题、子代理、缺少完整历史的请求和可识别的原生注入会跳过。
- `autoRecall` 还要求 `recallModels` 精确匹配请求模型及设置 `peerId`。查询使用 `peer_scope=actor`，允许用户本人和指定 peer 的内容。网关下游可能进行路由和重试，只允许全部上游均获授权的模型。`OV_QUALITY_URL` 仅接受 `http://127.0.0.1:21933` 或 `http://host.docker.internal:21933`。通过 Magpie 进程环境提供 `OV_QUALITY_API_KEY` 用户密钥，不在 Options 中保存凭据。插件宿主环境仅适合可信插件。
- `excludePhrases` 是最多 100 条字面短语，匹配后不保留候选。`#不召回` 仅跳过查询，`#不记忆` 跳过本轮查询和采集，`#临时会话` 清除当前作用域会话的待审记录并在本进程中停止该会话的查询和采集。仅在插件能识别的消息上生效，不控制网关自己的日志、客户端本地历史或其他插件。

## MCP Hub

| 工具 | 用途 |
|---|---|
| `ov-quality__capture_turn` | 接收 `sign.mjs` 签名的 JSON，使用 `agent`、`scope`、`session`、`slot`、正整数 `revision`、`user` 和 `answer`。`OV_QUALITY_HOOK_KEYS` 由运行环境提供，格式为 Agent 名到独立随机密钥的 JSON 对象，密钥至少 32 字符。签名时钟偏差限制为 60 秒。 |
| `ov-quality__remember` | 需启用 `manual`，仅接收不可信手动提案，不能独立确认。Magpie 工具上下文不提供网关 Key ID，访问权限由宿主限制，网关白名单不适用于 MCP。 |
| `ov-quality__memory_status` | 仅返回进程内累计决策计数，包含重复或失效的历史判断。 |

签名 Hook 的 `review` 和 `dismiss` 使用同一作用域。将提交的原始 `scope` 按 UTF-8 计算 SHA-256，取小写十六进制并在前面拼接 `hook:`。此值仅用于内部候选匹配，不能代替身份认证。

## 限制

- 每个内存库的候选、失效标记和驳回记录合计最多 1024 条。满时新增记录返回 `capacity`，重复驳回仍然有效。`#临时会话` 标记独立保存，最多记录 1024 个不同会话，永不淘汰。第 1025 个不同会话申请退出时，该库所有会话停止采集和召回，释放槽位也不会恢复。重启后内存记录和限制状态清空。候选保留用户文本，不保存助手原文。签名防篡改，不能加密内容。拒答和敏感字段检测基于规则，存在误判与漏判。已经发出的召回请求无法因之后的拒答撤销。
- 网关通过历史位置估计槽位，不保证恢复分支。手动提案和网关估计的槽位都不能自动确证。稳定修订号由签名客户端提供。`review` 仅作为函数对用户引文、静默期及独立来源做检查，确认不触发写入。进程间不共享去重状态。
- 本插件不修改现有客户端 Hook，不拦截直连 REST/MCP。后续阶段再处理持久化、人工审核、客户端接管和真实写入。请勿同时为同一来源开启多套采集。
