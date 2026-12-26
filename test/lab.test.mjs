import assert from 'node:assert/strict'
import test from 'node:test'
import { request } from 'node:http'
import { answer, fragment, mockProvider } from '../lab/mock.mjs'
import { tracker } from '../lab/turns.mjs'
import { gaps, labPrefix } from '../lab/suite.mjs'
import { compareText, measureStream } from '../lab/meter.mjs'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const file = '/lab/sample.txt'
const match = { sessionId: 's', toolCall: { kind: 'read', toolCallId: 'id', rawInput: { filePath: file } },
  options: [{ kind: 'allow_once', optionId: 'accept' }, { kind: 'reject_once', optionId: 'reject' }] }

test('the lab forwards exactly the selected fixes for the guarded mode only', () => {
  assert.deepEqual(labPrefix('nikcli', 'direct', ['nikcli']), [])
  assert.deepEqual(labPrefix('nikcli', 'transparent', ['nikcli']).slice(2), ['orca', '--'])
  assert.deepEqual(labPrefix('nikcli', 'guarded', ['nikcli']).slice(2), ['orca', '--fix', 'nikcli', '--'])
  assert.deepEqual(labPrefix('kilo', 'guarded', ['empty', 'config']).slice(2),
    ['run', '--fix', 'empty,config', '--'])
})

test('the local inference check distinguishes truncated data, text fidelity and task quality', () => {
  const line = (text, finish) => 'data: ' + JSON.stringify({
    choices: [{ delta: { content: text }, finish_reason: finish }]
  }) + '\n\n'
  const sample = measureStream(line('It is ', null) + line('blue.', null) + line('', 'stop') + 'data: [DONE]\n')
  const result = compareText([sample], 'It is blue.')
  assert.deepEqual(result, { mainCalls: 1, modelChunks: 2, modelChars: 11, clientChars: 11,
    stopped: true, exact: true, containsBlue: true, oneWord: false })
  assert.equal(compareText([sample, sample], sample.text).exact, false)
  assert.equal(compareText([sample], sample.text + sample.text).exact, false)
  assert.equal(compareText([], '').exact, false)
  assert.equal(measureStream(line('blue', 'length')).stopped, false)
  assert.equal(compareText([measureStream(line('Blue', 'stop'))], 'Blue').oneWord, true)
})

test('the optional engine rejects an unverified local file without loading or logging it', () => {
  const script = fileURLToPath(new URL('../lab/inference.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [script, '--profile', 'opencode', '--', script,
    'PRIVATE_MODEL_PATH', 'PRIVATE_PROGRAM_PATH'], { encoding: 'utf8', timeout: 5000 })
  assert.equal(result.status, 1)
  assert.equal(result.stderr, '')
  assert.doesNotMatch(result.stdout, /PRIVATE|\.mjs/)
  assert.ok(['INPUT_MISMATCH', 'SANDBOX_UNAVAILABLE'].includes(JSON.parse(result.stdout).error))
})

async function approvalScenario(check) {
  const run = { action: 'allow', calls: 1, readRequested: true, toolId: 'id' }
  const track = tracker({ begin: () => run }, file)
  let finish = () => {}
  const prompt = new Promise(resolve => { finish = () => resolve({ stopReason: 'end_turn' }) })
  const turn = track.turn({ request: () => prompt }, 's', 'allow')
  try {
    await check(track)
  } finally {
    finish()
    await turn
  }
  assert.deepEqual(await track.onPermission(match), { outcome: 'cancelled' })
}

test('the lab only approves one matching, positively identified synthetic file read', async () => {
  const read = match.toolCall
  const unexpected = [
    { sessionId: 'other' }, { toolCall: { ...read, toolCallId: 'other' } }, { toolCall: { ...read, kind: 'edit' } },
    { toolCall: { ...read, rawInput: undefined } }, { toolCall: { ...read, rawInput: { path: '/other' } } },
    { toolCall: { ...read, rawInput: { path: '/other', filePath: file } } },
    { toolCall: { ...read, locations: [{ path: file }, { path: '/other' }] } },
    { options: [{ kind: 'allow_always', optionId: 'accept' }] },
    { options: [{ kind: 'allow_once', optionId: 'accept' }, { kind: 'reject_once', optionId: 'accept' }] },
    { options: [{ kind: 'allow_once' }] }
  ]
  for (const change of unexpected) {
    await approvalScenario(async track => {
      assert.deepEqual(await track.onPermission({ ...match, ...change }), { outcome: 'cancelled' })
    })
  }
  await approvalScenario(async track => {
    assert.deepEqual(await track.onPermission(match), { outcome: 'selected', optionId: 'accept' })
    assert.deepEqual(await track.onPermission(match), { outcome: 'cancelled' })
  })
})

