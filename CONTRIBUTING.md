# Contributing

Small reproductions help more than large logs. Use a fresh profile and a synthetic file or prompt. Report the client, agent, advertised ACP version, bridge version, platform and the smallest sequence that shows the problem. Redact paths, endpoints and account details. Follow [the security policy](SECURITY.md) for sensitive findings.

## Local checks

Use Node.js 20 or later. There is no dependency install step.

```sh
node bin/acp-compat check
node scripts/portable.mjs
node scripts/check.mjs
```

The CLI self-check covers the bundled MCP conversation, stale sessions, cancellation, late approvals, configuration generation and complete and truncated SSE samples. It reports the current shell's stream eligibility separately. Use `--json` to inspect individual results.

`portable.mjs` runs the offline subset used by the Linux, macOS and Windows workflow on Node.js 20 and 24. `check.mjs` checks syntax, source hygiene and privacy before running the full offline suite, including platform-specific cases. Tests use disposable stdio peers, loopback servers and temporary workspaces. No model or editor login is needed.

## Where to work

| Concern | Entry points |
| --- | --- |
| CLI, self-checks and generated configurations | [cli](src/cli.mjs), [self-check](src/self-check.mjs), [setup](src/setup.mjs) |
| MCP transport and tools | [connection](src/mcp.mjs), [tool schemas](src/mcp-tools.mjs) |
| Conversation lifetime | [session pool](src/mcp-sessions.mjs), [process ownership](src/process.mjs) |
| One-time approvals | [reads](src/mcp-read.mjs), [writes and commands](src/mcp-actions.mjs), [form continuation](src/mcp-forms.mjs) |
| ACP forwarding and guards | [relay](src/relay.mjs), [guards](src/guards.mjs), [SSE checks](src/stream.mjs) |
| Client compatibility | [test lab](lab/clients/README.md), [single-client exercise](lab/clients/exercise.mjs) |

Add a failing case first. For a compatibility workaround include an unaffected peer and the condition under which the workaround can be removed. Preserve transparent relay behavior unless a guard is explicitly enabled. Keep client configuration changes opt-in, error messages free of user data and stdout reserved for the selected protocol.

For stream changes, cover both an eligible local inline provider and an unverified setup. Check an interrupted turn after an operation, a pending form, rejection of the old handle and recovery in a fresh session. For approval changes, verify the effect on disk, a decline, a missing form, a late answer and a second operation in the same turn. Preserve the default denial of ACP permission requests.

The [client lab](lab/clients/README.md) is optional and version-pinned. On a supported Apple silicon Mac, `node bin/acp-compat check --client codex --exercise` runs a small end-to-end subset with local fixtures. Choose `claude` or `zcode` for the other callers. Keep live runs outside normal profiles. Submit only the aggregate report for a reproducible run. Never commit an installation, model weights, a signed application, raw conversations or local configuration.

## Release checks

Refresh the [release matrix](lab/clients/README.md#release-matrix) for the exact runtime and run `node scripts/verify-release.mjs`. This offline command checks the recorded observations, runtime hashes and documentation links. It does not rerun the clients. A normal development edit only needs `node scripts/check.mjs`. Keep the project version and the protocol identity in sync. The package is marked private to prevent accidental registry publication. GitHub hosts the source and release archives.
