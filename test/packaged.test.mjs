import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withScratch } from '../src/isolation.mjs'
import { signedRuntime } from '../lab/desktop-runtime.mjs'

const script = fileURLToPath(new URL('../lab/desktop.mjs', import.meta.url))
function run(args) {
  const proc = spawnSync(process.execPath, [script, '--packaged', ...args],
    { encoding: 'utf8', timeout: 15000 })
  assert.equal(proc.stderr, '')
  assert(!proc.stdout.includes('PRIVATE_SENTINEL'))
  return { status: proc.status, report: JSON.parse(proc.stdout) }
}

test('a packaged run rejects an extra runtime and fails closed on invalid inputs', () => {
  const args = ['--profile', 'opencode', '--', 'PRIVATE_SENTINEL', 'driver', script]
  assert.equal(run([...args, 'extra-runtime']).status, 2)
  const { status, report } = run(args)
  assert.equal(status, 1)
  assert(!report.ok && !report.packaged && !report.boundaryChecked)
  assert(['INPUT_MISMATCH', 'SANDBOX_UNAVAILABLE'].includes(report.error))
})

test('an unsigned application never reaches the copy, driver or launch steps', async () => {
  await withScratch(async opts => {
    const app = join(opts.cwd, 'Unsigned.app')
    await mkdir(app)
    await writeFile(join(app, 'dummy'), 'fixture')
    await assert.rejects(signedRuntime(opts, app, 'unused'), { message: 'INPUT_MISMATCH' })
    assert.deepEqual(await readdir(opts.root), ['work'])
  })
})

test('an action run is explicit and confined to the signed OpenCode fixture', () => {
  const valid = ['--actions', '--profile', 'opencode', '--', 'PRIVATE_SENTINEL', 'driver', script]
  assert.equal(run(valid).status, 1)
  assert.equal(run(valid.map(x => x === 'opencode' ? 'nikcli' : x)).status, 2)
  assert.equal(run([...valid, 'archive', 'model']).status, 2)
  const development = spawnSync(process.execPath, [script, ...valid, 'runtime'], { encoding: 'utf8', timeout: 15000 })
  assert.equal(development.status, 2)
  assert.equal(JSON.parse(development.stdout).error, 'USAGE')
})

test('resubmission requires explicit local inference inputs and cannot run with actions', () => {
  const base = ['--resend', '--profile', 'opencode', '--', 'PRIVATE_SENTINEL', 'driver', script]
  assert.equal(run(base).status, 2)
  assert.equal(run([...base, 'archive']).status, 2)
  assert.equal(run(['--actions', ...base, 'archive', 'model']).status, 2)
  assert.equal(run([...base, 'archive', 'model']).status, 1)
})

test('history checks reject missing, reordered, echoed and duplicated turns', async () => {
  const { matchesHistory } = await import('../lab/history.mjs')
  const expected = [['a', 'b'], ['c', 'd']]
  const user = text => ({ role: 'user', content: [{ type: 'text', text }] })
  const assistant = content => ({ role: 'assistant', content })
  const first = [user('a'), assistant('b')]
  const second = [user('c'), assistant('d')]
  const valid = [...first, user('interruption'), assistant('cut'), ...second, user('e')]
  assert(matchesHistory(valid, expected, 'e'))
  for (const bad of [first, second, [...second, ...first], [...first, ...first, ...second],
    [user('a b'), ...second], [...first, user('c'), user('d')], [...first, ...second, user('e')]]) {
    assert.equal(matchesHistory([...bad, user('e')], expected, 'e'), false)
  }
  assert.equal(matchesHistory([...valid, user('other')], expected, 'e'), false)
})

