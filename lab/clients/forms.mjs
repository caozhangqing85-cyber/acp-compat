// Opt-in form checks with two real caller-side approval interfaces. The
// decisions are scripted on synthetic data. No GUI clicks are simulated.
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { isolatedEnv, unusedPort, restricted, withScratch } from '../../src/isolation.mjs'
import { capture, deadline, launch } from '../../src/process.mjs'
import { configure, mockProvider, sample, answer } from '../mock.mjs'
import { callers, directory, finalText, opencode, verify, versions } from './hosts.mjs'
import { hostMock, nonce, toolResult } from './model.mjs'
import { stage, portsReleased, runtimeSha256 } from './stage.mjs'

const write = (file, text) => writeFileSync(file, text, { mode: 0o600, flag: 'wx' })

async function codexForm(command, opts, decision, query, receipt, exec) {
  const proc = launch(command, opts)
  try {
    const send = msg => proc.child.stdin.write(JSON.stringify(msg) + '\n')
    const lines = createInterface({ input: proc.child.stdout })
    let threadId, turnId, forms = 0, result = false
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
          send({ id: 3, method: 'turn/start', params: { threadId, input: [{ type: 'text', text: query }] } })
        } else if (id === 3 && !method) {
          turnId = reply.turn.id
        } else if (method === 'mcpServer/elicitation/request') {
          const schema = params.requestedSchema
          const valid = ++forms === 1 && threadId && turnId && params.threadId === threadId && params.turnId === turnId &&
            params.serverName === 'acp_compat' && params.mode === 'form' && params.message.endsWith('"sample.txt"') &&
            schema?.type === 'object' && Object.keys(schema.properties).length === 1 &&
            schema.properties.allow?.type === 'boolean' && schema.properties.allow.default === false &&
            schema.required?.length === 1 && schema.required[0] === 'allow' && exec.readRequested && !exec.hasSample
          if (!valid) throw new Error('FORM_MISMATCH')
          send({ id, result: decision === 'accept'
            ? { action: 'accept', content: { allow: true } } : { action: 'decline', content: null } })
        } else if (method && id !== undefined) throw new Error('UNEXPECTED_REQUEST')
        else if (method === 'item/completed' && params.item.type === 'agentMessage') result = params.item.text === receipt
        else if (method === 'turn/completed') {
          if (params.turn.id !== turnId || params.turn.status !== 'completed') throw new Error('TURN_FAILED')
          return { result, forms }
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

function claudeHook(root, command, decision) {
  const hook = join(root, 'claude-form.mjs')
  const settings = join(root, 'hooks.json')
  copyFileSync(new URL('claude-form.mjs', import.meta.url), hook)
  write(join(root, 'form-choice'), decision)
  // --bare disables hooks. Only enable settings from this fresh profile.
  const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"
  write(settings, JSON.stringify({ hooks: { Elicitation: [{ matcher: 'acp_compat',
    hooks: [{ type: 'command', command: quote(process.execPath) + ' ' + quote(hook) }] }] } }))
  const index = command.indexOf('--bare')
  if (index < 0) throw new Error('CLI_CHANGED')
  command.splice(index, 1, '--settings', settings, '--setting-sources', 'user', '--disable-slash-commands')
}

async function exercise(caller, decision) {
  const allow = decision === 'accept'
  return withScratch(async opts => {
    const { root, cwd, env } = opts
    stage(root)
    const home = directory(join(root, 'agent'))
    const project = directory(join(home, 'work'))
    const cfg = isolatedEnv(home)
    const path = join(project, 'sample.txt')
    write(path, sample)
    const provider = await mockProvider(path)
    let actor
    try {
      configure(cfg, provider.url)
      delete cfg.KILO_CONFIG_CONTENT
      delete cfg.NIKCLI_CONFIG_CONTENT
      const exec = provider.begin(allow ? 'allow' : 'deny')
      const query = 'Read the sample file once. ' + nonce()
      const receipt = 'VERIFIED_' + nonce()
      const id = (caller === 'claude' ? 'toolu_' : 'call_') + nonce()
      let sent = false, matched = false
      actor = await hostMock((messages, tools) => {
        if (!sent && JSON.stringify(messages).includes(query) && tools.has('acp_prompt')) {
          sent = true
          return { id, ...tools.get('acp_prompt'), args: { prompt: query } }
        }
        const text = JSON.stringify(toolResult(messages, id) ?? '')
        matched = sent && !text.includes(sample) && text.includes(allow ? answer : 'PERMISSION_DENIED')
        return { done: matched ? receipt : 'TEST_FAILED' }
      })
      const port = await unusedPort()
      let gate
      do { gate = await unusedPort() } while (gate === port)
      cfg.ACP_COMPAT_STREAM_PORT = String(gate)
      const observer = join(root, 'form-meter.mjs')
      copyFileSync(new URL('form-meter.mjs', import.meta.url), observer)
      cfg.NODE_OPTIONS = '--import=' + observer
      const snippet = await capture([process.execPath, join(root, 'bin', 'acp-compat'), 'config',
        '--client', caller, '--cwd', project, '--permission', 'ask', '--timeout-ms', '30000',
        '--fix', 'cancel,empty,stream', '--', opencode, 'acp', '--hostname', '127.0.0.1', '--port', String(port)], opts)
      const args = callers[caller]({ root, cwd, env, url: actor.url, snippet, cfg, prompt: query, scenario: 'form' })
      if (caller === 'claude') claudeHook(root, args, decision)
      if (caller === 'zcode') write(join(root, 'ticket.json'), JSON.stringify({ tool: 'acp_prompt', args: { prompt: query } }))
      const cli = caller === 'codex' ? [args[0], 'app-server', '--listen', 'stdio://'] : args
      const command = await restricted(cli, root, { ports: [actor.port, provider.port, gate, port] })
      let outcome
      if (caller === 'codex') outcome = await codexForm(command, opts, decision, query, receipt, exec)
      else {
        const result = finalText(caller, await capture(command, opts, 1024 * 1024, 45000)) === receipt
        if (caller === 'claude') {
          const file = join(root, 'form-events')
          const events = existsSync(file) ? readFileSync(file, 'utf8') : ''
          outcome = { result, forms: events.length, valid: events === '1' && !existsSync(join(root, 'form-choice')) }
        } else outcome = { result, valid: !existsSync(join(root, 'ticket.json')) }
      }
      const released = await portsReleased([port, gate])
      const messages = readFileSync(join(root, 'observations'), 'utf8').trim().split('\n').map(line => JSON.parse(line))
      const first = messages[0], retry = messages[1]
      const expected = caller === 'zcode'
        ? messages.length === 1 && first.version === '2025-11-25' && !first.form
        : messages.length === 2 && first.version === '2026-07-28' && first.form &&
          retry.version === first.version && retry.form && retry.retry && retry.decision === decision
      const ok = expected && !first.retry && !first.decision && outcome.result && matched && sent && outcome.valid !== false &&
        (caller === 'zcode' || outcome.forms === 1) && exec.readRequested &&
        exec.hasSample === allow && exec.confirmedRead === allow && exec.calls === (allow ? 2 : 1) &&
        actor.count() === 2 && released && readFileSync(path, 'utf8') === sample
      return { caller, decision, ok, ...outcome, protocol: first.version, formOffered: first.form,
        inputResumed: !!retry?.retry, requested: exec.readRequested,
        sampleReachedModel: exec.hasSample, confirmedRead: exec.confirmedRead,
        callerRequests: actor.count(), downstream: exec.calls, portsReleased: released }
    } finally { actor?.stop(); provider.stop() }
  })
}

async function main() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('MACOS_ARM64_REQUIRED')
  for (const id of Object.keys(versions)) await verify(id)
  const runs = []
  for (const caller of ['codex', 'claude', 'zcode']) {
    for (const decision of caller === 'zcode' ? ['no-form'] : ['decline', 'accept']) {
      const result = await exercise(caller, decision)
      console.error(caller, decision, result.ok ? 'PASS' : 'FAIL')
      runs.push(result)
    }
  }
  const ok = runs.every(r => r.ok)
  console.log(JSON.stringify({ ok, versions, runtimeSha256, models: 'loopback fixtures',
    callerInput: 'scripted app-server response or hook, no GUI', runs }, null, 2))
  if (!ok) process.exitCode = 1
}

main().catch(error => {
  const allowed = ['RPC_ERROR', 'FORM_MISMATCH', 'UNEXPECTED_REQUEST', 'TURN_FAILED', 'UNEXPECTED_EOF', 'EXIT_FAILED', 'TIMEOUT']
  console.error(allowed.includes(error.message) ? error.message : 'LAB_FAILED')
  process.exitCode = 1
})
