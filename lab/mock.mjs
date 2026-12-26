import { createServer } from 'node:http'
import { randomBytes } from 'node:crypto'

export const sample = 'LAB_READ_OK_73'
export const answer = 'LAB_REPLY_OK'
export const fragment = 'LAB_PARTIAL'

export function configure(env, url) {
  const config = {
    enabled_providers: ['localverify'], model: 'localverify/alpha', small_model: 'localverify/alpha',
    provider: { localverify: {
      npm: '@ai-sdk/openai-compatible', name: 'Local verification',
      options: { baseURL: url, apiKey: 'loopback-only' },
      models: { alpha: { name: 'Alpha' }, beta: { name: 'Beta', reasoning: true,
        variants: { low: { reasoningEffort: 'low' }, high: { reasoningEffort: 'high' } } } }
    } },
    permission: { '*': 'deny', read: 'ask' }
  }
  const json = JSON.stringify(config)
  for (const prefix of ['OPENCODE', 'NIKCLI', 'KILO']) env[prefix + '_CONFIG_CONTENT'] = json
  env.OLLAMA_BASE_URL = url
}

function stream(res, model, delta, finishReason) {
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' })
  const chunk = (data, finish) => {
    const event = { id: 'lab', object: 'chat.completion.chunk', created: 1, model,
      choices: [{ index: 0, delta: data, finish_reason: finish }] }
    if (finish) Object.assign(event, { usage: { prompt_tokens: 10, completion_tokens: 4, total_tokens: 14 } })
    res.write('data: ' + JSON.stringify(event) + '\n\n')
  }
  chunk({ role: 'assistant', ...delta }, null)
  if (finishReason === 'hold') return
  if (finishReason === 'disconnect') return res.end()
  chunk({}, finishReason)
  res.end('data: [DONE]\n\n')
}

// Synthetic provider only. Do not persist any request/response body or headers.
export async function mockProvider(file) {
  const route = '/' + randomBytes(16).toString('hex') + '/v1'
  let count = 0
  let current
  function stop() {
    server.close()
    server.closeAllConnections()
  }
  const receive = async (req, res) => {
    if (req.method === 'GET' && req.url === route + '/models') {
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"data":[]}')
    }
    if (req.method !== 'POST' || req.url !== route + '/chat/completions') return res.writeHead(404).end()
    if (++count > 32) return stop()
    let data = ''
    req.setEncoding('utf8')
    for await (const part of req) {
      data += part
      if (data.length > 2 * 1024 * 1024) return res.writeHead(413).end()
    }
    const body = JSON.parse(data)
    const { model } = body
    const calls = Array.isArray(body.tools) ? body.tools : []
    if (!body.stream) {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      return res.end(JSON.stringify({ id: 'lab', object: 'chat.completion', model, created: 1,
        choices: [{ index: 0, message: { role: 'assistant', content: 'Sample' }, finish_reason: 'stop' }] }))
    }
    const run = current
    if (!run || !calls.length) return stream(res, model, { content: 'Sample' }, 'stop')
    run.calls++
    run.changedModel ||= model === 'beta'
    if (run.calls === 2 && run.readRequested) {
      const last = body.messages?.at(-1)
      run.confirmedRead = !run.hasSample && last?.role === 'tool' && last.tool_call_id === run.toolId &&
        JSON.stringify(last.content ?? null).includes(sample)
    }
    run.hasSample ||= data.includes(sample)
    run.effort ||= body.reasoning_effort === 'high'
    const reply = run.plan?.inspect(body, run.calls)
    if (reply) return stream(res, model, reply.delta, reply.finish)
    const part = run.plan?.fragment ?? fragment
    if (run.calls === 1) {
      if (run.action === 'cancel' || run.action === 'beforeHeaders') {
        res.on('close', () => { run.disconnected = true })
        if (run.action === 'cancel') stream(res, model, { content: part }, 'hold')
        run.notify()
        return
      }
      if (run.action === 'slow' || run.action === 'reset') {
        stream(res, model, { content: part }, 'hold')
        run.interrupt = () => run.action === 'reset' ? res.destroy() : res.end()
        const timer = setTimeout(run.interrupt, 20000)
        res.once('close', () => clearTimeout(timer))
        return
      }
      if (run.action === 'partial') return stream(res, model, { content: part }, 'disconnect')
      if (run.action === 'empty') return stream(res, model, {}, 'stop')
      if (['allow', 'deny'].includes(run.action) && calls.some(t => t.function?.name === 'read')) {
        run.readRequested = true
        const read = calls.find(t => t.function?.name === 'read')
        const field = read.function.parameters?.properties?.path ? 'path' : 'filePath'
        run.toolId = 'read_' + count
        const tool = { index: 0, id: run.toolId, type: 'function',
          function: { name: 'read', arguments: JSON.stringify({ [field]: file }) } }
        return stream(res, model, { tool_calls: [tool] }, 'tool_calls')
      }
    }
    // Fault injection is strictly one-shot. No endless broken streams or retry loops.
    return stream(res, model, { content: answer }, 'stop')
  }
  const server = createServer((req, res) => receive(req, res).catch(() => res.destroy()))
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(undefined))
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('BIND_FAILED')
  const { port } = address
  return {
    port, url: 'http://127.0.0.1:' + port + route, stop,
    total: () => count,
    begin(action, plan = undefined) {
      const run = { action, plan, calls: 0, changedModel: false, hasSample: false, effort: false,
        readRequested: false, confirmedRead: false, disconnected: false }
      run.started = new Promise(resolve => { run.notify = resolve })
      current = run
      return run
    }
  }
}
