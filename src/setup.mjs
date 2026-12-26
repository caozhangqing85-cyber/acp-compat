import { access, constants, stat, realpath } from 'node:fs/promises'
import { cli, fixture } from './demo.mjs'
import { executable } from './isolation.mjs'

// Both entry points validate before printing a config or starting a child.
// Keep paths and the underlying filesystem errors out of protocol logs.
export async function resolveWorkspace(input) {
  if (input === '') throw new Error('CWD_MISSING')
  try {
    const cwd = await realpath(input ?? process.cwd())
    if ((await stat(cwd)).isDirectory()) {
      await access(cwd, constants.X_OK)
      return cwd
    }
  } catch (error) {
    if (error.code === 'ENOENT') throw new Error('CWD_MISSING')
    if (error.code === 'ENOTDIR') throw new Error('CWD_NOT_DIRECTORY')
    throw new Error('CWD_UNAVAILABLE')
  }
  throw new Error('CWD_NOT_DIRECTORY')
}

// Emit a snippet only. Never open, overwrite or merge client settings.
export async function configSnippet(command, opts) {
  const cwd = await resolveWorkspace(opts.cwd)
  const program = opts.sample ? process.execPath : await executable(command[0])
  if (!program) throw new Error('AGENT_NOT_FOUND')
  const target = opts.sample ? [program, fixture, 'acp', 'memory'] : [program, ...command.slice(1)]
  const flags = ['--cwd', cwd]
  // Samples never contact a model, even when an MCP host inherits a provider.
  if (opts.sample) flags.push('--stream', 'off')
  for (const option of ['permission', 'timeout-ms', 'idle-ms', 'approval-timeout-ms', 'fix', 'stream']) {
    if (opts.sample && (option === 'stream' || option === 'fix' && opts.fixes?.includes('stream'))) continue
    if (opts[option] !== undefined) flags.push('--' + option, opts[option])
  }
  for (const candidate of opts['allow-command'] ?? []) flags.push('--allow-command', candidate)
  for (const key of opts['pass-env'] ?? []) flags.push('--pass-env', key)
  const args = [cli, 'mcp', ...flags, '--', ...target]
  if (args.some(arg => /[\x00-\x1f\x7f]/.test(arg))) throw new Error('USAGE')
  const endpoint = { type: 'stdio', command: process.execPath, args }
  const limit = opts.timeout + 15000
  if (opts.client === 'codex') {
    return ['[mcp_servers.acp_compat]', 'command = ' + JSON.stringify(endpoint.command),
      'args = ' + JSON.stringify(args), 'tool_timeout_sec = ' + Math.ceil(limit / 1000),
      'enabled_tools = ["acp_prompt", "acp_close"]'].join('\n')
  }
  if (opts.client === 'zcode') {
    const server = { ...endpoint, enabled: true, timeoutMs: limit, protocolVersion: 'legacy' }
    return JSON.stringify({ mcp: { servers: { acp_compat: server } } }, null, 2)
  }
  return JSON.stringify({ mcpServers: { acp_compat: endpoint } }, null, 2)
}
