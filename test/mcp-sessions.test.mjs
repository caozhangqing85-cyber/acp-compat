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

const peer = fileURLToPath(new URL('./support/mcp-agent.mjs', import.meta.url))

async function serve(flags, check, command = [process.execPath, peer]) {
  await withScratch(async opts => {
    Object.assign(opts.env, { TEST_HIDDEN: 'hidden', TEST_PASS: 'passed' })
    const proc = launch([process.execPath, cli, 'mcp', ...flags, '--', ...command], opts)
    const frames = readFrames(proc.child.stdout)
    const send = body => writeFrame(proc.child.stdin, { jsonrpc: '2.0', ...body })
    async function read() {
      const frame = (await deadline(frames.next(), 5000)).value
      assert.ok(frame)
      assert.doesNotMatch(frame.raw, /PRIVATE_THOUGHT|OTHER_SESSION|private-session|PARTIAL/)
      return frame.message
    }
    const call = (id, prompt, session, token) => send({ id, method: 'tools/call', params: {
      name: prompt ? 'acp_prompt' : 'acp_close', arguments: { prompt, session },
      _meta: { progressToken: token }
    } })
    const cancel = requestId => send({ method: 'notifications/cancelled', params: { requestId } })
    async function ask(id, prompt, session, code) {
      await call(id, prompt, session)
      const msg = await read()
      assert.equal(msg.id, id)
      if (code) {
        assert.equal(msg.result.isError, true)
        assert.ok(msg.result.content[0].text.startsWith(code), msg.result.content[0].text)
      } else {
        assert.equal(msg.result.isError, false)
        return msg.result.structuredContent
      }
    }
    async function events() {
      const data = await readFile(join(opts.cwd, 'events'), 'utf8').catch(() => '')
      return data.trim().split('\n').filter(Boolean).map(line => JSON.parse(line))
    }
    try {
      await send({ id: 'init', method: 'initialize', params: { protocolVersion: '2025-11-25',
        capabilities: { elicitation: { form: {} } }, clientInfo: { name: 'test', version: '1' } } })
      assert.equal((await read()).id, 'init')
      await send({ method: 'notifications/initialized' })
      await check({ proc, ask, call, send, read, cancel, events, cwd: opts.cwd })
    } finally {
      proc.child.stdout.destroy()
      proc.child.stdin.end()
      await deadline(proc.closed, 4000).catch(() => proc.stop({ urgent: true }))
    }
  })
}

test('opaque handles isolate concurrent conversations, limit processes and reject closed handles', async () => {
  await serve([], async ({ ask }) => {
    const sessions = []
    for (let i = 0; i < 4; i++) {
      const { session, text } = await ask(i, 'open')
      assert.match(session, /^s_[a-f0-9]{32}$/)
      assert.equal(text, 'turn 1')
      sessions.push(session)
    }
    assert.equal(new Set(sessions).size, 4)
    await ask(5, 'excess', undefined, 'SESSION_LIMIT')
    assert.equal((await ask(6, 'next', sessions[2])).text, 'turn 2')
    assert.deepEqual(await ask(7, undefined, sessions[2]), { closed: true })
    await ask(8, 'late', sessions[2], 'SESSION_NOT_FOUND')
    assert.equal((await ask(9, 'ok')).text, 'turn 1')
  })
})

test('cancelling a busy turn forwards ACP cancel and allows independent work', async () => {
  await serve([], async ({ ask, call, read, cancel, events }) => {
    const { session } = await ask(1, 'ok')
    await call(0, 'hold', session, 0)
    const progress = await read()
    assert.equal(progress.method, 'notifications/progress')
    assert.equal(progress.params.progressToken, 0)
    await ask(2, 'competing', session, 'SESSION_BUSY')
    await ask(3, undefined, session, 'SESSION_BUSY')
    await cancel('0')
    await ask(4, 'competing', session, 'SESSION_BUSY')
    await cancel(0)
    assert.equal((await ask(5, 'other')).text, 'turn 1')
    await ask(6, 'expired', session, 'SESSION_NOT_FOUND')
    for (let i = 0; i < 30 && !(await events()).some(e => e.event === 'cancel'); i++) await delay(20)
    assert.equal((await events()).filter(e => e.event === 'cancel').length, 1)
  })
})

test('elapsed and idle deadlines release handles without replay', async () => {
  await serve(['--idle-ms', '130', '--timeout-ms', '900'], async ({ ask, events }) => {
    const first = await ask(1, 'ok')
    await delay(280)
    await ask(2, 'late', first.session, 'SESSION_NOT_FOUND')
    const second = await ask(3, 'ok')
    await ask(4, 'hold', second.session, 'TIMEOUT')
    await ask(5, 'expired', second.session, 'SESSION_NOT_FOUND')
    assert.equal((await events()).filter(e => e.event === 'hold').length, 1)
  })
})

test('failures discard partial text and do not prevent a fresh connection', async () => {
  await serve(['--pass-env', 'TEST_PASS'], async ({ ask }) => {
    await ask(1, 'oversize', undefined, 'OUTPUT_LIMIT')
    await ask(2, 'empty', undefined, 'NO_VISIBLE_OUTPUT')
    await ask(3, 'crash', undefined, 'AGENT_EXIT')
    await ask(4, 'refusal', undefined, 'INCOMPLETE_TURN')
    assert.deepEqual(JSON.parse((await ask(5, 'env')).text), [null, 'passed'])
  })
})

