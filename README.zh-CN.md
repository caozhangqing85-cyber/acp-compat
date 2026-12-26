# acp-compat

[English](README.md) · [MCP 接入指南](docs/mcp.md) · [架构与时序图](docs/diagrams.md) · [实测记录](lab/clients/README.md)

**在 Claude Code、Codex CLI 或 ZCode CLI 里调用支持 ACP 的编程 Agent。** 比如你在 Codex 里排查一个问题，想让 OpenCode 复核一段代码，再追问一个边界条件。两次提问可以共用 OpenCode 的会话，主对话留在 Codex。

acp-compat 在本机通过标准输入输出通信。支持 MCP 的助手调用 `acp_prompt` 和 `acp_close` 两个工具。原生支持 ACP 的编辑器也可以直接使用转发入口。

**Node.js 20+** · 无运行时依赖 · [MIT 许可](LICENSE)

## 先用半分钟试一下

从 GitHub 下载源码 ZIP，或从 Releases 下载 `acp-compat-0.3.0.tgz`。解压后进入含 `package.json` 的目录，执行下面的命令。无需安装依赖、登录账号或准备密钥。

```sh
node bin/acp-compat demo --mcp
```

```text
MCP offline demo passed
1  acp_prompt   Remember blue  → Saved
2  acp_prompt   Recall         → blue
3  acp_close    Closed         → old handle rejected
```

演示会启动真实的 MCP 服务，连接内置的样例 Agent。第二轮能取回第一轮保存的单词，关闭会话后再用旧编号会被拒绝。

## 接入日常使用的助手

先选一条命令，生成样例配置。

```sh
node bin/acp-compat config --client claude --sample
node bin/acp-compat config --client codex --sample
node bin/acp-compat config --client zcode --sample
```

| 客户端 | 配置放在哪里 |
| --- | --- |
| Claude Code | 将 JSON 存为临时文件，启动时用 `--strict-mcp-config --mcp-config` 指定文件。也可以把 `mcpServers.acp_compat` 合并到可信项目的 `.mcp.json`。 |
| Codex CLI | 把 `[mcp_servers.acp_compat]` 这一段加到所选配置目录的 `config.toml`。 |
| ZCode CLI | 把 `mcp.servers.acp_compat` 合并到 `~/.zcode/cli/config.json`。如果之前关闭了 `features.mcp`，需在该配置里启用。 |

`config` **只打印，不改设置**。输出里有本机绝对路径，请勿上传。建议先用独立配置，合并时保留原有内容，修改后重新启动对应客户端。样例 Agent 可以离线运行，外层助手本身仍可能调用它的模型账号。

然后在助手里试试这句话。

> 调用 acp_prompt，原样传入 “Remember blue”。拿返回的 session 继续传入 “Recall”，最后用 acp_close 关闭这个会话。告诉我记住了哪个单词。

准备好已安装并配置了模型的 OpenCode 后，把 `./example-project` 换成可信工作目录。根据客户端把 `codex` 换成 `claude` 或 `zcode`。

```sh
node bin/acp-compat doctor --json -- opencode acp
node bin/acp-compat config --client codex --cwd ./example-project -- opencode acp
```

检查输出，再用新条目替换样例。OpenCode 使用自己的模型和账户，可能产生费用。**桥接器没有提供系统沙箱。** 默认拒绝 Agent 通过 ACP 发来的权限请求。Agent 自己已获准执行的操作仍可能运行。接入真实文件前请先看[权限与隔离说明](docs/mcp.md)。

## 请求如何传递

![MCP 助手调用两个工具，ACP 客户端直接连接转发层，两条路径都可到达 OpenCode 等 ACP Agent。](docs/assets/architecture.svg)

[看两轮追问的完整参数和时序图](docs/diagrams.md) · [配置、报错与恢复](docs/mcp.md)

- 第一次调用 `acp_prompt` 会启动一个 Agent 进程。在同一个服务进程里传回 `session`，就能继续追问。
- `acp_close` 释放空闲会话。执行中的请求一旦取消、超时或失败，对应会话就会作废。桥接器不会自动重发任务。
- 加上 `--permission ask` 后，支持表单的客户端可单次批准读取一个通过校验的工作区文件。经 ACP 请求的写入和命令执行仍会被拒绝。
- 指定[受支持的内联模型配置](docs/behavior.md)后，可用 `--fix stream` 检测 SSE 断流。恢复时先核对之前操作产生的影响，再开新会话。

## 哪些组合测过了

以下测试在 Apple Silicon Mac 上运行，使用各客户端的真实 CLI、生成的配置及 **OpenCode 1.19.6**。

| MCP 客户端 | 受控场景 | 本地模型推理 | 单文件读取审批 |
| --- | ---: | --- | --- |
| Claude Code 2.1.347 | 8/8 | 通过 | 经 Elicitation 钩子验证同意和拒绝 |
| Codex CLI 0.180.0-alpha.5.1 | 8/8 | 通过 | 经 app-server 验证同意和拒绝 |
| ZCode CLI 0.18.4 | 8/8 | 通过 | 未声明表单能力，读取被拒绝 |

每个客户端分别测了多轮对话和关闭、拒绝读取、拒绝写入、拒绝命令、断流后重开、超时后重开、中途停止客户端、宿主未授权工具这八组场景。故障由本机脚本控制。另跑了两组真实 CPU 推理，一组核对 OpenCode 返回的原文，另一组让本地小模型依据明确指令和受约束的 JSON 格式生成工具调用，并根据回包生成最终回答。审批由脚本通过真实客户端接口作答。测试没有连接云端账号，也没有操作桌面审批按钮。

[另 6 组临时项目实验](lab/clients/workspace-results.json)仅在 OpenCode 的测试策略里允许操作一个源码文件和运行一条固定命令。三个客户端都能完成读取、修复越界、运行测试。命令完成后人为断流，磁盘记录仍只有一次执行，新会话可以继续。桥接器本身没有批准写入或命令。

[复现方法](lab/clients/README.md) · [三端离线样例](lab/clients/sample-results.json) · [24 组场景](lab/clients/results.json) · [单端推理](lab/clients/inference-results.json) · [双端推理](lab/clients/local-caller-results.json) · [客户端审批](lab/clients/form-results.json) · [审批中取消](docs/mcp-read-results.json)

## 从 ACP 客户端直接接入

在允许自定义 Agent 启动命令的编辑器中使用以下命令，必要时换成绝对路径。该模式由客户端管理会话，默认继承父进程环境，转发 ACP v1 消息。

```sh
node bin/acp-compat run -- opencode acp
```

`run --fix cancel,empty -- opencode acp` 可以拦截停止后迟到的批准，识别缺少正文和工具活动的空回复。`demo` 离线复现停止与审批的时序问题。`probe` 在 macOS 临时环境中检查握手。`orca` 入口专门适配特定宿主的启动参数。

[早期四款 Agent 对照](docs/validation.md)和[签名桌面版实测](docs/packaged.md)来自 0.2.0 原型，独立于上面的 MCP 测试。

## 参与开发

在源码目录运行 `node scripts/check.mjs` 做离线检查。`node scripts/verify-release.mjs` 会进一步核对实测报告和运行代码是否对应。项目通过 GitHub 分发，无需在 npm 全局安装。

[贡献指南](CONTRIBUTING.md) · [安全说明](SECURITY.md) · [版本记录](CHANGELOG.md) · [开源许可](LICENSE)
