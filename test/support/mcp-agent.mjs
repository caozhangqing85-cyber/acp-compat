// A private test peer launched by mcp-sessions.test.mjs in a disposable cwd.
import { appendFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const send = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')
const record = event => appendFileSync('events', JSON.stringify({ pid: process.pid, event }) + '\n')
const update = (text, type = 'agent_message_chunk', sessionId = 'private-session') =>
  send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: type, content: { type: 'text', text } } } })
let round = 0
let pending
let repeat = false
function requestRead(toolCallId) {
  send({ id: 'request', method: 'session/request_permission', params: {
    sessionId: 'private-session', toolCall: { toolCallId, kind: 'read' },
    options: [{ optionId: 'yes', kind: 'allow_once' }, { optionId: 'no', kind: 'reject_once' }]
  } })
  send({ method: 'session/update', params: { sessionId: 'private-session', update: {
    sessionUpdate: 'tool_call_update', toolCallId, kind: 'read', locations: [{ path: 'sample.txt' }]
  } } })
}
for await (const line of createInterface({ input: process.stdin })) {
  const { method, id, params, result } = JSON.parse(line)
  const reply = data => send({ id, result: data })
  if (method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: {} })
  if (method === 'session/new') reply({ sessionId: 'private-session' })
  if (method === 'session/cancel') {
    record('cancel')
    if (pending !== undefined) send({ id: pending, result: { stopReason: 'cancelled' } })
    pending = undefined
  }
  if (!method && id === 'request') {
    const allowed = result?.outcome?.optionId === 'yes'
    record(allowed ? 'allowed' : 'denied')
    if (allowed && repeat && pending !== undefined) {
      repeat = false
      requestRead('next-read')
      continue
    }
    if (pending !== undefined) {
      update(allowed ? 'allowed' : 'denied')
      send({ id: pending, result: { stopReason: 'end_turn' } })
      pending = undefined
    }
  }
  if (method !== 'session/prompt') continue
  const task = params.prompt[0].text
  round++
  update('PRIVATE_THOUGHT', 'agent_thought_chunk')
  update('OTHER_SESSION', 'agent_message_chunk', 'unrelated')
  if (task === 'hold') {
    pending = id
    update('PARTIAL')
    record('hold')
    continue
  }
  if (task === 'ask' || task === 'twice') {
    pending = id
    repeat = task === 'twice'
    if (repeat) record('twice')
    requestRead('read')
    continue
  }
  if (task === 'orphan') {
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'inherit', detached: true })
    process.exit(1)
  }
  if (task === 'crash') process.exit(1)
  if (task === 'refusal') {
    update('PARTIAL')
    reply({ stopReason: 'refusal' })
    continue
  }
  if (task === 'oversize' || task === 'large') update('z'.repeat(131072 + Number(task === 'oversize')))
  else if (task === 'env') update(JSON.stringify([process.env.TEST_HIDDEN, process.env.TEST_PASS]))
  else if (task !== 'empty') {
    update('turn ')
    update(String(round))
  }
  reply({ stopReason: 'end_turn' })
  record('replied')
  if (task === 'finish') {
    spawn(process.execPath, ['-e', 'setTimeout(() => {}, 7000)'], { stdio: 'inherit' })
    setTimeout(() => process.exit(0), 25)
  }
}
