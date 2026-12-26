# 把 acp-compat 接到你的助手

[返回中文首页](../README.zh-CN.md) · [English and protocol reference](mcp.md) · [两轮对话的完整参数](diagrams.md)

先确认在解压目录运行 `node bin/acp-compat demo --mcp` 能看到 `MCP offline demo passed`。接下来只选你用的那一款。

[Claude Code](#claude-code) · [Codex CLI](#codex-cli) · [ZCode CLI](#zcode-cli) · [免登录检查](#免登录检查单个客户端) · [换成 OpenCode](#换成-opencode) · [排错](#常见问题)

## 先读这一段

- 以下临时启动命令适用于 **macOS 的终端和 Linux 的常用 shell**。整段复制到同一个终端，保留 `&&`、引号和换行。每次都从含 `bin` 的 acp-compat 目录开始。Windows 用户请按客户端文档选择配置位置，下面的临时目录命令不适用于 PowerShell。
- `config` 只把配置打印到终端。下面的 `>` 把结果保存到刚创建的临时文件。请勿把目标文件改成日常配置，`>` 会覆盖原内容。生成的设置含本机绝对路径，请勿公开。切换 Node.js、移动目录或更换工作区后要重新生成。
- 内置样例只会记住和取回短文本。**外层助手仍可能使用账户、联网和计费。** 临时配置方便试用，不能隔离整个系统。想全程免登录，先看[单客户端检查](#免登录检查单个客户端)。
- 遇到 `command not found`，先重新打开终端，回到解压目录，运行 `command -v codex` 等命令检查系统搜索路径（PATH）。如果没有输出，按下方对应的官方说明安装 CLI，或使用已确认的可执行文件完整路径。桌面应用和终端命令可以分别安装。

## 只查看配置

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

这是可选的兼容性测试，适用于配有 `sandbox-exec` 的 Apple Silicon Mac。它用临时配置和本机模拟的模型响应驱动**真实客户端**，不会调用云端模型。无需 OpenCode 或另外两个客户端。该检查限定 CLI 版本和安装路径，普通接入不要求这些特定版本。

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
3. 在下方把 `codex` 改成自己的客户端名（`claude`、`codex` 或 `zcode`）。`mkdir -p` 会复用已有目录，请先确认练习目录为空。如果已有可信目录，可以略过第一行，并把第二行的路径改成那个目录。

```sh
mkdir -p "./example-project"
node bin/acp-compat config --client codex --cwd "./example-project" -- opencode acp
```

4. 按上面对应客户端的「长期使用」说明合并输出。只想继续临时试用时，重新执行该客户端的临时配置步骤，把其中从 `--cwd` 到 `--sample` 的部分换成 `--cwd "./example-project" -- opencode acp`，保留原来的 `>` 和后续部分。临时 HOME 下的 Agent 也需要能访问自己的模型配置。
5. 重新启动选定的客户端，发送「请通过 acp_prompt 让 OpenCode 只回复一句问候，不访问文件、不运行命令，收到后用 acp_close 关闭会话」。检查实际工具记录。真实模型可能产生费用。
## 撤销接入

- **临时试用** 退出刚启动的客户端即可。重试或关闭终端前，可运行 `echo "$claude_demo"`、`echo "$codex_demo"` 或 `echo "$zcode_demo"` 查看本次创建的目录。里面可能有登录信息，请留在本机，核对无误后可删除本次的临时目录。
- **改过已有配置** 只移除本次新增的 `acp_compat` 项。如果替换过同名项，请从备份恢复它。改过 ZCode 的 `features.mcp` 时也要恢复原值。只需重启对应客户端。

## 常见问题

| 现象 | 操作 |
| --- | --- |
| `CWD_MISSING` | `--cwd` 指向的目录不存在。先建文件夹，或改成已存在的路径。 |
| `CWD_NOT_DIRECTORY` | 路径中某一段是文件。选择包含它的文件夹。 |
| `CWD_UNAVAILABLE` | 检查访问权限、失效挂载或循环符号链接，换用自己能进入的文件夹。 |
| `AGENT_NOT_FOUND` | 检查 `opencode --version`。没有安装时先用 `--sample`，去掉 `-- opencode acp`。 |
| `USAGE` | 检查客户端名、参数顺序和 `--` 分隔符。`--sample` 与真实 Agent 命令二选一。 |
| 运行 `mcp` 后没有输出 | 服务正在等待客户端消息。按 Ctrl+C 退出，手动试用请执行 `demo --mcp`。 |
| 配置已启用却没有工具 | 检查是否加载了正确配置、路径是否仍有效，重启刚才的客户端，再查看工具列表。 |
| `PERMISSION_DENIED` | 检查 Agent 权限和客户端是否支持表单。宿主同意调用工具后，Agent 自己还可能请求审批。 |
| 超时、停止、断流、`SESSION_NOT_FOUND` | 先检查已经发生的文件或命令操作。省略 `session` 新开一轮，只交代剩余任务，避免重复执行。 |

桥接器默认拒绝收到的 ACP 审批请求。`--permission ask` 仅允许支持表单的助手单次确认一个已校验文件的读取。批准后文件内容可能发给模型。已获授权的 Agent 可能自行操作。实测 ZCode CLI 0.18.4 未提供表单时，读取请求被拒绝。文件写入和命令执行的 ACP 请求仍会被拒绝。详见[权限与恢复](mcp.md#permissions-and-data)及[安全说明](../SECURITY.md)。
