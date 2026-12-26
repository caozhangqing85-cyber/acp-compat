# acp-compat

[简体中文](README.zh-CN.md) · [MCP guide](docs/mcp.md) · [Architecture](docs/diagrams.md) · [Test results](lab/clients/README.md)

**Call an ACP coding agent from Claude Code, Codex CLI or ZCode CLI.** Ask OpenCode for a second opinion, follow up in the same session, then close it. Your current assistant keeps the main conversation.

The bridge runs locally over stdio. It exposes two MCP tools, `acp_prompt` and `acp_close`. Editors that already speak the Agent Client Protocol can use the ACP relay directly.

**Node.js 20+** · No runtime dependencies · [MIT](LICENSE)

## Try it offline

Download the source ZIP from GitHub or unpack `acp-compat-0.3.0.tgz` from Releases. Open the extracted folder containing `package.json` and run this command. You need no API key, account or install step.

```sh
node bin/acp-compat demo --mcp
```

```text
MCP offline demo passed
1  acp_prompt   Remember blue  → Saved
2  acp_prompt   Recall         → blue
3  acp_close    Closed         → old handle rejected
```

The demo starts the real MCP server with a tiny bundled agent. It checks that the second call remembers the first and the closed handle stops working.

## Connect your assistant

Generate a snippet for **one** client. The sample agent recognizes `Remember blue` and `Recall`.

```sh
node bin/acp-compat config --client claude --sample
node bin/acp-compat config --client codex --sample
node bin/acp-compat config --client zcode --sample
```

| Client | Where to use the snippet |
| --- | --- |
| Claude Code | Pass the JSON file with `--strict-mcp-config --mcp-config` or merge `mcpServers.acp_compat` into a trusted project's `.mcp.json`. |
| Codex CLI | Add the TOML table `[mcp_servers.acp_compat]` to the selected profile's `config.toml`. |
| ZCode CLI | Merge `mcp.servers.acp_compat` into `~/.zcode/cli/config.json`. Check that `features.mcp` is enabled if you disabled it. |

`config` **prints only**. It includes absolute paths on your machine. Keep the snippet private, preserve your other entries and restart the chosen client after editing. The client may still use its own model account when you ask it to call the sample.

Try this in that client.

> Call acp_prompt with "Remember blue". Reuse its session to ask "Recall". Close it with acp_close and report the recalled word.

When you are ready to connect an installed, configured OpenCode, choose a trusted workspace. Replace `./example-project` with its path. Use `claude` or `zcode` in place of `codex` for the other clients.

```sh
node bin/acp-compat doctor --json -- opencode acp
node bin/acp-compat config --client codex --cwd ./example-project -- opencode acp
```

Review the resulting entry and replace the sample. The agent uses its own provider and may incur charges. **The bridge is not a sandbox.** By default it declines permissions requested through ACP. Tools already authorized by the agent can still run. See the [permission and isolation guide](docs/mcp.md) before pointing it at real files.

## How it fits together

![Two entry points into an ACP agent. MCP callers use the two tools and ACP editors use the relay directly.](docs/assets/architecture.svg)

[Follow a two-turn request](docs/diagrams.md) · [Configuration, errors and recovery](docs/mcp.md)

- A fresh `acp_prompt` starts one agent process. Pass the returned `session` to continue on that server.
- `acp_close` stops an idle session. Cancellation, timeout and a failed turn retire the handle. The bridge never automatically replays a prompt.
- `--permission ask` can request a one-time read of a single verified workspace file. Writes and shell requests through ACP stay denied.
- `--fix stream` can detect interrupted responses for a [supported inline SSE provider](docs/behavior.md). Check for side effects before starting over.

## Verified clients

Tested on Apple Silicon macOS with **OpenCode 1.19.6**, the installed CLIs and generated configurations. Each of the eight cases ran separately per client.

| MCP client | Controlled cases | Local inference | Single-file approval |
| --- | ---: | --- | --- |
| Claude Code 2.1.347 | 8/8 | Passed | Accept and decline through the Elicitation hook |
| Codex CLI 0.180.0-alpha.5.1 | 8/8 | Passed | Accept and decline through app-server |
| ZCode CLI 0.18.4 | 8/8 | Passed | No form capability advertised. Read declined |

The cases cover two turns and close, denied reads, writes and commands, an interrupted stream, timeout, stopping the caller and a missing host grant. The fault tests use scripted loopback model responses. Separate CPU runs check the exact text through the tool and client. One also lets a small local model generate the tool call under a JSON schema and an explicit instruction, then generate the final reply. Approval decisions were scripted through real client interfaces. These are CLI tests, with no desktop clicks or hosted model accounts.

In [six extra workspace tests](lab/clients/workspace-results.json) the disposable OpenCode policy allowed one source file and one fixed test command. All three callers saw the fix and test result. Interrupting the reply after the command left one execution on disk, and a fresh session succeeded. These are agent-side grants. The bridge never approved a write or a shell command.

[Reproduce the runs](lab/clients/README.md) · [Bundled sample](lab/clients/sample-results.json) · [24 cases](lab/clients/results.json) · [Inference](lab/clients/inference-results.json) · [Local caller and agent](lab/clients/local-caller-results.json) · [Client approvals](lab/clients/form-results.json) · [Cancellation during approval](docs/mcp-read-results.json)

## Use ACP directly

Give an ACP-capable client the following launch command, using absolute paths when needed. The client owns the session. The plain relay inherits its environment and forwards ACP v1 over stdio.

```sh
node bin/acp-compat run -- opencode acp
```

Use `run --fix cancel,empty -- opencode acp` to guard against late approvals and empty turns. `demo` reproduces an approval race offline. `probe` checks a trusted program's handshake in a disposable macOS environment. `orca` is an optional launch adapter for clients using that specific command convention.

The [earlier ACP comparison](docs/validation.md) and [signed desktop tests](docs/packaged.md) cover the 0.2.0 prototype. Their results are separate from the MCP matrix above.

## Development

From the source checkout, run `node scripts/check.mjs` for the offline suite. `node scripts/verify-release.mjs` also checks the published reports against the runtime. This project distributes builds on GitHub. No npm registry install is required.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [License](LICENSE)
