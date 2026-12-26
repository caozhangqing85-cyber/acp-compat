# MCP setup and recovery

[Quick start](../README.md) · [中文接入指南](mcp.zh-CN.md) · [Request diagrams](diagrams.md)

## Choose a client

First run `node bin/acp-compat demo --mcp` from the extracted project. Look for `MCP offline demo passed`. Then choose [Claude Code](#claude-code), [Codex CLI](#codex-cli) or [ZCode CLI](#zcode-cli).

These temporary configurations use a macOS or Linux shell. Stay in the project root and use one terminal throughout. Copy a whole block, including the `&&` operators. On Windows, use the client documentation for configuration locations and syntax. The profile commands below are not PowerShell commands.

- `config` prints settings. The `>` in each example writes them to a new file in a temporary directory. Redirecting into an existing file will overwrite it. Never share generated paths or put secrets in arguments. Regenerate after moving the files or changing Node.js or the workspace.
- A sample agent works offline. Your assistant may still use a paid model. A separate profile is useful for testing and does not provide a system sandbox. For a check without signing in, see [Check one client offline](#check-one-client-offline).
- If you see `command not found`, reopen your terminal, return to the project folder and check the search path with e.g. `command -v codex`. If it prints nothing, follow the relevant CLI installation guide or use the full path of a trusted executable. A desktop installation may be missing a terminal command.

### Preview a configuration

For manual setup, run one of the following commands. The sample will use the current working directory. Skip ahead for a temporary trial with a dedicated empty workspace.

| Client | Print sample configuration |
| --- | --- |
| Claude Code | `node bin/acp-compat config --client claude --sample` |
| Codex CLI | `node bin/acp-compat config --client codex --sample` |
| ZCode CLI | `node bin/acp-compat config --client zcode --sample` |

### Claude Code

1. [Check the CLI installation](https://code.claude.com/docs/en/setup) and look for a version number.

```sh
claude --version
```

2. Start Claude Code with a temporary MCP list. Its usual authentication and other preferences may still apply.

```sh
claude_demo=$(mktemp -d) &&
mkdir "$claude_demo/work" &&
node bin/acp-compat config --client claude --cwd "$claude_demo/work" --sample > "$claude_demo/mcp.json" &&
(cd "$claude_demo/work" && claude --strict-mcp-config --mcp-config "$claude_demo/mcp.json")
```

3. Enter `/mcp` in Claude Code, look for `acp_compat`, then [verify the calls](#verify-the-calls). Review tool approvals before accepting. Quit this session to end the trial.

For ongoing use, [print the settings](#preview-a-configuration), back up the trusted project's `.mcp.json` and merge only `acp_compat` under `mcpServers`. Use the complete JSON for a new file. Keep local paths out of version control. See [Claude Code MCP settings](https://code.claude.com/docs/en/mcp).

### Codex CLI

1. [Check the CLI installation](https://developers.openai.com/codex/cli/) and look for a version number.

```sh
codex --version
```

On a Mac with just the desktop app, try the following if the command is missing. It checks one known bundle location and updates PATH for the current terminal only if the executable exists. Install the standalone CLI if this still fails.

```sh
codex_dir="/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS"
test -x "$codex_dir/codex" && export PATH="$codex_dir:$PATH"
codex --version
```

2. Create a temporary `CODEX_HOME` and list the servers. This creates a separate folder named `acp-compat-codex.*` in your home directory. Codex restricts helper binaries in the system temporary directory. Your regular configuration stays in place.

```sh
codex_demo=$(mktemp -d "$HOME/acp-compat-codex.XXXXXXXX") &&
mkdir "$codex_demo/work" &&
node bin/acp-compat config --client codex --cwd "$codex_demo/work" --sample > "$codex_demo/config.toml" &&
(cd "$codex_demo/work" && CODEX_HOME="$codex_demo" codex mcp list)
```

| What you see | What to do |
| --- | --- |
| `acp_compat` with `Status enabled` | Codex found an enabled configuration. Check the tools next. |
| `Auth Unsupported` | This local stdio server requires no OAuth login. This field alone cannot establish whether the tools work. |
| No `acp_compat` row | Check that generation succeeded and that you used the same `CODEX_HOME`. Keep the listing private. |

3. Start Codex from the same terminal. If you changed terminals, repeat step 2. A fresh profile can prompt for sign-in. Avoid copying credentials. You can quit and use the offline check below.

```sh
test -n "$codex_demo" && test -f "$codex_demo/config.toml" &&
(cd "$codex_demo/work" && CODEX_HOME="$codex_demo" codex)
```

4. In Codex, use `/mcp` to look for `acp_prompt` and `acp_close`. Then [verify the calls](#verify-the-calls). Quit this instance to end the trial. Running `codex` on its own uses your regular profile. [Locate and clean up the trial folder](#undo-setup) when done.

For ongoing use, [print the settings](#preview-a-configuration), back up the selected `config.toml` (normally `~/.codex/config.toml`). Append the complete `[mcp_servers.acp_compat]` table or replace that one table if present. Other clients sharing this file may pick up the change. See [Codex MCP settings](https://developers.openai.com/codex/mcp/).

### ZCode CLI

1. Check the standalone command.

```sh
zcode --version
```

If it is missing on macOS, check for the script in the tested desktop bundle.

```sh
test -f "/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs" && echo "ZCode CLI found"
```

If you see `ZCode CLI found` but have no `zcode` command, use the [single-client check](#check-one-client-offline). The tested bundle supports this check but lacks the interactive terminal component. If neither is available, see the [ZCode project](https://github.com/zai-org/ZCode). The [desktop UI](https://zcode.z.ai/cn/docs/mcp-services) can use different settings from the CLI.

2. With a standalone interactive `zcode` command, try a separate home and empty workspace. You may need to configure a model in that home.

```sh
zcode_demo=$(mktemp -d) &&
mkdir -p "$zcode_demo/.zcode/cli" "$zcode_demo/work" &&
node bin/acp-compat config --client zcode --cwd "$zcode_demo/work" --sample > "$zcode_demo/.zcode/cli/config.json" &&
(cd "$zcode_demo/work" && HOME="$zcode_demo" ZCODE_DATA_BASE_DIR="$zcode_demo" zcode --cwd "$zcode_demo/work")
```

3. [Verify the calls](#verify-the-calls) in the chat. Tool names may have a `mcp__acp_compat__` prefix. Quit this instance to end the trial. For a non-interactive build, use the check below.

For ongoing use, [print the settings](#preview-a-configuration), back up `~/.zcode/cli/config.json` and merge `acp_compat` under `mcp.servers`. Keep the generated `protocolVersion`. If `features.mcp` is explicitly disabled, enable it in the selected profile. See the [CLI configuration](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/03-config.md) and [MCP reference](https://github.com/zai-org/ZCode/blob/main/apps/zcode-cli/docs/usage/07-mcp.md).

### Verify the calls

Paste this into the **chat** of the assistant you just started.

> Use the acp_compat tools. Call acp_prompt with prompt set to Remember blue. Pass the returned session to acp_prompt with prompt set to Recall. Call acp_close with that same session. Show the three tool results.

Expand the tool history. Check the first `text` is `Saved` with a session handle, the second `text` is `blue` for that same handle, and the close result has `closed` set to `true`. A chat reply containing the word alone cannot confirm this.

### Check one client offline

Optional, for Apple silicon Macs with `sandbox-exec` and a matching CLI build. A local scripted model drives the installed client in a temporary profile. No hosted model, OpenCode or second client is needed. These specific versions apply only to this test.

```sh
node lab/clients/sample.mjs --help
```

The defaults use `/opt/homebrew/bin/claude`, the Codex CLI bundled with ChatGPT, and the script in `/Applications/ZCode.app`. The ZCode check prefers the Node runtime in ChatGPT and falls back to the Node that starts the lab. For a ZCode-only setup use Node.js 24. Node 23.11 failed to initialize this CLI build. See the commands below the table for path overrides.

Pick one row. Look for `sample PASS` and `"ok": true`. The test also checks that reuse of the closed session fails.

| Installed client | Run |
| --- | --- |
| Claude Code 2.1.347 | `node lab/clients/sample.mjs --caller claude` |
| Codex CLI 0.180.0-alpha.5.1 | `node lab/clients/sample.mjs --caller codex` |
| ZCode 4.2.1 with CLI 0.18.4 | `node lab/clients/sample.mjs --caller zcode` |

If your terminal can already find the corresponding command, select the line for Claude, Codex or the Node.js 24 runtime for ZCode. See [lab paths and limits](../lab/clients/README.md).

```sh
ACP_LAB_CLAUDE="$(command -v claude)" node lab/clients/sample.mjs --caller claude
```

```sh
ACP_LAB_CODEX="$(command -v codex)" node lab/clients/sample.mjs --caller codex
```

```sh
ACP_LAB_ZCODE_NODE="$(command -v node)" node lab/clients/sample.mjs --caller zcode
```

### Switch from the sample to a trusted agent

1. [Install OpenCode](https://opencode.ai/docs/) and check its [ACP setup](https://opencode.ai/docs/acp/). Choose a trusted agent and limit its permissions. A working directory cannot confine an agent's access to files, credentials or the network.
2. Run `node bin/acp-compat doctor --json -- opencode acp` and check for `"agentFound":true`. This only tests executable discovery. `"agentStarted":false` is expected.
3. Substitute `claude` or `zcode` for `codex` if needed. `mkdir -p` reuses an existing directory. Check it is empty and safe to use, or skip that line and provide an existing trusted path.

```sh
mkdir -p "./example-project"
node bin/acp-compat config --client codex --cwd "./example-project" -- opencode acp
```

4. Merge just the new entry as described for your client. For another temporary test, replace the part from `--cwd` through `--sample` in its startup block with `--cwd "./example-project" -- opencode acp`. Keep the redirection and following commands intact. A temporary home may need its own model setup.
5. Restart that client. Ask it to use `acp_prompt` to send OpenCode a request for a greeting without reading files or running commands, then close the session with `acp_close`. Inspect the tool history. A real model can incur charges.

### Optional file approval

To test a one-time read, put disposable text in a new `sample.txt` inside the practice folder. An example OpenCode policy for a **new** test profile is below. Check your agent version and any project overrides.

```json
{
  "permission": {
    "*": "deny",
    "read": "ask"
  }
}
```

Add `--permission ask` before `-- opencode acp` and regenerate the configuration. Reload it and ask your assistant to use `acp_prompt` to read `sample.txt`. Inspect the requested filename in the host form. A decline or an unavailable form must produce `PERMISSION_DENIED` if the agent requested permission. ZCode CLI 0.18.4 advertised no form support in our test. If a read succeeds without a form, verify the agent's policy. It may have read without asking.

### Undo setup

- For a temporary trial, quit that instance. Before retrying or closing the terminal, use `echo "$claude_demo"`, `echo "$codex_demo"` or `echo "$zcode_demo"` to locate the temporary directory. It can contain account information. Check it before removing it locally.
- For an edited profile, remove just the new `acp_compat` entry or restore its previous value from your backup. Restore `features.mcp` if changed. Restart that client.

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

| Startup or tool error | Next action |
| --- | --- |
| `CWD_MISSING` | Create the folder or pass an existing directory to `--cwd`. |
| `CWD_NOT_DIRECTORY` | A path component is a file. Choose a directory. |
| `CWD_UNAVAILABLE` | Check directory permissions, mounts and symbolic links. |
| `AGENT_NOT_FOUND` | Check `opencode --version` or replace `-- opencode acp` with `--sample` for configuration. |
| `USAGE` | Check the client name and the `--` separator. Choose either `--sample` or an agent command. |
| `INVALID_ARGUMENTS` | Pass only the documented fields. Omit `session` on the first call. |
| `SPAWN_FAILED` | Run `doctor --json -- PROGRAM acp` and regenerate the entry using the installed agent. |
| `SESSION_LIMIT` / `SESSION_BUSY` | Close idle handles or wait for the ongoing turn. |
| `SESSION_NOT_FOUND` | Start a new session. Handles are local to one server process. |
| `PERMISSION_DENIED` | Check the agent policy and client form support. The failed handle is retired. |
| `STREAM_CONFIG` / `STREAM_BIND` | Verify the single provider and local listener, or remove `--fix stream`. |
| `TIMEOUT` / `STREAM_INTERRUPTED` / `AGENT_EXIT` | Check what actually ran before sending a new task. |
| `NO_VISIBLE_OUTPUT` / `INCOMPLETE_TURN` / `OUTPUT_LIMIT` | Inspect any tool effects and request a smaller, explicit text answer in a new session. |

See the [ACP prompt-turn contract](https://agentclientprotocol.com/protocol/v1/prompt-turn), [MCP lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle) and [security notes](../SECURITY.md).
