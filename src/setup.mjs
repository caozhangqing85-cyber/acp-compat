import { stat, realpath } from 'node:fs/promises'
import { cli, fixture } from './demo.mjs'
import { executable } from './isolation.mjs'

// Emit a snippet only. Never open, overwrite or merge client settings.
export async function configSnippet(command, opts) {
  let cwd
  try {
    cwd = await realpath(opts.cwd ?? process.cwd())
    if (!(await stat(cwd)).isDirectory()) throw new Error()
  } catch { throw new Error('USAGE') }
  const program = opts.sample ? process.execPath : await executable(command[0])
  if (!program) throw new Error('AGENT_NOT_FOUND')
  const target = opts.sample ? [program, fixture, 'acp', 'memory'] : [program, ...command.slice(1)]
  const flags = ['--cwd', cwd]
  for (const option of ['permission', 'timeout-ms', 'idle-ms', 'fix']) {
    if (opts[option] !== undefined) flags.push('--' + option, opts[option])
  }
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
