# Security

## Report a vulnerability

Use **Security → Report a vulnerability** on this GitHub repository. Include the release, operating system, an isolated reproduction using synthetic files and the expected behavior. Keep private paths, credentials, prompt history, generated configuration and raw protocol frames out of reports. Use public issues for non-sensitive compatibility problems.

## Trust boundary

Run the bridge as a regular user with a trusted client and agent. A stdio connection is intended for **one local client**. Do not expose it as a shared network service. Treat model output as untrusted, review requested actions and use an isolated account or operating-system sandbox for sensitive work.

- **MCP** starts a configured executable directly in a fixed directory. The client chooses when to invoke the tools. The bridge sends the supplied prompt to the agent. Visible replies go back to the client and can reach its provider. Both sides may save history independently.
- **Agent permissions** live in the agent. The bridge can decline requests sent through ACP. Anything already allowed by that program, including reads, writes, commands or network access, may occur without a request. A selected working directory and an environment allowlist do not confine a process.
- **Read forms** are opt-in. Review the path and the destination provider before consenting. Only the specific file's identity is checked. Its contents might be sensitive, and another process can modify it after the check.
- **Credentials** may be available through the inherited home directory, selected environment variables or the agent's configuration. Keep credentials out of program arguments and tool prompts. Generated snippets may contain private paths.
- **Direct ACP** inherits the caller's environment. Relay mode passes protocol messages and relies on the client for capability and approval handling. The optional stream verifier processes provider traffic, including authentication headers, on loopback.
- **Stopping** cannot undo completed operations. A forced process kill or an independently detached helper can prevent full cleanup. Inspect the workspace before starting another turn.

The bridge does not write a transcript or require a hosted service. Its offline demo uses a bundled agent. The optional labs use temporary profiles and local test endpoints on macOS. Only use them with trusted binaries.