test('default denial, explicit read approval and late approval after cancel', async () => {
  await serve([], async ({ ask }) => { await ask(1, 'ask', undefined, 'PERMISSION_DENIED') })
  await serve(['--permission', 'ask'], async ({ cwd, call, send, read, cancel, ask, events }) => {
    await writeFile(join(cwd, 'sample.txt'), 'test')
    const accept = id => send({ id, result: { action: 'accept', content: { allow: true } } })
    await call(1, 'ask')
    const form = await read()
    assert.equal(form.method, 'elicitation/create')
    assert.ok(form.params.message.endsWith('"sample.txt"'))
    assert.equal(form.params.requestedSchema.properties.allow.default, false)
    await accept(form.id)
    const { session, text } = (await read()).result.structuredContent
    assert.equal(text, 'allowed')
    await call(2, 'ask', session)
    const second = await read()
    assert.notEqual(form.id, second.id)
    await cancel(2)
    const withdrawn = await read()
    assert.equal(withdrawn.method, 'notifications/cancelled')
    assert.equal(withdrawn.params.requestId, second.id)
    await accept(second.id)
    await delay(160)
    await ask(3, 'stale', session, 'SESSION_NOT_FOUND')
    assert.equal((await events()).filter(e => e.event === 'allowed').length, 1)
  })
})

test('a legacy form is withdrawn on its own deadline and a late answer cannot authorize a read', async () => {
  await serve(['--permission', 'ask-tools', '--timeout-ms', '8000', '--approval-timeout-ms', '350'],
    async ({ cwd, call, send, read, ask, events }) => {
      await writeFile(join(cwd, 'sample.txt'), 'test')
      const { session } = await ask(1, 'open')
      await call(2, 'ask', session)
      const form = await read()
      assert.equal(form.method, 'elicitation/create')
      const withdrawal = await read()
      assert.equal(withdrawal.method, 'notifications/cancelled')
      assert.equal(withdrawal.params.requestId, form.id)
      await send({ id: form.id, result: { action: 'accept', content: { allow: true } } })
      const reply = await read()
      assert.equal(reply.id, 2)
      assert.match(reply.result.content[0].text, /^APPROVAL_TIMEOUT/)
      await ask(3, 'stale', session, 'SESSION_NOT_FOUND')
      assert.equal((await ask(4, 'fresh')).text, 'turn 1')
      assert.equal((await events()).some(e => e.event === 'allowed'), false)
    })
})

test('peer exit also reaps helpers holding inherited output pipes', { skip: process.platform === 'win32' }, async () => {
  await serve([], async ({ ask }) => {
    const { session } = await ask(1, 'finish')
    await delay(450)
    await ask(2, 'late', session, 'SESSION_NOT_FOUND')
    assert.equal((await ask(3, 'fresh')).text, 'turn 1')
  })
})

test('cancelling an undelivered result releases its slot', { skip: process.platform === 'win32' }, async () => {
  await serve([], async ({ ask, call, send, read, cancel, events }) => {
    for (let i = 0; i < 3; i++) await call(i, 'large')
    const until = async count => {
      for (let i = 0; i < 100 && (await events()).length < count; i++) await delay(20)
      assert.equal((await events()).length, count)
    }
    await until(3)
    // Keep stdout unread, with 3 x 256 KiB of replies ahead of this request.
    await call(7, 'ok')
    await until(4)
    await delay(100)
    await cancel(7)
    await send({ method: 'ping', id: 8 })
    await delay(100)
    const ids = []
    for (let i = 0; i < 4; i++) ids.push((await read()).id)
    assert.deepEqual(ids.sort(), [0, 1, 2, 8])
    assert.equal((await ask(9, 'other')).text, 'turn 1')
  })
})

test('a missing executable reports a startup failure', async () => {
  await serve([], async ({ ask }) => {
    await ask(1, 'ok', undefined, 'SPAWN_FAILED')
  }, [peer + '-missing'])
})

test('a detached helper holding a pipe cannot delay shutdown', { skip: process.platform === 'win32' }, async () => {
  await serve(['--timeout-ms', '700'], async ({ ask }) => {
    const start = Date.now()
    await ask(1, 'orphan', undefined, 'AGENT_EXIT')
    assert.ok(Date.now() - start < 2200)
  })
})

test('a stalled reader cannot prevent SIGTERM cleanup of the four child processes', {
  skip: process.platform === 'win32'
}, async () => {
  await serve([], async ({ proc, call, send, events }) => {
    for (let i = 0; i < 3; i++) await call(i, 'large')
    await call(3, 'hold')
    for (let i = 0; i < 60 && (await events()).length < 4; i++) await delay(30)
    const pids = (await events()).map(e => e.pid)
    assert.equal(new Set(pids).size, 4)
    await send({ method: 'ping', id: 4 })
    const exit = new Promise(resolve => proc.child.once('exit', resolve))
    proc.child.kill('SIGTERM')
    assert.equal(await deadline(exit, 3000), 0)
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  })
})
