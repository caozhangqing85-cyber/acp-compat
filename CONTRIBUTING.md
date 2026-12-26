# Contributing

Small reproductions help more than large logs. Use a fresh profile and a synthetic file or prompt. Report the client, agent, advertised ACP version, bridge version, platform and the smallest sequence that shows the problem. Redact paths, endpoints and account details. Follow [the security policy](SECURITY.md) for sensitive findings.

## Local checks

Use Node.js 20 or later. There is no dependency install step.

```sh
node bin/acp-compat demo --mcp
node scripts/check.mjs
```

The check runs syntax, source hygiene and privacy checks followed by the offline test suite. This includes disposable stdio peers, local loopback servers and temporary workspaces. It does not need a model or editor login.

## Where to work

| Concern | Entry points |
| --- | --- |
| CLI and generated configurations | [cli](src/cli.mjs), [setup](src/setup.mjs) |
| MCP transport and tools | [connection](src/mcp.mjs), [tool schemas](src/mcp-tools.mjs) |
| Conversation lifetime | [session pool](src/mcp-sessions.mjs), [process ownership](src/process.mjs) |
| Read approval | [file checks](src/mcp-read.mjs), [form continuation](src/mcp-forms.mjs) |
| ACP forwarding and guards | [relay](src/relay.mjs), [guards](src/guards.mjs), [SSE checks](src/stream.mjs) |
| Client compatibility | [test lab](lab/clients/README.md) |

Add a failing case first. For a compatibility workaround include an unaffected peer and the condition under which the workaround can be removed. Preserve transparent relay behavior unless a guard is explicitly enabled. Keep client configuration changes opt-in, error messages free of user data and stdout reserved for the selected protocol.

The [client lab](lab/clients/README.md) is optional and version-pinned. Keep live runs outside normal profiles. Submit only the aggregate report for a reproducible run. Never commit an installation, model weights, a signed application, raw conversations or local configuration.

## Release checks

Run `node scripts/verify-release.mjs` after refreshing the reports for the exact runtime. It rejects stale hashes and incomplete matrices. A normal development edit only needs `node scripts/check.mjs`. Keep the project version and the protocol identity in sync. The package is marked private to prevent accidental registry publication. GitHub hosts the source and release archives.
