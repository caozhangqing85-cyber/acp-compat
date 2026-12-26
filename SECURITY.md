# Security

## Report a vulnerability

Use **Security → Report a vulnerability** on this GitHub repository. Include the release, operating system, an isolated reproduction using synthetic files and the expected behavior. Keep private paths, credentials, prompt history, generated configuration and raw protocol frames out of reports. Use public issues for non-sensitive compatibility problems.

## Trust boundary

Run the bridge as a regular user with a trusted client and agent. A stdio connection is intended for **one local client**. Do not expose it as a shared network service. Treat model output as untrusted, review requested actions and use an isolated account or operating-system sandbox for sensitive work.

- **MCP** starts a configured executable directly in a fixed directory. The client chooses when to invoke the tools. The bridge sends the supplied prompt to the agent. Visible replies go back to the client and can reach its provider. Both sides may save history independently.
- **Agent permissions** live in the agent. The bridge can decline requests sent through ACP. Anything already allowed by that program, including reads, writes, commands or network access, may occur without a request. A selected working directory and an environment allowlist do not confine a process.
- **One-time approvals** require a trusted agent and a client with MCP form support. The default `deny` declines incoming permission requests. `ask` offers a form for individual file reads. `ask-tools` adds forms for single-file creation and edits. Each command needs an exact `--allow-command` entry as well as a separate approval. Refuse any operation you cannot verify.
- **File forms** disclose the relative path to the client. Writes show byte counts and omit the contents. The bridge checks the reported target and its filesystem identity before and after approval. It compares the reported old text length with the file size without reading the existing file. Equal lengths do not establish identical contents. A file can change after the check. A permitted read may send sensitive data to the agent's provider.
- **Command forms** show the candidate command. The agent runs it at the workspace root. A matching string does not pin the executable, script, dependencies or their behavior. Review these before each approval, especially after an edit. Commands may change files or reach external services.
- **Credentials** may be available through the inherited home directory, selected environment variables or the agent's configuration. Keep credentials out of program arguments and tool prompts. Generated snippets may contain private paths and command names.
- **Model traffic** passes through a local HTTP listener when stream verification is active. This can include prompts, tool results and authentication headers. MCP defaults to `--stream auto` for supported inline HTTP providers on `127.0.0.1` with an explicit port. It leaves other traffic unverified. `--stream required` can also forward to a compatible HTTPS endpoint and refuses unsupported configurations. Use `--stream off` to disable forwarding. A random route cannot protect against a local process that can inspect the agent's environment.
- **Direct ACP** inherits the caller's environment. Relay mode passes protocol messages and relies on the client for capability and approval handling. Its stream verifier is opt-in with `--fix stream`.
- **Stopping** cannot undo completed operations. Cancellation received by the bridge, detected stream interruption and timeouts invalidate pending approvals. A host may stop displaying a form without sending cancellation. Treat that request as active until it expires and never approve an abandoned task. The default approval deadline is 30 seconds within a 60-second turn. A forced process kill or a detached helper can prevent full cleanup. Windows process cleanup targets the direct child. Check files and commands before starting a fresh session and avoid automatic retries.

## Checks and test profiles

The bridge does not write a transcript or require a hosted service. Plain `check` runs bundled fixtures and examines the current environment for stream eligibility. Adding `--client` checks for a command or a known bundled file without starting the client. Adding `-- PROGRAM acp` explicitly starts a trusted agent in a temporary macOS sandbox to test the handshake and session creation without a model prompt.

`check --client codex --exercise` and its Claude Code and ZCode equivalents launch pinned programs in disposable profiles on Apple silicon Macs. They send synthetic prompts to local fixtures and script one-file read decisions. The optional [client lab](lab/clients/README.md) also has cases that change disposable files and run commands. Only use trusted binaries and trusted absolute paths for lab overrides. The test sandbox is a best-effort boundary. Ordinary MCP sessions do not inherit these test restrictions.
