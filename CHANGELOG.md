# Changelog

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
