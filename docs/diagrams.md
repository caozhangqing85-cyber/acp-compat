# How a request travels · 一次请求的路径

## Two entry points · 两种接入方式

![MCP callers and direct ACP clients share the same relay. Requests go down and replies come back up.](assets/architecture.svg)

**Delegate from an assistant.** Claude Code, Codex CLI or ZCode CLI can call `acp_prompt` through `acp-compat mcp`. The assistant stays in charge of the conversation. The bridge sends the supplied prompt to the configured ACP agent and returns its reply.

**Connect an ACP client.** Clients that accept an agent command can start `acp-compat run` directly. Both paths use ACP v1 over standard input and output. Optional guards run at this shared layer. Each agent and version needs its own compatibility check.

**在助手里委派。** Claude Code、Codex CLI 或 ZCode CLI 通过 `acp-compat mcp` 调用 `acp_prompt`。当前助手保留主对话，把指定的任务交给配置好的 ACP Agent，结果原路返回。

**从 ACP 客户端连接。** 支持自定义 Agent 启动命令的客户端可以直接启动 `acp-compat run`。两条路径都通过标准输入输出传递 ACP v1 消息，也可以在这一层启用兼容性保护。图中箭头向下表示请求，向上表示回复。具体兼容性需要按 Agent 和版本验证。

## Two turns, one session · 在同一个会话中追问

![The first prompt returns a session handle. A second prompt reuses it. Closing the session releases the process.](assets/session.svg)

These are MCP tool arguments. Replace `<session>` with the exact value returned by the first call. Use the same running MCP server for all three calls.

下面是传给 MCP 工具的参数。第二、三步把 `<session>` 替换为第一步返回的 `session` 原值。三次调用使用同一个仍在运行的 MCP 服务进程。

### 1. Ask · 提问

`acp_prompt`

```json
{
  "prompt": "Why does last([1, 2]) return undefined? const last = xs => xs[xs.length]"
}
```

### 2. Follow up · 追问

`acp_prompt`

```json
{
  "session": "<session>",
  "prompt": "Give me a one-line fix and one test for the same function."
}
```

### 3. Release · 释放会话

`acp_close`

```json
{
  "session": "<session>"
}
```

A successful close returns `{"closed":true}` and releases the process. An agent may keep its own history. Cancelling an active prompt ends that session. The bridge denies ACP permission requests by default and never replays a failed prompt automatically. An agent may already have permissions of its own. Check for side effects before trying again.

关闭成功后返回 `{"closed":true}` 并释放进程，Agent 自己保存的历史可能仍然存在。取消正在执行的请求会结束该会话。桥接器默认拒绝 ACP 权限请求，失败后不会自动重发任务。Agent 可能已经拥有部分权限，重试前请先检查上一次操作的实际结果。
