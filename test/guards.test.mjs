import assert from 'node:assert/strict'
import test from 'node:test'
import { failure } from '../src/failure.mjs'
import { Guards } from '../src/guards.mjs'

const rpc = fields => ({ message: { jsonrpc: '2.0', ...fields } })
const raw = frame => ({ ...frame, raw: '  ' + JSON.stringify(frame.message) + ' ' })
const call = (name, id, params = {}) => rpc({
  method: 'session/' + name, ...(id === undefined ? {} : { id }), params: { sessionId: 'a', ...params }
})
const prompt = (id, sessionId = 'a') => call('prompt', id, { sessionId, prompt: [{ type: 'text', text: 'test' }] })
const set = (id, configId, value) => call('set_config_option', id, { configId, value })
const update = (sessionUpdate, fields = {}) => call('update', undefined, { update: { sessionUpdate, ...fields } })
const reply = (id, result) => rpc({ id, result })
const stop = (id, stopReason = 'end_turn') => reply(id, { stopReason })
const model = (currentValue, id = 'engine') => ({
  id, category: 'model', type: 'select', currentValue, options: [{ value: 'small' }, { value: 'large' }]
})
const ack = (id, ...configOptions) => reply(id, { configOptions })
const toAgent = frame => ({ to: 'agent', ...frame })
const toClient = frame => ({ to: 'client', ...frame })
const rejected = (id, message) => toClient(failure(id, message))
const withdrawn = id => toAgent(reply(id, { outcome: { outcome: 'cancelled' } }))
const approve = id => reply(id, { outcome: { outcome: 'selected', optionId: 'allow' } })

// Assert the complete, ordered write list for every step, including silence.
function scenario(...fixes) {
  let now = 100
  const guards = new Guards(fixes, { timeout: 10, now: () => now })
  function client(frame, writes = [toAgent(frame)]) {
    assert.deepEqual(guards.receive('client', frame), writes)
  }
  function agent(frame, writes = [toClient(frame)]) {
    assert.deepEqual(guards.receive('agent', frame), writes)
  }
  function advance(ms, writes = []) {
    now += ms
    assert.deepEqual(guards.expire(), writes)
  }
  function permission(id, sessionId = 'a') {
    const frame = call('request_permission', id, { sessionId, options: [{ optionId: 'allow' }] })
    const writes = guards.receive('agent', raw(frame))
    const token = writes[0].message.id
    assert.equal(typeof token, 'string')
    assert.notEqual(token, id)
    assert.deepEqual(writes, [toClient(rpc({ ...frame.message, id: token }))])
    return token
  }
  return { client, agent, advance, permission }
}

test('no fixes relay the original raw frames in both directions without gating or rewriting', () => {
  const { client, agent, advance } = scenario()
  client(raw(set(0, 'model', 'large')))
  client(raw(prompt(1)))
  agent(raw(call('request_permission', 1)))
  client(raw(call('cancel', 2)))
  agent(raw(stop(1)))
  advance(100)
})

test('only matching ACKs release the next request and each ACK refreshes the option index', () => {
  const { client, agent } = scenario('config')
  client(call('load', 0))
  agent(ack(0, model('small')))
  client(raw(set(1, 'model', 'large')), [toAgent(set(1, 'engine', 'large'))])
  client(set(2, 'speed', false), [])
  client(raw(prompt(3)), [])
  const toggle = { id: 'turbo', category: 'speed', type: 'boolean', currentValue: true }
  const first = ack(1, model('large'), toggle)
  agent(first, [toClient(first), toAgent(set(2, 'turbo', false))])
  const second = ack(2, model('large'), { ...toggle, currentValue: false })
  agent(second, [toClient(second), toAgent(raw(prompt(3)))])
  agent(stop(3))
  client(set(4, 'speed', 'false'), [rejected(4, 'CONFIG_INVALID')])
})

test('an ambiguous category stays unchanged and cannot be confirmed by a different id', () => {
  const { client, agent } = scenario('config')
  client(call('load', 0))
  agent(ack(0, model('small')))
  const options = [model('large'), model('large', 'alternate')]
  agent(update('config_option_update', { configOptions: options }))
  client(raw(set(1, 'model', 'large')))
  agent(ack(1, ...options), [rejected(1, 'CONFIG_UNCONFIRMED')])
})

