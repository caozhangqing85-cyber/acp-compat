import { fileURLToPath } from 'node:url'
import { connect, hello } from './client.mjs'
import { withScratch } from './isolation.mjs'

export const fixture = fileURLToPath(new URL('../fixtures/agent.mjs', import.meta.url))
export const cli = fileURLToPath(new URL('../bin/acp-compat', import.meta.url))

async function replay(mode) {
  const agent = [process.execPath, fixture, 'acp', mode === 'healthy' ? 'healthy' : 'race']
  const cmd = mode === 'direct' || mode === 'healthy' ? agent
    : [process.execPath, cli, 'run', ...(mode === 'guarded' ? ['--fix', 'cancel'] : []), '--', ...agent]
  return withScratch(async opts => {
    const client = connect(cmd, opts, {
      async onPermission({ sessionId }) {
        await client.notify('session/cancel', { sessionId })
        return { outcome: 'selected', optionId: 'yes' } // Deliberately stale response.
      }
    })
    try {
      await client.request('initialize', hello)
      const { sessionId } = await client.request('session/new', { cwd: opts.cwd, mcpServers: [] })
      const prompt = text => client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
      const stopped = await prompt('ask')
      const followUp = await prompt('next')
      const counts = await client.request('_fixture/stats', {})
      return { mode, ...counts, stop: stopped.stopReason, next: followUp.stopReason }
    } finally {
      await client.stop()
    }
  })
}

export async function demo() {
  const runs = []
  for (const mode of ['direct', 'transparent', 'guarded', 'healthy']) runs.push(await replay(mode))
  const ok = runs.every((r, i) => r.prompts === 2 && r.cancellations === 1 &&
    r.approvalsAfterCancel === (i < 2 ? 1 : 0) && r.stop === 'cancelled' && r.next === 'end_turn')
  return { ok, command: 'demo', synthetic: true, runs }
}
