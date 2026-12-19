# Magpie Memory Quality · 0.7.0-dev

## Native 模式（显式启用）

签名客户端设置 `reviewMode: "native"`、`enabled: true`、`persist: true`，在 `agents` 和 `nativeAgents` 列出受信客户端；关闭 `gateway`、`autoCapture` 和 `manual`，停用旧定时整理任务。沿用召回连接、用户权限、peer 和加密存储配置。下文方案 B 为旧模式，不能并行采集。

仅将通过检查的当前用户消息和助手回复成对追加到 OpenViking 会话；服务器按自身策略自动提取，不经过人工审核。回执 pending 仅表示已接收，不保证产生长期记忆。过滤并非事实核验。签名端若独立提供 `verifiedSteps`（id、verified=true、status=success、summary），拒答时仅允许通过检查的独立结果；普通终轮事件不推断步骤。已发送的轮次不会因后续编辑自动撤回。旧候选不回放。回退前暂停采集，恢复旧包和配置；回退不删除已经提交的 OpenViking 会话。

**原生回执与去重：** `sent` 回执保留 30 天，超过 30 天后重放同一轮次可能再次追加。写入结果不明确时，`uncertain` 回执永不过期，阻止重发，须人工核对。每个存储最多容纳 8192 条原生回执（含 `uncertain` 和 `blocked`）；清理过期回执后若仍满，新位置返回 `capacity`，不发送消息。

**[从零安装、旧版迁移、四端配置、检查和回滚](deploy/README.md)** · [Compose 模板](deploy/compose.yaml) · [密钥初始化](deploy/init.py) · [Windows 计划任务](deploy/schedule.ps1)

## English quick start

Use `main` from this fork. Follow the [installation guide](deploy/README.md). Build with `npm ci --ignore-scripts`, `npm run build` and `npm test`. The template uses `organized` review. To enable automatic extraction, explicitly change `reviewMode` to `native` before importing options. Configure signed client keys and OpenViking access; leave the organizer and its Windows task off.

Native sends accepted user **and assistant** text to the server, without a review gate. Detected refusals are skipped by turn. Only separately verified step summaries supplied by a trusted client can survive a refused turn. Existing messages are not retracted on edits. Old candidates are not replayed.

**Native receipts and deduplication:** `sent` receipts are retained for 30 days. Replaying a turn after that window may append it again. An ambiguous write leaves an `uncertain` receipt that never expires and blocks retries until manually reconciled. Each store holds up to 8192 native receipts, including `uncertain` and `blocked` entries. If the store is still full after expired receipts are removed, new slots return `capacity` without sending messages.

## 适用范围（以下审核流程仅适用于旧模式）

管理页通过 Magpie 的 `magpie.page` 清单加载。原生 Memory 保持独立。候选管理依赖配套的 Magpie 管理接口和持久化配置，普通 MCP 无法调用 `admin.mjs`。界面中的已发布列表只覆盖当前候选库仍保留的发布记录。拦截、敏感和重复计数从启用本版本的持久化开始累计，操作记录最多 100 条，不包含正文。隔离测试需要先运行 `npm run build`，并使用含 `/usr/local` Python 3.13 的 OpenViking 测试镜像。

`organized` 模式 是 OpenViking Fork 中的实验插件，复用官方 `@openviking/magpie-plugin` 0.2.9 的消息解析、查询构造和上下文封装。**仅供隔离验收**。默认关闭所有入口。MCP 和网关只能提出候选，发布必须通过管理页面或本地审核命令单独确认。每条必须由操作者提供、确认最终正文。当前仅支持用户同意跨项目使用的个人偏好。不要把项目或 peer 私有内容发布到个人偏好目录。

## 方案 B：先整理再审核

Magpie 插件内置去重后台整理器。采集成功后会安排一次延迟检查，证据静置约 30 分钟后调用 `group/ov-memory`，只生成待审核候选，不自动发布。插件重载后会继续检查积压。Windows 计划任务仅作为无请求期间或插件故障时的恢复手段。需显式设置 `OVQ_ORGANIZE=1` 和限 `group/ov-memory` 的 `OVQ_EDITOR_KEY`，不在参数或选项中保存密钥。

单次只处理同一作用域中静置至少 30 分钟、未被排除的 20 条以内原文（单条最多 4096、合计最多 12000 个 UTF-16 单元），超长证据暂不提交。只将原文数组发往该模型组，调用会产生模型费用。每批最多 8 个个人偏好建议，需逐字匹配证据。程序无法判断引文能否逻辑上支持结论，请核对后再批准。模型错误保留原文待重试，结果为空则标为已处理。修改、撤回或过期会使关联的未发布建议失效。没有自动发布或免审模式。不要同时安排多个任务。

