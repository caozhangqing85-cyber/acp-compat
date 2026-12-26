# 把 acp-compat 接到你的助手

[返回中文首页](../README.zh-CN.md) · [English and protocol reference](mcp.md) · [两轮对话的完整参数](diagrams.md)

先在解压目录运行 `node bin/acp-compat check`。第一行出现 `acp-compat check PASS · 自检通过` 后，再选你用的那款助手。

[Claude Code](#claude-code) · [Codex CLI](#codex-cli) · [ZCode CLI](#zcode-cli) · [免登录检查](#免登录检查单个客户端) · [换成 OpenCode](#换成-opencode) · [逐次审批](#逐次审批) · [断流与恢复](#断流与恢复) · [排错](#常见问题)

## 先读这一段

- 以下临时启动命令适用于 **macOS 的终端和 Linux 的常用 shell**。整段复制到同一个终端，保留 `&&`、引号和换行。每次都从含 `bin` 的 acp-compat 目录开始。Windows 用户请按客户端文档选择配置位置，下面的临时目录命令不适用于 PowerShell。
- `config` 只把配置打印到终端。下面的 `>` 把结果保存到刚创建的临时文件。请勿把目标文件改成日常配置，`>` 会覆盖原内容。生成的设置含本机绝对路径，请勿公开。切换 Node.js、移动目录或更换工作区后要重新生成。
- 内置样例只会记住和取回短文本。**外层助手仍可能使用账户、联网和计费。** 临时配置方便试用，不能隔离整个系统。想全程免登录，先看[单客户端检查](#免登录检查单个客户端)。
- 遇到 `command not found`，先重新打开终端，回到解压目录，运行 `command -v codex` 等命令检查系统搜索路径（PATH）。如果没有输出，按下方对应的官方说明安装 CLI，或使用已确认的可执行文件完整路径。桌面应用和终端命令可以分别安装。

## 只查看配置

想先定位问题，可以在项目目录运行 `node bin/acp-compat check --client codex`，把 `codex` 换成你用的客户端名。它查找命令和部分 macOS 应用内置入口，在内存中预生成配置，不会启动客户端。`bundled` 表示找到了应用内置文件，终端仍可能缺少该命令。Windows 请使用可直接启动的 `.exe`，或把脚本作为参数传给可信的 `node.exe`。

想手动合并时，在终端选一行执行。下面的命令只打印样例配置，工作目录默认是当前目录。临时试用可直接跳到下一节，那里会专门创建一个空的工作区。

| 客户端 | 生成样例配置 |
| --- | --- |
| Claude Code | `node bin/acp-compat config --client claude --sample` |
| Codex CLI | `node bin/acp-compat config --client codex --sample` |
| ZCode CLI | `node bin/acp-compat config --client zcode --sample` |

## Claude Code

**1. 检查命令。** 看到版本号后继续。找不到时参考 [Claude Code 安装说明](https://code.claude.com/docs/en/setup)。

```sh
claude --version
```

**2. 给这一次启动指定配置。** 这会让 Claude Code 和样例使用同一个空工作区，只加载这份 MCP 列表。原有登录和其他偏好仍可能生效。

```sh
claude_demo=$(mktemp -d) &&
mkdir "$claude_demo/work" &&
node bin/acp-compat config --client claude --cwd "$claude_demo/work" --sample > "$claude_demo/mcp.json" &&
(cd "$claude_demo/work" && claude --strict-mcp-config --mcp-config "$claude_demo/mcp.json")
```

**3. 验证。** 进入 Claude Code 后输入 `/mcp`，检查 `acp_compat`，再[发送测试消息](#验证三次工具调用)。如果提示批准调用，只确认本次预期的两个工具。退出这次 Claude Code 即可结束试用。

**长期使用。** [先打印配置](#只查看配置)。备份可信项目里的 `.mcp.json`，将输出中 `mcpServers` 下的 `acp_compat` 一项并入原来的 `mcpServers`。如果项目里没有该文件，可用完整 JSON 新建。不要提交包含个人路径的配置。详见 [Claude Code 的 MCP 设置](https://code.claude.com/docs/en/mcp)。

## Codex CLI

**1. 检查命令。** 找不到时先看 [Codex CLI 安装说明](https://developers.openai.com/codex/cli/)。

```sh
codex --version
```

如果 Mac 只安装了桌面应用，可以先在当前终端尝试下面这段。它只在找到该版本的内置 CLI 时临时补充当前终端的 PATH。关闭终端后失效。如果仍找不到，安装独立 CLI 后再继续。

```sh
codex_dir="/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS"
test -x "$codex_dir/codex" && export PATH="$codex_dir:$PATH"
codex --version
```

**2. 生成独立配置并查看列表。** 下面在你的主目录新建一个名称以 `acp-compat-codex.` 开头的独立文件夹，避开 Codex 对系统临时目录中辅助程序的限制。不会把配置写入日常的 `~/.codex`。稍后还要在同一终端使用 `codex_demo`。

```sh
codex_demo=$(mktemp -d "$HOME/acp-compat-codex.XXXXXXXX") &&
mkdir "$codex_demo/work" &&
node bin/acp-compat config --client codex --cwd "$codex_demo/work" --sample > "$codex_demo/config.toml" &&
(cd "$codex_demo/work" && CODEX_HOME="$codex_demo" codex mcp list)
```

| 看到的内容 | 怎么理解 |
| --- | --- |
| `acp_compat` 和 `Status` 列的 `enabled` | 已读到启用的配置。继续检查工具。 |
| `Auth` 列的 `Unsupported` | 这里通过本地标准输入输出连接，无需向桥接器做 OAuth 登录。单看这个值无法判断调用成功或失败。 |
| 没有 `acp_compat` | 确认上一段执行成功，且使用了同一临时 `CODEX_HOME`。不要公开粘贴带路径的列表。 |

**3. 从同一终端启动。** 新目录通常没有原登录信息。遇到登录提示，可以退出改用下方的免登录检查。请勿拷贝日常账户文件。换了终端请从第 2 步重新做。

```sh
test -n "$codex_demo" && test -f "$codex_demo/config.toml" &&
(cd "$codex_demo/work" && CODEX_HOME="$codex_demo" codex)
```

**4. 验证。** 用 `/mcp` 检查是否有 `acp_prompt` 和 `acp_close`，再[发送测试消息](#验证三次工具调用)。退出这次 Codex 即可。单独运行 `codex` 会使用平时的配置。试用结束后[查看并清理试用目录](#撤销接入)。

**长期使用。** [先打印配置](#只查看配置)。备份所选配置目录下的 `config.toml`（默认 `~/.codex/config.toml`）。把输出中从 `[mcp_servers.acp_compat]` 开始的整段加入文件末尾。已有同名段就替换该段，保留其他配置。共享该文件的客户端也可能读到变更。详见 [Codex 的 MCP 设置](https://developers.openai.com/codex/mcp/)。

## ZCode CLI

**1. 检查命令。**

```sh
zcode --version
```

能看到版本号，就继续第 2 步。仅安装了 Mac 桌面版时，先检查它是否带有本次测试使用的脚本。

```sh
test -f "/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs" && echo "ZCode CLI found"
```

看到 `ZCode CLI found` 但没有 `zcode` 命令，可直接走[免登录检查](#免登录检查单个客户端)的 ZCode 路线。实测这个内置版本没有交互终端组件，不能直接打开聊天界面。没有输出时，请按 [ZCode 项目说明](https://github.com/zai-org/ZCode)检查安装。桌面版的[服务设置](https://zcode.z.ai/cn/docs/mcp-services)与 CLI 的配置结构可能不同，不能直接混用。

**2. 已有独立 `zcode` 命令时，在临时用户目录试用。** 客户端和样例使用同一个空工作区。该目录不包含原来的模型登录，客户端可能提示配置模型。

```sh
zcode_demo=$(mktemp -d) &&
mkdir -p "$zcode_demo/.zcode/cli" "$zcode_demo/work" &&
node bin/acp-compat config --client zcode --cwd "$zcode_demo/work" --sample > "$zcode_demo/.zcode/cli/config.json" &&
(cd "$zcode_demo/work" && HOME="$zcode_demo" ZCODE_DATA_BASE_DIR="$zcode_demo" zcode --cwd "$zcode_demo/work")
```

**3. 验证。** 在能正常对话的 CLI 里[发送测试消息](#验证三次工具调用)。看实际工具调用记录，工具名前可能带 `mcp__acp_compat__`。退出这次 CLI 即可。若客户端只提供非交互模式，使用下方的单客户端检查。

**长期使用。** [先打印配置](#只查看配置)。备份 `~/.zcode/cli/config.json`，把输出中 `mcp.servers` 下面的 `acp_compat` 一项合并到原来的 `servers`。保留生成的 `protocolVersion`。如果当前配置明确关闭了 `features.mcp`，需在选定的配置里启用。参见 [ZCode CLI 配置](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/03-config.md)及 [MCP 说明](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/07-mcp.md)。

## 验证三次工具调用

将这段话发到刚启动的**助手聊天框**，不要当作终端命令执行。

> 请实际调用 acp_compat 的 acp_prompt，把 prompt 设为 Remember blue。用返回的 session 再调用 acp_prompt，把 prompt 设为 Recall。最后用同一个 session 调用 acp_close。请列出三次工具调用的结果。

展开工具记录核对下面三项。只看到助手回答 `blue`，还不能证明工具被调用。

| 调用 | 预期结果 |
| --- | --- |
| `acp_prompt`，第一次只传 `prompt` | `text` 是 `Saved`，并返回一个 `session` |
| `acp_prompt`，沿用原 `session` | `text` 是 `blue` |
| `acp_close`，只传原 `session` | `closed` 是 `true` |

## 免登录检查单个客户端

以下两种实测适用于有 `sandbox-exec` 的 Apple 芯片 Mac。它们用临时目录和本机模拟回复驱动真实 CLI，无需登录。固定版本只用于复现这些测试。其他版本也可先按首页的普通自检和配置步骤接入。

**已安装 OpenCode 1.19.6 和表中一款 CLI**

```sh
node bin/acp-compat check --client codex --exercise
```

把 `codex` 换成 `claude` 或 `zcode` 即可测试另一端。看到 `Exercise PASS`，表示多轮对话、断流后旧会话失效、新会话恢复和读取审批都符合预期。Claude Code 和 Codex 分别验证同意与拒绝，ZCode 验证无表单时拒绝。仅测试隔离配置，不读取你日常的登录状态。请单独执行这条命令，不要附加 `--cwd` 或 Agent 命令。

测试默认使用 `/opt/homebrew/bin/opencode`。如果你的命令位置不同，先用 `command -v` 确认路径指向可信版本，再临时指定。例如下面这条只对当次命令生效。

```sh
ACP_LAB_CODEX="$(command -v codex)" ACP_LAB_OPENCODE="$(command -v opencode)" node bin/acp-compat check --client codex --exercise
```

**只装了一款客户端，尚未安装 OpenCode**

可以让该客户端连接内置样例，检查两轮对话、关闭和旧会话失效。

```sh
node lab/clients/sample.mjs --help
```

先检查安装位置。测试默认从 `/opt/homebrew/bin/claude` 找 Claude，从 ChatGPT 应用内找 Codex，从 `/Applications/ZCode.app` 找 ZCode 脚本。脚本优先使用 ChatGPT 应用自带的 Node，找不到时使用你运行测试的 Node。仅安装了 ZCode 时请使用 Node.js 24，实测 23.11 无法初始化此版内置 CLI。位置不同时，直接用表格后面的指定路径命令。

对照帮助里的版本，选择下方一行执行。看到对应的 `sample PASS` 和 `"ok": true` 表示两轮、关闭、旧会话拒绝均已验证。

| 仅检查 | 命令 |
| --- | --- |
| Claude Code 2.1.347 | `node lab/clients/sample.mjs --caller claude` |
| Codex CLI 0.180.0-alpha.5.1 | `node lab/clients/sample.mjs --caller codex` |
| ZCode 4.2.1 自带的 CLI 0.18.4 | `node lab/clients/sample.mjs --caller zcode` |

在终端已能运行对应命令时，以下各行可以单次指定 Claude、Codex 或运行 ZCode 的 Node.js 24。选择一行即可。

```sh
ACP_LAB_CLAUDE="$(command -v claude)" node lab/clients/sample.mjs --caller claude
```

```sh
ACP_LAB_CODEX="$(command -v codex)" node lab/clients/sample.mjs --caller codex
```

```sh
ACP_LAB_ZCODE_NODE="$(command -v node)" node lab/clients/sample.mjs --caller zcode
```

其他路径与限制见[客户端实验说明](../lab/clients/README.md)。如果版本或平台不同，仍可使用首页离线演示和各客户端的配置生成命令。

## 换成 OpenCode

1. 先[安装 OpenCode](https://opencode.ai/docs/)，按[官方 ACP 说明](https://opencode.ai/docs/acp/)准备模型、登录和权限。真实 Agent 可以访问自身获准的文件、网络和凭据。`--cwd` 只选择工作目录。先使用空目录和受限的 Agent 配置。
2. 在 acp-compat 目录中运行 `node bin/acp-compat doctor --json -- opencode acp`。看到 `"agentFound":true` 再继续。`"agentStarted":false` 是预期结果。
3. macOS 用户还可以用以下命令验证 ACP 握手及新建会话。它在临时目录启动可信 Agent，不发送模型提示。其他系统跳到下一步。

```sh
node bin/acp-compat check -- opencode acp
```

4. 在下方把 `codex` 改成自己的客户端名（`claude`、`codex` 或 `zcode`）。`mkdir -p` 会复用已有目录，请先确认练习目录为空。如果已有可信目录，可以略过第一行，并把第二行的路径改成那个目录。

```sh
mkdir -p "./example-project"
node bin/acp-compat config --client codex --cwd "./example-project" -- opencode acp
```

5. 按对应客户端的「长期使用」说明合并输出。想继续临时试用，重新执行该客户端的临时配置步骤，把其中从 `--cwd` 到 `--sample` 的部分换成 `--cwd "./example-project" -- opencode acp`，保留原来的 `>` 和后续部分。临时 HOME 下的 Agent 也需要能访问自己的模型配置。
6. 重新启动选定的客户端，发送「请通过 acp_prompt 让 OpenCode 只回复一句问候，不访问文件、不运行命令，收到后用 acp_close 关闭会话」。检查实际工具记录。真实模型可能产生费用。

## 逐次审批

外层助手可能先让你同意调用 `acp_prompt`。调用后，Agent 还可能通过 ACP 申请读文件、改文件或执行命令。下面只控制这第二层请求。**已在 Agent 内授权的操作可能直接执行。** 工作目录无法限制程序权限，只接入你信任的 Agent。

| 桥接器参数 | 收到 Agent 的权限请求后 |
| --- | --- |
| `--permission deny`（默认） | 拒绝请求。 |
| `--permission ask` | 可确认读取工作区内的一个普通文件。 |
| `--permission ask-tools` | 可确认单文件读取、新建和修改。执行命令还要逐条用 `--allow-command` 列出。 |

**先在练习目录测试拒绝。** 在单独的 OpenCode 测试配置里，让 Agent 对读、改和命令都主动询问。下面是本次使用的[权限设置](https://opencode.ai/docs/permissions/)示例，请保留自己的日常配置。

```json
{
  "permission": {
    "*": "deny",
    "read": "ask",
    "edit": "ask",
    "bash": "ask"
  }
}
```

准备一个只含测试文字的 `sample.txt`，再按下面的示例重新生成配置，替换临时配置里的对应条目。只需要读文件时，改用 `--permission ask` 并去掉 `--allow-command` 和它后面的命令字符串。

```sh
node bin/acp-compat config --client codex --cwd "./example-project" --permission ask-tools --allow-command "node verify.mjs" -- opencode acp
```

1. 重新启动测试客户端，让它通过 `acp_prompt` 请求读取 `sample.txt`。核对相对路径，第一次先拒绝。若 Agent 发出了审批请求，应返回 `PERMISSION_DENIED`。新开一次会话再试同意。文件内容可能会发给模型。
2. 尝试让 Agent 修改测试文字。先读再改需要分别批准。写入表单只显示路径、动作和修改前后的字节数，**不展示文件正文或完整差异**。拿不准就拒绝，已发生的操作不会自动撤回。
3. 命令示例只适用于工作区根目录内已有、经你检查的 `verify.mjs`。`--allow-command` 只将整条命令列入可询问的清单，每次执行仍需确认。最多 16 条，不支持通配符、管道和组合命令。脚本本身也能修改文件。

只有明确同意才会放行一次。文件路径越界、隐藏文件、链接、目标变化、相互冲突的更新都可能导致拒绝。ZCode CLI 0.18.4 实测没有提供表单，四类请求均被拒绝。每个表单默认等 30 秒，整轮默认限时 60 秒，先到的上限生效。需要时在 `--` 前设置 `--approval-timeout-ms 45000 --timeout-ms 90000`。详见[安全说明](../SECURITY.md)。

## 断流与恢复

`check` 的 `SSE samples PASS` 表示本地样例通过。实际连接要看 `SSE auto ON/OFF`，桌面客户端启动服务时的环境还可能与终端不同。`config --sample` 固定关闭流检查。

| 参数 | 适用范围 |
| --- | --- |
| `--stream auto`（MCP 默认） | 只自动处理[满足条件的内联配置](behavior.md#检查模型流)，地址为 `http://127.0.0.1:端口`。只写在 Agent 配置文件里、远程 HTTPS 或其他不匹配的配置会跳过检查。 |
| `--stream required` | 强制校验，也允许符合条件的 HTTPS 地址。模型请求与授权头会经过本机转发。缺少兼容配置时返回 `STREAM_CONFIG`，不会启动本轮 Agent。等同于 `--fix stream`。 |
| `--stream off` | 关闭模型流检查，保留取消和空回复检查。 |

只在确认环境匹配并信任本机转发后，才在生成配置的 `-- opencode acp` 前加入 `--stream required`。可先运行 `node bin/acp-compat check --stream required` 检查当前环境配置。它不会连接服务器验证网络，也不会替你改配置。

遇到停止、超时、`STREAM_INTERRUPTED` 或 `STREAM_UNVERIFIED`，先核对磁盘和执行记录，再省略 `session` 发起新请求，只处理剩余部分。桥接器不会自动重放。例如测试命令已经执行，只是最后一段回复断了，就先查看现有结果，避免再跑一次。客户端若没有把停止通知传给桥接器，待审批请求可能等到审批时限才会释放。

## 撤销接入

- **临时试用** 退出刚启动的客户端即可。重试或关闭终端前，可运行 `echo "$claude_demo"`、`echo "$codex_demo"` 或 `echo "$zcode_demo"` 查看本次创建的目录。里面可能有登录信息，请留在本机，核对无误后可删除本次的临时目录。
- **改过已有配置** 只移除本次新增的 `acp_compat` 项。如果替换过同名项，请从备份恢复它。改过 ZCode 的 `features.mcp` 时也要恢复原值。只需重启对应客户端。

## 常见问题

| 现象 | 操作 |
| --- | --- |
| `CWD_MISSING` | `--cwd` 指向的目录不存在。先建文件夹，或改成已存在的路径。 |
| `CWD_NOT_DIRECTORY` | 路径中某一段是文件。选择包含它的文件夹。 |
| `CWD_UNAVAILABLE` | 检查访问权限、失效挂载或循环符号链接，换用自己能进入的文件夹。 |
| `TEMP_UNAVAILABLE` | 检查系统临时目录是否存在、可写且空间充足。macOS 的隔离自检使用 `/private/tmp`。 |
| `AGENT_NOT_FOUND` | 检查 `opencode --version`。没有安装时先用 `--sample`，去掉 `-- opencode acp`。 |
| `USAGE` | 检查客户端名、参数顺序和 `--` 分隔符。`--sample` 与真实 Agent 命令二选一。 |
| 运行 `mcp` 后没有输出 | 服务正在等待客户端消息。按 Ctrl+C 退出，手动试用请执行 `demo --mcp`。 |
| 配置已启用却没有工具 | 检查是否加载了正确配置、路径是否仍有效，重启刚才的客户端，再查看工具列表。 |
| `CLIENT_NOT_FOUND` / `EXERCISE_FAILED` | 先看提示中的指定版本、程序位置变量和失败步骤。对照[免登录检查](#免登录检查单个客户端)，确认实际安装的 CLI 和 OpenCode。 |
| `EXERCISE_UNAVAILABLE` / `SANDBOX_UNAVAILABLE` | 先用不带额外参数的 `check`。按[客户端指南](#先读这一段)选择临时接入方式。 |
| `PERMISSION_DENIED` | 检查 Agent 是否提出具体操作，客户端是否支持表单，目标或命令是否符合[审批条件](#逐次审批)。 |
| `INVALID_COMMAND` | 选用 `ask-tools`，按条传完整的简单命令，避免通配符、管道、拼接和相对上级路径。 |
| `APPROVAL_TIMEOUT` | 表单已过期。检查已发生的操作，开新会话重新提出剩余需求。 |
| `STREAM_CONFIG` / `STREAM_BIND` | 检查内联配置和本机端口，见[断流与恢复](#断流与恢复)。 |
| 超时、停止、断流、`SESSION_NOT_FOUND` | 先检查文件或命令是否已经执行。省略 `session` 新开一轮，避免重复执行。 |

[协议与参数](mcp.md#tool-contract) · [安全说明](../SECURITY.md)
