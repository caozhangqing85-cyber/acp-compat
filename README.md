# acp-compat

[简体中文](README.zh-CN.md) · [MCP guide](docs/mcp.md) · [Architecture](docs/diagrams.md) · [Test results](lab/clients/README.md)

**Call OpenCode or another ACP coding agent from Claude Code, Codex CLI or ZCode CLI.** Ask for a second opinion, follow up in the same session, then close it. Your main conversation stays in your assistant.

The bridge runs locally over stdio. It exposes two MCP tools, `acp_prompt` and `acp_close`. Editors that speak the Agent Client Protocol can [use ACP directly](#use-acp-directly).

**Node.js 20+** · No runtime dependencies · [MIT](LICENSE)

## First run

**Steps 1–3 give you a working offline check.** No `npm install`, account, API key or other coding assistant is required.

### 1. Download and extract

Already extracted the files? Go to step 2.

1. If you are viewing this README as a separate file on GitHub, click **acp-compat** at the top left to return to the file list. The **Code** tab next to **Preview** displays the Markdown source.
2. Click the green **Code** button above the file list and choose **Download ZIP**.
3. Extract the ZIP. Open `acp-compat-main` and look for `package.json` and `bin` in the same folder.

- For a fixed version, open **Releases → v0.4.0 → Assets**, extract `acp-compat-0.4.0.tgz` and open `package`.
- If you cloned with Git, open `acp-compat`.

**Already have Node.js 20+?** Double-click `check.command` on macOS or `check.cmd` on Windows. These files run only the offline check in step 3. If your system blocks the launcher, keep the protection in place and follow the terminal steps below.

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

This release prints `0.4.0`. If you see `Cannot find module`, check that you extracted the archive and opened the folder containing `bin`.

### 3. Check your setup

```sh
node bin/acp-compat check
```

Look for **`acp-compat check PASS · 自检通过`** on the first line. The check runs two MCP turns, closes the session, verifies that the old handle fails and blocks a late approval after cancellation. It also generates all three configurations in memory. Your settings stay untouched.

- `SSE samples PASS` means the decoder distinguished complete and truncated samples.
- `SSE auto OFF` is normal on a fresh install. Your terminal has no eligible inline provider. See [when live stream checks apply](docs/mcp.md#stop-and-recover).
- For `FAIL`, follow the last line or look up the code in [troubleshooting](docs/mcp.md#stop-and-recover).

**Optional** · See what each tool call returns with this command.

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

Choose one client below. Already have an Apple silicon Mac, a client and OpenCode? Try `node bin/acp-compat check --client codex --exercise` first. Substitute `claude` or `zcode` as appropriate. This [isolated test](docs/mcp.md#check-one-client-offline) uses specific builds and local fixtures without signing in.

The temporary startup commands use a macOS or Linux shell. Paste each block into the same terminal. On Windows, [print the settings](docs/mcp.md#preview-a-configuration) and follow your client's manual setup. Normal chat can use a paid model account.

| Client | Check first | Next step |
| --- | --- | --- |
| Claude Code | `claude --version` | [Start with a temporary JSON file](docs/mcp.md#claude-code) |
| Codex CLI | `codex --version` | [List servers and try a separate profile](docs/mcp.md#codex-cli) |
| ZCode CLI | `zcode --version` | [Check the CLI or use the macOS bundle](docs/mcp.md#zcode-cli) |

If you see `command not found`, try `node bin/acp-compat check --client codex` with your client's name. It checks for an executable without launching it. Some macOS applications bundle a CLI without adding it to your terminal's search path. `config` only prints settings. Keep the absolute paths private and regenerate after moving the files or changing Node versions.

**After setup, paste this into your assistant's chat.**

> Use the acp_compat tools. Call acp_prompt with prompt set to Remember blue. Pass the returned session to acp_prompt with prompt set to Recall. Call acp_close with that same session. Show the three tool results.

Look for `Saved`, `blue` and `closed: true` in the tool history. In Codex, `mcp list` can show `Status enabled` alongside `Auth Unsupported`. This local process needs no OAuth login. The Auth field alone cannot tell you whether a tool call will succeed. Verify the three tool calls after listing the configuration.

## 5. Switch to OpenCode

[Set up OpenCode and its model](https://opencode.ai/docs/acp/) first. The following example uses Codex on macOS or Linux. Stay in the acp-compat folder. Live stream checks default to compatible local inline providers. File-based configurations alone leave them off. [Check the conditions](docs/mcp.md#stop-and-recover) before relying on them.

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
- ACP permission requests are declined by default. `--permission ask` lets you confirm individual reads. `--permission ask-tools` adds single-file creation and edits, plus exact commands you name with `--allow-command`. [See an approval example](docs/mcp.md#optional-file-approval).
- `--stream auto` checks compatible inline loopback SSE providers. Use `--stream required` to stop on unsupported configurations. Check files and commands before starting a fresh session after a cut. [See recovery steps](docs/mcp.md#stop-and-recover).

## Verified clients

Tested on Apple silicon macOS with **OpenCode 1.19.6**, the installed CLIs and generated configurations. Scripts answered forms through the real client interfaces. The runs used local models or scripted fixtures without hosted accounts or desktop UI interaction.

| MCP client | Default cases | Local inference | Read, create, edit and run commands |
| --- | ---: | --- | --- |
| Claude Code 2.1.347 | 9/9 | Passed | Accept and decline via the Elicitation hook |
| Codex CLI 0.180.0-alpha.5.1 | 9/9 | Passed | Accept and decline via app-server |
| ZCode CLI 0.18.4 | 9/9 | Passed | No form advertised. All four requests declined |

- [27 default cases](lab/clients/results.json) cover two and ten turns, denied reads, writes and commands, recovery from truncation and timeouts, stopping the caller and a missing host grant. [Explicit stream checks](lab/clients/stream-results.json) repeat the fault with verification required.
- [20 approval cases](lab/clients/form-results.json) verify actual effects, including separate decisions for a read followed by an edit. [Stopping Codex during approval](lab/clients/interrupt-results.json) left the command unexecuted even after a late acceptance. A fresh request succeeded in the same client thread after expiry.
- [Six workspace tests](lab/clients/workspace-results.json) used narrow grants in a disposable agent policy. All three clients read a file, fixed code and ran tests. Cutting the reply after the command left exactly one execution on disk. A fresh session succeeded.

[Reproduce](lab/clients/README.md) · [Bundled sample](lab/clients/sample-results.json) · [Local inference](lab/clients/inference-results.json) · [Local caller and agent](lab/clients/local-caller-results.json) · [Synthetic read client](docs/mcp-read-results.json)

## Use ACP directly

Give an ACP-capable client the following launch command, using absolute paths when needed. The client owns the session. The plain relay inherits its environment and forwards ACP v1 over stdio.

```sh
node bin/acp-compat run -- opencode acp
```

Use `run --fix cancel,empty -- opencode acp` to guard against late approvals and empty turns. `demo` reproduces an approval race offline. `probe` checks a trusted program's handshake in a disposable macOS environment. `orca` is an optional launch adapter for clients using that specific command convention.

Four [signed Orca desktop runs](docs/packaged.md) tested direct ACP separately in 0.4.0. Manually resending a failed prompt in the same chat left two copies of the question in OpenCode history. Check for side effects and start a new chat before retrying. The [four-agent comparison](docs/validation.md) covers the 0.2.0 prototype.

## Development

From the source checkout, run `node scripts/check.mjs` for the offline suite. `node scripts/verify-release.mjs` also checks the published reports against the runtime. This project distributes builds on GitHub. No npm registry install is required.

[Contributing](CONTRIBUTING.md) · [Security](SECURITY.md) · [Changelog](CHANGELOG.md) · [License](LICENSE)
