import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { cli } from '../src/demo.mjs'
import { readFrames, writeFrame } from '../src/frames.mjs'
import { withScratch } from '../src/isolation.mjs'
import { deadline, launch } from '../src/process.mjs'

const prefix = 'io.modelcontextprotocol/'
const meta = {
  [prefix + 'protocolVersion']: '2026-07-28',
  [prefix + 'clientInfo']: { name: 'test', version: '1' },
  [prefix + 'clientCapabilities']: { elicitation: { form: {} } }
}
const peer = fileURLToPath(new URL('./support/mcp-agent.mjs', import.meta.url))
const accept = { action: 'accept', content: { allow: true } }

function exercise(check, timeout = '4000', flags = []) {
  return withScratch(async opts => {
    await writeFile(join(opts.cwd, 'sample.txt'), 'test')
    const proc = launch([process.execPath, cli, 'mcp', '--timeout-ms', timeout,
      '--permission', 'ask', ...flags, '--', process.execPath, peer], opts)
    const input = readFrames(proc.child.stdout)
    const send = data => writeFrame(proc.child.stdin, { jsonrpc: '2.0', ...data })
    const call = async (id, extra = {}) => {
      await send({ id, method: 'tools/call', params: {
        name: 'acp_prompt', arguments: { prompt: 'ask' }, _meta: meta, ...extra
      } })
      const msg = (await deadline(input.next(), 5000)).value.message
      assert.equal(msg.id, id)
      return msg
    }
    const start = async id => {
      const { result } = await call(id)
      assert.equal(result.resultType, 'input_required')
      assert.equal(typeof result.requestState, 'string')
      assert.match(result.requestState, /^[a-f0-9-]{36}$/)
      const keys = Object.keys(result.inputRequests)
      assert.equal(keys.length, 1)
      const form = result.inputRequests[keys[0]]
      assert.equal(form.method, 'elicitation/create')
      assert.equal(form.params.mode, 'form')
      assert.ok(form.params.message.endsWith('"sample.txt"'))
      assert.equal(form.params.requestedSchema.properties.allow.default, false)
      return answer => ({ requestState: result.requestState, inputResponses: { [keys[0]]: answer } })
    }
    const events = async () => (await readFile(join(opts.cwd, 'events'), 'utf8').catch(() => ''))
      .trim().split('\n').filter(Boolean).map(line => JSON.parse(line).event)
    const read = async () => (await deadline(input.next(), 3000)).value.message
    try { await check({ call, start, send, read, events }) }
    finally {
      proc.child.stdin.end()
      await deadline(proc.closed, 2500).catch(() => proc.stop({ urgent: true }))
    }
  })
}

test('modern form continues the exact turn, once, on a new JSON-RPC id', () => exercise(async ({ call, start, events }) => {
  const reply = await start(0)
  const approved = reply(accept)
  let sequence = 100
  for (const changed of [
    { ...approved, requestState: approved.requestState + 'changed' },
    { ...approved, arguments: { prompt: 'changed' } },
    { ...approved, arguments: { prompt: 'ask', cwd: '/' } },
    { ...approved, _meta: { ...meta, [prefix + 'clientInfo']: { name: 'another', version: '1' } } },
    { ...approved, inputResponses: { unknown: accept } }, { inputResponses: approved.inputResponses },
    { requestState: approved.requestState }
  ]) assert.equal((await call(sequence++, changed)).error.code, -32602)
  const { result } = await call(1, approved)
  assert.equal(result.resultType, 'complete')
  assert.equal(result.structuredContent.text, 'allowed')
  assert.equal((await call(2, approved)).error.code, -32602)
  assert.deepEqual(await events(), ['allowed'])
}))

test('parallel forms bind different requests and decline never enables another read', () =>
  exercise(async ({ call, start, events }) => {
    const a = (await start(1))(accept)
    const b = (await start(2))({ action: 'decline' })
    assert.notEqual(a.requestState, b.requestState)
    assert.equal((await call(3, { ...b, inputResponses: a.inputResponses })).error.code, -32602)
    assert.match((await call(4, b)).result.content[0].text, /^PERMISSION_DENIED/)
    assert.equal((await call(5, a)).result.structuredContent.text, 'allowed')
    assert.deepEqual(await events(), ['denied', 'allowed'])
  }))

test('form capability must be declared and approvals expire with the pending turn', () =>
  exercise(async ({ call, start, events }) => {
    const _meta = { ...meta, [prefix + 'clientCapabilities']: { elicitation: { url: {} } } }
    assert.match((await call(1, { _meta })).result.content[0].text, /^PERMISSION_DENIED/)
    const resume = await start(2)
    await delay(1250)
    assert.equal((await call(3, resume(accept))).error.code, -32602)
    assert.ok(!(await events()).includes('allowed'))
  }, '850'))

test('a separate approval deadline reclaims an abandoned form before the full turn timeout', () =>
  exercise(async ({ call, start, events }) => {
    const resume = await start(1)
    await delay(650)
    assert.equal((await call(2, resume(accept))).error.code, -32602)
    assert.ok(!(await events()).includes('allowed'))
    const second = await start(3)
    assert.equal((await call(4, second(accept))).result.structuredContent.text, 'allowed')
  }, '10000', ['--approval-timeout-ms', '400']))

test('abandoning a modern form never sends an unsolicited second result', () =>
  exercise(async ({ call, start, send, events }) => {
    const resume = await start(1)
    await send({ method: 'notifications/cancelled', params: { requestId: 1 } })
    await delay(100)
    assert.equal((await call(3, resume(accept))).error.code, -32602)
    assert.ok(!(await events()).includes('allowed'))
  }))

test('an expired form queued behind blocked stdout yields one complete timeout error', {
  skip: process.platform === 'win32'
}, () => exercise(async ({ send, read, events }) => {
  const prompt = (id, text) => send({ id, method: 'tools/call', params: {
    name: 'acp_prompt', arguments: { prompt: text }, _meta: meta
  } })
  for (let i = 0; i < 3; i++) await prompt(i, 'large')
  for (let i = 0; i < 100 && (await events()).length < 3; i++) await delay(20)
  assert.equal((await events()).length, 3)
  await prompt(7, 'ask')
  await delay(1300)
  await send({ id: 8, method: 'tools/list', params: { _meta: meta } })
  const replies = new Map()
  while (!replies.has(8)) {
    const { id, result } = await read()
    assert.ok(!replies.has(id))
    replies.set(id, result)
  }
  assert.equal(replies.size, 5)
  assert.equal(replies.get(7).resultType, 'complete')
  assert.match(replies.get(7).content[0].text, /^TIMEOUT/)
  assert.ok(!(await events()).includes('allowed'))
}, '850'))

test('a second read on the same prompt needs a new one-time decision', () =>
  exercise(async ({ call, events }) => {
    const args = { arguments: { prompt: 'twice' } }
    const respond = (result, decision) => {
      assert.equal(result.resultType, 'input_required')
      const [key] = Object.keys(result.inputRequests)
      return { ...args, requestState: result.requestState, inputResponses: { [key]: decision } }
    }
    const first = respond((await call(1, args)).result, accept)
    const second = respond((await call(2, first)).result, { action: 'decline' })
    assert.notEqual(first.requestState, second.requestState)
    assert.equal((await call(3, first)).error.code, -32602)
    assert.match((await call(4, second)).result.content[0].text, /^PERMISSION_DENIED/)
    assert.equal((await call(5, second)).error.code, -32602)
    assert.deepEqual(await events(), ['twice', 'allowed', 'denied'])
  }))
