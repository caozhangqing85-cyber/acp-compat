# MCP client checks

Run installed versions of Claude Code, Codex CLI and ZCode CLI against the same OpenCode binary or the bundled sample. Each client case starts a fresh CLI that launches a copy of `bin/acp-compat mcp` over stdio. Local fixtures supply deterministic model responses, except in the optional CPU inference cases. Client approvals are scripted. This lab does not test desktop interactions, cloud accounts or commercial models.

## Reproduce

For an offline check on any supported platform, run `node bin/acp-compat check` from the checkout. Add `--client codex` to search for a command, including the known macOS bundle fallback for Codex or ZCode. This lookup does not launch a client.

To start one installed client and OpenCode, use an Apple silicon Mac with `sandbox-exec`, an arm64 build of Node.js 20+ and trusted, already installed programs at the versions below. The opt-in lab uses temporary profiles. It does not download programs or install MCP settings.

```sh
node bin/acp-compat check --client codex --exercise
```

Replace `codex` with `claude` or `zcode` as needed. The [exercise](exercise.mjs) runs a two-turn conversation, a stream interruption with fresh-session recovery, and read approval checks. Claude Code and Codex each get two read cases, accept and decline. ZCode gets a single no-form refusal. Add `--json` to inspect each stage. The reported stream eligibility is for the invoking shell. The isolated scenario supplies its own compatible loopback provider.

The lab and `--exercise` use fixed [default locations](hosts.mjs), independent of the ordinary `--client` lookup. Only the selected programs are required. For a non-default installation, set the corresponding overrides to **absolute paths** for that command only. A relative or empty override fails validation. A version mismatch stops the run.

| Variable | Expected local program or resources |
| --- | --- |
| `ACP_LAB_CLAUDE` | Claude Code 2.1.347, default `/opt/homebrew/bin/claude` |
| `ACP_LAB_CODEX` | Codex CLI 0.180.0-alpha.5.1, default `/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex` |
| `ACP_LAB_ZCODE_RESOURCES` | ZCode 4.2.1 bundle resources with `glm/zcode.cjs` 0.18.4 and `config/provider/zcode-builtin.json`. Defaults to `/Applications/ZCode.app/Contents/Resources`. |
| `ACP_LAB_ZCODE_NODE` | Node runtime for that script, tested with 24.24.0. Defaults to the ChatGPT bundle runtime when present, otherwise uses the Node running the lab. |
| `ACP_LAB_OPENCODE` | OpenCode 1.19.6, default `/opt/homebrew/bin/opencode` |

If both commands already resolve to trusted executables in your terminal, try a one-command override.

```sh
ACP_LAB_CODEX="$(command -v codex)" ACP_LAB_OPENCODE="$(command -v opencode)" node bin/acp-compat check --client codex --exercise
```

On failure, look at `exercise.stage` in the JSON report. `preflight` covers the platform, sandbox and override format. `conversation`, `stream-fault` and `read` identify the scenario that stopped. Check `requiredVersions` and `pathVariables` inside the exercise report. Only override the program that needs it. A mismatched version can fail at the start of a scenario. Avoid changing the checkout during a run because the runner checks the runtime digest.

Run `node lab/clients/sample.mjs --caller codex` for just Codex CLI, or replace `codex` with `claude` or `zcode`. Only the selected client needs to be installed at the pinned version and path. `--help` lists the versions. The plain `sample.mjs` command checks all three clients. It generates each `--sample` snippet and checks the literal README exchange, a successful close and a refusal of the expired handle. The sample has its own `fixtureSha256` digest and makes zero downstream model requests.

## Release matrix

The v0.4.0 matrix calls for 66 cases with installed client CLIs and five with a synthetic MCP client. The small `--exercise` subset reuses these scenarios and does not add to the total. Run these commands from the checkout. The workspace and form cases can create files and run a fixed command in temporary directories.

| Command | Cases | Aggregate report |
| --- | ---: | --- |
| `node lab/clients/sample.mjs` | 3 | [Bundled sample](sample-results.json) |
| `node lab/clients/run.mjs --defaults` | 27 | [Nine scenarios per client](results.json) |
| `node lab/clients/run.mjs --workspace --defaults` | 6 | [Workspace operations](workspace-results.json) |
| `node lab/clients/run.mjs --scenario stream-fault` | 3 | [Explicit stream verification](stream-results.json) |
| `node lab/clients/forms.mjs` | 20 | [Four permission scenarios](form-results.json) |
| `node lab/clients/forms.mjs --interrupt` | 1 | [Stop during command approval](interrupt-results.json) |
| `node lab/clients/run.mjs --engine … --model …` | 3 | [Agent inference](inference-results.json) |
| `node lab/clients/run.mjs --local-caller --engine … --model …` | 3 | [Both models](local-caller-results.json) |
| `node lab/mcp-read.mjs opencode` | 5 | [Synthetic MCP client](../../docs/mcp-read-results.json) |

