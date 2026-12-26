import test from 'node:test'
import assert from 'node:assert/strict'
import { Guards } from '../src/guards.mjs'
import { optionIndex, resolveOption } from '../src/config.mjs'

const rpc = fields => ({ message: { jsonrpc: '2.0', ...fields } })
const request = (id, method, extra = {}) => rpc({ id, method: 'session/' + method, params: { sessionId: 's', ...extra } })
const result = (id, data) => rpc({ id, result: data })
const opt = (id, currentValue, category = id) => ({ id, category, currentValue, options: [] })
const set = (id, configId, value) => request(id, 'set_config_option', { configId, value })
const prompt = (id, text = 'input') => request(id, 'prompt', { prompt: [{ type: 'text', text }] })
const ack = (id, ...configOptions) => result(id, { configOptions })
const client = (g, frame) => g.receive('client', frame)
const agent = (g, frame) => g.receive('agent', frame)
const error = write => write.message.error?.message

test('a duplicate agent-side permission id never accepts a late or ambiguous grant', () => {
  const g = new Guards(['cancel'])
  client(g, prompt(1))
  client(g, request(2, 'prompt', { sessionId: 'b' }))
  const key = agent(g, request(7, 'request_permission'))[0].message.id
  const writes = agent(g, request(7, 'request_permission', { sessionId: 'b' }))
  assert.deepEqual(writes.map(w => w.message.result?.outcome?.outcome), ['cancelled'])
  assert.deepEqual(client(g, result(key, { outcome: { outcome: 'selected', optionId: 'ok' } })), [])
})

test('a queue cannot release a prompt after a later ACK reverts a previously selected model', () => {
  const g = new Guards(['config'])
  client(g, set(1, 'model', 'large'))
  client(g, set(2, 'mode', 'plan'))
  client(g, prompt(3))
  agent(g, ack(1, opt('model', 'large'), opt('mode', 'build')))
  const writes = agent(g, ack(2, opt('model', 'small'), opt('mode', 'plan')))
  assert.deepEqual(writes.map(error), ['CONFIG_UNCONFIRMED', 'CONFIG_UNCONFIRMED'])
  assert.equal(error(client(g, prompt(4))[0]), 'CONFIG_UNCONFIRMED')
})

test('a unique category cannot alias to a duplicate target id', () => {
  const index = optionIndex([opt('shared', 'a', 'model'), opt('shared', 'b', 'mode')])
  assert.equal(resolveOption(index, 'model'), undefined)
})

test('expired jobs retain no prompt or configuration even before the periodic timer runs', () => {
  let now = 0
  const g = new Guards(['config'], { timeout: 100, now: () => now })
  client(g, set(1, 'model', 'large'))
  client(g, prompt(2))
  now = 101
  assert.deepEqual(agent(g, ack(1, opt('model', 'large'))).map(error), ['CONFIG_TIMEOUT', 'CONFIG_TIMEOUT'])
  client(g, request(3, 'set_config_option', { sessionId: 'new', configId: 'mode', value: 'test' }))
  now += 100
  g.expire()
  assert.deepEqual(g.pending.get(3), { expired: true })
})

test('an already correct cancellation preserves the raw frame and exact numbers', () => {
  const g = new Guards(['cancel'])
  const raw = '{"jsonrpc":"2.0","method":"session/cancel","params":{"sessionId":"s","ext":9007199254740993}}'
  assert.equal(client(g, { raw, message: JSON.parse(raw) })[0].raw, raw)
  assert.throws(() => agent(g, request(Number.MAX_SAFE_INTEGER + 1, 'request_permission')), /UNSAFE_ID/)
})

function peer() {
  const g = new Guards(['nikcli', 'empty', 'config'])
  client(g, rpc({ method: 'initialize', id: 0 }))
  agent(g, result(0, { protocolVersion: 1, agentInfo: { name: 'Nikcli', version: '1.76.0' } }))
  return g
}

