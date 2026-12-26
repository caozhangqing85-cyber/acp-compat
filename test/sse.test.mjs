import assert from 'node:assert/strict'
import test from 'node:test'
import { CompletionStream } from '../src/sse.mjs'

const event = data => 'data: ' + JSON.stringify(data) + '\n\n'
const choice = (delta, finish_reason = null) => event({ choices: [{ index: 0, delta, finish_reason }] })
const text = choice({ content: '海🌊' })
const stop = choice({}, 'stop')
const usage = event({ choices: [], usage: { completion_tokens: 2 } })
const done = 'data: [DONE]\n\n'

function parse(body) {
  const stream = new CompletionStream()
  stream.push(Buffer.from(body))
  return stream.finish()
}

test('a partial text response is not a successful completion, even with a DONE marker', () => {
  assert.deepEqual(parse(text), {
    complete: false, done: false, invalid: false, reason: null, tool: false, content: true
  })
  for (const body of ['', done, text + done, ': heartbeat\n\n', text + choice({})]) {
    assert.equal(parse(body).complete, false)
  }
  assert.equal(parse(text + done).invalid, true)
})

test('single-byte reads retain UTF-8 and split CRLF across multi-line events', () => {
  const lines = '\uFEFF: ping\n\nid: 1\nevent: message\nretry: 123\n' +
    'data: {"choices":\n: inside\ndata:[{"index":0,"delta":{"content":"海🌊"}}]}\n\n' +
    stop + usage + done + ': keepalive\n\n'
  for (const end of ['\r\n', '\r', '\n']) {
    const stream = new CompletionStream()
    for (const byte of Buffer.from(lines.replaceAll('\n', end))) stream.push(Uint8Array.of(byte))
    assert.deepEqual(stream.finish(), {
      complete: true, done: true, invalid: false, reason: 'stop', tool: false, content: true
    })
    assert.deepEqual(stream.finish(), parse(text + stop + done))
  }
})

test('an intact terminal event without DONE is valid; truncated tail is not', () => {
  for (const reason of ['stop', 'length', 'tool_calls', 'content_filter', 'function_call']) {
    const result = parse(choice({ content: '   ' }, reason))
    assert.deepEqual(result, { reason, complete: true, invalid: false, content: false,
      done: false, tool: ['tool_calls', 'function_call'].includes(reason) })
  }
  for (const body of [stop.slice(0, -1), stop.trim(), stop + done.slice(0, -1), stop + 'd', stop + 'data: {']) {
    assert.equal(parse(body).invalid, true)
  }
})

test('tool deltas are visible even if the stream is interrupted before a terminal choice', () => {
  for (const delta of [{ tool_calls: [{ index: 0, function: { arguments: '{' } }] },
    { function_call: { name: 'read', arguments: '{}' } }]) {
    assert.deepEqual(parse(choice(delta)), {
      complete: false, done: false, reason: null, invalid: false, tool: true, content: false
    })
    assert.equal(parse(choice(delta) + choice({}, 'tool_calls') + done).complete, true)
  }
})

test('rejects late choices, errors, malformed payloads and unsupported stream shapes', () => {
  const bad = [
    stop + stop, stop + text, stop + choice({ tool_calls: [{}] }), stop + done + text,
    stop + done + usage, stop + done + done, usage + stop, stop + 'garbage\n\n',
    'event: error\n' + stop, 'data: {\n\n' + stop, 'data:\n\n' + stop,
    event({ choices: [{ index: 0, delta: {} }, { index: 1, delta: {} }] }) + stop,
    event({ choices: [{ index: 1, delta: {} }] }) + stop,
    event({ error: { message: 'failure' }, choices: [] }) + stop,
    event({ choices: [] }) + stop, choice(null, 'stop'), choice({ content: {} }, 'stop'),
    choice({ tool_calls: [null] }, 'stop'), choice({ function_call: 1 }, 'stop'),
    choice({}, 'unknown'), choice({}, ''), choice({}, 0), 'data: null\n\n'
  ]
  for (const body of bad) {
    const result = parse(body)
    assert.equal(result.invalid, true, body)
    assert.equal(result.complete, false)
  }
})

test('UTF-8 and event-size errors stay invalid after a later well-formed terminal event', () => {
  for (const bad of [Buffer.from([58, 0xff, 10, 10]), Buffer.alloc(1024 * 1024 + 1, 97),
    Buffer.from('data: n\n'.repeat(150000))]) {
    const stream = new CompletionStream()
    stream.push(bad)
    stream.push(Buffer.from('\n\n' + stop + done))
    const result = stream.finish()
    assert.equal(result.complete, false)
    assert.equal(result.invalid, true)
  }
})

test('event memory limit applies to each event, not the sum of the response', () => {
  const body = choice({ content: 'x'.repeat(16000) }).repeat(90) + stop + done
  assert.deepEqual(parse(body), parse(text + stop + done))
})
