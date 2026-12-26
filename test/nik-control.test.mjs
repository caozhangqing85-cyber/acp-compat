import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { prepareNikControl } from '../src/nik-control.mjs'

const mac = { skip: process.platform !== 'darwin' }
const root = await realpath(await mkdtemp(join(tmpdir(), 'bridge-control-')))
const cwd = join(root, 'sample')
const file = join(cwd, 'synthetic.txt')
await mkdir(cwd)
await writeFile(file, 'test')
test.after(() => rm(root, { recursive: true, force: true }))
const sessionId = 'ses_demo'
const rpc = (id, method, params = { sessionId }) => ({ message: { jsonrpc: '2.0', id, method, params } })
const reply = (id, result) => ({ message: { jsonrpc: '2.0', id, result } })
const end = reply(3, { stopReason: 'end_turn', _meta: {} })
const initialized = reply(1, { protocolVersion: 1, agentInfo: { name: 'Nikcli', version: '1.76.0' } })
const aborted = name => ({
  info: { role: 'assistant', sessionID: sessionId, id: 'msg_' + name, parentID: 'msg_parent_' + name,
    time: { created: Date.now(), completed: Date.now() },
    error: { name: 'MessageAbortedError' } },
  parts: []
})

async function fixture(t, pid = process.pid) {
  const control = await prepareNikControl(['nikcli', 'acp'], {})
  const { command, env } = control
  assert.deepEqual(command.slice(-2), ['--hostname', '127.0.0.1'])
  const auth = 'Basic ' + Buffer.from('nikcli:' + env.NIKCLI_SERVER_PASSWORD).toString('base64')
  const state = { error: undefined, messages: [aborted('previous')], status: {}, pending: [], requests: [], frames: [], posts: [] }
  const server = createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost')
    state.requests.push(url.pathname)
    if (req.headers.authorization !== auth) return res.writeHead(401).end()
    if (url.searchParams.get('directory') !== cwd) return res.writeHead(400).end()
    res.setHeader('content-type', 'application/json')
    if (url.pathname === '/permission') return res.end(JSON.stringify(state.pending))
    if (url.pathname === '/session/status') return res.end(JSON.stringify(state.status))
    if (url.pathname === '/session/' + sessionId + '/message') return res.end(JSON.stringify(state.messages))
    if (url.pathname.startsWith('/permission/') && req.method === 'POST') {
      let body = ''
      for await (const chunk of req) body += chunk
      state.posts.push({ path: url.pathname, body: JSON.parse(body) })
      state.pending = []
      return res.end('true')
    }
    res.writeHead(404).end()
  })
  server.listen(Number(command.at(-3)), '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { control.close(); server.close(); server.closeAllConnections() })
  control.attach(pid, async frame => { state.frames.push(frame.message) }, error => { state.error = error })
  await control.beforeAgent(rpc(1, 'initialize'))
  const start = async () => {
    await control.fromAgent(initialized)
    await control.beforeAgent(rpc(2, 'session/new', { cwd }))
    await control.fromAgent(reply(2, { sessionId }))
    await control.beforeAgent(rpc(3, 'session/prompt'))
  }
  return { state, control, start }
}

test('Nikcli end_turn is corrected only for a fresh, terminated abort in the active session', mac, async t => {
  const { control, start, state } = await fixture(t)
  await start()
  await control.beforeAgent(rpc(undefined, 'session/cancel'))
  assert.deepEqual(await control.fromAgent(end), end)
  await control.beforeAgent(rpc(3, 'session/prompt'))
  state.messages = [aborted('new')]
  await control.beforeAgent(rpc(undefined, 'session/cancel'))
  assert.deepEqual(await control.fromAgent({ ...end, raw: JSON.stringify(end.message) }),
    reply(3, { stopReason: 'cancelled', _meta: {} }))
})

const requested = () => ({
  id: 'per_sample', sessionID: sessionId, tool: { messageID: 'msg_tool', callID: 'read_1' },
  permission: 'read', patterns: [file]
})
const activeRead = () => ({
  info: { ...aborted('tool').info, error: undefined },
  parts: [{ type: 'tool', tool: 'read', callID: 'read_1', state: { status: 'running', input: { filePath: file } } }]
})
const running = rpc(undefined, 'session/update', { sessionId, update: {
  sessionUpdate: 'tool_call_update', status: 'in_progress', kind: 'read', locations: [{ path: file }],
  toolCallId: 'read_1', rawInput: { filePath: file }
} })

