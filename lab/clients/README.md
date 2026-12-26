# MCP client checks

Run the installed Claude Code, Codex CLI and ZCode CLI against the same OpenCode binary. Each case starts a fresh client and a copy of the actual `bin/acp-compat mcp` service. The CLI launches the service directly over stdio. No proxy substitutes for an MCP client or for the bridge.

[Bundled sample](sample-results.json) · [Controlled scenarios](results.json) · [Workspace](workspace-results.json) · [Approvals](form-results.json) · [Agent inference](inference-results.json) · [Both models](local-caller-results.json) · [Test assertions](scenarios.mjs)

## Reproduce

Use an Apple Silicon Mac with `sandbox-exec`, Node.js 20+ and trusted, already installed programs. Run from the source checkout. This opt-in lab does not download programs or install MCP settings. Version checks fail closed.

```sh
node lab/clients/sample.mjs
node lab/clients/run.mjs
node lab/clients/run.mjs --caller codex --scenario conversation
node --test lab/clients/oracle.test.mjs
```

Select `claude`, `codex` or `zcode` with `--caller`. Set these environment variables to **absolute paths** for non-default installations. The defaults in [hosts.mjs](hosts.mjs) use Homebrew and the macOS app bundles.

| Variable | Expected local program or resources |
| --- | --- |
| `ACP_LAB_CLAUDE` | Claude Code 2.1.347 |
| `ACP_LAB_CODEX` | Codex CLI 0.180.0-alpha.5.1 |
| `ACP_LAB_ZCODE_RESOURCES` | ZCode 4.2.1 bundle resources with `glm/zcode.cjs` 0.18.4 and `config/provider/zcode-builtin.json` |
| `ACP_LAB_ZCODE_NODE` | Node runtime for that script, tested with 24.24.0. Defaults to the ChatGPT bundle runtime when present, otherwise uses the Node running the lab. |
| `ACP_LAB_OPENCODE` | OpenCode 1.19.6 |

Run `node lab/clients/sample.mjs --caller codex` for just Codex CLI, or replace `codex` with `claude` or `zcode`. Only the selected client needs to be installed at the pinned version and path. `--help` lists the versions. The plain `sample.mjs` command checks all three clients. It generates each `--sample` snippet and checks the literal README exchange, a successful close and a refusal of the expired handle. The sample has its own `fixtureSha256` digest and makes zero downstream model requests.

The OpenCode cases run the public `config --client` command with a fixed work directory and an isolated OpenCode endpoint. The runner merges that snippet with a temporary model, environment and tool permissions inside the disposable profile. ZCode CLI is tested with its default MCP feature setting.

The runner writes counts and verdicts to stdout and progress to stderr. It never saves raw model bodies, prompts, handles, client logs or credentials in the result files. An exit code of zero requires every selected case to pass.

The runner snapshots the runtime in memory before launching the first case. Reproduce `runtimeSha256` by taking `bin/acp-compat` followed by all direct `src/*.mjs` files in ascending filename order. For each, feed the relative UTF-8 path, a NUL byte, the unmodified file bytes and another NUL byte into one SHA-256 digest. The manifest, lab and test data are excluded.

## What the cases verify

The calling model is scripted on loopback. Its response stream uses the client's own Messages, Responses or Chat Completions API format. The fixture issues a specific tool request, checks the matching call ID and returned value, and only then sends the next step. A token appearing in a log is insufficient. The final receipt must be in the client's actual answer field.

| `--scenario` | Check |
| --- | --- |
| `conversation` | Start a session, verify previous messages on a follow-up, close it and reject reuse of the expired handle. |
| `deny-read` | OpenCode requests a file read. Expect a permission error and no return of the test file's marker. |
| `deny-write` | Reject a write and check that the target file was never created. |
| `deny-command` | Reject a shell request and check that its marker file is absent. |
| `stream-fault` | Interrupt the second answer before the SSE finish frame. Require an error, no leaked fragment, no automatic replay and a successful fresh session. |
| `timeout` | Hold the second answer open beyond the nine-second turn deadline. Verify disconnection, reject the expired handle and start a fresh session. |
| `host-stop` | Send SIGINT only to the temporary caller PID during a held response. Check for caller exit, provider disconnection and released ports before cleanup. This checks CLI shutdown, separate from an MCP cancellation notification or desktop Stop button. |
| `no-grant` | Offer the tool without preauthorizing it. Require the caller's denial and zero downstream generation requests. |

