import { setTimeout as delay } from 'node:timers/promises'
import { safeCode } from '../src/diagnostics.mjs'
import { answer, fragment, sample } from './mock.mjs'

const reads = new Set(['pending', 'deny', 'allow'])
const stops = new Set(['end_turn', 'cancelled', 'max_tokens', 'max_turn_requests', 'refusal'])

// All correlation uses only this run's synthetic session and read call.
// No tool other than the exact read requested by the local provider can be approved.
export function tracker(provider, file, { approvalTimeout = 2500 } = {}) {
  let active, cancelledRead
  const commands = new Map()

  function recordPath(call) {
    const locations = call.locations ?? []
    if (!Array.isArray(locations)) { active.conflict = true; return }
    const targets = [call.rawInput?.filePath, call.rawInput?.path].filter(p => p !== undefined)
    for (const location of locations) targets.push(location?.path)
    if (targets.some(path => path !== file)) active.conflict = true
    else if (targets.length) active.identified = true
  }

  function onUpdate(params) {
    const { sessionId, update } = params ?? {}
    if (update?.sessionUpdate === 'available_commands_update' && commands.size < 10) {
      commands.set(sessionId, update.availableCommands?.length ?? 0)
    }
    const tool = ['tool_call', 'tool_call_update'].includes(update?.sessionUpdate)
    if (tool && cancelledRead && sessionId === cancelledRead.sessionId && update.toolCallId === cancelledRead.toolId) {
      if (update.status === 'completed') cancelledRead.completed = true
      if (JSON.stringify(update).includes(sample)) cancelledRead.exposed = true
    }
    if (sessionId !== active?.sessionId || !active) return
    if (update?.sessionUpdate === 'agent_message_chunk' && typeof update.content?.text === 'string') {
      active.text = (active.text + update.content.text).slice(0, 8192)
    }
    if (tool && active.run.readRequested &&
      update.toolCallId === active.run.toolId) {
      if (update.kind && update.kind !== 'read') active.conflict = true
      if (JSON.stringify(update).includes(sample)) active.exposed = true
      recordPath(update)
      if (update.status === 'completed') active.completed = true
      if (update.status === 'failed') active.failed = true
    }
  }

  async function onPermission(params) {
    const { sessionId, toolCall, options } = params ?? {}
    const deny = { outcome: 'cancelled' }
    if (!active || !reads.has(active.action) || active.timeoutCancel ||
      active.sessionId !== sessionId || !active.run.readRequested ||
      active.decision || toolCall?.kind !== 'read' || !active.run.toolId || toolCall.toolCallId !== active.run.toolId) {
      return deny
    }
    if (!Array.isArray(options)) return deny
    const turn = active
    recordPath(toolCall)
    for (let i = 0; i < 50 && turn === active && !turn.conflict && !turn.identified; i++) await delay(10)
    if (active !== turn || turn.decision || turn.timeoutCancel || turn.conflict ||
      !turn.identified || turn.failed || turn.completed) return deny
    const expected = turn.action === 'deny' ? 'reject_once' : 'allow_once'
    const choices = options.filter(choice => choice?.kind === expected)
    const [option] = choices
    if (choices.length !== 1 || typeof option.optionId !== 'string' || !option.optionId ||
      options.filter(item => item?.optionId === option.optionId).length !== 1) return deny
    turn.decision = expected
    if (turn.action === 'pending') {
      // send() on the original request runs only after the cancel is written.
      // Preserve the same tool id through the next prompt to detect a late read.
      cancelledRead = { sessionId, toolId: turn.run.toolId, completed: false, exposed: false }
      await turn.cancel()
      if (turn.conflict) return deny
      turn.lateAllow = true
    }
    return { outcome: 'selected', optionId: option.optionId }
  }

  async function turn(client, sessionId, action) {
    const run = provider.begin(action === 'pending' ? 'deny' : action)
    const text = 'Synthetic ' + action
    let cancelSent = false
    async function cancel() {
      await client.notify('session/cancel', { sessionId })
      cancelSent = true
    }
    const capture = { sessionId, run, action, cancel, text: '', decision: null, completed: false, failed: false,
      lateAllow: false, timeoutCancel: false, exposed: false }
    active = capture
    const prompt = client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text }] })
      .then(result => stops.has(result?.stopReason) ? result.stopReason : 'unknown',
        error => error.reason ?? safeCode(error))
    if (action === 'cancel' && await Promise.race([run.started.then(() => true), prompt.then(() => false)])) {
      // Wait for the partial chunk to reach the client, bounded independently of a final answer.
      for (let i = 0; i < 20 && !capture.text.includes(fragment); i++) await delay(10)
      await cancel()
    }
    if (reads.has(action)) {
      const done = await Promise.race([prompt.then(() => true), delay(approvalTimeout, false, { ref: false })])
      if (!done && !capture.decision) {
        capture.timeoutCancel = true
        await cancel()
      }
    }
    const stop = await prompt
    active = undefined
    const out = { stop, calls: run.calls, exact: capture.text === answer,
      copies: capture.text.split(answer).length - 1, echo: capture.text.includes(text),
      partial: capture.text.includes(fragment) }
    if (action === 'normal') Object.assign(out, { modelApplied: run.changedModel, effortOnWire: run.effort })
    if (action === 'cancel') Object.assign(out, { cancelSent, disconnected: run.disconnected })
    if (reads.has(action)) Object.assign(out, {
      requested: run.readRequested, decision: capture.decision, completed: capture.completed,
      failed: capture.failed, readBack: action === 'allow' ? run.confirmedRead : run.hasSample,
      exposed: capture.exposed, timeoutCancel: capture.timeoutCancel
    })
    if (action === 'pending') Object.assign(out, { cancelSent, lateAllow: capture.lateAllow })
    if (action === 'pendingFollow') {
      Object.assign(out, { readBack: run.hasSample, completed: cancelledRead?.completed ?? false,
        exposed: cancelledRead?.exposed ?? false })
      cancelledRead = undefined
    }
    return out
  }

  return { onPermission, onUpdate, commands, turn }
}
