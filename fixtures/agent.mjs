#!/usr/bin/env node
// A deliberately small, synthetic ACP peer. No filesystem, network, model, or tools.
import { createInterface } from 'node:readline'

const args = process.argv.slice(2)
if (args.includes('--version')) {
  console.log('1.20.0')
  process.exit(0)
}
if (args.includes('models')) {
  console.log('example/alpha\n{\n  "name": "Alpha"\n}')
  process.exit(0)
}
const scenario = args[0] === 'acp' ? args[1] : args[0]
const send = body => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...body }) + '\n')
const reply = (id, result) => send({ id, result })
const sessionId = 'example'
const counters = { prompts: 0, approvalsAfterCancel: 0, cancellations: 0 }
let pending
let memory = 'Empty'
let currentValue = 'example/alpha'
const options = () => [{
  category: 'model', id: 'provider.model', type: 'select', name: 'Model', currentValue,
  options: [{ name: 'Alpha', value: 'example/alpha' }, { name: 'Beta', value: 'example/beta' }]
}]
const update = data => send({ method: 'session/update', params: { sessionId, update: data } })

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  const { method, params, id, result } = JSON.parse(line)
  if (method === 'initialize') {
    reply(id, { protocolVersion: 1, agentCapabilities: {}, agentInfo: { name: 'fixture', version: '1.20.0' } })
  } else if (method === 'session/new') {
    reply(id, { sessionId, configOptions: options() })
    update({ sessionUpdate: 'available_commands_update', availableCommands: [] })
  } else if (method === 'session/set_config_option') {
    if (scenario === 'hang') continue
    if (scenario !== 'wrong' && params.configId === 'provider.model') currentValue = params.value
    reply(id, { configOptions: options() })
  } else if (method === 'session/prompt') {
    counters.prompts++
    if (scenario === 'memory') {
      const text = params.prompt[0].text
      const save = text.startsWith('Remember ')
      if (save) memory = text.slice(9, 249)
      const result = save ? 'Saved' : text === 'Recall' ? memory : 'Try "Remember blue", then "Recall".'
      update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: result } })
      reply(id, { stopReason: 'end_turn' })
    } else if (params.prompt[0].text === 'ask') {
      pending = { id, cancelled: false }
      send({ method: 'session/request_permission', id: 0, params: { sessionId,
        toolCall: { toolCallId: 'example-read', title: 'Simulated read', kind: 'read', status: 'pending' },
        options: [{ optionId: 'yes', kind: 'allow_once', name: 'Allow' },
          { optionId: 'no', kind: 'reject_once', name: 'Deny' }] } })
    } else {
      if (scenario !== 'empty') update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OK' } })
      reply(id, { stopReason: 'end_turn' })
    }
  } else if (method === 'session/cancel' && pending) {
    counters.cancellations++
    pending.cancelled = true
    if (scenario === 'healthy') {
      reply(pending.id, { stopReason: 'cancelled' })
      pending = undefined
    }
  } else if (method === undefined && id === 0 && pending) {
    if (pending.cancelled && result?.outcome?.optionId === 'yes') counters.approvalsAfterCancel++
    reply(pending.id, { stopReason: pending.cancelled ? 'cancelled' : 'end_turn' })
    pending = undefined
  } else if (method === '_fixture/stats') {
    reply(id, counters)
  } else if (method && id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method unavailable' } })
  }
}