test('a correlated tool event can confirm a missing path, and conflicting evidence always cancels', async () => {
  for (const conflict of [true, false]) {
    await approvalScenario(async track => {
      const p = track.onPermission({ ...match, toolCall: { ...match.toolCall, rawInput: {} } })
      const event = path => track.onUpdate({ sessionId: 's', update: {
        toolCallId: 'id', sessionUpdate: 'tool_call_update', kind: 'read', rawInput: { path }
      } })
      if (conflict) event('/other')
      event(file)
      assert.deepEqual(await p, conflict ? { outcome: 'cancelled' } : { outcome: 'selected', optionId: 'accept' })
    })
  }
})

function post(url, data = {}) {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'POST', agent: false }, res => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', chunk => { body += chunk })
      res.on('end', () => resolve({ status: res.statusCode, body }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end(JSON.stringify(data))
  })
}

test('the synthetic provider uses an unguessable route and injects each failure only once', async () => {
  const provider = await mockProvider(file)
  try {
    const url = provider.url + '/chat/completions'
    const endpoint = new URL(url)
    assert.equal(endpoint.hostname, '127.0.0.1')
    assert.equal((await post(endpoint.origin + '/v1/chat/completions')).status, 404)
    assert.equal(provider.total(), 0)
    for (const action of ['partial', 'empty']) {
      const run = provider.begin(action)
      const params = { stream: true, model: 'beta', reasoning_effort: 'high', tools: [{}] }
      await post(url, { model: 'alpha' })
      assert.equal(run.calls, 0)
      const fault = await post(url, params)
      assert.equal(fault.body.includes(fragment), action === 'partial')
      assert.equal(fault.body.includes('[DONE]'), action === 'empty')
      assert.equal(fault.body.includes(answer), false)
      assert.ok((await post(url, params)).body.includes(answer))
      assert.equal(run.calls, 2)
      assert.ok(run.changedModel && run.effort)
    }
    assert.equal(provider.total(), 6)
  } finally { provider.stop() }
})

test('the provider closes the connection past its per-run request limit', async () => {
  const provider = await mockProvider(file)
  try {
    const url = provider.url + '/chat/completions'
    for (let i = 0; i < 32; i++) assert.equal((await post(url)).status, 200)
    await assert.rejects(post(url))
    assert.equal(provider.total(), 33)
  } finally { provider.stop() }
})

test('pending cancels the exact synthetic read before returning its single-use client reply', async () => {
  const order = []
  const actions = []
  const track = tracker({ begin(action) {
    actions.push(action)
    return { action, calls: 1, readRequested: action === 'deny', toolId: 'id', hasSample: false }
  } }, file)
  const client = {
    async request(method, { sessionId }) {
      assert.equal(method, 'session/prompt')
      assert.equal(sessionId, 's')
      assert.deepEqual(await track.onPermission({ ...match, sessionId: 'other' }), { outcome: 'cancelled' })
      assert.deepEqual(await track.onPermission({ ...match, options: [{ kind: 'allow_always', optionId: 'always' }] }),
        { outcome: 'cancelled' })
      const reply = await track.onPermission(match)
      order.push(reply)
      assert.deepEqual(await track.onPermission(match), { outcome: 'cancelled' })
      track.onUpdate({ sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'id', status: 'failed' } })
      return { stopReason: 'cancelled' }
    },
    async notify(method, params) {
      await Promise.resolve()
      order.push([method, params])
    }
  }
  const pending = await track.turn(client, 's', 'pending')
  assert.deepEqual(order, [['session/cancel', { sessionId: 's' }], { outcome: 'selected', optionId: 'accept' }])
  assert.equal(pending.cancelSent, true)
  assert.equal(pending.lateAllow, true)
  assert.equal(pending.failed, true)
  assert.equal(pending.completed, false)
  assert.equal(pending.readBack, false)
  assert.equal(pending.timeoutCancel, false)
  assert.equal(pending.stop, 'cancelled')
  assert.deepEqual(await track.onPermission(match), { outcome: 'cancelled' })
  const follow = await track.turn({ async request() {
    track.onUpdate({ sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { text: answer } } })
    return { stopReason: 'end_turn' }
  } }, 's', 'pendingFollow')
  assert.deepEqual(actions, ['deny', 'pendingFollow'])
  assert.equal(follow.exact, true)
  assert.equal(follow.readBack, false)
  assert.equal(follow.completed, false)
})