test('initial settings require a unique matching ACK before the new session can be used', () => {
  const initial = [{ configId: 'engine', value: 'large' }]
  for (const [valid, configOptions] of [
    [true, [model('large')]], [false, [model('small')]], [false, [model('large'), model('small')]]
  ]) {
    const { client, agent } = scenario('config')
    client(rpc({ id: 0, method: 'session/new', params: { configOptions: initial } }))
    const result = reply(0, { sessionId: 'a', configOptions })
    agent(result, [valid ? toClient(result) : rejected(0, 'CONFIG_UNCONFIRMED')])
    client(prompt(1), [valid ? toAgent(prompt(1)) : rejected(1, 'SESSION_UNAVAILABLE')])
  }
})

test('updated choices invalidate queued values before they can reach the agent', () => {
  const { client, agent } = scenario('config')
  client(set(1, 'mode', 'auto'))
  client(set(2, 'model', 'large'), [])
  client(prompt(3), [])
  const result = ack(1, { id: 'mode', currentValue: 'auto' },
    { ...model('small'), options: [{ value: 'small' }] })
  agent(result, [toClient(result), rejected(2, 'CONFIG_INVALID'), rejected(3, 'CONFIG_UNCONFIRMED')])
})

test('failed, missing, duplicate or mismatched ACKs block prompts without retries', () => {
  const failure = raw(rpc({ id: 1, error: { code: -32000, message: 'declined' } }))
  for (const result of [failure, ack(1), ack(1, model('small')), ack(1, model('large'), model('large'))]) {
    const { client, agent, advance } = scenario('config')
    client(set(1, 'engine', 'large'))
    client(prompt(2), [])
    const expected = result === failure ? toClient(failure) : rejected(1, 'CONFIG_UNCONFIRMED')
    agent(result, [expected, rejected(2, 'CONFIG_UNCONFIRMED')])
    advance(100)
    client(prompt(3), [rejected(3, 'CONFIG_UNCONFIRMED')])
    client(set(4, 'engine', 'small'))
    agent(ack(4, model('small')))
    client(prompt(5))
  }
})