The `downstream` counter covers main model requests. Auxiliary calls such as titles are excluded. `verified` counts matching caller-side tool results, including refusals. `host-stop` has no final receipt because the client is deliberately interrupted. Neither the terminal exit code nor successful tool discovery alone counts as a pass.

## Opt-in workspace operations

```sh
node lab/clients/run.mjs --workspace
```

The [workspace fixture](workspace.mjs) initializes a temporary Git repository with no remotes or commits. It configures OpenCode to read and edit only `last.mjs` and run only `node verify.mjs`. The bridge keeps its default denial policy. Both models use deterministic responses. The OpenCode file tools and the shell command run for real.

1. `workspace` reads a broken array helper, fixes the off-by-one index, runs three assertions and closes the session.
2. `after-action` performs the same work, then cuts the model stream **after** the verified command. The client must receive an error without partial text, reject reuse of the old session and finish a new prompt.

Each run checks tool IDs, the exact edit, the unchanged test script, a unique success marker and one line in the command's execution counter. `diskIntact` refers to a separate protected file and the absence of unexpected writes from the negative cases. `work` records the expected changes. The lab passes these grants to OpenCode through the MCP child environment in a disposable client profile. The generator's defaults and everyday client settings are untouched.

## One-file approval checks

```sh
node lab/clients/forms.mjs
node lab/mcp-read.mjs opencode
```

The first command exercises the actual CLI approval interfaces with a controlled provider. A [test-only observer](form-meter.mjs) in that temporary MCP process counts the protocol version, form capability and presence of a matching retry without persisting request contents. Each modern approval must reach the agent as a single prompt. Codex responds through its app-server interface. Claude Code consumes a one-use decision in an isolated Elicitation hook. Each must produce one matching form and both an explicit accept and a decline in separate cases. ZCode CLI 0.18.4 is the no-form control. A test passes only if the sample reaches the downstream model in the two accepted cases and stays out of every other case. These decisions are scripted. No desktop prompt is clicked.

The second command uses a [minimal protocol client](../mcp-read.mjs) with real OpenCode to check default denial, unavailable forms, decline, acceptance, and cancellation followed by a late approval. See the [five observations](../../docs/mcp-read-results.json). A matching late approval must never release the sample.

## Optional CPU inference

Use the two [pinned inputs](../../docs/validation.md) already on disk. The lab verifies both files before starting a low-priority, single-threaded llama.cpp server. This run replaces only OpenCode's model. The calling model remains scripted.

```sh
node lab/clients/run.mjs --engine /path/to/llama.tar.gz --model /path/to/smol.gguf
```

An independent meter collects text fragments from one local inference. The tool payload must match that text exactly (`exact`), and the CLI's final answer must match it again (`callerExact`). `replyBytes` is the UTF-8 byte count. This measures transport fidelity on a short prompt. It does not measure coding quality or model tool selection.

To run the model at **both** ends, add `--local-caller`.

```sh
node lab/clients/run.mjs --local-caller --engine /path/to/llama.tar.gz --model /path/to/smol.gguf
```

The [local caller](local-model.mjs) translates the synthetic question into a short inference request. SmolLM2 receives an explicit instruction to call `acp_prompt` and emits a tool choice and free-text prompt under a JSON schema. Only the exact expected choice and question may proceed. The installed client invokes the tool. OpenCode sends the question to the same CPU engine. A second caller-side generation copies the verified result. The test compares the original text with the tool reply and the client's final output byte for byte. In an initial run the caller added quotation marks, so the copy instruction now uses a line break to delimit the sentence. The equality checks are unchanged.

This is a constrained integration check. It excludes the clients' proprietary models, full system prompts, autonomous tool discovery and desktop UI.

## Isolation and permissions

The child processes run under one temporary root with separate host and agent homes. A macOS profile restricts writes to the scratch area, blocks user home directories and common keychain services, and limits outbound connections to the per-case loopback ports. Only use trusted binaries. The sandbox is a best-effort test boundary.

The restricted host profile enables just the test MCP tools. Claude Code uses its tool allowlist. Codex uses per-tool approval settings. ZCode consumes one matching name-and-arguments ticket through a temporary hook. The no-grant case omits these permissions. In the default matrix OpenCode asks before reading, writing or executing a shell command, and the MCP bridge denies those requests. Leave these test-only host permissions out of normal client profiles.