function replay(chunks) {
  const g = peer()
  client(g, prompt(1))
  const writes = []
  for (const chunk of chunks) {
    const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: chunk } }
    writes.push(...agent(g, rpc({ method: 'session/update', params: { sessionId: 's', update } })))
  }
  writes.push(...agent(g, result(1, { stopReason: 'end_turn' })))
  return writes.filter(w => w.message.method).map(w => w.message.params.update.content.text)
}

test('only the complete three-part echo signature is collapsed', () => {
  assert.deepEqual(replay(['input', 'answer', 'answer']), ['answer'])
  for (const seq of [['input'], ['input', 'ha', 'ha', '!', '!'], ['ok', 'ok'], ['input', 'a', 'b']]) {
    assert.deepEqual(replay(seq), seq)
  }
})

test('a full growing snapshot sequence with input echo and final duplicate is one answer', () => {
  const parts = ['The', ' color', ' of', ' a', ' clear', ' sky', ' is', ' blue', '.']
  const snapshots = parts.map((_, i) => parts.slice(0, i + 1).join(''))
  const full = parts.join('')
  const frames = ['input', ...snapshots, full]
  assert.deepEqual(replay(frames), [full])
  assert.deepEqual(replay(['input', '流', '流式', '流式消息', '流式消息']), ['流式消息'])
  for (const seq of [frames.slice(1), frames.slice(0, -1), [...frames, 'more'],
    ['input', 'a', 'ab', 'c', 'c'], ['input', 'a', 'ab', 'ab', 'abc', 'abc'],
    ['input', 'abc', 'ab', 'ab'], ['input', ' ', ' ', ' ']]) assert.deepEqual(replay(seq), seq)
})

test('oversized snapshot candidates fall back to all original chunks', () => {
  for (const [count, width] of [[130, 1], [20, 1800]]) {
    const chunks = Array.from({ length: count }, (_, i) => 'a'.repeat((i + 1) * width))
    const seq = ['input', ...chunks, chunks.at(-1)]
    const actual = replay(seq)
    assert.equal(actual.length, seq.length)
    assert.ok(actual.every((text, i) => text === seq[i]))
  }
})

test('command discovery and a terminal usage notice preserve their order around snapshots', () => {
  const g = peer()
  client(g, prompt(1))
  const send = update => agent(g, rpc({ method: 'session/update', params: { sessionId: 's', update } }))
  const commands = { sessionUpdate: 'available_commands_update', availableCommands: [] }
  const usage = { sessionUpdate: 'usage_update', used: 16, size: 128 }
  assert.deepEqual(send(commands)[0].message.params.update, commands)
  for (const text of ['input', 'hi', 'hi!', 'hi!']) {
    assert.deepEqual(send({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }), [])
  }
  assert.deepEqual(send(usage), [])
  const writes = agent(g, result(1, { stopReason: 'end_turn' }))
  assert.equal(writes.length, 3)
  assert.equal(writes[0].message.params.update.content.text, 'hi!')
  assert.deepEqual(writes[1].message.params.update, usage)
  assert.equal(writes[2].message.result.stopReason, 'end_turn')
})

