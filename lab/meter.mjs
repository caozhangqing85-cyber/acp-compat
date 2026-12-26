import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'

export const challenge = 'What is the color of a clear sky? Answer with just one word.'

// Parse only the local server's single-line SSE records. Do not expose reply text in the report.
export function measureStream(body) {
  const parts = []
  let stopped = false
  for (const line of body.split('\n')) {
    if (!line.startsWith('data: ') || line.trimEnd() === 'data: [DONE]') continue
    const choice = JSON.parse(line.slice(6)).choices?.[0]
    if (choice?.delta?.content) parts.push(choice.delta.content)
    if (choice?.finish_reason === 'stop') stopped = true
  }
  return { text: parts.join(''), chunks: parts.length, stopped }
}

export function compareText(streams, text) {
  const sample = streams.length === 1 ? streams[0] : null
  const exact = Boolean(sample?.text && sample.text === text)
  return { mainCalls: streams.length, modelChunks: sample?.chunks ?? null, modelChars: sample?.text.length ?? null,
    clientChars: text.length, stopped: Boolean(sample?.stopped), exact,
    containsBlue: /\bblue\b/i.test(text), oneWord: /^blue[.!]?$/i.test(text.trim()) }
}

// Forward only the test endpoint to the pinned server on loopback. Pass the original
// request body and response chunks through. No redirected destinations, tools or logs.
export async function meter({ address, key }) {
  const route = '/' + randomBytes(16).toString('hex') + '/v1'
  const streams = []
  let requests = 0
  const serve = async (req, res) => {
    if (req.method !== 'POST' || req.url !== route + '/chat/completions') return res.writeHead(404).end()
    if (++requests > 6) return res.writeHead(429).end()
    const chunks = []
    let size = 0
    for await (const chunk of req) {
      if ((size += chunk.length) > 1024 * 1024) return res.writeHead(413).end()
      chunks.push(chunk)
    }
    const raw = Buffer.concat(chunks)
    const body = JSON.parse(raw.toString('utf8'))
    const content = body.messages?.at(-1)?.content
    const input = Array.isArray(content) ? content.find(p => p?.type === 'text')?.text : content
    const primary = body.stream && input?.trim() === challenge
    const upstream = request(address + '/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(60000), agent: false,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }
    })
    upstream.on('error', () => res.destroy())
    res.on('close', () => { if (!res.writableEnded) upstream.destroy() })
    upstream.end(raw)
    const [response] = await once(upstream, 'response')
    res.writeHead(response.statusCode, { 'Content-Type': response.headers['content-type'] || 'application/json' })
    let buffer = ''
    response.setEncoding('utf8')
    for await (const chunk of response) {
      if (primary) buffer += chunk
      if (buffer.length > 1024 * 1024) throw new Error('OUTPUT_LIMIT')
      res.write(chunk)
    }
    if (primary && response.statusCode === 200) streams.push(measureStream(buffer))
    res.end()
  }
  const server = createServer((req, res) => serve(req, res).catch(() => res.destroy()))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const local = server.address()
  if (!local || typeof local === 'string') throw new Error('BIND_FAILED')
  return { port: local.port, url: 'http://127.0.0.1:' + local.port + route,
    compare: text => ({ httpRequests: requests, ...compareText(streams, text) }),
    stop() { server.close(); server.closeAllConnections() } }
}

export function configureInference(env, url) {
  const config = JSON.stringify({
    enabled_providers: ['localverify'], model: 'localverify/alpha', small_model: 'localverify/alpha',
    provider: { localverify: { npm: '@ai-sdk/openai-compatible', name: 'Loopback',
      options: { baseURL: url, apiKey: 'loopback-only' },
      models: { alpha: { name: 'Alpha', limit: { context: 16384, output: 96 }, temperature: false } }
    } },
    permission: { '*': 'deny' },
    agent: { build: { prompt: 'You are a helpful assistant. Always answer in one word. Never call tools.' },
      summary: { disable: true }, title: { disable: true } }
  })
  for (const prefix of ['OPENCODE', 'KILO', 'NIKCLI']) env[prefix + '_CONFIG_CONTENT'] = config
  env.OLLAMA_BASE_URL = url
}