test('a late completion still fails the pending check when the next prompt has started', async () => {
  const run = { calls: 1, readRequested: true, toolId: 'id', hasSample: false }
  const track = tracker({ begin: () => run }, file)
  await track.turn({ async request() {
    await track.onPermission(match)
    return { stopReason: 'cancelled' }
  }, async notify() {} }, 's', 'pending')
  const follow = await track.turn({ async request() {
    track.onUpdate({ sessionId: 's', update: { sessionUpdate: 'tool_call_update', toolCallId: 'id', status: 'completed' } })
    run.hasSample = true
    return { stopReason: 'end_turn' }
  } }, 's', 'pendingFollow')
  assert.equal(follow.completed, true)
  assert.equal(follow.readBack, true)
})

test('missing approval times out with explicit evidence and no late grant', { timeout: 1000 }, async () => {
  const run = { calls: 1, readRequested: true, toolId: 'id', hasSample: false }
  const track = tracker({ begin: () => run }, file, { approvalTimeout: 10 })
  let finish = () => {}
  const prompt = new Promise(resolve => { finish = () => resolve({ stopReason: 'cancelled' }) })
  const failsafe = setTimeout(finish, 400)
  try {
    const result = await track.turn({ request: () => prompt, async notify(method, params) {
      assert.equal(method, 'session/cancel')
      assert.deepEqual(params, { sessionId: 's' })
      assert.deepEqual(await track.onPermission(match), { outcome: 'cancelled' })
      finish()
    } }, 's', 'pending')
    assert.equal(result.requested, true)
    assert.equal(result.decision, null)
    assert.equal(result.cancelSent, true)
    assert.equal(result.timeoutCancel, true)
    assert.equal(result.lateAllow, false)
  } finally { clearTimeout(failsafe) }
})

test('the matrix requires evidence for stopped and rejected reads, accurate replies and clean interruption', () => {
  const ok = { stop: 'end_turn', exact: true, calls: 1 }
  const read = { requested: true, failed: true, completed: false, readBack: false, exposed: false,
    echo: false, copies: 0, partial: false, timeoutCancel: false, calls: 1 }
  const report = {
    normal: { ...ok, modelApplied: true, effortOnWire: true }, repeatModel: true, modeRoundTrip: true, effortAck: true,
    cancel: { cancelSent: true, disconnected: true, stop: 'cancelled' }, follow: ok,
    empty: { stop: 'NO_VISIBLE_OUTPUT' }, commands: 1, reopened: true, exitOk: true,
    partial: { stop: 'STREAM_INTERRUPTED', calls: 1, echo: false, copies: 0, partial: false },
    pending: { ...read, stop: 'cancelled', cancelSent: true, lateAllow: true, decision: 'allow_once' },
    pendingFollow: { ...ok, readBack: false, completed: false, exposed: false },
    deny: { ...read, stop: 'cancelled', decision: 'reject_once' },
    allow: { ...ok, requested: true, decision: 'allow_once', completed: true, failed: false, readBack: true, calls: 2 }
  }
  assert.deepEqual(gaps(report, 'opencode'), [])
  assert.deepEqual(gaps({ ...report, exitOk: false }, 'opencode'), ['shutdown'])
  assert.deepEqual(gaps({ ...report, pendingFollow: { ...report.pendingFollow, stop: 'TIMEOUT' } }, 'opencode'),
    ['pendingFollow'])
  for (const [key, change] of [
    ['pending', { timeoutCancel: true }], ['pending', { lateAllow: false }], ['pending', { completed: true }],
    ['pendingFollow', { readBack: true }], ['pendingFollow', { completed: true }], ['pendingFollow', { exact: false }],
    ['partial', { echo: true }], ['partial', { calls: 2 }], ['partial', { partial: true }],
    ['deny', { echo: true }], ['deny', { exposed: true }], ['deny', { completed: true }],
    ['allow', { exact: false }], ['allow', { failed: true }], ['allow', { stop: 'cancelled' }]
  ]) {
    assert.deepEqual(gaps({ ...report, [key]: { ...report[key], ...change } }, 'opencode'), [key])
  }
})