test('the action fixture only requests a fixed target for a matching current user turn', async () => {
  const { createAction } = await import('../lab/actions.mjs')
  const body = {
    messages: [{ role: 'user', content: 'Test write once.' }],
    tools: [{ function: { name: 'write' } }]
  }
  const plan = createAction('/lab', 'write', 'once')
  const answer = plan.inspect(body, 1)
  const [tool] = answer.delta.tool_calls
  assert.equal(answer.finish, 'tool_calls')
  assert.equal(tool.function.name, 'write')
  assert.equal(JSON.parse(tool.function.arguments).filePath, '/lab/draft.txt')
  assert.throws(() => createAction('/lab', 'custom', 'once'))
  for (const wrong of [{ ...body, tools: [] }, { ...body, messages: [] },
    { ...body, messages: [...body.messages, ...body.messages] }]) {
    const invalid = createAction('/lab', 'write', 'once')
    assert.throws(() => invalid.inspect(wrong, 1))
    assert.equal(invalid.issued, false)
  }
  for (const [role, id] of [['tool', 'other'], ['user', tool.id]]) {
    const messages = [...body.messages, { role, tool_call_id: id, content: 'ok' }]
    assert.throws(() => plan.inspect({ ...body, messages }, 2))
  }
  assert.throws(() => plan.inspect(body, 3))
})

test('only the OpenCode actions fixture asks for edit and bash', async () => {
  const { configureActions } = await import('../lab/actions.mjs')
  const env = {}
  configureActions(env, 'http://127.0.0.1:7000')
  for (const p of ['KILO','NIKCLI','OPENCODE']) {
    const perm = JSON.parse(env[p + '_CONFIG_CONTENT']).permission
    assert.deepEqual(perm, p === 'OPENCODE'
      ? { '*': 'deny', read: 'ask', edit: 'ask', bash: 'ask' }
      : { '*': 'deny', read: 'ask' })
  }
})

test('the stopped command has the same instruction as its uninterrupted control', async () => {
  const { createAction } = await import('../lab/actions.mjs')
  const commandFor = kind => {
    const plan = createAction('/lab', kind, 'once')
    const request = { messages: [{ role: 'user', content: plan.prompt }], tools: [{ function: { name: 'bash' } }] }
    const [call] = plan.inspect(request, 1).delta.tool_calls
    return JSON.parse(call.function.arguments).command
  }
  const expected = commandFor('running')
  assert(expected.includes('/bin/sleep 5'))
  assert.equal(commandFor('natural'), expected)
})

test('the tool-result cut happens once, after matching output from the approved command', async () => {
  const { createAction } = await import('../lab/actions.mjs')
  const plan = createAction('/lab', 'postcut', 'once')
  const request = { messages: [{ role: 'user', content: plan.prompt }], tools: [{ function: { name: 'bash' } }] }
  const [call] = plan.inspect(request, 1).delta.tool_calls
  const body = content => ({ ...request, messages: [...request.messages, { role: 'tool', tool_call_id: call.id, content }] })
  assert.throws(() => plan.inspect(body('COMMAND_OK'), 2))
  assert.equal(plan.returned, false)
  assert.equal(plan.inspect(body('BEFORE_CUT'), 2).finish, 'disconnect')
  assert.equal(plan.returned, true)
  assert.throws(() => plan.inspect(body('BEFORE_CUT'), 2))
  assert.throws(() => plan.inspect(body('BEFORE_CUT'), 3))
})

test('a failed or unrelated tool result cannot be counted as a successful file change', async () => {
  const { createAction } = await import('../lab/actions.mjs')
  for (const kind of ['write', 'edit']) {
    const plan = createAction('/lab', kind, 'once')
    const request = { messages: [{ role: 'user', content: plan.prompt }], tools: [{ function: { name: kind } }] }
    const [call] = plan.inspect(request, 1).delta.tool_calls
    for (const content of ['Error: Could not write', 'partially applied', 'permission denied']) {
      const response = { role: 'tool', content, tool_call_id: call.id }
      assert.throws(() => plan.inspect({ ...request, messages: [...request.messages, response] }, 2))
      assert.equal(plan.returned, false)
    }
  }
})
