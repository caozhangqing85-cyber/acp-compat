# acp-compat

[简体中文](README.zh-CN.md) · [MCP guide](docs/mcp.md) · [Architecture](docs/diagrams.md) · [Test results](lab/clients/README.md)

**Call OpenCode or another ACP coding agent from Claude Code, Codex CLI or ZCode CLI.** Ask for a second opinion, follow up in the same session, then close it. Your main conversation stays in your assistant.

The bridge runs locally over stdio. It exposes two MCP tools, `acp_prompt` and `acp_close`. Editors that speak the Agent Client Protocol can [use ACP directly](#use-acp-directly).

**Node.js 20+** · No runtime dependencies · [MIT](LICENSE)

## First run

**Stop after step 3 for a complete offline demo.** You can skip `npm install`, accounts, API keys and other coding assistants.

### 1. Download and extract

Already extracted the files? Go to step 2.

1. If you are viewing this README as a separate file on GitHub, click **acp-compat** at the top left to return to the file list. The **Code** tab next to **Preview** displays the Markdown source.
2. Click the green **Code** button above the file list and choose **Download ZIP**.
3. Extract the ZIP. Open `acp-compat-main` and look for `package.json` and `bin` in the same folder.

- For a fixed version, open **Releases → v0.3.1 → Assets**, extract `acp-compat-0.3.1.tgz` and open `package`.
- If you cloned with Git, open `acp-compat`.

### 2. Open a terminal in that folder

- **macOS** Open Terminal, type `cd` followed by a space, drag the folder into the window and press Return.
- **Windows** Right-click inside the folder and choose **Open in Terminal**. On **Linux**, look for **Open Terminal Here** in your file manager.

If you already have a terminal in the parent of the extracted ZIP folder, run `cd acp-compat-main`. Skip this command if you are inside it already.

Copy each line below into the terminal and press Enter.

```sh
node -v
```

Look for `v20` or a higher major version. If Node is missing or older, [install the Node.js LTS release](https://nodejs.org/en/download), reopen your terminal and return to this folder.

```sh
node bin/acp-compat --version
```

This release prints `0.3.1`. If you see `Cannot find module`, check that you extracted the archive and opened the folder containing `bin`.

### 3. Run the offline demo

```sh
node bin/acp-compat demo --mcp
```

Compare your output with these four lines.

```text
MCP offline demo passed
1  acp_prompt   Remember blue  → Saved
2  acp_prompt   Recall         → blue
3  acp_close    Closed         → old handle rejected
```

The demo starts a real MCP server and a bundled sample agent. The second turn recalls `blue`. The final rejection confirms the closed session can no longer be used. Your client settings stay untouched.

## 4. Connect one assistant

Check the client you use. The temporary startup blocks use a macOS or Linux shell. Paste each whole block into the same terminal and keep the temporary file paths. On Windows, [print the settings](docs/mcp.md#preview-a-configuration) and use your client’s manual configuration steps. The assistant can use a paid model account.

| Client | Check first | Next step |
| --- | --- | --- |
| Claude Code | `claude --version` | [Start with a temporary JSON file](docs/mcp.md#claude-code) |
| Codex CLI | `codex --version` | [List servers and try a separate profile](docs/mcp.md#codex-cli) |
| ZCode CLI | `zcode --version` | [Check the CLI or use the macOS bundle](docs/mcp.md#zcode-cli) |

If you see `command not found`, check the installation and command search path in the guide. A desktop app may not install a terminal command. `config` only prints settings. Keep the absolute paths private and regenerate after moving the files or changing Node versions.

**After setup, paste this into your assistant's chat.** For a single-client check without signing in, see the [local test option](docs/mcp.md#check-one-client-offline).

> Use the acp_compat tools. Call acp_prompt with prompt set to Remember blue. Pass the returned session to acp_prompt with prompt set to Recall. Call acp_close with that same session. Show the three tool results.

Look for `Saved`, `blue` and `closed: true` in the tool history. In Codex, `mcp list` can show `Status enabled` alongside `Auth Unsupported`. This local process needs no OAuth login. The Auth field alone cannot tell you whether a tool call will succeed. Verify the three tool calls after listing the configuration.

## 5. Switch to OpenCode

[Set up OpenCode and its model](https://opencode.ai/docs/acp/) first. The following example uses Codex on macOS or Linux. Stay in the acp-compat folder.

```sh
node bin/acp-compat doctor --json -- opencode acp
```

`"agentFound":true` means the executable was found. The check leaves the model and login untested. If it says `false`, check `opencode --version`. Next, create a practice folder before generating the configuration. If `example-project` exists, check that it is empty and safe to use.

```sh
mkdir -p "./example-project"
node bin/acp-compat config --client codex --cwd "./example-project" -- opencode acp
```

Substitute `claude` or `zcode` for `codex` as needed. `--cwd` takes an existing directory. Keep quotes around paths with spaces. If you get `CWD_MISSING`, check that the folder was created.

[Replace the sample entry](docs/mcp.md#switch-from-the-sample-to-a-trusted-agent), restart that client and ask it to send a simple question to OpenCode via `acp_prompt`. OpenCode can use its own paid model. **A working directory does not confine file access.** Choose a trusted agent and limit its permissions at the source.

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
