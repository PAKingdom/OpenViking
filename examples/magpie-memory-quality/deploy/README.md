# Windows + Docker Desktop 安装与迁移 · ov-quality 0.7.0-dev

[English overview](../README.md#english-quick-start) · [配置与审核命令](../README.md) · [Magpie 宿主](https://github.com/PAKingdom/magpie/tree/feat/strict-routing)

适用于单人可信环境。**先选择采集模式**：`native` 将通过过滤的用户问题和助手回复交给 OpenViking 自动提取，无人工审核；模板默认的 `organized` 只整理用户证据，人工审核后单独发布。检查模型授权、费用和日志策略。不要并行启用旧写入 Hook。

| 当前情况 | 开始位置 |
|---|---|
| 已部署 0.6.1-dev | 从第 5 节迁移，保留旧库及密钥 |
| 已有 Magpie 或旧版 Hook | 先看第 5 节，保留现有卷和原始凭据 |
| 已有 OpenViking，首次部署 Magpie | 从第 1 节开始 |
| 尚无 OpenViking | 先按[上游说明](https://openviking.ai/)部署服务和可用的模型、向量服务，创建普通用户。不要同时安装两套自动写入 Hook |

## 1. 取得正确版本

使用 PowerShell 7、Docker Desktop Linux 容器、Compose 2.30 以上、Git、Node.js 22.19 以上、Python 3.11 以上。下文使用 `desktop-linux`。OpenViking 在容器中需能通过 `http://host.docker.internal:21933` 到达。不要为此把未保护的服务器暴露到局域网。模板固定已验收的 linux/amd64 Magpie 镜像，对应 [edc104c](https://github.com/PAKingdom/magpie/commit/edc104c4e61e25f29e732000cce6ab6a8d271eef)。如 GHCR 需要登录，使用有包读取权限的账号。普通上游镜像可能显示菜单但缺少审核接口。

```powershell
git clone --branch main --single-branch https://github.com/PAKingdom/OpenViking.git
Set-Location OpenViking/examples/magpie-memory-quality
$src = (Get-Location).Path
$homeDir = Join-Path $HOME '.ovq-client'
docker context show
npm ci --ignore-scripts --no-audit --no-fund
npm run build
npm test
python -B -m unittest hermes_test
python -B deploy/check.py
```

`check.py` 在临时目录使用虚构凭据检查模板、随机密钥、回环地址及拒绝覆盖，不启动容器。若命令失败，先解决错误。需要完整仓库中的相邻解码器。不要把 `npx skills add` 当作此插件的安装命令。

## 2. 创建新环境

以下命令只适合没有同名容器、端口占用或旧项目的新安装。`init.py` 仅接受不存在的绝对目录。交互输入 OpenViking 普通用户密钥，不要在命令行或聊天里传递。它会生成受限目录、四份客户端配置、管理密钥、独立签名密钥和加密库密钥。仅把各端自己的配置交给该端。`private/` 不得提交或随插件分发。

```powershell
python deploy/init.py $homeDir
npm pack --ignore-scripts --pack-destination "$homeDir/release"
Copy-Item -Recurse dist "$homeDir/dist"
Copy-Item deploy/hook.py $homeDir
Copy-Item (Get-Command node.exe).Source "$homeDir/node.exe"
Set-Location $homeDir
docker compose config --quiet
docker compose pull
docker compose up -d --wait magpie
docker exec magpie curl -fsS http://host.docker.internal:21933/health
```

只在本机打开 `http://127.0.0.1:3430`，使用 `private/ovq.env` 中的 `MAGPIE_WEB_KEY` 登录。不要分享含登录参数的 URL。若 Node 运行时更新，重新核对客户端的副本。`release/` 仅放安装包，不放环境文件。不要执行会将密钥打印给旁观者的 `docker compose config`。

## 3. 安装插件和权限

容器内把归档解到受信任的全新目录，安装生产依赖。若已有目录，以下命令会停止。先核实镜像内 npm 可用与网络代理设置。也可在可信构建机从相同提交执行 `npm ci --omit=dev --ignore-scripts`，把该生产依赖目录连同归档一起离线转入。不要复制旧插件的密钥或整个开发目录。

```powershell
docker exec magpie sh -ec 'mkdir /config/ov-quality && cd /config/ov-quality && tar -xzf /opt/ovq-release/ov-quality-0.7.0-dev.tgz --strip-components=1 && npm install --omit=dev --ignore-scripts --no-audit --no-fund'
docker exec --user 0 magpie sh -ec 'chown -R root:root /config/ov-quality && chmod -R go-w /config/ov-quality'
docker exec magpie magpie plugin add /config/ov-quality
docker exec magpie magpie library mcp router on
$options = Get-Content -Raw ./options.json | ConvertFrom-Json
# 仅选择原生自动记忆时，取消下一行注释；每次导入都要使用同一模式
# $options.reviewMode = "native"
$options | ConvertTo-Json -Compress -Depth 10 | docker exec -i magpie sh -ec 'magpie plugin options ov-quality "$(cat)"'
```

**Native**：仅执行下方 CLIENT_ID 两行，每端独立密钥。跳过 EDITOR_ID、OVQ_EDITOR_KEY 和审核发布设置；保持 `OVQ_ORGANIZE=0`。

**仅 organized 模式**：在 Magpie 配置 `group/ov-memory`，选择已授权的模型和同规则备用成员。创建下列专用 Gateway Keys。每个客户端单独一把。先限制权限再交给客户端。不要把普通模型密钥或 OpenViking 用户密钥当作 Hook 密钥。下面的 ID 为示意，替换成后台生成的实际 ID。可在后台创建密钥，避免终端录屏泄漏。

```powershell
docker exec magpie magpie gateway-key models EDITOR_ID group/ov-memory
docker exec magpie magpie gateway-key mcp EDITOR_ID none
docker exec magpie magpie gateway-key models CLIENT_ID none
docker exec magpie magpie gateway-key mcp CLIENT_ID ov-quality/capture_turn ov-quality/recall_context
```

- **仅 organized**：编辑 `private/ovq.env`，把整理专用密钥放入 `OVQ_EDITOR_KEY`，把 `OVQ_ORGANIZE` 改成 `1`。需要允许管理员二次确认发布时才设置 `OV_QUALITY_PUBLISH=create-only`。此开关也让同权限的本机管理命令具备发布能力。密钥不能写入插件 Options。
- 在 `private/` 对应的四个 JSON 中填入各自的 `OVQ_HUB_TOKEN`。签名字段 `OVQ_SIGN_KEY` 已与服务器一一对应。按可信工作区调整 `OVQ_SCOPE`。原生召回默认关闭，若上游都受信，把对应 JSON 的 `OVQ_RECALL` 设置为字符串 `1`，把 Agent ID 加入 `options.json` 的 `nativeRecallAgents` 后重新执行上面的选项导入。原生召回独立于网关 `autoRecall`，无法逐次核实模型身份。
- 配置齐备后，在不依赖 Magpie 的会话内确认停机窗口并执行下面的重建。先核实用户身份、地址和密钥，再首次打开审核页。加密库绑定这些值。

```powershell
docker compose config --quiet
docker compose up -d --no-deps --force-recreate --wait magpie
# 仅 organized 模式需要恢复任务时手动启用：
# & "$src/deploy/schedule.ps1"
# & "$src/deploy/schedule.ps1" -Register
```

脚本无参数只检查计划。注册时先实际调用一次整理程序，可能处理已符合条件的原文，然后创建 `OpenViking-Magpie-Organize-B`。它依赖交互用户已登录、Docker Desktop 正常、容器名为 `magpie`。现有同名任务不会被覆盖。每 15 分钟运行，跳过重叠实例。插件会在采集入口内置去重后台整理器。新证据静置约 30 分钟后，插件自行调用 `group/ov-memory`，不会阻塞聊天，也不会自动发布。Magpie 重启后，下一次插件调用会继续检查积压。Windows 计划任务只用于插件进程异常或长期没有请求时的恢复检查。

## 4. 分别接入客户端

先备份本节中将要修改的文件。一次接一个客户端，先确认旧写入已关闭，保留其他插件和模型设置。下面的客户端模板使用 `$HOME/.ovq-client`，已经部署到其他目录的用户继续用原路径。

### Codex 与 Claude Code

将下面两个事件合并到 `~/.codex/hooks.json` 的 `hooks` 对象。将 `PYTHON` 和 `DIR` 替换为受信任的 Python 可执行文件及安装目录绝对路径，Windows 使用正斜杠。Claude Code 写入 `~/.claude/settings.json` 的 `hooks`，并把两个 `codex` 改成 `claude-code`。不要覆盖其他注册项。

```json
{
  "UserPromptSubmit": [{"hooks":[{"type":"command","command":"\"PYTHON\" -I -S -B \"DIR/hook.py\" codex UserPromptSubmit","timeout":15}]}],
  "Stop": [{"hooks":[{"type":"command","command":"\"PYTHON\" -I -S -B \"DIR/hook.py\" codex Stop","timeout":15}]}]
}
```

核实 `OVQ_TRANSCRIPT_ROOT` 指向当前端的专属转录根目录。完全退出并重开，逐项核对 `/hooks` 内命令及信任。不要一键批准其他待审脚本。Codex App、Claude Desktop Code、远程会话和普通 Claude Desktop Chat 不共享同一验证结论。桌面端须实际产生新记录才能认定采集成功。

### Hermes

仅针对与本仓库 `examples/hermes-plugin` 相同接口的默认 profile。先备份已安装插件和配置，检查 `sync_turn` 使用 `turnEnd` 并带 `agent_context`。在该插件的 `__init__.py` 构造器中用下列片段替换 `self._flow = Flow(self)`。保持原缩进。锁定可信 Node 路径或在 `dist/hermes_flow.py` 中将 `command` 的首项固定到安装目录的 `node.exe`。

```python
from pathlib import Path
import importlib.util, json
root = Path.home() / '.ovq-client'
spec = importlib.util.spec_from_file_location('ovq_managed_flow', root / 'dist' / 'hermes_flow.py')
managed = importlib.util.module_from_spec(spec)
spec.loader.exec_module(managed)
self._flow = managed.Flow(self, env=json.loads((root / 'private' / 'hermes.json').read_bytes()))
```

在这个受管副本中让 `_recover_pending_sessions` 和 `on_memory_write` 直接返回，保留旧数据待核对，避免自动提交或镜像绕过审核。不要移除 `sync_turn`。这是本地适配，更新插件后需复核。若 OpenViking MCP 使用相同工具名，可通过下列命令限定读取范围，原先已有更严的限制时取交集。

```powershell
hermes config set mcp_servers.openviking.tools.include '["find","search","rule_search","read","list","tree","grep","glob","health","session_history"]'
```

### DeepSeek Harness

在 DSH 能解析 `@deepseek-ai/dsh-llm` 的插件目录中创建 `ovq-memory-b`，例如 `~/.dsh/profiles/node_modules/ovq-memory-b`。复制 `deploy/dsh-entry.mjs` 为 `index.mjs`，复制构建好的 `dist` 子目录，添加以下 `package.json`。密钥保存在主目录下的私有文件中。包管理器重建依赖可能清除本地模块。

```json
{"name":"ovq-memory-b","type":"module","version":"0.6.1","main":"index.mjs","exports":{".":"./index.mjs","./package.json":"./package.json"}}
```

分别在实际使用的 `desktop/cordis.patch.yml`、`dsh-tui/cordis.patch.yml` 顶层数组加入下面一项。空数组 `[]` 要替换成列表。不要把同一项重复插入。重开应用，确认加载、召回、完成事件与 `session/flush`。

```yaml
- insert:
    - id: ovq-memory-b
      name: ovq-memory-b
```

## 5. 从旧版迁移和回滚

切换到 `native`：按下述步骤备份并更新插件，保留原有客户端和存储身份，按第 3 节导入修改后的选项。停用 `OpenViking-Magpie-Organize-B`（如有），不回放旧候选。用无敏感内容的测试会话检查 `ovq-` 会话消息与后续提取任务；不要用审核页计数判断原生写入。回滚需恢复旧插件和选项，不会撤销已发送的消息。

1. 记录原镜像摘要、配置卷、Compose 项目、插件清单、模型与路由、凭据来源和各客户端 Hook。先确定当前聊天不依赖待停服务，并明确许可。只停 Magpie，冷备其卷、配置和凭据，验证可读并保留旧镜像。不要删除或重建 OpenViking 正式库。
2. 已有 Compose 只合入所需 `env_file`、镜像和安装文件，不直接套新模板或改动原卷。将新版放在独立目录，核实权限后再替换。插件最终路径须与 `OVQ_ADMIN_DIR`、`OVQ_ADMIN_SPEC` 完全一致。`OVQ_ADMIN_NODE` 是容器内 Node 路径。已有相同 spec 时仅更新文件和选项。加密库的用户、地址或密钥改变时单独建新库，保留旧库配套凭据。原始审核模式的旧候选不会转成 B 版证据。
3. 只移除旧 OpenViking 自动写入项。核对 `SessionStart`、`UserPromptSubmit`、`Stop`、`SessionEnd`、`PreCompact`，只为新入口保留提交提示和结束事件。Codex 在原 `[mcp_servers.openviking]` 下仅允许读取工具，Claude Code 和 DSH 如果无法可靠限制写入，则备份后移除旧直连 OpenViking MCP 注册。核对同步工具是否又写回了配置。Hub 的其他账号、REST、旧回放和项目级覆盖仍需单独限制。
4. `@openviking/magpie-plugin@latest` 的**独立注册**与 `ov-quality/node_modules/@openviking/magpie-plugin` 有不同用途。独立注册即使可列工具也可能报告 `unconfigured`。查它的 `status` 和 CLI 凭据来源。增强版工作时不要为了消除提示重新开启旧自动采集。`ov-experience-memory` 是检索提示，不安装采集 Hook。
5. 回退时先暂停整理任务和新 Hook，备份待处理数据，撤销新专用密钥，再恢复旧镜像、原参数、匹配卷副本及各端文件。旧版本不应直接写新库。确认原流程正常后才重新启用旧入口。卸载增强版时可保留原生 Memory 和 OpenViking 正式库。已发布的偏好不会随插件卸载而消失。

## 6. 自检与清理（审核及整理检查仅限 organized）

| 看到的现象 | 检查方法 |
|---|---|
| 菜单有页面，审核接口 403 | 确认使用含管理接口的 Fork、可信绝对路径没有软链接、插件已加载、登录有效。单独切换插件开关不能更新容器启动环境 |
| 队列为空 | 在真实客户端完成一轮正常对话，先查等待整理数和对应来源。查看任务的 `LastRunTime` 与 `LastTaskResult`。旧记忆不自动进入队列；没有长期偏好也可能无建议 |
| 没有召回 | 检查工具权限、签名是否独立、时钟差、`nativeRecallAgents`、客户端开关、OpenViking 普通用户身份和向量服务。容器内 `127.0.0.1` 只指向容器自身 |
| 有建议 | 对照原文摘录，批准后另行确认发布。`sending` 只核对，不能重发。不要在正式库写入虚构样本 |
| 整理一直失败 | 确认 `group/ov-memory` 可用、源文本未超长、模型输出符合 JSON 契约、没有 1024 槽位容量问题。不要在日志中输出正文和凭据 |

```powershell
docker compose ps
Get-ScheduledTaskInfo -TaskName OpenViking-Magpie-Organize-B
```

建议观察 30 天，逐端验证采集、召回、审核、计划任务与恢复。历史证据不足或有异常就保留。清理时先确认独立旧插件无调用，再单独停用、复测、决定是否卸载。旧 Hook、历史库、旧包和快照按依赖关系逐项确认。保留现用依赖、密钥、加密库、Compose 引用文件、正式记忆和至少一份可恢复备份。没有自动卸载或自动删除步骤。