async function waitFor(state, list) {
  for (let i = 0; i < 100; i++) {
    if (state.error) throw state.error
    if (list.length) return list[0]
    await delay(15)
  }
  assert.fail('missing response')
}

async function ask(t) {
  const { control, start, state } = await fixture(t)
  await start()
  state.messages = [activeRead()]
  state.pending = [requested()]
  await control.fromAgent(running)
  const frame = await waitFor(state, state.frames)
  assert.equal(frame.method, 'session/request_permission')
  assert.equal(frame.params.sessionId, sessionId)
  assert.equal(frame.params.toolCall.toolCallId, 'read_1')
  assert.equal(frame.params.toolCall.rawInput.filePath, file)
  assert.equal(frame.params.toolCall.title.includes(file), true)
  assert.deepEqual(frame.params.options.map(o => o.kind), ['allow_once', 'reject_once'])
  const answer = (optionId = frame.params.options[0].optionId) =>
    control.beforeAgent(reply(frame.id, { outcome: { outcome: 'selected', optionId } }))
  return { control, state, answer }
}

test('only an explicit one-time approval releases a matching pending read, exactly once', mac, async t => {
  const { control, state, answer } = await ask(t)
  assert.equal(state.posts.length, 0)
  assert.equal(await answer(), null)
  assert.equal(await answer(), null)
  assert.deepEqual(await waitFor(state, state.posts), { path: '/permission/per_sample/reply', body: { reply: 'once' } })
  await control.fromAgent(end)
  assert.equal(state.posts.length, 1)
  assert.equal(state.frames.length, 1)
})

test('a path replaced by a symlink after displaying the question receives only a rejection', mac, async t => {
  const outside = join(root, 'outside.txt')
  await writeFile(outside, 'untouched')
  const { state, answer } = await ask(t)
  await rm(file)
  await symlink(outside, file)
  t.after(async () => { await rm(file); await writeFile(file, 'test') })
  await answer()
  assert.deepEqual((await waitFor(state, state.posts)).body, { reply: 'reject' })
})

test('a changed backend path or unexpected persistent choice never authorizes a read', mac, async t => {
  for (const change of ['pattern', 'always']) {
    const { state, answer } = await ask(t)
    if (change === 'pattern') state.pending[0].patterns = [file + '.changed']
    await answer(change === 'always' ? 'always' : 'once')
    assert.deepEqual((await waitFor(state, state.posts)).body, { reply: 'reject' })
  }
})

test('cancel beats a concurrent approval even while the permission is being rechecked', mac, async t => {
  const { control, state, answer } = await ask(t)
  await answer()
  await control.beforeAgent(rpc(undefined, 'session/cancel'))
  assert.deepEqual((await waitFor(state, state.posts)).body, { reply: 'reject' })
  state.messages = [aborted('tool')]
  assert.equal((await control.fromAgent(end)).message.result.stopReason, 'cancelled')
  assert.equal(await answer(), null)
  assert.equal(state.posts.length, 1)
})

test('the wrong loopback process does not receive an HTTP request', mac, async t => {
  const { start, state } = await fixture(t, 2147483647)
  await assert.rejects(start, /CONTROL_UNAVAILABLE/)
  assert.equal(state.requests.length, 0)
})

test('control refuses a non-loopback server or a different build before using its API', mac, async t => {
  await assert.rejects(prepareNikControl(['nikcli', 'acp', '--hostname', '0.0.0.0'], {}), /CONTROL_UNAVAILABLE/)
  const { control, state } = await fixture(t)
  await assert.rejects(control.fromAgent(reply(1, { ...initialized.message.result, agentInfo: {} })), /UNTESTED_AGENT/)
  assert.equal(state.requests.length, 0)
})

