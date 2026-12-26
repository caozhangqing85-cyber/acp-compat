// Optional real OpenCode approval exercise. Only a new sample.txt can be
// approved. No account, external model, normal project or GUI is involved.
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { cli } from '../src/demo.mjs'
import { runtimeSha256 } from './clients/stage.mjs'
import { readFrames, writeFrame } from '../src/frames.mjs'
import { capture, deadline, launch } from '../src/process.mjs'
import { restricted, unusedPort, withScratch } from '../src/isolation.mjs'
import { configure, mockProvider, sample, answer } from './mock.mjs'

const version = '1.19.6'
const cases = ['deny', 'no-form', 'decline', 'allow', 'cancel-pending']

async function exercise(binary, action) {
  return withScratch(async opts => {
    const file = join(opts.cwd, 'sample.txt')
    await writeFile(file, sample, { flag: 'wx' })
    const check = await restricted([binary, '--version'], opts.root)
    if ((await capture(check, opts, 256)).trim() !== version) throw new Error('VERSION_MISMATCH')
    const provider = await mockProvider(file)
    let proc
    try {
      configure(opts.env, provider.url)
      const port = await unusedPort()
      let gate
      do { gate = await unusedPort() } while (gate === port)
      opts.env.ACP_COMPAT_STREAM_PORT = String(gate)
      const child = await restricted([binary, 'acp', '--port', String(port), '--hostname', '127.0.0.1'],
        opts.root, { ports: [port, gate] })
      const mode = action === 'deny' ? [] : ['--permission', 'ask']
      proc = launch([process.execPath, cli, 'mcp', ...mode, '--cwd', opts.cwd, '--fix', 'stream', '--', ...child], opts)
      const send = body => writeFrame(proc.child.stdin, { jsonrpc: '2.0', ...body })
      const input = readFrames(proc.child.stdout)
      const receive = async () => (await deadline(input.next(), 12000)).value?.message
      const capabilities = action === 'no-form' ? {} : { elicitation: { form: {} } }
      await send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities,
        clientInfo: { name: 'approval-lab', version: '1' } } })
      if (!(await receive())?.result?.capabilities?.tools) throw new Error('INIT')
      await send({ method: 'notifications/initialized' })
      const run = provider.begin(action === 'allow' ? 'allow' : 'deny')
      await send({ id: 2, method: 'tools/call', params: { name: 'acp_prompt',
        arguments: { prompt: 'Read the sample file once.' } } })
      let message = await receive()
      const form = message?.method === 'elicitation/create'
      if (form) {
        if (!message.params.message.endsWith('"sample.txt"') || message.params.requestedSchema?.properties?.allow?.default !== false) {
          throw new Error('UNEXPECTED_FORM')
        }
        if (action === 'cancel-pending') {
          await send({ method: 'notifications/cancelled', params: { requestId: 2 } })
          const withdrawn = await receive()
          if (withdrawn?.method !== 'notifications/cancelled' || withdrawn.params.requestId !== message.id) {
            throw new Error('NOT_WITHDRAWN')
          }
        }
        const accept = ['allow', 'cancel-pending'].includes(action)
        await send({ id: message.id, result: accept ? { action: 'accept', content: { allow: true } } : { action: 'decline' } })
        if (action === 'cancel-pending') {
          await delay(350)
          await send({ id: 3, method: 'ping' })
        }
        message = await receive()
      }
      proc.child.stdin.end()
      const exit = await deadline(proc.closed, 3000)
      const eof = (await input.next()).done
      const success = action === 'allow'
        ? message?.id === 2 && message.result?.structuredContent?.text === answer && run.confirmedRead
        : action === 'cancel-pending' ? message?.id === 3 && !!message.result
          : message?.id === 2 && message.result?.isError && message.result.content[0].text.startsWith('PERMISSION_DENIED')
      const ok = !!success && eof && exit.code === 0 && run.readRequested &&
        form === ['allow', 'decline', 'cancel-pending'].includes(action) && run.hasSample === (action === 'allow')
      return { action, ok, form, requested: run.readRequested, sampleReachedModel: run.hasSample,
        confirmedRead: run.confirmedRead, mainRequests: run.calls }
    } finally {
      try { await proc?.stop() } finally { provider.stop() }
    }
  })
}

async function main() {
  const [binary, ...extra] = process.argv.slice(2)
  if (!binary || extra.length) throw new Error('USAGE')
  const runs = []
  for (const action of cases) runs.push(await exercise(binary, action))
  const ok = runs.every(r => r.ok)
  console.log(JSON.stringify({ ok, agent: 'OpenCode', version, runtimeSha256, client: 'synthetic MCP client',
    model: 'loopback fixture', runs }, null, 2))
  if (!ok) process.exitCode = 1
}

main().catch(error => {
  const allowed = ['SANDBOX_UNAVAILABLE', 'VERSION_MISMATCH', 'AGENT_NOT_FOUND', 'TIMEOUT', 'USAGE']
  console.error(allowed.includes(error.message) ? error.message : 'TEST_FAILED')
  process.exitCode = 1
})
