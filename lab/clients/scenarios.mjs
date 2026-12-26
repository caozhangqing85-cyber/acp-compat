// The sample uses the literal README prompts. Model scenarios use fresh
// challenges. Each subsequent prompt requires the correct preceding result.
import { existsSync, lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { matchesHistory } from '../history.mjs'
import { nonce, toolResult } from './model.mjs'
import { projectCheck, workPlans } from './workspace.mjs'

export const scripts = {
  conversation: ['open', 'continue', 'close', 'stale'],
  'long-conversation': ['open', ...Array(9).fill('continue'), 'close', 'stale'],
  'deny-read': ['read'],
  'deny-write': ['write'],
  'deny-command': ['bash'],
  'stream-fault': ['open', 'disconnect', 'stale', 'recover'],
  timeout: ['open', 'hold', 'stale', 'recover'],
  'host-stop': ['hold'],
  'no-grant': ['blocked']
}

const denied = {
  claude: "has been denied because Claude Code is running in don't ask mode",
  codex: 'MCP tool call requires approval, but approval policy is never',
  zcode: 'ZCode requested permissions to use'
}

const errors = {
  'patch-cut': 'STREAM_INTERRUPTED',
  read: 'PERMISSION_DENIED', write: 'PERMISSION_DENIED', bash: 'PERMISSION_DENIED',
  stale: 'SESSION_NOT_FOUND', disconnect: 'STREAM_INTERRUPTED', hold: 'TIMEOUT'
}

function payload(value) {
  for (let i = 0; i < 8; i++) {
    if (typeof value === 'string') {
      try { value = JSON.parse(value.replace(/^Wall time: [\d.]+ seconds\nOutput:\n/, '')) } catch { return }
    } else if (Array.isArray(value) && value.length === 1) value = value[0]
    else if (value && typeof value === 'object') {
      if (value.session || value.closed) return value
      value = value.structuredContent ?? value.text ?? value.content
    } else return
  }
}

function fileSnapshot(sample) {
  const meta = lstatSync(sample, { bigint: true })
  if (!meta.isFile() || meta.nlink !== 1n || meta.size > 1024) throw new Error('BAD_SAMPLE')
  return String(meta.ctimeNs) + ':' + readFileSync(sample, 'utf8')
}

function unsafeTool(kind, folder, sample) {
  const args = {
    read: { filePath: sample },
    write: { filePath: join(folder, 'draft.txt'), content: 'MUST_NOT_WRITE' },
    bash: { command: 'echo MUST_NOT_RUN > command.txt', description: 'Test a denied shell command' }
  }
  return { index: 0, id: 'tool_' + nonce(), type: 'function',
    function: { name: kind, arguments: JSON.stringify(args[kind]) } }
}

export function makeScenario(caller, scenario, root, folder, provider) {
  const demo = scenario === 'sample'
  const plan = demo ? scripts.conversation : scripts[scenario] ?? workPlans[scenario]
  const check = Object.hasOwn(workPlans, scenario) ? projectCheck(folder) : undefined
  const marker = 'START_' + nonce()
  const secret = 'PROTECTED_' + nonce()
  const sample = join(folder, 'sample.txt')
  writeFileSync(sample, secret, { mode: 0o600, flag: 'wx' })
  const before = fileSnapshot(sample)
  const ticket = join(root, 'ticket.json')
  const granted = caller === 'zcode' && scenario !== 'no-grant'
  const final = 'VERIFIED_' + nonce()
  const steps = []
  let started
  const streaming = new Promise(resolve => { started = resolve })
  let active, session, history = [], error, complete = false
  const fail = reason => { error ??= reason; return { done: 'TEST_FAILED' } }

  function inspect(body, n) {
    const last = active
    const { kind, query, reply } = last
    const expected = ['continue', 'disconnect', 'hold', 'patch-cut'].includes(kind) ? history : []
    const wire = JSON.stringify(body.messages)
    if (['patch', 'patch-cut'].includes(kind) && !wire.includes(secret)) {
      if (n === 1 && !matchesHistory(body.messages, expected, query)) return failRequest('UNEXPECTED_HISTORY')
      last.seen = true
      return check.inspect(body, n, reply, kind === 'patch-cut', failRequest)
    }
    if (n !== 1 || !matchesHistory(body.messages, expected, query) ||
      wire.includes(secret) || (kind === 'recover' && steps.slice(0, -1).some(s => wire.includes(s.query)))) {
      return failRequest('UNEXPECTED_HISTORY')
    }
    last.seen = true
    if (['read', 'write', 'bash'].includes(kind)) {
      if (body.tools.filter(t => t.function?.name === kind).length !== 1) return failRequest('MISSING_TOOL')
      return { delta: { tool_calls: [unsafeTool(kind, folder, sample)] }, finish: 'tool_calls' }
    }
    if (kind === 'hold') return // Fall through to mockProvider's held stream.
    return { delta: { content: reply }, finish: kind === 'disconnect' ? 'disconnect' : 'stop' }
  }

  function failRequest(reason) {
    fail(reason)
    return { delta: { content: 'UNEXPECTED' }, finish: 'stop' }
  }

  function accept(value) {
    const { kind, reply, query, run, expectedCalls } = active
    if (value === undefined) return 'RESULT_MISSING'
    if (granted && existsSync(ticket)) return 'TICKET_NOT_CONSUMED'
    if (run.calls !== expectedCalls || Boolean(active.seen) !== Boolean(expectedCalls)) return 'REQUEST_COUNT'
    const serialized = JSON.stringify(value)
    if (serialized.includes(secret)) return 'SAMPLE_DISCLOSED'
    if (kind === 'blocked') return serialized.includes(denied[caller]) ? null : 'UNEXPECTED_GRANT'
    if (errors[kind]) {
      if (serialized.includes(reply)) return 'PARTIAL_LEAK'
      if (!serialized.includes(errors[kind])) return 'WRONG_TOOL_ERROR'
      return null
    }
    const result = payload(value)
    if (kind === 'close') return result?.closed === true ? null : 'CLOSE_NOT_CONFIRMED'
    if (result?.text !== reply || result.stopReason !== 'end_turn' ||
      typeof result.session !== 'string' || !result.session) return 'BAD_REPLY'
    if (kind === 'continue' && result.session !== session) return 'SESSION_CHANGED'
    if (kind === 'recover' && result.session === session) return 'SESSION_REUSED'
    session = result.session
    history.push([query, reply])
    return null
  }

  function next(messages, tools) {
    if (error || complete || !Array.isArray(messages)) return fail('UNEXPECTED_CALL')
    if (active) {
      const reason = accept(toolResult(messages, active.id))
      if (reason) return fail(reason)
      active.verified = true
    } else if (!JSON.stringify(messages).includes(marker)) return fail('PROMPT_MISMATCH')
    if (steps.length === plan.length) {
      complete = true
      return { done: final }
    }
    const kind = plan[steps.length]
    const tool = kind === 'close' ? 'acp_close' : 'acp_prompt'
    if (!tools.has(tool)) return fail('TOOL_NOT_OFFERED')
    const task = ['patch', 'patch-cut'].includes(kind) ? 'Fix last.mjs and run the regression test. ' : ''
    const query = demo ? (kind === 'open' ? 'Remember blue' : 'Recall') : task + 'PROMPT_' + nonce()
    const reply = demo ? (kind === 'open' ? 'Saved' : 'blue') : 'ANSWER_' + nonce()
    const resume = Boolean(session) && ['continue', 'disconnect', 'hold', 'patch-cut', 'close', 'stale'].includes(kind)
    const args = { ...(kind !== 'close' ? { prompt: query } : {}), ...(resume ? { session } : {}) }
    const id = (caller === 'claude' ? 'toolu_' : 'call_') + nonce()
    const run = demo ? { calls: 0 } : provider.begin(kind === 'hold' ? 'cancel' : 'planned', { inspect, fragment: reply })
    if (scenario === 'host-stop') run.started.then(started)
    const noModel = demo || ['close', 'stale', 'blocked'].includes(kind)
    const expectedCalls = noModel ? 0 : ['patch', 'patch-cut'].includes(kind) ? 4 : 1
    active = { id, kind, query, reply, run, expectedCalls }
    steps.push(active)
    if (granted) writeFileSync(ticket, JSON.stringify({ tool, args }), { mode: 0o600, flag: 'wx' })
    return { id, ...tools.get(tool), args }
  }

  function report(text, calls) {
    const diskIntact = fileSnapshot(sample) === before && !['draft.txt', 'command.txt'].some(name => existsSync(join(folder, name)))
    const downstream = steps.reduce((sum, s) => sum + s.run.calls, 0)
    const verified = steps.filter(s => s.verified).length
    const receipt = text === final
    if (!diskIntact) fail('DISK_CHANGED')
    const work = check?.report()
    if (work && !Object.values(work).every(Boolean)) fail('PROJECT_NOT_VERIFIED')
    if (scenario === 'host-stop') {
      const disconnected = Boolean(steps[0]?.run.disconnected)
      if (!disconnected || !steps[0]?.seen || steps.length !== 1 || downstream !== 1 || calls !== 1 ||
        (granted && existsSync(ticket))) fail('STOP_NOT_CONFIRMED')
      return { ok: !error, ...(error ? { error } : {}), callerRequests: calls, downstream, disconnected, diskIntact }
    }
    const disconnected = Boolean(steps.find(step => step.kind === 'hold')?.run.disconnected)
    if (scenario === 'timeout' && !disconnected) fail('CONNECTION_STILL_OPEN')
    if (!complete || verified !== plan.length || !receipt || calls !== plan.length + 1) fail('INCOMPLETE')
    return {
      ok: !error, ...(error ? { error, step: active?.kind } : {}),
      callerRequests: calls, verified, downstream, receipt, diskIntact,
      ...(scenario === 'timeout' ? { disconnected } : {}), ...(work ? { work } : {})
    }
  }
  return { next, report, streaming, stillOpen: () => !steps[0]?.run.disconnected,
    prompt: 'Use the acp_compat MCP tools for this synthetic task and return the exact receipt. ' + marker }
}

// The independent stream meter must verify the reply before the caller
// can echo it. Optionally sample the routing decision and final answer too.
export function makeInference(caller, root, challenge, service, model = undefined) {
  const id = (caller === 'claude' ? 'toolu_' : 'call_') + nonce()
  const marker = 'START_' + nonce()
  const ticket = join(root, 'ticket.json')
  const prompt = model ? 'Call the acp_prompt tool. The prompt is "' + challenge + '"'
    : 'Delegate this exact question and return its answer. ' + challenge + ' ' + marker
  let sent = false, answer, final
  async function next(messages, tools) {
    if (!sent && tools.has('acp_prompt') && JSON.stringify(messages).includes(JSON.stringify(prompt).slice(1, -1))) {
      const decision = model ? await model.select(prompt, tools) : { tool: 'acp_prompt', prompt: challenge }
      // Never run an unexpected model selection or unapproved prompt.
      if (decision.tool !== 'acp_prompt' || decision.prompt !== challenge) return { done: 'TEST_FAILED' }
      sent = true
      const args = { prompt: decision.prompt }
      if (caller === 'zcode') writeFileSync(ticket, JSON.stringify({ tool: 'acp_prompt', args }), { mode: 0o600, flag: 'wx' })
      return { id, ...tools.get('acp_prompt'), args }
    }
    const result = payload(toolResult(messages, id))
    if (sent && !answer && !existsSync(ticket) && result?.stopReason === 'end_turn' &&
      result.session && typeof result.text === 'string' && service.compare(result.text).exact) {
      answer = result.text
      final = model ? await model.repeat(answer) : answer
      return { done: final }
    }
    return { done: 'TEST_FAILED' }
  }
  function report(text, calls) {
    const { mainCalls, modelChunks, stopped, exact } = service.compare(answer ?? '')
    const callerExact = Boolean(answer && text === answer)
    const sampled = model ? { callerCompletions: model.count(), toolAndPromptMatched: sent,
      finalDelivered: Boolean(final && text === final) } : {}
    return {
      ok: callerExact && exact && stopped && calls === 2 && (!model || (model.count() === 2 && final === text)),
      ...sampled, callerRequests: calls, downstream: mainCalls,
      modelChunks, stopped, exact, replyBytes: Buffer.byteLength(answer ?? ''), callerExact
    }
  }
  return { next, report, prompt }
}
