import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import test from 'node:test'
import { openStreamGate } from '../src/stream.mjs'

const config = baseURL => JSON.stringify({
  enabled_providers: ['test'],
  provider: { test: { npm: '@ai-sdk/openai-compatible', options: { baseURL } } }
})
const params = { sessionId: 'demo' }
const prompt = id => ({ message: { jsonrpc: '2.0', method: 'session/prompt', id, params } })
const cancel = { message: { jsonrpc: '2.0', method: 'session/cancel', params } }
const reply = (id, stopReason = 'end_turn') => ({ message: { jsonrpc: '2.0', id, result: { stopReason } } })
const event = (content, finish_reason = null) =>
  'data: ' + JSON.stringify({ choices: [{ index: 0, delta: { content }, finish_reason }] }) + '\n\n'
const complete = event('sample') + event('', 'stop') + 'data: [DONE]\n\n'
const sse = { 'content-type': 'text/event-stream; charset=utf-8' }
const bounded = { timeout: 6000 }

// Drive the gate through its HTTP and ACP interfaces. Use independent client
// sockets so a close on one turn cannot implicitly tear down its successor.
async function fixture(t, respond, idle = 4000) {
  let calls = 0
  const server = createServer((req, res) => {
    req.resume()
    res.on('error', () => {})
    respond(req, res, ++calls)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const source = { OPENCODE_CONFIG_CONTENT: config('http://127.0.0.1:' + address.port + '/v1/') }
  const original = source.OPENCODE_CONFIG_CONTENT
  const gate = await openStreamGate(source, idle)
  t.after(() => gate.close())
  assert.equal(source.OPENCODE_CONFIG_CONTENT, original)
  const url = JSON.parse(gate.env.OPENCODE_CONFIG_CONTENT).provider.test.options.baseURL + '/chat/completions'
  assert.equal(new URL(url).hostname, '127.0.0.1')
  const send = (to = url, headers = {}) => {
    const req = request(to, { method: 'POST', headers, agent: false })
    const received = once(req, 'response')
    req.end('{"model":"demo","stream":true}')
    return received.then(([res]) => res)
  }
  return { gate, send, url, calls: () => calls }
}

async function body(res) {
  let data = ''
  res.setEncoding('utf8')
  for await (const chunk of res) data += chunk
  return data
}

test('reject an incomplete authority before adding the completions path', async () => {
  for (const base of ['https:', 'https://', 'https:///v1', 'http://127.0.0.1:1/v1?x=1']) {
    await assert.rejects(async () => {
      const gate = await openStreamGate({ OPENCODE_CONFIG_CONTENT: config(base) })
      gate.close()
    }, { message: 'STREAM_CONFIG' })
  }
})

test('only a live turn at the generated route can reach the selected upstream', bounded, async t => {
  let seen
  const { gate, send, url, calls } = await fixture(t, (req, res) => {
    seen = [req.url, req.headers.cookie, req.headers['x-local-test'], req.headers.accept]
    res.writeHead(200, sse).end(complete)
  })
  assert.ok((await send()).statusCode >= 400)
  gate.beforeAgent(prompt(1))
  assert.equal((await send(new URL('/v1/chat/completions', url))).statusCode, 404)
  assert.equal(await body(await send(url, { cookie: 'sample', 'x-local-test': 'example',
    accept: 'text/event-stream' })), complete)
  assert.deepEqual(seen, ['/v1/chat/completions', undefined, undefined, 'text/event-stream'])
  assert.deepEqual(gate.fromAgent(reply(1)), reply(1))
  assert.ok((await send()).statusCode >= 400)
  assert.equal(calls(), 1)
})

test('a provider redirect cannot move the request or be delegated to the agent', bounded, async t => {
  const { gate, send, calls } = await fixture(t, (_req, res) =>
    res.writeHead(307, { location: '/elsewhere' }).end('redirect body'))
  gate.beforeAgent(prompt(1))
  const refused = await send()
  assert.ok(refused.statusCode >= 400)
  assert.equal(refused.headers.location, undefined)
  assert.ok(!(await body(refused)).includes('redirect body'))
  assert.equal(gate.fromAgent(reply(1)).message.error.message, 'STREAM_INTERRUPTED')
  assert.equal(calls(), 1)
})

test('a finished tool call cannot vouch for an unfinished second request', bounded, async t => {
  const { gate, send } = await fixture(t, (_req, res, n) => {
    res.writeHead(200, sse)
    if (n === 1) res.end(event('', 'tool_calls'))
    else res.write(event('still running'))
  })
  gate.beforeAgent(prompt(1))
  await body(await send())
  const second = await send()
  second.resume()
  const result = gate.fromAgent(reply(1)).message
  assert.match(result.error?.message ?? '', /^STREAM_(INTERRUPTED|UNVERIFIED)$/)
})

test('a previous successful stream cannot hide a later HTTP refusal in the same turn', bounded, async t => {
  const { gate, send } = await fixture(t, (_req, res, n) => {
    if (n === 1) res.writeHead(200, sse).end(complete)
    else res.writeHead(403, { 'content-type': 'application/json' }).end('{"error":"refused"}')
  })
  gate.beforeAgent(prompt(1))
  await body(await send())
  const refused = await send()
  assert.ok(refused.statusCode >= 400)
  await body(refused)
  assert.match(gate.fromAgent(reply(1)).message.error?.message ?? '', /^STREAM_(INTERRUPTED|UNVERIFIED)$/)
})

test('cancel before response headers closes the old socket and a later turn starts clean', bounded, async t => {
  let notify
  const arrived = new Promise(resolve => { notify = resolve })
  const { gate, send, calls } = await fixture(t, (_req, res, n) => {
    if (n === 1) notify(res)
    else res.writeHead(200, sse).end(complete)
  })
  gate.beforeAgent(prompt(1))
  const waiting = send().then(body).catch(() => '')
  const stalled = await arrived
  const disconnected = once(stalled, 'close')
  gate.beforeAgent(cancel)
  assert.deepEqual(gate.fromAgent(reply(1, 'cancelled')), reply(1, 'cancelled'))
  gate.beforeAgent(prompt(2))
  await disconnected
  assert.ok(!(await waiting).includes('sample'))
  assert.equal(await body(await send()), complete)
  assert.deepEqual(gate.fromAgent(reply(2)), reply(2))
  assert.equal(calls(), 2)
})

test('idle timeout blocks retries in that turn and permits a fresh one', bounded, async t => {
  const { gate, send, calls } = await fixture(t, (_req, res, n) => {
    if (n > 1) res.writeHead(200, sse).end(complete)
  }, 200)
  gate.beforeAgent(prompt(1))
  assert.ok((await send()).statusCode >= 400)
  assert.ok((await send()).statusCode >= 400)
  assert.equal(calls(), 1)
  assert.equal(gate.fromAgent(reply(1)).message.error.message, 'STREAM_INTERRUPTED')
  gate.beforeAgent(prompt(2))
  assert.equal(await body(await send()), complete)
  assert.deepEqual(gate.fromAgent(reply(2)), reply(2))
})

test('a reset after a visible prefix prevents end_turn and an automatic retry', bounded, async t => {
  let upstream
  const { gate, send, calls } = await fixture(t, (_req, res) => {
    upstream = res
    res.writeHead(200, sse).write(event('visible'))
  })
  gate.beforeAgent(prompt(1))
  const response = await send()
  const iterator = response[Symbol.asyncIterator]()
  const first = await iterator.next()
  assert.match(String(first.value), /visible/)
  upstream.destroy()
  await assert.rejects(iterator.next())
  assert.ok((await send()).statusCode >= 400)
  assert.equal(calls(), 1)
  assert.equal(gate.fromAgent(reply(1)).message.error.message, 'STREAM_INTERRUPTED')
})

test('backpressure on a long response preserves every byte and the final event', bounded, async t => {
  const expected = event('x'.repeat(16384)).repeat(192) + complete
  const { gate, send } = await fixture(t, (_req, res) => res.writeHead(200, sse).end(expected))
  gate.beforeAgent(prompt(1))
  const actual = await body(await send())
  assert.equal(actual.length, expected.length)
  assert.ok(actual === expected)
  assert.deepEqual(gate.fromAgent(reply(1)), reply(1))
})

test('a stop closes a stalled connection even when the agent never acknowledges', bounded, async t => {
  let arrived
  const waiting = new Promise(resolve => { arrived = resolve })
  const { gate, send, calls } = await fixture(t, (_req, res) => arrived(res), 10000)
  gate.beforeAgent(prompt(1))
  const received = send().then(body).catch(() => '')
  const disconnected = once(await waiting, 'close')
  gate.beforeAgent(cancel)
  await disconnected
  assert.ok(!(await received).includes('sample'))
  assert.ok((await send()).statusCode >= 400)
  assert.equal(calls(), 1)
})

test('a completed call cannot prove a later non-stream 200 response succeeded', bounded, async t => {
  const { gate, send } = await fixture(t, (_req, res, n) => {
    if (n === 1) res.writeHead(200, sse).end(event('', 'tool_calls'))
    else res.writeHead(200, { 'content-type': 'application/json' }).end('{"error":"refused"}')
  })
  gate.beforeAgent(prompt(1))
  await body(await send())
  await body(await send())
  assert.equal(gate.fromAgent(reply(1)).message.error?.message, 'STREAM_UNVERIFIED')
})

test('the standalone stream guard never treats an unacknowledged stop as success', bounded, async t => {
  const { gate } = await fixture(t, () => {})
  gate.beforeAgent(prompt(1))
  gate.beforeAgent(cancel)
  assert.equal(gate.fromAgent(reply(1)).message.error?.message, 'CANCEL_UNCONFIRMED')
})

test('a rejected close leaves the live stream usable', bounded, async t => {
  const { gate, send } = await fixture(t, (_req, res) => res.writeHead(200, sse).end(complete))
  gate.beforeAgent(prompt(1))
  gate.beforeAgent({ message: { method: 'session/close', id: 2, params } })
  gate.fromAgent({ message: { id: 2, error: { code: -32601, message: 'unsupported' } } })
  assert.equal(await body(await send()), complete)
  assert.deepEqual(gate.fromAgent(reply(1)), reply(1))
})

test('an invalid SSE event fails without waiting for EOF or an idle timeout', bounded, async t => {
  let signal
  const closed = new Promise(resolve => { signal = resolve })
  const { gate, send, calls } = await fixture(t, (_req, res) => {
    res.once('close', signal)
    res.writeHead(200, sse)
    res.write('data: {"error":{"message":"private-provider-text"}}\n\n')
    const heartbeat = setInterval(() => res.write(': keepalive\n\n'), 75)
    res.once('close', () => clearInterval(heartbeat))
  }, 10000)
  gate.beforeAgent(prompt(1))
  const response = await send()
  assert.ok(response.statusCode >= 400)
  assert.doesNotMatch(await body(response), /private-provider-text/)
  assert.ok((await send()).statusCode >= 400)
  assert.equal(calls(), 1)
  await closed
  assert.equal(gate.fromAgent(reply(1)).message.error.message, 'STREAM_INTERRUPTED')
})
