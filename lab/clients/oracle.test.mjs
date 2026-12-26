import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { withScratch } from '../../src/isolation.mjs'
import { finalText } from './hosts.mjs'
import { toolResult } from './model.mjs'
import { makeInference, makeScenario } from './scenarios.mjs'
import { workspaceGrants } from './workspace.mjs'

test('receipts must be returned by the specific tool call, never by text or a duplicate', () => {
  const id = 'example'
  const data = [
    { role: 'assistant', content: 'answer' },
    { role: 'user', content: [{ type: 'text', text: 'answer' }] },
    { role: 'tool', tool_call_id: 'other', content: 'answer' }
  ]
  assert.equal(toolResult(data, id), undefined)
  const matches = [
    { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content: 'answer' }] },
    { role: 'tool', tool_call_id: id, content: 'answer' },
    { type: 'function_call_output', call_id: id, output: 'answer' }
  ]
  for (const match of matches) assert.equal(toolResult([...data, match], id), 'answer')
  assert.equal(toolResult([...data, ...matches], id), undefined)
})

test('final answer must appear in the CLI-specific output field', () => {
  const item = { type: 'item.completed', item: { type: 'agent_message', text: 'answer' } }
  const wire = JSON.stringify(item)
  assert.equal(finalText('codex', wire), 'answer')
  assert.equal(finalText('codex', wire + '\n' + wire), null)
  assert.equal(finalText('claude', '{"type":"result","is_error":true,"result":"answer"}'), null)
  assert.equal(finalText('claude', '{"type":"result","result":"answer"}'), 'answer')
  assert.equal(finalText('zcode', '{"trace":"answer","response":"other"}'), 'other')
})

test('a matching MCP response without an observed downstream request cannot pass', async () => {
  await withScratch(({ root }) => {
    const suite = makeScenario('codex', 'deny-write', root, join(root, 'work'), { begin: () => ({ calls: 0 }) })
    const tools = new Map([['acp_prompt', { name: 'acp_prompt' }]])
    const call = suite.next([{ role: 'user', content: suite.prompt }], tools)
    const reply = suite.next([{ type: 'function_call_output', call_id: call.id, output: 'PERMISSION_DENIED' }], tools)
    assert.equal(reply.done, 'TEST_FAILED')
    assert.equal(suite.report('TEST_FAILED', 2).error, 'REQUEST_COUNT')
  })
})

test('ten prompt turns require one handle and the exact original, middle and recent history', async () => {
  for (const fault of ['none', 'lost-first', 'lost-middle', 'duplicate-last', 'changed-session']) {
    await withScratch(({ root, cwd }) => {
      let run
      const provider = { begin: (_, plan) => (run = { ...plan, calls: 0 }) }
      const suite = makeScenario('codex', 'long-conversation', root, cwd, provider)
      const tools = new Map(['acp_prompt', 'acp_close'].map(name => [name, { name }]))
      const messages = []
      let step = suite.next([{ role: 'user', content: suite.prompt }], tools)
      const respond = output => {
        step = suite.next([{ type: 'function_call_output', call_id: step.id, output }], tools)
      }
      for (let i = 0; i < 10; i++) {
        assert.equal(step.name, 'acp_prompt')
        assert.equal(step.args.session, i === 0 ? undefined : 'current')
        if (i === 9) {
          if (fault === 'lost-first') messages.splice(0, 2)
          if (fault === 'lost-middle') messages.splice(8, 2)
          if (fault === 'duplicate-last') messages.push(...messages.slice(-2))
        }
        messages.push({ role: 'user', content: step.args.prompt })
        const text = run.inspect({ messages }, ++run.calls).delta.content
        messages.push({ role: 'assistant', content: text })
        const session = i === 9 && fault === 'changed-session' ? 'other' : 'current'
        respond({ session, text, stopReason: 'end_turn' })
      }
      if (fault !== 'none') {
        assert.equal(step.done, 'TEST_FAILED')
        assert.equal(suite.report(step.done, 11).error,
          fault === 'changed-session' ? 'SESSION_CHANGED' : 'UNEXPECTED_HISTORY')
        return
      }
      assert.equal(step.name, 'acp_close')
      assert.equal(step.args.session, 'current')
      respond({ closed: true })
      assert.equal(step.name, 'acp_prompt')
      assert.equal(step.args.session, 'current')
      respond('SESSION_NOT_FOUND')
      const report = suite.report(step.done, 13)
      assert.ok(report.ok)
      assert.equal(report.verified, 12)
      assert.equal(report.downstream, 10)
    })
  }
})

test('workspace grants cover only the synthetic source and the fixed check', () => {
  const file = { '*': 'deny', 'last.mjs': 'allow' }
  assert.deepEqual(workspaceGrants(), {
    '*': 'deny', read: file, edit: file, bash: { '*': 'deny', 'node verify.mjs': 'allow' }
  })
})

test('the local caller must select the exact tool and challenge, and return an unchanged answer', async () => {
  await withScratch(async ({ root }) => {
    const tools = new Map([['acp_prompt', { name: 'acp_prompt' }]])
    const service = { compare: text => ({ exact: text === 'reply', stopped: true, mainCalls: 1, modelChunks: 1 }) }
    const model = { count: () => 2, repeat: async text => JSON.stringify(text) }
    for (const decision of [
      { tool: 'acp_close', prompt: 'question' },
      { tool: 'acp_prompt', prompt: 'changed' },
      { tool: 'acp_prompt', prompt: 'question' }
    ]) {
      const check = makeInference('codex', root, 'question', service, { ...model, select: async () => decision })
      const call = await check.next([{ role: 'user', content: check.prompt }], tools)
      if (decision.tool !== 'acp_prompt' || decision.prompt !== 'question') {
        assert.deepEqual(call, { done: 'TEST_FAILED' })
        assert.equal(check.report('TEST_FAILED', 1).ok, false)
        continue
      }
      assert.equal(call.name, 'acp_prompt')
      const result = { text: 'reply', stopReason: 'end_turn', session: 'sample' }
      const end = await check.next([{ type: 'function_call_output', call_id: call.id, output: result }], tools)
      assert.equal(end.done, '"reply"')
      assert.equal(check.report(end.done, 2).ok, false)
      assert.equal(check.report('reply', 2).ok, false)
    }
  })
})

test('sample runner documents its limits and rejects unknown selections before starting clients', () => {
  const script = fileURLToPath(new URL('./sample.mjs', import.meta.url))
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 5000 })
  const help = run('--help')
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--caller claude\|codex\|zcode/)
  assert.match(help.stdout, /macOS/)
  assert.equal(help.stderr, '')
  for (const args of [['--caller'], ['--caller', 'constructor'], ['--caller', 'private-value'],
    ['--caller', 'codex', '--caller', 'claude'], ['--wrong'], ['--help', 'extra']]) {
    const result = run(...args)
    assert.equal(result.status, 2)
    assert.match(result.stderr, /USAGE/)
    assert.doesNotMatch(result.stderr, /private-value/)
    assert.equal(result.stdout, '')
  }
})