## 管理页面接入（隔离环境）

使用配套 Magpie Fork 的 `feat/strict-routing` 分支。将构建后的 `ov-quality` 安装在只有管理员可改的专用目录，安装 spec 须为该目录的规范绝对路径，不能使用软链接。目录内依赖与管理脚本必须可信。将 `OVQ_ADMIN_SPEC` 和 `OVQ_ADMIN_DIR` 都设为同一路径，`OVQ_ADMIN_NODE` 设为受信 Node 可执行文件的绝对路径。管理进程需使用与采集插件相同的持久库环境。任意一项缺失时审核接口关闭。仅在所有 GUI 用户都有资格查看原文和审核的独立管理环境中启用。页面使用现有管理权限，没有单独用户角色。不要把未经信任的客户端加入同一管理环境。

`OV_QUALITY_PUBLISH` 默认留空。若管理宿主设置 `create-only`，可通过页面二次确认发布。管理员可用 `review.mjs` 单独发布。不要在插件选项中填写凭据。策略变动影响此后收到的请求，审批使用最近一次采集保存的排除短语。已发布视图不是完整的远端目录。

## 客户端采集（实验）

先在完整仓库中 `npm ci --ignore-scripts`、`npm run build`，再运行 `npm test`、`python -B -m unittest hermes_test` 和下文隔离验证。`dist` 由本地构建生成。不要直接把测试配置用于真实用户。

- Codex CLI / 支持相同事件的 App：`node dist/client.mjs codex`。Claude Code / Desktop Code：`node dist/client.mjs claude-code`。标准输入为 `Stop` JSON；设置 `OVQ_TRANSCRIPT_ROOT` 为该客户端专属、可信的 JSONL 根目录。仅处理不超过 16 MiB 的转录，要求最后答复字段。普通桌面 Chat 未适配。
- Hermes：在隔离宿主内按 `hermes_flow.py` 说明显式替换 Flow，保持 `dist/hermes_flow.py` 与 `dist/client.mjs` 同目录。仅传入当前 profile 的设置。不会自动安装或恢复原流程。
- DeepSeek Harness：由可信 Cordis 插件加载 `dist/dsh.mjs` 的 `apply(ctx)`。需连续的用户消息、完成标记、序号和结束事件。证据不足即跳过。
- 客户端使用进程专属 `OVQ_SIGN_KEY`（每种 Agent 独立随机密钥）、`OVQ_SCOPE`（独立工作区标识）及 `OVQ_HUB_TOKEN`（仅授权采集工具）。不要在所有终端或不可信插件间共享。服务端 `agents` 与 `nativeAgents` 对齐 `codex`、`claude-code`、`hermes`、`dsh`，配置匹配的 `OV_QUALITY_HOOK_KEYS`。固定回环 Hub 地址 `http://127.0.0.1:3425/mcp/magpie/hub`，不跟随重定向。只发用户和最终答复等必要字段；Hub 收到明文后才过滤，签名不提供保密。没有自动重试。
- 原生采集模式也跳过对应网关召回。需要另行配置只读检索；原有写入 Hook、后台重放、记忆镜像与直连 MCP 不受这里控制。不得把采集器直接叠加到原写入流程。只验证合成事件到隔离 Hub，尚未验证实际宿主的触发、权限和 Agent 识别。所有适配器视为暂定来源，不计独立确证。只在完成事件到达后识别编辑，无法保证阻止迟到事件、标识变化、缺失回调或重生成期间旧票据的发布。

### 可选原生召回

- 网关继续跳过 `nativeAgents`。需要原生召回时，在 `agents`、`nativeAgents` 和 `nativeRecallAgents` 中分别允许对应客户端，并在该客户端设置 `OVQ_RECALL=1`。Codex 和 Claude Code 在 `UserPromptSubmit` 也调用同一个入口。仅授权该客户端密钥访问 `ov-quality/capture_turn` 和 `ov-quality/recall_context`，禁止模型调用权限。Hub 仍可能列出宿主内置工具，隔离验收未证明所有间接调用均被禁止。
- 原生召回只能确定客户端，不能核实此次选择的模型。仅在该客户端的全部模型和路由都获准接收记忆时开启。它独立于网关的 `autoRecall` 和 `recallModels`。通过 actor 范围的搜索读取 OpenViking 已入库内容，包含已有历史记忆，不查询候选库。查询不向 OpenViking 写入会话。临时会话标志会清除本地未发送候选并持续阻止该会话采集与召回。
- Hermes 有历史时使用消息位置。没有位置和消息 ID 时，在相同会话和作用域内按用户原文的摘要归并重试。同一提问被刻意重复也会合并，不同文本的重发无法在无历史时可靠关联。

