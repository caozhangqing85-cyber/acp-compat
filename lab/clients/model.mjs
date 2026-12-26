// A loopback-only model for the calling CLI. It can request one predefined MCP
// call per step. Only a matching tool result can advance the script.
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'

export const nonce = () => randomBytes(12).toString('hex')
const usage = { input_tokens: 42, output_tokens: 16 }

function anthropic(send, model, turn) {
  const { done, id, name, args } = turn
  send('message_start', { message: {
    id: 'msg_' + nonce(), type: 'message', role: 'assistant', content: [], model,
    stop_reason: null, stop_sequence: null, usage
  } })
  send('content_block_start', { index: 0, content_block: done
    ? { type: 'text', text: '' } : { type: 'tool_use', id, name, input: {} } })
  send('content_block_delta', { index: 0, delta: done
    ? { type: 'text_delta', text: done }
    : { type: 'input_json_delta', partial_json: JSON.stringify(args) } })
  send('content_block_stop', { index: 0 })
  send('message_delta', { delta: { stop_reason: done ? 'end_turn' : 'tool_use', stop_sequence: null }, usage })
  send('message_stop', {})
}

function responses(send, model, turn) {
  const { done, id, name, args, namespace } = turn
  const base = {
    id: 'resp_' + nonce(), object: 'response', model,
    created_at: Math.floor(Date.now() / 1000), status: 'in_progress', output: []
  }
  const item = done
    ? { id: 'msg_' + nonce(), type: 'message', role: 'assistant', content: [], status: 'in_progress' }
    : { id: 'fc_' + nonce(), type: 'function_call', name, call_id: id, arguments: '',
      status: 'in_progress', ...(namespace ? { namespace } : {}) }
  send('response.created', { response: base })
  send('response.in_progress', { response: base })
  send('response.output_item.added', { output_index: 0, item })
  const at = { item_id: item.id, output_index: 0, content_index: 0 }
  if (done) {
    const part = { type: 'output_text', text: '', annotations: [] }
    send('response.content_part.added', { ...at, part })
    send('response.output_text.delta', { ...at, delta: done })
    send('response.output_text.done', { ...at, text: done })
    item.content = [{ ...part, text: done }]
    send('response.content_part.done', { ...at, part: item.content[0] })
  } else {
    item.arguments = JSON.stringify(args)
    send('response.function_call_arguments.delta', { ...at, delta: item.arguments })
    send('response.function_call_arguments.done', { ...at, arguments: item.arguments })
  }
  item.status = 'completed'
  send('response.output_item.done', { output_index: 0, item })
  send('response.completed', { response: {
    ...base, output: [item], status: 'completed', usage: { ...usage, total_tokens: 58 }
  } })
}

function chat(write, model, turn) {
  const { done, id, name, args } = turn
  const chunk = (delta, finish = null) => write('data: ' + JSON.stringify({
    id: 'chatcmpl-test', object: 'chat.completion.chunk', model, created: 1,
    choices: [{ index: 0, delta, finish_reason: finish }]
  }) + '\n\n')
  chunk({ role: 'assistant', ...(done ? { content: done } : { tool_calls: [
    { index: 0, id, type: 'function', function: { name, arguments: JSON.stringify(args) } }
  ] }) })
  chunk({}, done ? 'stop' : 'tool_calls')
  write('data: [DONE]\n\n')
}

// Codex advertises namespaced functions. The other CLIs prefix each name.
function offeredTools(tools) {
  const offered = new Map()
  for (const spec of tools ?? []) {
    for (const entry of spec.tools ?? [spec]) {
      const name = entry.function?.name ?? entry.name
      if (!name) continue
      for (const key of ['acp_prompt', 'acp_close']) {
        if (name === key || name === 'mcp__acp_compat__' + key) {
          offered.set(key, { name, namespace: spec.tools ? spec.name : undefined })
        }
      }
    }
  }
  return offered
}

// Never accept a receipt found only in a user/assistant prompt, transcript
// summary, or unrelated tool response. Match the model's own tool call ID.
export function toolResult(messages, id) {
  const results = []
  for (const item of messages) {
    if (item.type === 'function_call_output' && item.call_id === id) results.push(item.output)
    if (item.role === 'tool' && item.tool_call_id === id) results.push(item.content)
    if (item.role === 'user' && Array.isArray(item.content)) {
      for (const part of item.content) {
        if (part.type === 'tool_result' && part.tool_use_id === id) results.push(part.content)
      }
    }
  }
  return results.length === 1 ? results[0] : undefined
}

export async function hostMock(next, maxCalls = 10) {
  const route = '/' + nonce() + nonce()
  let calls = 0
  async function handle(req, res) {
    const path = req.url.split('?')[0]
    if (!path.startsWith(route + '/')) return res.writeHead(404).end()
    const json = data => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(data))
    if (path.endsWith('/models')) return json({ data: [], has_more: false, object: 'list' })
    if (path.endsWith('/count_tokens')) return json({ input_tokens: 50 })
    if (req.method !== 'POST' || !/\/(messages|responses|chat\/completions)$/.test(path)) return res.writeHead(404).end()
    let raw = ''
    req.setEncoding('utf8')
    for await (const piece of req) {
      raw += piece
      if (raw.length > 3e6) return res.writeHead(413).end()
    }
    if (++calls > maxCalls) return res.writeHead(400).end()
    const data = JSON.parse(raw)
    if (!data.stream) return res.writeHead(400).end()
    const turn = await next(data.input ?? data.messages, offeredTools(data.tools))
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
    let seq = 0
    const send = (type, event) => {
      const eventData = type.startsWith('response.') ? { sequence_number: ++seq } : {}
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...eventData, ...event }) + '\n\n')
    }
    if (path.endsWith('/responses')) responses(send, data.model, turn)
    else if (path.endsWith('/messages')) anthropic(send, data.model, turn)
    else chat(chunk => res.write(chunk), data.model, turn)
    res.end()
  }
  const server = createServer((req, res) => handle(req, res).catch(() => res.destroy()))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  return {
    url: 'http://127.0.0.1:' + port + route, port, count: () => calls,
    stop() {
      server.close()
      server.closeAllConnections()
    }
  }
}
