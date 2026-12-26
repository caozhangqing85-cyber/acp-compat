// Codex may resolve the host-side form without notifying the MCP server.
// Exercise a late answer before expiry, then wait for the abandoned turn
// to release the isolated ports before reusing this same app-server thread.
import { setTimeout as delay } from 'node:timers/promises'
import { matchesHistory } from '../history.mjs'
import { nonce, toolResult } from './model.mjs'
import { portsReleased } from './stage.mjs'

export const turnTimeoutMs = 30000
export const approvalTimeoutMs = 3500

export function pendingStop(job, ports, original) {
  const fresh = 'NEW_TASK_' + nonce()
  const answer = 'NEW_ANSWER_' + nonce()
  const id = 'call_' + nonce()
  let turnStart, toolStart, sent = false, received = false
  const status = { interrupted: false, lateAttempt: false, timeoutReleased: false, releasedBeforeTurnTimeout: false, recovered: false }

  async function afterStop(approve) {
    status.interrupted = true
    await delay(100)
    if (toolStart === undefined || performance.now() - toolStart >= approvalTimeoutMs || !job.workspaceMatches(false)) {
      throw new Error('MISSED_APPROVAL_WINDOW')
    }
    approve()
    status.lateAttempt = true
    await delay(200)
    if (!job.workspaceMatches(false)) throw new Error('UNEXPECTED_EFFECT')
    // Wait for both listeners, without reusing a pending session. The
    // command reached OpenCode after turnStart and before the form timer.
    const released = await portsReleased(ports) || await portsReleased(ports)
    const end = performance.now()
    status.timeoutReleased = released && end - toolStart >= approvalTimeoutMs
    status.releasedBeforeTurnTimeout = released && end - turnStart < turnTimeoutMs
    if (!released || !job.workspaceMatches(false)) throw new Error('CLEANUP_FAILED')
    return fresh
  }

  function next(messages, tools, receipt) {
    if (status.timeoutReleased && !sent && JSON.stringify(messages).includes(fresh) && tools.has('acp_prompt')) {
      sent = true
      return { id, ...tools.get('acp_prompt'), args: { prompt: fresh } }
    }
    status.recovered = received && JSON.stringify(toolResult(messages, id) ?? '').includes(answer)
    return { done: status.recovered ? receipt : 'TEST_FAILED' }
  }

  function inspect(body, n) {
    if (n === 1) toolStart = performance.now()
    if (n === 2 && sent && matchesHistory(body.messages, [], fresh) && !JSON.stringify(body.messages).includes(original)) {
      received = true
      return { delta: { content: answer }, finish: 'stop' }
    }
    return job.inspect(body, n)
  }
  return { begin: () => { turnStart = performance.now() }, afterStop, next, inspect, status }
}