test('session state and numeric versus string ids remain independent', () => {
  const { client, agent } = scenario('config', 'empty')
  client(set(0, 'engine', 'large'))
  client(prompt(1), [])
  client(prompt('0', 'b'))
  agent(call('update', undefined, { sessionId: 'b',
    update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ok' } } }))
  agent(stop('0'))
  const result = ack(0, model('large'))
  agent(result, [toClient(result), toAgent(prompt(1))])
  agent(stop(1), [rejected(1, 'NO_VISIBLE_OUTPUT')])
})

test('config timeout fails the queue once and a late ACK cannot unlock the session', () => {
  const { client, agent, advance } = scenario('config')
  client(set(1, 'engine', 'large'))
  client(prompt(2), [])
  advance(9)
  advance(1, [rejected(1, 'CONFIG_TIMEOUT'), rejected(2, 'CONFIG_TIMEOUT')])
  advance(100)
  assert.throws(() => client(prompt(1, 'b')), /DUPLICATE_REQUEST_ID/)
  agent(ack(1, model('large')), [])
  client(prompt(3), [rejected(3, 'SESSION_UNAVAILABLE')])
  client(prompt(1, 'b'))
})

test('a full queue rejects overflow without dropping accepted requests', () => {
  const { client, advance } = scenario('config')
  client(set(0, 'engine', 'large'))
  for (let id = 1; id <= 16; id++) client(prompt(id), [])
  client(prompt(17), [rejected(17, 'QUEUE_LIMIT')])
  advance(10, Array.from({ length: 17 }, (_, id) => rejected(id, 'CONFIG_TIMEOUT')))
  client(prompt(17, 'b'))
})

test('cancel is a notification and flushes queued work before a late config ACK', () => {
  const { client, agent } = scenario('config', 'cancel')
  client(set(1, 'engine', 'large'))
  client(prompt(2), [])
  client(set(3, 'mode', 'auto'), [])
  client(raw(call('cancel', 4)), [toAgent(call('cancel')), toClient(stop(2, 'cancelled')),
    rejected(3, 'CANCELLED'), rejected(4, 'CANCEL_IS_NOTIFICATION')])
  agent(ack(1, model('large')))
})

test('cancel withdraws only its own permissions and late approval cannot authorize a reused id', () => {
  const { client, agent, permission } = scenario('cancel', 'empty')
  client(prompt(0))
  client(prompt(1, 'b'))
  const old = permission(0)
  const other = permission(1, 'b')
  client(call('cancel'), [toAgent(call('cancel')), withdrawn(0)])
  client(call('cancel'), [])
  agent(call('request_permission', 2), [withdrawn(2)])
  client(approve(other), [toAgent(approve(1))])
  agent(stop(0, 'cancelled'))
  client(prompt(3))
  const fresh = permission(0)
  assert.notEqual(old, fresh)
  client(approve(old), [])
  client(raw(approve(fresh)), [toAgent(approve(0))])
  client(approve(fresh), [])
})

test('normal completion also withdraws any outstanding permission', () => {
  const { client, agent, permission } = scenario('cancel')
  client(prompt(1))
  const token = permission(5)
  agent(stop(1), [withdrawn(5), toClient(stop(1))])
  client(approve(token), [])
})

test('unconfirmed and timed-out cancellations never look like a normal completion', () => {
  const { client, agent, advance } = scenario('cancel', 'empty')
  client(prompt(1))
  client(call('cancel'))
  agent(stop(1), [rejected(1, 'CANCEL_UNCONFIRMED')])
  client(prompt(2))
  client(call('cancel'))
  advance(10, [rejected(2, 'CANCEL_TIMEOUT')])
  agent(stop(2, 'cancelled'), [])
  client(prompt(3), [rejected(3, 'SESSION_UNAVAILABLE')])
})

test('close flushes queued work and suppresses late responses from the retired session', () => {
  const { client, agent } = scenario('config')
  client(set(1, 'engine', 'large'))
  client(prompt(2), [])
  const close = call('close', 3)
  client(close, [toAgent(close), rejected(2, 'SESSION_CLOSING')])
  client(prompt(4), [rejected(4, 'SESSION_UNAVAILABLE')])
  agent(reply(3, {}), [rejected(1, 'SESSION_CLOSED'), toClient(reply(3, {}))])
  agent(ack(1, model('large')), [])
})

test('a late load cannot resurrect options after a successful close', () => {
  const { client, agent } = scenario('config')
  client(call('load', 1))
  client(call('close', 2))
  agent(reply(2, {}), [rejected(1, 'SESSION_CLOSED'), toClient(reply(2, {}))])
  agent(ack(1, model('small')), [])
})

test('only visible assistant messages count, and unrecognized updates pass through intact', () => {
  const { client, agent } = scenario('empty')
  client(prompt(1))
  agent(raw(update('extension_event', { extra: true })))
  agent(update('agent_thought_chunk', { content: { type: 'text', text: 'thinking' } }))
  agent(update('agent_message_chunk', { content: { type: 'text', text: ' \n ' } }))
  agent(stop(1), [rejected(1, 'NO_VISIBLE_OUTPUT')])
  for (const content of [{ type: 'text', text: 'answer' }, { type: 'image', mimeType: 'image/png', data: 'AA==' }]) {
    client(prompt(2))
    agent(update('agent_message_chunk', { content }))
    agent(raw(stop(2)))
  }
  client(prompt(3))
  agent(stop(3, 'max_tokens'))
})

test('malformed text passes through without crashing or counting as visible output', () => {
  const { client, agent } = scenario('empty')
  client(prompt(1))
  agent(raw(update('agent_message_chunk', { content: { type: 'text', text: 12 } })))
  agent(stop(1), [rejected(1, 'NO_VISIBLE_OUTPUT')])
})

for (const retirement of ['timeout', 'close']) {
  test('stream stays reserved until the late prompt response after ' + retirement, () => {
    const { client, agent, advance } = scenario('stream', 'cancel')
    client(prompt(1))
    if (retirement === 'timeout') {
      client(call('cancel'))
      advance(10, [rejected(1, 'CANCEL_TIMEOUT')])
    } else {
      client(call('close', 2))
      agent(reply(2, null), [rejected(1, 'SESSION_CLOSED'), toClient(reply(2, null))])
    }
    client(prompt(3, 'b'), [rejected(3, 'STREAM_BUSY')])
    agent(stop(1, 'cancelled'), [])
    client(prompt(4, 'b'))
  })
}
