# MCP setup and recovery

[English quick start](../README.md) · [中文快速开始](../README.zh-CN.md) · [Request diagrams](diagrams.md)

## 接入前先看权限

`config` 只向终端输出配置。`mcp` 由宿主启动，按需运行指定的 Agent。真实接入会使用这个程序能访问的本机配置、凭据、文件和网络。`--cwd` 固定工作目录，无法阻止 Agent 访问其他位置。请使用可信程序，先准备独立目录和受限的 Agent 配置。不要将生成的绝对路径、配置文件、会话编号、模型请求或终端日志提交到仓库。

有两层授权。宿主决定能否调用 `acp_prompt`，Agent 再按自身策略决定是否请求 ACP 审批。建议让 Agent 对工具操作默认询问或拒绝。桥接器只处理它收到的请求。默认拒绝，`--permission ask` 也只接受对单个已核验工作区文件的单次读取。表单会展示相对路径，同意后文件内容可能发送给 Agent 的模型。需要允许写入、命令执行或复杂审批时，请使用提供这些审批界面的原生 ACP 客户端。

遇到断流、超时或停止，先核对文件和已有操作。新建会话时省略 `session`，只交代还需要做的事。旧句柄不能跨客户端重启使用。移除当前客户端的 `acp_compat` 条目并重启这个客户端，即可撤销接入。用临时配置启动时，关闭该次进程即可。

## Choose a client

Run commands from the extracted package or source root. Use a separate client profile for a first test. A client can contact its usual provider even when the delegated agent is the offline sample. For a completely offline demonstration use `node bin/acp-compat demo --mcp`.

The generator resolves Node, the launcher, the selected program and the workspace to absolute paths. Keep that directory in place. Regenerate the snippet after moving the package, changing Node versions or choosing a different workspace. Review startup arguments because they are printed verbatim. Never put secrets in arguments.

### Claude Code

Use a fresh JSON file in a temporary directory for a one-session test on macOS or Linux.

```sh
profile=$(mktemp -d)
node bin/acp-compat config --client claude --sample > "$profile/mcp.json"
claude --strict-mcp-config --mcp-config "$profile/mcp.json"
```

This limits the MCP server list for that invocation. Claude Code's own authentication and other preferences still apply. For project use, merge just the new entry under `mcpServers` into a trusted `.mcp.json`. Keep machine-local paths out of version control. See [Claude Code MCP configuration](https://code.claude.com/docs/en/mcp).

### Codex CLI

Try a new `CODEX_HOME` for a configuration check. A fresh profile will not contain your usual login or model preferences.

```sh
profile=$(mktemp -d)
node bin/acp-compat config --client codex --sample > "$profile/config.toml"
CODEX_HOME="$profile" codex mcp list
```

