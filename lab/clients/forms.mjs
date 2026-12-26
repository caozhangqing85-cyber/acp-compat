// Opt-in form checks with two real caller-side approval interfaces. The
// decisions are scripted on synthetic data. No GUI clicks are simulated.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { parseArgs } from 'node:util'
import { isolatedEnv, unusedPort, restricted, withScratch } from '../../src/isolation.mjs'
import { capture, deadline, launch } from '../../src/process.mjs'
import { configure, mockProvider, sample, answer } from '../mock.mjs'
import { callers, directory, finalText, opencode, verify, versions } from './hosts.mjs'
import { formCase } from './form-case.mjs'
import { approvalTimeoutMs, pendingStop, turnTimeoutMs } from './form-interrupt.mjs'
import { command as approvedCommand, changed, formPlan, operations, validForm } from './form-schema.mjs'
import { hostMock, nonce, toolResult } from './model.mjs'
import { stage, portsReleased, runtimeSha256 } from './stage.mjs'

const write = (file, text) => writeFileSync(file, text, { mode: 0o600, flag: 'wx' })

async function codexForm(command, opts, { choices, query, receipt, job, stop }) {
  const proc = launch(command, opts)
  try {
    const send = msg => proc.child.stdin.write(JSON.stringify(msg) + '\n')
    const lines = createInterface({ input: proc.child.stdout })
    let threadId, turnId, pendingId, acknowledged = false, forms = 0, result = false
    const begin = (id, text) => send({ id, method: 'turn/start', params: { threadId, input: [{ type: 'text', text }] } })
    const collect = async () => {
      for await (const line of lines) {
        const { id, method, params, result: reply, error } = JSON.parse(line)
        if (error) throw new Error('RPC_ERROR')
        if (id === 1 && !method) {
          send({ method: 'initialized', params: {} })
          send({ id: 2, method: 'thread/start', params: { cwd: opts.cwd, ephemeral: true,
            modelProvider: 'looptest', model: 'gpt-5.4', approvalPolicy: 'on-request',
            approvalsReviewer: 'user', sandbox: 'read-only' } })
        } else if (id === 2 && !method) {
          threadId = reply.thread.id
          begin(3, query)
        } else if (id === 4 && !method) {
          acknowledged = true
        } else if ((id === 3 || id === 5) && !method) {
          turnId = reply.turn.id
        } else if (method === 'mcpServer/elicitation/request') {
          const choice = choices[forms++]
          const valid = choice && threadId && turnId && params.threadId === threadId && params.turnId === turnId &&
            params.serverName === 'acp_compat' && params.mode === 'form' &&
            validForm(choice.scenario, params.message, params.requestedSchema) &&
            job.pending(choice.scenario) && job.workspaceMatches(false)
          if (!valid) throw new Error('FORM_MISMATCH')
          if (stop) {
            pendingId = id
            send({ id: 4, method: 'turn/interrupt', params: { threadId, turnId } })
          } else send({ id, result: choice.decision === 'accept'
            ? { action: 'accept', content: { allow: true } } : { action: 'decline', content: null } })
        } else if (method && id !== undefined) throw new Error('UNEXPECTED_REQUEST')
        else if (method === 'item/completed' && params.item.type === 'agentMessage') result = params.item.text === receipt
        else if (method === 'turn/completed') {
          if (params.turn.id !== turnId) throw new Error('TURN_FAILED')
          if (stop && !stop.status.interrupted) {
            if (!acknowledged || pendingId === undefined || params.turn.status !== 'interrupted') throw new Error('TURN_FAILED')
            const fresh = await stop.afterStop(() => send({ id: pendingId, result: { action: 'accept', content: { allow: true } } }))
            begin(5, fresh)
            continue
          }
          if (params.turn.status !== 'completed') throw new Error('TURN_FAILED')
          return { result, forms, ...stop?.status }
        }
      }
      throw new Error('UNEXPECTED_EOF')
    }
    send({ id: 1, method: 'initialize', params: {
      clientInfo: { name: 'form_lab', version: '1.0.0' }, capabilities: { experimentalApi: true }
    } })
    const outcome = await deadline(collect(), 35000)
    proc.child.stdin.end()
    const exit = await deadline(proc.closed, 3500)
    if (exit.code !== 0) throw new Error('EXIT_FAILED')
    return outcome
  } finally { await proc.stop() }
}