## 审核与存储

在同一可信用户环境设置 `persist: true`，并通过受保护的进程环境传入下列变量。不要在 Options、源码、命令行参数或日志中保存密钥。

| 变量 | 用途 |
|---|---|
| `OV_QUALITY_DIR` | 独立私有目录的绝对路径。Unix 要求 0700，Windows 需自行限制目录 ACL。Docker 内应位于持久卷，不能多人共用。 |
| `OV_QUALITY_STORE_KEY` | 独立随机 32 字节密钥的 64 位十六进制表示。与网关、Hook 和 OpenViking 的凭据分开管理。 |
| `OV_QUALITY_OWNER` | 本地库身份标签，1–80 个字母、数字、下划线或连字符。它不授予服务端权限。 |
| `OV_QUALITY_URL`、`OV_QUALITY_API_KEY` | 查询和发布使用的 OpenViking 地址与普通用户密钥。首次建库前确定。 |

SQLite 的单行快照用 AES-256-GCM 加密，认证数据绑定身份标签、地址及用户密钥。更换任意凭据或地址前保留可恢复的旧环境和数据库备份；本版不提供迁移。密钥丢失无法解密。SQLite 事务串行处理跨进程修改，加密失败、密钥不符或存储不可用时跳过本次操作，不降级写明文。仅信任受控主机与插件，具有同等系统或进程权限的程序仍可能读到环境变量和明文。只在隔离测试账户上运行。

### 审核命令

在插件目录运行。列表包含候选原文和审核票据，请在私有终端中查看，避免录屏或共享输出。MCP 未开放这些管理命令。

```sh
node review.mjs list
node review.mjs reject <ticket>
node review.mjs approve <ticket> < approved-text.txt
node review.mjs publish <new-ticket>
node review.mjs reconcile <new-ticket>
node review.mjs purge
```

- `list` 展示待审、已批准和待核对记录。`sources` 统计静默 30 分钟后的同作用域、同文独立签名来源，排除手动和估计的网关槽位。重复证据仅供参考，绝不自动发布。
- `reject` 驳回同一作用域中相同原提案的待审及已批准记录，并保留规范化文本的摘要以防再次提出。没有语义去重。驳回不会删除已发布内容。
- `approve` 从标准输入读取最多 400 个 UTF-16 代码单元的最终正文，重新检查敏感内容、拒答和最近一次保存的短语规则。原票据立即失效。可再次用 `list` 核对新正文。发生编辑、撤回或冲突后，旧票据不能发布。
- 仅给操作者的发布进程设置 `OV_QUALITY_PUBLISH=create-only`。`publish` 将该条标记为 `sending`，仅创建 `viking://~/memories/preferences/ov-quality/<hash>.md`，不调用会话提取，不覆盖已有文件。回读必须精确匹配或只多出已知 v1 元数据尾注。成功才标记为已发布。OpenViking 仍可能使用配置的向量服务处理新文件。
- 发送是不可撤回边界。回执不确定时仅保留摘要和 URI，`reconcile` 只回读。若远程不存在或内容不匹配，保留 `sending` 供人工排查，禁止盲目重试。`purge` 及后续事务按采集时间清理满 30 天的候选，发送中记录除外。无外部定时任务，闲置期间需手动执行清理。

## 复现测试

在完整仓库中使用 Node.js >=22.19.0，保留相邻的 `examples/agent-hook-plugin` 目录。

```sh
cd examples/magpie-memory-quality
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
node matrix.mjs
```

单元测试使用仓库内的 Codex、Claude Code 解码器及固定版本的 Hermes 解码器。矩阵包含 45 个虚构样本，每个使用三个客户端标签运行。它衡量规则回归，不衡量模型准确率。

`lab.py` 需要 Python 3、Docker、已有 Magpie 和 OpenViking 镜像，以及已验证的 Linux Bun 可执行文件。设置 `LAB_OV_IMAGE` 为本地 OpenViking 镜像 ID，`LAB_IMAGE` 为本地 Magpie 镜像 ID（默认读取名为 magpie 的容器的镜像 ID）。`LAB_BUN` 指向可供 docker cp 读取、文件名为 magpie-bun 的程序（默认取 magpie 容器内的 1.4.5）。运行 `python lab.py`。只使用可信的本地镜像和 Bun。脚本启动两个临时容器，共享断网的回环网络，不绑定生产卷、不发布端口，退出时移除测试容器及匿名卷。