For an existing profile add a single `[mcp_servers.acp_compat]` table to its `config.toml`. Replace an older table with the same name. Do not overwrite the file. The generated entry limits discovery to the two advertised tools. Your host still controls approval. See [Codex MCP configuration](https://developers.openai.com/codex/mcp/).

### ZCode CLI

```sh
node bin/acp-compat config --client zcode --sample
```

Merge the server entry under `mcp.servers` in `~/.zcode/cli/config.json`. The snippet selects the legacy handshake for the tested CLI. If `features.mcp` is explicitly disabled, enable it in the chosen profile to expose tools. The bundled CLI and the desktop settings UI can use different configuration shapes. See the [ZCode CLI configuration guide](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/03-config.md) and [desktop MCP documentation](https://zcode.z.ai/cn/docs/mcp-services).

### Switch from the sample to a trusted agent

Prepare the agent's model and access policy independently. An example OpenCode policy for a **new** test profile is below. It denies other tools and asks before reading. Check your agent version and any project-specific overrides.

```json
{
  "permission": {
    "*": "deny",
    "read": "ask"
  }
}
```

With an existing work directory, generate a new snippet using your client name. To test a one-time read, put disposable text in a new `sample.txt` there.

```sh
node bin/acp-compat config --client claude --cwd ./example-project --permission ask -- opencode acp
```

After merging, ask your assistant to use `acp_prompt` to read `sample.txt`. Inspect the requested filename in the host form. A decline or an unavailable form must produce `PERMISSION_DENIED` if the agent requested permission. If no form appears and a read succeeds, check the agent's own policy first. It may have read without asking.

**Rollback** by closing the test client, or removing only `acp_compat` from an edited profile and restarting that client. No background daemon, global install, service registration or per-user configuration is created by the generator.

## Tool contract

The server speaks newline-delimited JSON-RPC over stdio. Start it from an MCP client. Manually running `mcp` in a terminal waits for protocol input.

```sh
node bin/acp-compat mcp --cwd ./example-project -- opencode acp
```

| Tool | Arguments | Successful result |
| --- | --- | --- |
| `acp_prompt` | `prompt`, optionally `session` | `text`, `session`, `stopReason` equal to `end_turn` |
| `acp_close` | `session` | `{"closed":true}` |

A new prompt creates a dedicated ACP v1 process. Reuse the exact handle on the same MCP connection. The agent command, workspace, provider settings and authorization policy cannot be supplied as tool arguments. An agent can still act on the prompt itself. Treat the reply as untrusted text. See [two complete calls and a close](diagrams.md).

Only visible text for the active ACP session is accumulated. A successful result is JSON in `content[0].text` and also in `structuredContent` where supported. Internal reasoning chunks, tool events, provider errors and raw ACP session IDs are excluded. The agent can reproduce sensitive text in its visible reply. Oversized answers and detected incomplete turns return an error without the partial answer. Progress, when available, is a count, not a stream of the reply.

| Limit or option | Default and behavior |
| --- | --- |
| `--cwd DIR` | Current directory, resolved once at launch. Use a separate trusted workspace. |
| `--timeout-ms N` | 60,000 ms for the entire turn, including startup and approval. Range 100–600,000. |
| `--idle-ms N` | 600,000 ms between turns. Range 100–3,600,000. |
| `--permission deny` | Decline every ACP permission request. `ask` enables eligible one-time read forms only. |
| `--pass-env KEY` | Repeat to forward specific environment variable names present in the server. The generator emits names only. |
| `--fix stream` | Optional SSE verification. `cancel` and `empty` are always on for MCP. |
| Sessions | Four live or closing agents per server. One turn at a time per handle. |
| Payloads | Nonblank text up to 32,768 Unicode code points. At most 128 KiB of answer text. Incoming MCP frames are limited to 1 MiB. |

The generator allows 15 extra seconds in the Codex and ZCode host timeouts. A host can impose other deadlines. If it cancels first, the bridge cannot guarantee delivery of a final error.

## Permissions and data

The bridge does not implement client file or terminal callbacks and does not pass the host's MCP servers to the agent. It starts the selected executable directly without a shell. The MCP child gets a [limited environment](../src/mcp-sessions.mjs), including home, executable search paths, XDG directories, certificate settings and selected agent configuration variables. Inline configurations may contain credentials. `--pass-env` is opt-in and does not fetch variables withheld by the host.

A valid `ask` request must identify one regular file in the workspace and exactly one `allow_once` choice. Hidden paths, path traversal, symlinks, hard links, conflicting tool updates, file replacement during approval, commands and edits are declined. The bridge checks the file identity before and after the form. Only a positive action with `allow: true` can approve it. At most eight requests per turn are considered, one at a time. The agent itself performs the read after approval. These checks cannot constrain a malicious or already-authorized program.

For MCP 2025-06-18 and 2025-11-25 the client may offer an [elicitation form](https://modelcontextprotocol.io/specification/2025-11-25/client/elicitation). The 2026-07-28 protocol uses [multi round-trip requests](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/mrtr). The second `tools/call` resumes one pending approval, with a new RPC ID, the same tool arguments and a one-use random state tied to the current connection. The retry must repeat the client name and version and declare form support again. The original ACP prompt stays paused and is never sent twice. Older clients can use the tools with default denial.

## Stop and recover

Use the client's Stop action during a turn. When a cancellation notification reaches the server, it tries to notify the agent and shuts down the affected process. `acp_close` is for idle sessions. Closing stdin or sending a normal termination signal cleans up the server's remaining children. On Unix the bridge manages an owned process group. Detached helpers can outlive that group. A close does not delete agent-managed history or undo an edit.

ACP alone cannot always distinguish a short answer from a broken model stream. `--fix stream` requires one supported inline OpenAI-compatible SSE provider, as shown in the [stream configuration example](behavior.md#检查模型流). Model requests and authorization headers then pass through a temporary loopback relay. Leave it off for other providers. Do not assume automatic reconnect, replay or continuation of interrupted text.

| Tool error | Next action |
| --- | --- |
| `INVALID_ARGUMENTS` | Pass only the documented fields. Omit `session` on the first call. |
| `SPAWN_FAILED` | Run `doctor --json -- PROGRAM acp` and regenerate the entry using the installed agent. |
| `SESSION_LIMIT` / `SESSION_BUSY` | Close idle handles or wait for the ongoing turn. |
| `SESSION_NOT_FOUND` | Start a new session. Handles are local to one server process. |
| `PERMISSION_DENIED` | Check the agent policy and client form support. The failed handle is retired. |
| `STREAM_CONFIG` / `STREAM_BIND` | Verify the single provider and local listener, or remove `--fix stream`. |
| `TIMEOUT` / `STREAM_INTERRUPTED` / `AGENT_EXIT` | Check what actually ran before sending a new task. |
| `NO_VISIBLE_OUTPUT` / `INCOMPLETE_TURN` / `OUTPUT_LIMIT` | Inspect any tool effects and request a smaller, explicit text answer in a new session. |

See the [ACP prompt-turn contract](https://agentclientprotocol.com/protocol/v1/prompt-turn), [MCP lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) and [security notes](../SECURITY.md).
