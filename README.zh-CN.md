# acp-compat

[English](README.md) · [中文接入指南](docs/mcp.zh-CN.md) · [架构与时序图](docs/diagrams.md) · [实测记录](lab/clients/README.md)

**在 Claude Code、Codex CLI 或 ZCode CLI 里调用 OpenCode 等支持 ACP 的编程助手。** 例如，在 Codex 里请 OpenCode 复核一段代码，再追问一个边界条件。OpenCode 记得上一轮的内容，你可以留在原来的对话里。

acp-compat 在本机提供两个 MCP 工具。`acp_prompt` 负责提问和追问，`acp_close` 负责关闭会话。已支持 ACP 的编辑器也可以[直接接入](#从-acp-客户端直接接入)。

**Node.js 20 及以上** · 无运行时依赖 · [MIT 许可](LICENSE)

## 第一次使用

**只想看看能不能跑，做到第 3 步就够了。** 这三步无需安装其他助手、运行 `npm install`、登录或提供密钥。

### 1. 下载并解压

如果已经下载并解压，直接看第 2 步。

1. 如果正在 GitHub 上单独阅读这份中文说明，点击页面左上方的仓库名 **acp-compat** 回到文件列表。紧挨着 **Preview** 的 **Code** 只会显示 Markdown 源码。
2. 在文件列表上方点绿色的 **Code**，选择 **Download ZIP**。
3. 解压下载的 ZIP，打开 `acp-compat-main`，找到同时包含 `package.json` 和 `bin` 的那一层。

- 想用固定版本，可以从 **Releases → v0.3.1 → Assets** 下载 `acp-compat-0.3.1.tgz`，解压后打开 `package`。
- 已经用 Git 克隆的读者，直接打开 `acp-compat`。

### 2. 在这个文件夹打开终端

- **macOS** 打开「终端」，输入 `cd` 和一个空格，把刚才的文件夹拖进终端，按回车。
- **Windows** 在文件夹空白处右键，选「在终端中打开」。**Linux** 可以在文件管理器中选择「在此处打开终端」。

如果终端已经在解压目录的上一层，可以直接运行 `cd acp-compat-main`。已经进入文件夹就跳过这条命令。

每次复制下面的一行到终端，按回车执行。

```sh
node -v
```

看到 `v20` 或更大的主版本号就继续。找不到 `node` 或版本太低时，先[安装 Node.js 的 LTS 版](https://nodejs.org/zh-cn/download)，重新打开终端，再进入刚才的文件夹。

```sh
node bin/acp-compat --version
```

这个版本应显示 `0.3.1`。如果提示 `Cannot find module`，回到上一步，确认已经解压并进入含 `bin` 的文件夹。

### 3. 试一次离线对话

```sh
node bin/acp-compat demo --mcp
```

看到以下四行就成功了。这里是预期输出，无需复制。

```text
MCP offline demo passed
1  acp_prompt   Remember blue  → Saved
2  acp_prompt   Recall         → blue
3  acp_close    Closed         → old handle rejected
```

这条命令启动了真实的 MCP 服务和内置样例。第一轮记住单词，第二轮取回 `blue`，最后关闭会话。`old handle rejected` 表示关闭后的旧会话已失效，符合预期。整个演示不会修改你的助手配置。

## 4. 选一个助手接入

先检查你用的那一款。指南的临时启动命令适用于 macOS 和 Linux，请在同一终端整段复制，保留临时文件路径。Windows 用户可[打印配置](docs/mcp.zh-CN.md#只查看配置)后按客户端说明手动合并。外层助手可能需要登录并产生模型费用。

| 你用的助手 | 先检查命令 | 接下来怎么做 |
| --- | --- | --- |
| Claude Code | `claude --version` | [用临时 JSON 启动](docs/mcp.zh-CN.md#claude-code) |
| Codex CLI | `codex --version` | [用临时配置列出服务并试用](docs/mcp.zh-CN.md#codex-cli) |
| ZCode CLI | `zcode --version` | [检查终端版或使用 Mac 应用内置的 CLI](docs/mcp.zh-CN.md#zcode-cli) |

看到 `command not found` 时，先按指南检查安装和命令搜索路径。装过桌面应用也可能没有命令行入口。`config` 只打印配置，里面含有本机绝对路径，请勿上传。移动目录或更换 Node.js 后需要重新生成。

**按指南启动后，在助手聊天框里发送下面这段话。** 想免登录验证某一个客户端，可看[本地实测方法](docs/mcp.zh-CN.md#免登录检查单个客户端)。

> 请实际调用 acp_compat 的 acp_prompt，把 prompt 设为 Remember blue。用返回的 session 再调用 acp_prompt，把 prompt 设为 Recall。最后用同一个 session 调用 acp_close。请列出三次工具调用的结果。

在工具记录里检查 `Saved`、`blue`、`closed: true`。Codex 的 `mcp list` 可能同时显示 `Status enabled` 和 `Auth Unsupported`。这次用的是本地进程，认证列的 `Unsupported` 不代表连接失败。列出配置后，还要看这三次调用是否成功。

## 5. 换成真正的 OpenCode

先按 [OpenCode 说明](https://opencode.ai/docs/acp/)安装并配置好模型。下面以 macOS 或 Linux 上的 Codex 为例，仍在 acp-compat 目录执行。

```sh
node bin/acp-compat doctor --json -- opencode acp
```

看到 `"agentFound":true` 表示找到了程序。该检查不会启动模型或验证登录。看到 `false` 先检查 `opencode --version`。接下来创建练习目录，再生成配置。如果 `example-project` 已存在，先确认它是可用于练习的空目录。

```sh
mkdir -p "./example-project"
node bin/acp-compat config --client codex --cwd "./example-project" -- opencode acp
```

其他客户端把 `codex` 换成 `claude` 或 `zcode`。`--cwd` 必须指向已有的文件夹，路径中有中文或空格时保留双引号。遇到 `CWD_MISSING`，先确认建目录那行执行成功。

按[切换与撤销步骤](docs/mcp.zh-CN.md#换成-opencode)替换样例条目，重启该客户端，再请它通过 `acp_prompt` 让 OpenCode 回答一个简单问题。OpenCode 会使用自己的模型，可能产生费用。**工作目录不能限制文件访问范围。** 只接入可信 Agent，并在 Agent 内限制权限。

## 请求如何传递

![MCP 助手调用两个工具，ACP 客户端直接连接转发层，两条路径都可到达 OpenCode 等 ACP Agent。](docs/assets/architecture.svg)

[看两轮追问的完整参数和时序图](docs/diagrams.md) · [配置、报错与恢复](docs/mcp.zh-CN.md)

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