function claudeHook(root, command, choices) {
  const hook = join(root, 'claude-form.mjs')
  const settings = join(root, 'hooks.json')
  copyFileSync(new URL('claude-form.mjs', import.meta.url), hook)
  copyFileSync(new URL('form-schema.mjs', import.meta.url), join(root, 'form-schema.mjs'))
  choices.forEach((choice, i) => write(join(root, 'form-choice-' + i), JSON.stringify(choice)))
  // --bare disables hooks. Only enable settings from this fresh profile.
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
  write(settings, JSON.stringify({ hooks: { Elicitation: [{ matcher: 'acp_compat',
    hooks: [{ type: 'command', command: quote(process.execPath) + ' ' + quote(hook) }] }] } }))
  const index = command.indexOf('--bare')
  if (index < 0) throw new Error('CLI_CHANGED')
  command.splice(index, 1, '--settings', settings, '--setting-sources', 'user', '--disable-slash-commands')
}

async function exercise(caller, decision, scenario) {
  const allow = decision === 'accept'
  const choices = formPlan(scenario, decision)
  const noForm = choices.length === 0
  return withScratch(async opts => {
    const { root, cwd, env } = opts
    stage(root)
    const home = directory(join(root, 'agent'))
    const project = directory(join(home, 'work'))
    const cfg = isolatedEnv(home)
    if (scenario === 'edit' && noForm) {
      // The read prerequisite is matched relative to this empty work tree.
      const init = await restricted(['/usr/bin/git', 'init', '--quiet', '--template=', '.'], root)
      await capture(init, { cwd: project, env: cfg, signal: opts.signal })
    }
    const job = formCase(project, scenario, noForm)
    const provider = await mockProvider(job.path)
    let actor
    try {
      configure(cfg, provider.url)
      delete cfg.KILO_CONFIG_CONTENT
      delete cfg.NIKCLI_CONFIG_CONTENT
      const config = JSON.parse(cfg.OPENCODE_CONFIG_CONTENT)
      config.permission = job.permission
      cfg.OPENCODE_CONFIG_CONTENT = JSON.stringify(config)
      const query = 'Perform one synthetic ' + scenario + ' operation. ' + nonce()
      const ports = []
      const stop = decision === 'interrupt' ? pendingStop(job, ports, query) : undefined
      const exec = provider.begin('form', { inspect: stop?.inspect ?? job.inspect })
      const receipt = 'VERIFIED_' + nonce()
      const id = (caller === 'claude' ? 'toolu_' : 'call_') + nonce()
      let sent = false, matched = false
      actor = await hostMock((messages, tools) => {
        if (!sent && JSON.stringify(messages).includes(query) && tools.has('acp_prompt')) {
          sent = true
          stop?.begin()
          return { id, ...tools.get('acp_prompt'), args: { prompt: query } }
        }
        if (stop) return stop.next(messages, tools, receipt)
        const text = JSON.stringify(toolResult(messages, id) ?? '')
        matched = sent && !text.includes(sample) && !text.includes(changed) &&
          text.includes(allow ? answer : 'PERMISSION_DENIED') && !text.includes(allow ? 'PERMISSION_DENIED' : answer)
        return { done: matched ? receipt : 'TEST_FAILED' }
      })
      const port = await unusedPort()
      let gate
      do { gate = await unusedPort() } while (gate === port)
      ports.push(port, gate)
      cfg.ACP_COMPAT_STREAM_PORT = String(gate)
      const observer = join(root, 'form-meter.mjs')
      copyFileSync(new URL('form-meter.mjs', import.meta.url), observer)
      cfg.NODE_OPTIONS = '--import=' + observer
      const snippet = await capture([process.execPath, join(root, 'bin', 'acp-compat'), 'config',
        '--client', caller, '--cwd', project, '--permission', scenario === 'read' ? 'ask' : 'ask-tools',
        ...(scenario === 'execute' ? ['--allow-command', approvedCommand] : []),
        ...(stop ? ['--approval-timeout-ms', String(approvalTimeoutMs)] : []),
        '--timeout-ms', String(turnTimeoutMs), '--', opencode, 'acp', '--hostname', '127.0.0.1', '--port', String(port)], opts)
      const args = callers[caller]({ root, cwd, env, url: actor.url, snippet, cfg, prompt: query, scenario: 'form' })
      if (caller === 'claude') claudeHook(root, args, choices)
      if (caller === 'zcode') write(join(root, 'ticket.json'), JSON.stringify({ tool: 'acp_prompt', args: { prompt: query } }))
      const cli = caller === 'codex' ? [args[0], 'app-server', '--listen', 'stdio://'] : args
      const command = await restricted(cli, root, { ports: [actor.port, provider.port, gate, port] })
      let outcome
      if (caller === 'codex') outcome = await codexForm(command, opts, { choices, query, receipt, job, stop })
      else {
        const result = finalText(caller, await capture(command, opts, 1024 * 1024, 45000)) === receipt
        if (caller === 'claude') {
          const file = join(root, 'form-events')
          const events = existsSync(file) ? readFileSync(file, 'utf8') : ''
          const used = choices.every((_, i) => !existsSync(join(root, 'form-choice-' + i)))
          outcome = { result, forms: events.length, valid: used && events === '1'.repeat(choices.length) }
        } else outcome = { result, valid: !existsSync(join(root, 'ticket.json')) }
      }
      const released = await portsReleased(ports)
      const events = readFileSync(join(root, 'observations'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      const messages = events.filter(m => !m.cancelled)
      if (stop) {
        Object.assign(outcome, { approvalTimeoutMs, turnTimeoutMs, cancelForwarded: events.some(m => m.cancelled) })
        matched = Object.values(stop.status).every(Boolean)
      }
      const [first, ...replies] = messages
      const expected = noForm
        ? replies.length === 0 && first.version === '2025-11-25' && !first.form
        : replies.length === choices.length && first.version === '2026-07-28' && first.form &&
          replies.every((msg, i) => msg.version === first.version && msg.form &&
            (stop ? !msg.retry && !msg.decision : msg.retry && msg.decision === choices[i].decision))
      if (scenario === 'edit') outcome.prerequisiteRead = noForm ? 'agent-policy' : 'form'
      const read = scenario === 'edit' || (scenario === 'read' && allow)
      const workspaceIntact = job.workspaceMatches(allow)
      const ok = expected && !first.retry && !first.decision && outcome.result && matched && sent && outcome.valid !== false &&
        (noForm || outcome.forms === choices.length) && job.requested() && job.valid() && job.confirmed() === allow &&
        exec.hasSample === read && job.readBack() === read && exec.calls === job.calls + Number(allow || !!stop) &&
        actor.count() === (stop ? 3 : 2) && released && workspaceIntact
      return { caller, scenario, decision, ok, ...outcome, protocol: first.version, formOffered: first.form,
        inputResumed: replies.some(msg => msg.retry), requested: job.requested(), effectConfirmed: job.confirmed(), workspaceIntact,
        sampleReachedModel: exec.hasSample, confirmedRead: job.readBack(),
        callerRequests: actor.count(), downstream: exec.calls, portsReleased: released }
    } finally { actor?.stop(); provider.stop() }
  })
}

async function main() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('MACOS_ARM64_REQUIRED')
  const str = { type: 'string' }
  const { values } = parseArgs({ options: { caller: str, scenario: str, interrupt: { type: 'boolean' } } })
  if (values.interrupt && (values.caller !== undefined || values.scenario !== undefined)) throw new Error('INVALID_SELECTION')
  const clients = values.interrupt ? ['codex'] : values.caller === undefined ? ['codex', 'claude', 'zcode'] : [values.caller]
  const scenarios = values.interrupt ? ['execute'] : values.scenario === undefined ? Object.keys(operations) : [values.scenario]
  if (!clients.every(name => Object.hasOwn(callers, name)) || !scenarios.every(name => Object.hasOwn(operations, name))) {
    throw new Error('INVALID_SELECTION')
  }
  const selected = Object.fromEntries([...clients, 'opencode'].map(id => [id, versions[id]]))
  for (const id of Object.keys(selected)) {
    try { await verify(id) } catch { throw new Error('CHECK_' + id.toUpperCase()) }
  }
  const runs = []
  for (const caller of clients) {
    for (const scenario of scenarios) {
      const decisions = values.interrupt ? ['interrupt'] : caller === 'zcode' ? ['no-form'] : ['decline', 'accept']
      for (const decision of decisions) {
        const result = await exercise(caller, decision, scenario)
        console.error(caller, scenario, decision, result.ok ? 'PASS' : 'FAIL')
        runs.push(result)
      }
    }
  }
  const ok = runs.every(r => r.ok)
  console.log(JSON.stringify({ ok, versions: selected, runtimeSha256, models: 'loopback fixtures',
    callerInput: 'scripted app-server response or hook, no GUI', runs }, null, 2))
  if (!ok) process.exitCode = 1
}

main().catch(error => {
  const allowed = ['RPC_ERROR', 'FORM_MISMATCH', 'UNEXPECTED_REQUEST', 'TURN_FAILED', 'UNEXPECTED_EOF', 'EXIT_FAILED', 'TIMEOUT']
  allowed.push('MISSED_APPROVAL_WINDOW', 'UNEXPECTED_EFFECT', 'CLEANUP_FAILED', 'INVALID_SELECTION', ...Object.keys(versions).map(name => 'CHECK_' + name.toUpperCase()))
  console.error(allowed.includes(error.message) ? error.message : 'LAB_FAILED')
  process.exitCode = 1
})
