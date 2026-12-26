import { cli, fixture } from './demo.mjs'
import { readFrames, writeFrame } from './frames.mjs'
import { withScratch } from './isolation.mjs'
import { deadline, launch } from './process.mjs'

// Exercise the installed entry point, including its stdio transport. No model,
// files, network or credentials are involved in the two-turn conversation.
export function mcpDemo() {
  return withScratch(async opts => {
    const child = launch([process.execPath, cli, 'mcp', '--cwd', opts.cwd, '--',
      process.execPath, fixture, 'acp', 'memory'], opts)
    const input = readFrames(child.child.stdout)
    const send = frame => writeFrame(child.child.stdin, { jsonrpc: '2.0', ...frame })
    let seq = 0
    async function request(method, params) {
      await send({ id: ++seq, method, params })
      const response = (await deadline(input.next(), 8000)).value?.message
      if (response?.id !== seq || !response?.result) throw new Error('INVALID_RPC')
      return response.result
    }
    try {
      const init = await request('initialize', { protocolVersion: '2025-11-25',
        capabilities: {}, clientInfo: { name: 'offline-demo', version: '1' } })
      if (!init.capabilities?.tools) throw new Error('UNSUPPORTED_PROTOCOL')
      await send({ method: 'notifications/initialized' })
      const names = (await request('tools/list', {})).tools.map(t => t.name)
      const call = (name, args) => request('tools/call', { name, arguments: args })
      const first = (await call('acp_prompt', { prompt: 'Remember blue' })).structuredContent
      const session = first?.session
      const next = (await call('acp_prompt', { prompt: 'Recall', session })).structuredContent
      const closed = (await call('acp_close', { session })).structuredContent?.closed
      const late = await call('acp_prompt', { prompt: 'Recall', session })
      const expired = late.isError && late.content[0].text.startsWith('SESSION_NOT_FOUND')
      child.child.stdin.end()
      const exit = await deadline(child.closed, 3000)
      const ok = names.length === 2 && names.includes('acp_prompt') && names.includes('acp_close') &&
        !!session && session === next?.session && first.text === 'Saved' && next.text === 'blue' &&
        closed === true && expired && exit.code === 0
      return { command: 'demo-mcp', ok, turns: 2, recalled: next?.text === 'blue', closed, expired }
    } finally { await child.stop() }
  })
}