测试在临时 OpenViking 创建一次性账户和虚构偏好，并验证跨进程拒绝、编辑批准、只新建、回读和丢失回执的恢复。向量和模型回复由固定测试服务生成。真实 Magpie 执行 `plugin add`、`plugin options`、MCP Hub 调用及 Chat Completions 回调，断言上游收到的请求是否含召回标记。测试不使用真实用户密钥。Responses、Anthropic、Gemini 仅有解析器级测试。未验证生产网络权限、流式模型、多轮工具续接或客户端自动触发。

## 配置边界

- `enabled` 是总开关。`gateway` 启用网关回调，`autoCapture` 和 `autoRecall` 分别显式启用。要求稳定会话 ID、`agents` 及 `keyIds` 双白名单。身份信任以网关认证的密钥为准；Agent 标识只用于筛选。仅允许同一用户信任域，不能用此配置隔离多个用户。
- `nativeAgents` 指定原生 Hook 接管的客户端，网关对其同时跳过自动召回和采集。两条采集通道同时开启时，签名提交仅接受该列表中的 Agent。`excludedModels` 可额外排除模型，内置排除 `group/ov-memory` 和 `group/ov-embedding`。标题、子代理、缺少完整历史的请求和可识别的原生注入会跳过。
- `autoRecall` 还要求 `recallModels` 精确匹配请求模型及设置 `peerId`。查询使用 `peer_scope=actor`，允许用户本人和指定 peer 的内容。网关下游可能进行路由和重试，只允许全部上游均获授权的模型。`OV_QUALITY_URL` 仅接受 `http://127.0.0.1:21933` 或 `http://host.docker.internal:21933`。通过 Magpie 进程环境提供 `OV_QUALITY_API_KEY` 用户密钥，不在 Options 中保存凭据。插件宿主环境仅适合可信插件。
- `excludePhrases` 是最多 100 条字面短语，匹配后不保留候选。`#不召回` 仅跳过查询，`#不记忆` 跳过本轮查询和采集，`#临时会话` 清除当前作用域会话的待审记录并停止该会话的查询和采集，持久模式重启后仍有效。仅在插件能识别的消息上生效，不控制网关自己的日志、客户端本地历史或其他插件。

## MCP Hub

| 工具 | 用途 |
|---|---|
| `ov-quality__recall_context` | 仅为明确允许的原生客户端提供签名召回，不读取待审证据。 |
| `ov-quality__capture_turn` | 接收 `sign.mjs` 签名的 JSON，使用 `agent`、`scope`、`session`、`slot`、正整数 `revision`、`user` 和 `answer`。`OV_QUALITY_HOOK_KEYS` 由运行环境提供，格式为 Agent 名到独立随机密钥的 JSON 对象，密钥至少 32 字符。签名时钟偏差限制为 60 秒。 |
| `ov-quality__remember` | 需启用 `manual`，仅接收不可信手动提案，不能独立确认。Magpie 工具上下文不提供网关 Key ID，访问权限由宿主限制，网关白名单不适用于 MCP。 |
| `ov-quality__memory_status` | 仅返回进程内累计决策计数，包含重复或失效的历史判断。 |

签名 Hook 的 `review` 和 `dismiss` 使用同一作用域。将提交的原始 `scope` 按 UTF-8 计算 SHA-256，取小写十六进制并在前面拼接 `hook:`。此值仅用于内部候选匹配，不能代替身份认证。

## 限制

- 每库最多 1024 个记录槽、1024 个持久驳回摘要和 1024 个临时会话标记。临时标记超限时整个库停止采集和召回。持久模式下该状态跨重启保留。关闭 `persist` 使用独立的易失内存池，不继承持久池的隐私标记。MCP 计数器只统计本进程，持久库另存部分过滤计数及最近的审核操作。候选存用户文本，助手回复只参与过滤。正则无法识别全部敏感内容或拒答。
- 当前为小容量快照实现，每次事务会读写整个加密快照。尚未验证高并发性能、故障恢复迁移和多租户隔离。网关历史位置仅估计槽位，缺失编辑或分支信息时不能可靠撤回。原生客户端、直连 MCP 和 REST 写入仍可能绕过本插件。切换后需核查每个实际使用的客户端和工作区。