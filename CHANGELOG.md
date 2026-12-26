# Changelog

## 0.4.0 · 2026-12-26

- Run `node bin/acp-compat check` or open `check.command` on macOS and `check.cmd` on Windows. The offline check exercises a full MCP conversation, cancellation and stream decoding. It reports whether the invoking environment qualifies for live verification.
- Add `--client codex --exercise` to run a pinned CLI and OpenCode in a disposable Apple silicon macOS sandbox. Claude Code and ZCode are also supported. See [client checks](lab/clients/README.md).
- Verify eligible inline loopback SSE providers automatically in MCP. Use `--stream required` to enforce verification or `--stream off` to disable it. Supported HTTPS endpoints require explicit opt-in. A detected interruption retires the session, withdraws pending decisions and blocks replay. [Recovery guide](docs/mcp.md#stop-and-recover).
- Keep default denial and read-only forms. Opt into `--permission ask-tools` for one-time single-file changes and exact commands listed with `--allow-command`. Each form expires after 30 seconds by default. [Approval guide](docs/mcp.md#optional-file-approval).
- Cover ten-turn histories, simultaneous approvals, cancellation and a stream cut after command execution. Fix client-specific lab path handling and native Windows executable lookup. Run the portable suite on Linux, macOS and Windows with Node.js 20 and 24.
- Verify [71 release observations](lab/clients/README.md#release-matrix) against the shipped runtime. These include 66 cases using installed CLI clients and five using a synthetic MCP client.
- Test [direct ACP in the signed Orca desktop app](docs/packaged.md) separately, including 19 permission decisions and manual recovery after interrupted local inference.

## 0.3.1 · 2026-12-26

- Walk through downloading, opening a terminal, checking Node.js and verifying the offline demo in [English](README.md) and [简体中文](README.zh-CN.md).
- Explain temporary client setups, missing CLI commands and how to verify Codex tools when the Auth column reads `Unsupported`. See [setup](docs/mcp.md) and [中文接入指南](docs/mcp.zh-CN.md).
- Report missing, non-directory and inaccessible workspaces separately for `config` and `mcp`. These errors keep exit code 2 and omit local paths.
- Run the optional macOS sample check for a single installed client with `node lab/clients/sample.mjs --caller codex`, `claude` or `zcode`.

## 0.3.0 · 2026-12-26

First public release under the name **acp-compat**.

- Delegate a turn to an ACP v1 agent with `acp_prompt`, reuse its session and release it with `acp_close`.
- Generate Claude Code, Codex CLI and ZCode CLI configuration without changing the installed profiles.
- Try both MCP tools offline with `demo --mcp`.
- Deny ACP permission requests by default. Optionally confirm one verified file read through a supported MCP form, including the 2026-07-28 multi-round protocol.
- Bound per-turn and idle time, discard detected incomplete answers and release child processes on cancellation or disconnect.
- Publish the [client matrix](lab/clients/README.md), diagrams and reproducible checks for faults, file operations and local model inference.

## 0.2.0 · Prototype

The original ACP stdio relay included diagnostics, optional guards for configuration, cancellation, empty replies and interrupted streams, and a version-specific launch adapter. The [ACP comparison](docs/validation.md) and [desktop report](docs/packaged.md) describe this earlier work.