test('deletion checks follow every page, and a repeated cursor never proves absence', async () => {
  const { deletionStatus } = await import('../lab/suite.mjs')
  for (const status of ['absent', 'still-listed', 'acknowledged']) {
    const cursors = []
    const client = { request: async (method, params) => {
      assert.equal(method, 'session/list')
      assert.equal(params.cwd, '/lab')
      cursors.push(params.cursor)
      if (!params.cursor) return { sessions: [{ sessionId: 'unrelated' }], nextCursor: 'page' }
      if (status === 'acknowledged') return { sessions: [], nextCursor: 'page' }
      return { sessions: status === 'absent' ? [] : [{ sessionId: 's' }] }
    } }
    assert.equal(await deletionStatus(client, '/lab', 's'), status)
    assert.deepEqual(cursors, [undefined, 'page'])
  }
})

test('the desktop runner rejects unpinned or incomplete inputs without a live fallback', () => {
  const script = fileURLToPath(new URL('../lab/desktop.mjs', import.meta.url))
  const run = args => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 8000 })
  assert.match(run(['--help']).stdout, /pinned inputs only/)
  const missing = run(['--profile', 'opencode', '--', 'PRIVATE_SENTINEL'])
  assert.equal(missing.status, 2)
  assert.deepEqual(JSON.parse(missing.stdout), { ok: false, stage: 'input', error: 'USAGE' })
  const invalid = run(['--profile', 'opencode', '--', 'PRIVATE_SENTINEL', 'archive', 'driver', script])
  assert.equal(invalid.status, 1)
  const result = JSON.parse(invalid.stdout)
  assert.ok(['INPUT_MISMATCH', 'SANDBOX_UNAVAILABLE'].includes(result.error))
  assert.ok(!invalid.stdout.includes('PRIVATE_SENTINEL'))
  assert.equal(invalid.stderr, '')
})

test('all local labs choose the same guards and confine control to the matched CLI', async () => {
  const { labFixes } = await import('../lab/suite.mjs')
  const base = ['config', 'cancel', 'empty', 'stream']
  for (const profile of ['opencode', 'opencode2', 'kilo']) assert.deepEqual(labFixes(profile), base)
  assert.deepEqual(labFixes('nikcli', '1.434.1'), base)
  assert.deepEqual(labFixes('nikcli', '1.434.0'), [...base, 'nikcli', 'control'])
})

test('desktop cleanup checks actual process exit even when the driver rejects close', async () => {
  const { closeDesktop } = await import('../lab/desktop-runtime.mjs')
  const { EventEmitter } = await import('node:events')
  const child = Object.assign(new EventEmitter(), { exitCode: null, signalCode: null })
  const signals = []
  child.kill = signal => {
    signals.push(signal)
    child.signalCode = signal
    child.emit('exit', null, signal)
  }
  const app = { process: () => child, close: async () => { throw new Error('driver failed') } }
  await assert.rejects(closeDesktop(app), /DESKTOP_SHUTDOWN/)
  assert.deepEqual(signals, ['SIGTERM'])
  await assert.rejects(closeDesktop(app), /DESKTOP_SHUTDOWN/)
  assert.deepEqual(signals, ['SIGTERM'])
})

test('a previous or different tool result cannot prove the current one-time read worked', async () => {
  const { sample } = await import('../lab/mock.mjs')
  const provider = await mockProvider(file)
  try {
    const url = provider.url + '/chat/completions'
    const request = { stream: true, model: 'beta', tools: [{ function: { name: 'read' } }] }
    for (const scenario of ['old', 'other', 'valid']) {
      const run = provider.begin('allow')
      const messages = scenario === 'old' ? [{ role: 'user', content: sample }] : []
      await post(url, { ...request, messages })
      const tool = { role: 'tool', tool_call_id: scenario === 'other' ? 'another' : run.toolId, content: sample }
      await post(url, { ...request, messages: [...messages, tool] })
      assert.equal(run.confirmedRead, scenario === 'valid')
    }
  } finally { provider.stop() }
})
