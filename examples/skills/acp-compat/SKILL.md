---
name: acp-compat
description: Diagnose ACP v1 stdio compatibility with a local acp-compat checkout. Use for launch, model selection, cancellation, and approval issues with a trusted coding CLI, or to reproduce the bundled offline example.
---

Work from the checkout. Verify that `bin/acp-compat` is executable. Run the local commands directly, without installing a global launcher or changing a host setting.

```sh
./bin/acp-compat doctor --json
./bin/acp-compat demo --json
./bin/acp-compat demo --mcp --json
./bin/acp-compat probe --session --json -- ./fixtures/agent.mjs acp
```

The first three commands require no credentials. The fourth requires macOS isolation and creates a disposable session. Use `doctor --json -- PROGRAM acp` to check a real executable without starting it. With a trusted program and a request for live testing, start with `probe --json -- PROGRAM acp`. Keep model names and prompt bodies out of diagnostics.

Choose the lab profile from the actual binary. Compare direct, transparent and guarded runs with the synthetic provider. Report measured gaps, skipped cases and the two versions separately. If a CLI already has a working native host entry, prefer it.

For stream failures, compare the terminal reason and number of upstream calls. Check the follow-up turn separately. The stream guard needs an explicit single-provider inline configuration. The optional Nikcli control path is narrowly versioned and permits decisions on individual files only. Never infer a grant from a timeout, missing callback, previous session, or matching tool name alone.

For a signed desktop test use the disposable `--packaged` runner in `docs/packaged.md` with its pinned inputs. It checks the signature, private lock and socket, home, app data, hidden window and isolation before chat. `--actions` makes real file changes and runs fixed commands inside a new temporary OpenCode workspace. Use this only for requested tool tests. Keep scripted faults distinct from local model inference. `--resend` deliberately cuts one local response and re-enters the same question with tools disabled. Never carry this retry into a live session. The separate development run in `docs/desktop.md` cannot establish packaged behavior. Do not attach to an existing application or reuse an existing profile.

A live `run` or `orca` command inherits its caller's environment. Use it only for an intended connection. Preview the argument list before changing a host. Do not switch existing defaults or issue compensating prompts as part of diagnosis. An unconfirmed stop or an approval timeout needs investigation.