Supply the [pinned files](#optional-cpu-inference) for the last two inference commands. `--defaults` omits explicit repair flags so the bridge uses automatic verification for the eligible inline loopback provider. Without `--defaults`, `run.mjs` passes `--fix cancel,empty,stream` and requires stream verification. Neither mode verifies a provider loaded only from a normal settings file.

For installed clients with OpenCode, the lab runs the public `config --client` command with a fixed work directory and an isolated OpenCode endpoint. The runner merges that snippet with a temporary model, environment and tool permissions inside the disposable profile. ZCode CLI is tested with its default MCP feature setting.

The runner writes counts and verdicts to stdout and progress to stderr. It never saves raw model bodies, prompts, handles, client logs or credentials in the result files. An exit code of zero requires every selected case to pass. Check the saved aggregates with `node scripts/verify-release.mjs`. This offline step checks the reports without rerunning clients.

The runner snapshots the runtime in memory before launching the first case. Reproduce `runtimeSha256` by taking `bin/acp-compat` followed by all direct `src/*.mjs` files in ascending filename order. For each, feed the relative UTF-8 path, a NUL byte, the unmodified file bytes and another NUL byte into one SHA-256 digest. The manifest, lab and test data are excluded.

## What the cases verify

The calling model is scripted on loopback. Its response stream uses the client's own Messages, Responses or Chat Completions API format. The fixture issues a specific tool request, checks the matching call ID and returned value, and only then sends the next step. A token appearing in a log is insufficient. The final receipt must be in the client's actual answer field.

To isolate one [scenario](scenarios.mjs), run `node lab/clients/run.mjs --defaults --caller codex --scenario long-conversation`.

| `--scenario` | Check |
| --- | --- |
| `conversation` | Start a session, verify previous messages on a follow-up, close it and reject reuse of the expired handle. |
| `long-conversation` | Check ten turns of exact history on a single handle, then close it and confirm that reuse fails. |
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
node lab/clients/run.mjs --workspace --defaults
```

The [workspace fixture](workspace.mjs) initializes a temporary Git repository with no remotes or commits. It configures OpenCode to read and edit only `last.mjs` and run only `node verify.mjs`. The bridge keeps its default denial policy. Both models use deterministic responses. The OpenCode file tools and the shell command run for real.

1. `workspace` reads a broken array helper, fixes the off-by-one index, runs three assertions and closes the session.
2. `after-action` performs the same work, then cuts the model stream **after** the verified command. The client must receive an error without partial text, reject reuse of the old session and finish a new prompt.

Each run checks tool IDs, the exact edit, the unchanged test script, a unique success marker and one line in the command's execution counter. `diskIntact` refers to a separate protected file and the absence of unexpected writes from the negative cases. `work` records the expected changes. The lab passes these grants to OpenCode through the MCP child environment in a disposable client profile. The generator's defaults and everyday client settings are untouched.

## Approval checks

```sh
node lab/clients/forms.mjs
node lab/clients/forms.mjs --caller claude --scenario edit
node lab/clients/forms.mjs --interrupt
node lab/mcp-read.mjs opencode
```

The full [form runner](forms.mjs) uses actual client approval interfaces with a controlled provider. A [test-only observer](form-meter.mjs) in the temporary MCP process records the protocol version, form capability, cancellation and matching continuations without saving request contents. Codex receives scripted answers over its app-server interface. Claude Code consumes one-use decisions from an isolated Elicitation hook. These two clients each run an accept case and a decline case for every operation. ZCode CLI 0.18.4 is the no-form control for each operation.

| `--scenario` | What the [fixture](form-case.mjs) must observe |
| --- | --- |
| `read` | Under `ask`, only an explicit acceptance lets the downstream model see the marker in `sample.txt`. |
| `write` | Under `ask-tools`, only an acceptance may create `draft.txt` with exactly the planned text. |
| `edit` | Read the sample first, then ask separately to edit it in the same turn. A decline leaves the initial file intact. For ZCode, the lab grants just the prerequisite read in the agent policy to reach the no-form edit refusal. The marker can therefore reach the model even if editing is denied. |
| `execute` | With `ask-tools` and an exact `--allow-command "node verify.mjs"` candidate, only acceptance may run the disposable script. Check its unique output and a single line in the execution counter. |

The [interrupt case](form-interrupt.mjs) stops a Codex app-server turn while a command form is pending. It attempts a late approval through the host, checks that no command ran and waits for the test ports to close. The test sets a 3.5-second approval deadline within a 30-second turn, then requests a fresh bridge session in the same client thread. `cancelForwarded` records whether the bridge received a cancellation notification. `lateAttempt` records the attempt at the client interface. A host can discard that answer before it reaches the bridge.

The [minimal protocol client](../mcp-read.mjs) talks directly to the bridge with real OpenCode. It checks default denial, unavailable forms, decline, acceptance and cancellation followed by a late approval. It delivers the cancellation notification to the bridge and verifies withdrawal of the form. A matching late approval sent to the bridge must never release the sample.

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