test('a proven cancellation closes only an orphaned read that never received approval', mac, async t => {
  for (const terminal of [false, true]) {
    const { control, state, answer } = await ask(t)
    await control.beforeAgent(rpc(undefined, 'session/cancel'))
    await answer('reject')
    assert.deepEqual((await waitFor(state, state.posts)).body, { reply: 'reject' })
    if (terminal) {
      await control.fromAgent(rpc(undefined, 'session/update', { sessionId, update: {
        sessionUpdate: 'tool_call_update', status: 'failed', toolCallId: 'read_1'
      } }))
    }
    state.messages = [{ ...aborted('tool'), parts: activeRead().parts }]
    assert.equal((await control.fromAgent(end)).message.result.stopReason, 'cancelled')
    assert.equal(state.frames.length, terminal ? 1 : 2)
    if (!terminal) {
      const { method, params } = state.frames[1]
      assert.equal(method, 'session/update')
      assert.equal(params.sessionId, sessionId)
      assert.equal(params.update.toolCallId, 'read_1')
      assert.equal(params.update.status, 'failed')
      assert.match(params.update.content[0].content.text, /cancelled before approval/i)
    }
  }
})

test('a permission belonging to a different session is ignored even if its tool id matches', mac, async t => {
  const { control, start, state } = await fixture(t)
  await start()
  state.messages = [activeRead()]
  state.pending = [{ ...requested(), sessionID: 'ses_other' }]
  await control.fromAgent(running)
  await delay(140)
  await control.fromAgent(end)
  assert.equal(state.error, undefined)
  assert.equal(state.frames.length, 0)
  assert.equal(state.posts.length, 0)
  assert.ok(state.requests.filter(p => p === '/permission').length >= 2)
})

test('a busy child can accept the verified socket shortly after connect', { ...mac, timeout: 5000 }, async t => {
  const control = await prepareNikControl(['nikcli', 'acp'], {})
  const server = spawn(process.execPath, ['-e', `
    const http = require('node:http')
    const server = http.createServer((req, res) => res.writeHead(401).end())
    server.listen(Number(process.argv[1]), '127.0.0.1', () => {
      process.stdout.write('ready')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120)
    })
  `, control.command.at(-3)], { env: {}, stdio: ['ignore', 'pipe', 'ignore'] })
  t.after(() => { control.close(); server.kill() })
  await once(server.stdout, 'data')
  control.attach(server.pid, () => {}, () => {})
  await control.beforeAgent(rpc(1, 'initialize'))
  assert.equal(await control.fromAgent(initialized), initialized)
})

for (const scenario of ['stale approval first', 'rejected session close', 'incremental title']) {
  test('matching read still reaches the client after ' + scenario, mac, async t => {
    const { control, start, state } = await fixture(t)
    await start()
    if (scenario === 'rejected session close') {
      await control.beforeAgent(rpc(4, 'session/close'))
      await control.fromAgent({ message: { jsonrpc: '2.0', id: 4, error: { code: -32601, message: 'unsupported' } } })
    }
    state.messages = [activeRead()]
    state.pending = [requested()]
    if (scenario === 'stale approval first') {
      state.pending.unshift({ ...requested(), id: 'per_old', tool: { messageID: 'msg_old', callID: 'read_1' } })
    }
    await control.fromAgent(running)
    if (scenario === 'incremental title') {
      await control.fromAgent(rpc(undefined, 'session/update', { sessionId, update: {
        sessionUpdate: 'tool_call_update', toolCallId: 'read_1', status: 'in_progress', title: 'Reading'
      } }))
    }
    const frame = await waitFor(state, state.frames)
    assert.equal(frame.params.toolCall.rawInput.filePath, file)
    assert.deepEqual(state.posts, [])
    await control.beforeAgent(reply(frame.id, { outcome: { outcome: 'selected', optionId: 'once' } }))
    assert.deepEqual(await waitFor(state, state.posts), { path: '/permission/per_sample/reply', body: { reply: 'once' } })
    await control.fromAgent(end)
  })
}

test('a successful null close stops observing reads for the retired session', mac, async t => {
  const { control, start, state } = await fixture(t)
  await start()
  await control.beforeAgent(rpc(4, 'session/close'))
  await control.fromAgent(reply(4, null))
  await control.fromAgent(end)
  await assert.rejects(control.beforeAgent(rpc(5, 'session/prompt')), /CONTROL_UNAVAILABLE/)
  assert.equal(state.frames.length, 0)
})
