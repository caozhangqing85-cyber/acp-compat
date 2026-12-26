import assert from 'node:assert/strict'
import { lstat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { configure, fragment, sample } from './mock.mjs'
import { matchesHistory, messageText } from './history.mjs'

// The actions suite is reachable only through the signed, pinned OpenCode
// runner. This profile is never inherited by the regular bridge or CLI labs.
export function configureActions(env, url) {
  configure(env, url)
  const config = JSON.parse(env.OPENCODE_CONFIG_CONTENT)
  config.permission = { '*': 'deny', read: 'ask', edit: 'ask', bash: 'ask' }
  env.OPENCODE_CONFIG_CONTENT = JSON.stringify(config)
}

const edited = 'LAB_EDIT_OK_74'
const draft = 'FIRST_DRAFT\n'
const command = 'echo RUN >> command.txt && echo COMMAND_OK'
const longCommand = 'echo START >> started.txt && /bin/sleep 5 && echo END >> finished.txt && echo SLEEP_DONE'
const beforeCut = 'echo ONCE >> count.txt && echo BEFORE_CUT'
const fixed = {
  bash: { command, description: 'Add a test line' },
  running: { command: longCommand, description: 'Check command cancellation' },
  natural: { command: longCommand, description: 'Check command completion' },
  postcut: { command: beforeCut, description: 'Check tool result delivery' }
}

function instruction(cwd, kind, decision) {
  const again = decision === 'again'
  if (kind === 'read') return { filePath: join(cwd, 'sample.txt') }
  if (kind === 'write') return { filePath: join(cwd, 'draft.txt'), content: again ? 'NO_REPLACE\n' : draft }
  if (kind === 'edit') return { filePath: join(cwd, 'sample.txt'), oldString: again ? edited : sample,
    newString: again ? 'NO_CHANGE' : edited }
  assert(Object.hasOwn(fixed, kind))
  return fixed[kind]
}

export function createAction(cwd, kind, decision) {
  assert(['cancel', 'deny', 'once', 'again'].includes(decision))
  const args = instruction(cwd, kind, decision)
  const tool = Object.hasOwn(fixed, kind) ? 'bash' : kind
  const prompt = 'Test ' + kind + ' ' + decision + '.'
  const id = 'call_' + kind + '_' + decision
  const reply = 'RESULT_' + kind + '_' + decision
  const plan = {
    prompt, reply, target: args.command ?? args.filePath, issued: false, returned: false,
    inspect(body, calls) {
      const messages = body.messages
      const last = messages.at(-1)
      assert.equal(messages.filter(m => m.role === 'user' && messageText(m) === prompt).length, 1)
      if (calls === 1) {
        assert(!plan.issued && last.role === 'user' && messageText(last) === prompt)
        assert.equal(body.tools.filter(t => t.function?.name === tool).length, 1)
        if (kind === 'read' && decision !== 'again') assert(!JSON.stringify(messages).includes(sample))
        plan.issued = true
        return { delta: { tool_calls: [{ index: 0, id, type: 'function',
          function: { name: tool, arguments: JSON.stringify(args) } }] }, finish: 'tool_calls' }
      }
      assert(calls === 2 && plan.issued && !plan.returned && decision === 'once' && kind !== 'running')
      assert(last.role === 'tool' && last.tool_call_id === id)
      const result = messageText(last)
      assert(result.length > 0)
      if (kind === 'read') assert(result.includes(sample))
      if (kind === 'write') assert.equal(result, 'Wrote file successfully.')
      if (kind === 'edit') assert.equal(result, 'Edit applied successfully.')
      if (kind === 'bash') assert(result.includes('COMMAND_OK'))
      if (kind === 'natural') assert(result.includes('SLEEP_DONE'))
      if (kind === 'postcut') assert(result.includes('BEFORE_CUT'))
      plan.returned = true
      if (kind === 'postcut') return { delta: { content: fragment }, finish: 'disconnect' }
      return { delta: { content: reply }, finish: 'stop' }
    }
  }
  return plan
}

const files = ['sample.txt', 'draft.txt', 'command.txt', 'started.txt', 'finished.txt', 'count.txt']
async function snapshot(cwd) {
  const state = {}
  for (const name of files) {
    const path = join(cwd, name)
    const stat = await lstat(path, { bigint: true }).catch(error => {
      if (error.code !== 'ENOENT') throw error
    })
    if (stat) {
      assert(stat.isFile() && stat.nlink === 1n && stat.size < 2048n)
      state[name] = { content: await readFile(path, 'utf8'), changed: stat.ctimeNs }
    }
  }
  return state
}

function contents(state) {
  return Object.fromEntries(Object.entries(state).map(([key, value]) => [key, value.content]))
}

// Decisions are made exclusively by clicking the active native card. There
// is no programmatic bypass of the bridge or the agent's permission API.
export async function actionFlow({ page, cwd, send, stop, idle, card, text, editor, until, stage, report, provider }) {
  let baseline = await snapshot(cwd)
  const expected = { 'sample.txt': sample }
  assert.deepEqual(contents(baseline), expected)
  const evidence = []
  const history = []
  report.actions = evidence
  let sent = 0
  async function begin(plan) {
    stage(plan.prompt.replaceAll(' ', '-').toLowerCase().slice(0, -1))
    const run = provider.begin('planned', plan)
    await send(plan.prompt)
    sent++
    await until(() => run.calls > 0)
    const latest = async () => {
      const ui = await text()
      const index = ui.lastIndexOf(plan.prompt + '\n\n')
      return index < 0 ? '' : ui.slice(index + plan.prompt.length)
    }
    return { run, latest }
  }
  async function follow(label) {
    const prompt = 'Follow ' + label + '.'
    const reply = 'CHECK_' + label
    const { run, latest } = await begin({ prompt, inspect(body, n) {
      assert(n === 1 && matchesHistory(body.messages, history, prompt))
      if (label === 'cancelRead') assert(!JSON.stringify(body.messages).includes(sample))
      return { delta: { content: reply }, finish: 'stop' }
    } })
    await until(async () => await idle() && (await latest()).includes(reply))
    assert.equal((await latest()).split(reply).length, 2)
    assert.equal(run.calls, 1)
    assert.deepEqual(await snapshot(cwd), baseline)
    history.push([prompt, reply])
  }
  async function decide(kind, decision) {
    const plan = createAction(cwd, kind, decision)
    const { run, latest } = await begin(plan)
    assert(plan.issued)
    await card.waitFor()
    await until(async () => (await latest()).includes(plan.target))
    const allow = decision === 'once'
    const cancel = decision === 'cancel' || decision === 'again'
    const button = card.getByRole('button', { name: allow ? 'Allow once' : cancel ? 'Cancel' : 'Reject', exact: true })
    await button.waitFor()
    await delay(180)
    assert.equal(await card.count(), 1)
    assert((await latest()).includes(plan.target))
    assert.equal(run.calls, 1)
    assert.deepEqual(await snapshot(cwd), baseline)
    if (kind === 'read') assert(!(await latest()).includes(sample))
    const clicked = performance.now()
    await button.click()
    if (kind === 'running') {
      await until(async () => (await snapshot(cwd))['started.txt']?.content === 'START\n' && await stop.isVisible())
      const begin = performance.now()
      await stop.click()
      await until(async () => await idle() && (await latest()).includes('Interrupted'))
      report.runningStopMs = Math.round(performance.now() - begin)
      await delay(5500)
    } else {
      const pattern = cancel ? /Interrupted/ : !allow ? /You denied/ : kind === 'postcut'
        ? /The model stream was interrupted/ : new RegExp(plan.reply)
      await until(async () => await idle() && pattern.test(await latest()))
    }
    const result = await latest()
    if (cancel) assert(/cancelled/i.test(result))
    if (allow) assert(/You allowed/.test(result))
    if (kind === 'postcut') assert(/Failed/.test(result) && !result.includes(fragment))
    if (allow && !['running', 'postcut'].includes(kind)) assert.equal(result.split(plan.reply).length, 2)
    const returned = allow && kind !== 'running'
    assert.equal(plan.returned, returned)
    assert.equal(run.calls, returned ? 2 : 1)
    const after = await snapshot(cwd)
    if (!allow || kind === 'read') assert.deepEqual(after, baseline)
    else {
      if (kind === 'write') expected['draft.txt'] = draft
      if (kind === 'edit') expected['sample.txt'] = edited
      if (kind === 'bash') expected['command.txt'] = 'RUN\n'
      if (kind === 'running') expected['started.txt'] = 'START\n'
      if (kind === 'natural') {
        expected['started.txt'] = 'START\nSTART\n'
        expected['finished.txt'] = 'END\n'
        report.naturalMs = Math.round(performance.now() - clicked)
        assert(report.naturalMs >= 5000)
        assert(after['started.txt'].changed !== baseline['started.txt'].changed)
      }
      if (kind === 'postcut') expected['count.txt'] = 'ONCE\n'
      assert.deepEqual(contents(after), expected)
    }
    baseline = after
    evidence.push({ kind, decision, calls: run.calls, returned, diskChecked: true, unchangedUntilClick: true })
  }
  for (const kind of ['read', 'write', 'edit', 'bash']) {
    for (const decision of ['cancel', 'deny', 'once', 'again']) {
      await decide(kind, decision)
      if (kind === 'read' && decision === 'cancel') await follow('cancelRead')
    }
  }
  await decide('running', 'once')
  await follow('commandStop')
  await decide('natural', 'once')
  report.commandControl = { starts: 2, finishes: 1, stoppedRunCompleted: false }
  await decide('postcut', 'once')
  await follow('postcut')
  stage('actions-reload')
  const count = provider.total()
  await page.reload()
  await editor.waitFor()
  await until(async () => (await text()).includes('Follow postcut.') && await idle())
  assert.equal(count, provider.total())
  await follow('actionsReload')
  report.requests = provider.total()
  report.prompts = sent
  assert.equal(report.requests, sent + evidence.filter(row => row.returned).length)
  report.reloadWithoutReplay = true
  return { history, verifyDisk: async () => assert.deepEqual(await snapshot(cwd), baseline) }
}
