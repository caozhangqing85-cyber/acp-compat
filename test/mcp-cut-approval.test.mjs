import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { withScratch } from '../src/isolation.mjs'
import { SessionPool } from '../src/mcp-sessions.mjs'

// This peer never executes a tool. A separate loopback receipt records whether
// the bridge actually delivered an allow_once answer to the child.
const peer = `
const [when, receipt] = process.argv.slice(1)
const base = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).provider.local.options.baseURL
const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }))
const permission = () => send({ id: 'permission', method: 'session/request_permission', params: {
  sessionId: 'one', toolCall: { toolCallId: 'job', kind: 'execute',
    rawInput: { command: 'node verify.mjs', cwd: process.cwd() } },
  options: [{ kind: 'allow_once', optionId: 'once' }]
} })
let prompt
require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method, result } = JSON.parse(line)
  if (method === 'initialize') return send({ id, result: { protocolVersion: 1, agentCapabilities: {} } })
  if (method === 'session/new') return send({ id, result: { sessionId: 'one' } })
  if (method === 'session/cancel') return send({ id: prompt, result: { stopReason: 'cancelled' } })
  if (method === 'session/prompt') {
    prompt = id
    const response = await fetch(base + '/chat/completions', { method: 'POST', body: '{"stream":true}' })
    if (when === 'pending') permission()
    await response.text().catch(() => {})
    if (when === 'after') permission()
    else send({ method: 'session/update', params: { sessionId: 'one', update: {
      sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'eof' }
    } } })
  } else if (id === 'permission') {
    if (result?.outcome?.outcome === 'selected') await fetch(receipt)
    send({ id: prompt, result: { stopReason: 'end_turn' } })
  }
})`

function exercise(when) {
  return withScratch(async ({ cwd }) => {
    let response, pool, forms = 0, delivered = 0, late = false
    let sawEof
    const eof = new Promise(resolve => { sawEof = resolve })
    const service = createServer((req, res) => {
      req.resume()
      if (req.url === '/receipt') {
        delivered++
        return res.writeHead(204).end()
      }
      response = res
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write('data: {"choices":[{"index":0,"delta":{"content":"partial"}}]}\n\n')
      if (when === 'after') res.end()
    })
    service.listen(0, '127.0.0.1')
    await once(service, 'listening')
    const address = 'http://127.0.0.1:' + service.address().port
    const saved = new Map()
    for (const name of ['OPENCODE_CONFIG_CONTENT', 'KILO_CONFIG_CONTENT', 'NIKCLI_CONFIG_CONTENT', 'ACP_COMPAT_STREAM_PORT']) {
      saved.set(name, process.env[name])
      delete process.env[name]
    }
    try {
      process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
        enabled_providers: ['local'],
        provider: { local: { npm: '@ai-sdk/openai-compatible', options: { baseURL: address + '/v1' } } }
      })
      pool = new SessionPool([process.execPath, '-e', peer, when, address + '/receipt'], {
        cwd, timeout: 5000, idle: 5000, fixes: [], permission: 'ask-tools', 'allow-command': ['node verify.mjs']
      })
      const prompt = pool.prompt({ prompt: 'test' }, {
        signal: new AbortController().signal, progress: sawEof,
        async ask(_details, signal) {
          forms++
          if (when === 'pending') {
            // End the actual SSE response while the form is open. Return a
            // positive answer only after cancellation or the peer seeing EOF.
            response.end()
            await Promise.race([once(signal, 'abort'), eof])
            late = signal.aborted
          }
          return true
        }
      })
      await assert.rejects(prompt, error => (error.reason ?? error.message) === 'STREAM_INTERRUPTED')
      assert.ok(response?.writableEnded)
      assert.equal(delivered, 0, 'the child received a grant after the stream was interrupted')
      assert.equal(forms, when === 'pending' ? 1 : 0)
      assert.equal(late, when === 'pending')
      assert.equal(pool.sessions.size, 0)
    } finally {
      for (const [name, value] of saved) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      await pool?.shutdown()
      service.close()
      service.closeAllConnections()
    }
  })
}

test('an interrupted stream blocks a subsequent command form', () => exercise('after'))
test('an interrupted stream withdraws a pending command form before late acceptance', () => exercise('pending'))