test('a stalled candidate echo releases the first response without waiting for end_turn', () => {
  const g = peer()
  let now = 0
  g.now = () => now
  client(g, prompt(1))
  const chunk = text => rpc({ method: 'session/update', params: { sessionId: 's',
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })
  agent(g, chunk('input'))
  now = 2000
  assert.deepEqual(agent(g, chunk('response')), [])
  now += 501
  assert.deepEqual(g.expire().map(w => w.message.params.update.content.text), ['input', 'response'])
  assert.equal(agent(g, chunk('response')).length, 1)
  assert.equal(agent(g, result(1, { stopReason: 'end_turn' })).length, 1)
})

test('the release-specific adapter requires its exact ACP fingerprint', () => {
  const g = new Guards(['nikcli'])
  client(g, rpc({ method: 'initialize', id: 0 }))
  assert.throws(() => agent(g, result(0, { protocolVersion: 1, agentInfo: { name: 'Other', version: '1.76.0' } })),
    /UNTESTED_AGENT/)
})

test('a variant is confirmed only with matching advertised model, suffix and level', () => {
  for (const [level, accepted] of [['high', true], ['low', false]]) {
    const g = peer()
    client(g, set(1, 'model', 'a/b'))
    const model = { ...opt('model', 'a/b/high'), options: [{ value: 'a/b' }, { value: 'a/b/high' }] }
    const effort = { ...opt('effort', level, 'thought_level'), options: [{ value: 'high' }, { value: 'low' }] }
    const writes = agent(g, ack(1, model, effort))
    assert.equal(Boolean(writes[0].message.result), accepted)
  }
})

function controlled() {
  const g = new Guards(['cancel', 'empty', 'nikcli', 'control'])
  client(g, rpc({ method: 'initialize', id: 0 }))
  agent(g, result(0, { protocolVersion: 1, agentInfo: { name: 'Nikcli', version: '1.76.0' } }))
  client(g, prompt(1))
  const send = update => agent(g, rpc({ method: 'session/update', params: { sessionId: 's', update } }))
  const chunk = (text, extra = {}) => send({ sessionUpdate: 'agent_message_chunk',
    content: { type: 'text', text }, ...extra }).map(w => w.message.params.update.content.text)
  return { g, chunk, send }
}

test('a verified peer streams just new text across tool boundaries, even on a slow turn', () => {
  const { g, chunk, send } = controlled()
  assert.deepEqual(chunk('input'), [])
  assert.deepEqual(chunk('看'), ['看'])
  g.now = () => Date.now() + 1500
  assert.deepEqual(g.expire(), [])
  assert.deepEqual(chunk('看图'), ['图'])
  assert.deepEqual(chunk('看图'), [])
  for (const [sessionUpdate, status] of [['tool_call', 'in_progress'], ['tool_call_update', 'completed']]) {
    const update = { sessionUpdate, status, toolCallId: 'read' }
    assert.deepEqual(send(update)[0].message.params.update, update)
  }
  assert.deepEqual(chunk('看图'), ['看图'])
  assert.deepEqual(chunk('看图完成'), ['完成'])
  assert.deepEqual(chunk('看图完成'), [])
  assert.deepEqual(agent(g, result(1, { stopReason: 'end_turn' })).map(error), [undefined])
})

test('cancellation and stream errors never release a verified input echo as an answer', () => {
  for (const reason of ['cancelled', 'error', 'empty']) {
    const { g, chunk } = controlled()
    assert.deepEqual(chunk('input'), [])
    if (reason === 'cancelled') client(g, request(undefined, 'cancel'))
    const writes = agent(g, reason === 'error' ? rpc({ id: 1, error: { code: -32070, message: 'STREAM_INTERRUPTED' } })
      : result(1, { stopReason: reason === 'cancelled' ? reason : 'end_turn' }))
    assert.equal(writes.length, 1)
    if (reason === 'cancelled') assert.equal(writes[0].message.result.stopReason, reason)
    else assert.equal(error(writes[0]), reason === 'error' ? 'STREAM_INTERRUPTED' : 'ECHO_ONLY')
  }
})

test('an answer repeating the question is kept once, unrecognized frames stay intact', () => {
  const { g, chunk } = controlled()
  assert.deepEqual(chunk('input'), [])
  assert.deepEqual(chunk('input'), ['input'])
  assert.deepEqual(chunk('input'), [])
  assert.deepEqual(agent(g, result(1, { stopReason: 'end_turn' })).map(error), [undefined])
  for (const first of ['hello', 'input']) {
    const other = controlled()
    assert.deepEqual(other.chunk(first, first === 'input' ? { messageId: 'specific' } : {}), [first])
    assert.deepEqual(other.chunk('word'), ['word'])
    assert.deepEqual(other.chunk('word'), ['word'])
  }
})
