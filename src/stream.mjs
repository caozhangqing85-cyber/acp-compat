import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { createServer, request } from 'node:http'
import { request as secureRequest } from 'node:https'
import { failure } from './failure.mjs'
import { CompletionStream } from './sse.mjs'

const names = ['OPENCODE_CONFIG_CONTENT', 'KILO_CONFIG_CONTENT', 'NIKCLI_CONFIG_CONTENT']
const invalid = () => { throw new Error('STREAM_CONFIG') }

function listenPort(env) {
  const value = env.ACP_COMPAT_STREAM_PORT ?? '0'
  if (!/^\d{1,5}$/.test(value) || Number(value) > 65535) invalid()
  return Number(value)
}

// Only explicit, single-provider inline configurations are eligible. Never read
// settings, infer a provider from the caller's credentials, or follow redirects.
function targetFor(env) {
  const entries = []
  let base
  for (const key of names) {
    if (!env[key]) continue
    let config
    try { config = JSON.parse(env[key]) } catch { invalid() }
    const enabled = config?.enabled_providers
    if (!Array.isArray(enabled) || enabled.length !== 1 || typeof enabled[0] !== 'string') invalid()
    const provider = config.provider?.[enabled[0]]
    const url = provider?.options?.baseURL
    // The gate forwards only a fixed set of headers. Reject custom headers
    // consistently in both explicit ACP and automatic MCP modes.
    if (provider?.options?.headers !== undefined || provider?.headers !== undefined) invalid()
    if (provider?.npm !== '@ai-sdk/openai-compatible' || typeof url !== 'string' ||
      !/^https?:\/\/[^/]/i.test(url) || (base && base !== url) || /[\s{}?#\\\x00-\x1f\x7f]/.test(url)) invalid()
    base = url
    entries.push({ key, config, provider })
  }
  if (!base) invalid()
  let endpoint
  try {
    endpoint = new URL(base)
    endpoint.pathname = endpoint.pathname.replace(/\/+$/, '') + '/chat/completions'
  } catch { invalid() }
  if (endpoint.username || endpoint.password ||
    !(endpoint.protocol === 'https:' || (endpoint.protocol === 'http:' &&
      endpoint.hostname === '127.0.0.1' && endpoint.port))) invalid()
  return { endpoint, entries }
}

// Report capability without retaining URLs or API keys. Remote traffic is
// never redirected unless the operator explicitly requires verification.
export function streamStatus(env, fixes = [], stream = 'auto') {
  const mode = fixes.includes('stream') ? 'required' : stream
  const unavailable = status => ({ mode, status, enabled: false, local: false })
  if (mode === 'off') return unavailable('disabled')
  if (!names.some(name => env[name])) return unavailable('missing')
  try {
    listenPort(env)
    const { endpoint } = targetFor(env)
    const local = endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1'
    return { mode, status: 'eligible', enabled: mode === 'required' || local, local }
  } catch {
    return unavailable('unsupported')
  }
}

function refuse(res) {
  if (res.destroyed || res.writableEnded) return
  if (res.headersSent) return res.destroy()
  res.writeHead(400, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  res.end('{"error":{"message":"STREAM_INTERRUPTED","type":"stream_error"}}')
}

// Hold only the opening burst. Normal live text still streams. If the upstream
// fails later, the ACP error is authoritative even when some text was visible.
async function forward(response, res, turn) {
  const type = response.headers['content-type'] ?? ''
  const ok = response.statusCode === 200
  const stream = ok && /^text\/event-stream(?:\s*;|$)/i.test(type)
  if (!stream) turn.refused = true
  if (response.statusCode >= 300 && response.statusCode < 400 ||
      response.headers['content-encoding'] && response.headers['content-encoding'] !== 'identity') {
    response.destroy()
    throw new Error('STREAM_INTERRUPTED')
  }
  const inspector = stream ? new CompletionStream() : null
  const pending = []
  let size = 0
  let timer
  function flush() {
    if (res.destroyed || res.headersSent) return
    res.writeHead(response.statusCode, { 'content-type': type, 'cache-control': 'no-store' })
    for (const chunk of pending.splice(0)) res.write(chunk)
  }
  if (!stream) flush()
  try {
    for await (const chunk of response) {
      inspector?.push(chunk)
      if (inspector?.invalid || res.destroyed || turn.interrupted) throw new Error('STREAM_INTERRUPTED')
      if (!res.headersSent) {
        pending.push(chunk)
        size += chunk.length
        timer ??= setTimeout(flush, 100)
        if (size >= 32768) flush()
      } else if (!res.write(chunk)) {
        await new Promise((resolve, reject) => {
          function done() {
            res.off('drain', done)
            res.off('close', done)
            if (res.destroyed) reject(new Error('STREAM_INTERRUPTED'))
            else resolve(undefined)
          }
          res.once('drain', done)
          res.once('close', done)
        })
      }
    }
    if (!response.complete || (stream && !inspector.finish().complete)) throw new Error('STREAM_INTERRUPTED')
    if (stream) turn.checked++
    flush()
    res.end()
  } finally { clearTimeout(timer) }
}

// One bridge process can observe one generating session at a time. HTTP
// requests have no ACP id. An ambiguous turn must never borrow another's EOF.
export async function openStreamGate(source, idle = 120000, onInterrupt = undefined) {
  const { endpoint, entries } = targetFor(source)
  const route = '/' + randomBytes(24).toString('hex') + '/v1'
  const port = listenPort(source)
  const env = { ...source }
  delete env.ACP_COMPAT_STREAM_PORT
  let active
  const outgoing = new Set()
  async function serve(req, res) {
    if (req.url !== route + '/chat/completions' || req.method !== 'POST') return res.writeHead(404).end()
    const turn = active
    if (!turn || turn.cancel || turn.interrupted || outgoing.size >= 16) return refuse(res)
    const headers = { 'content-type': 'application/json', 'accept-encoding': 'identity' }
    for (const key of ['authorization', 'api-key', 'x-api-key', 'accept', 'content-length']) {
      if (req.headers[key]) headers[key] = req.headers[key]
    }
    const send = endpoint.protocol === 'https:' ? secureRequest : request
    const upstream = send(endpoint, { method: 'POST', headers, agent: false })
    outgoing.add(upstream)
    turn.requests.add(upstream)
    upstream.on('error', () => {})
    const abort = () => upstream.destroy(new Error('STREAM_INTERRUPTED'))
    upstream.setTimeout(idle, abort)
    res.on('close', () => { if (!res.writableEnded) abort() })
    req.once('error', abort)
    try {
      const reply = once(upstream, 'response')
      req.pipe(upstream)
      const [response] = await reply
      await forward(response, res, turn)
    } catch {
      if (!turn.cancel && !turn.interrupted && active === turn) {
        turn.interrupted = true
        // Revoke a pending MCP decision immediately. Waiting for the agent's
        // terminal frame would leave a window for a late approval.
        onInterrupt?.()
      }
      refuse(res)
    } finally {
      outgoing.delete(upstream)
      turn.requests.delete(upstream)
      upstream.destroy()
    }
  }
  const server = createServer((req, res) => {
    res.on('error', () => res.destroy())
    serve(req, res).catch(() => refuse(res))
  })
  server.maxConnections = 32
  server.listen(port, '127.0.0.1')
  await once(server, 'listening').catch(() => { throw new Error('STREAM_BIND') })
  const address = server.address()
  if (!address || typeof address === 'string') { server.close(); throw new Error('STREAM_BIND') }
  const url = 'http://127.0.0.1:' + address.port + route
  for (const { key, config, provider } of entries) {
    provider.options.baseURL = url
    env[key] = JSON.stringify(config)
  }
  function finish() {
    if (!active) return
    clearTimeout(active.abortTimer)
    for (const req of active.requests) req.destroy(new Error('STREAM_INTERRUPTED'))
    active = undefined
  }
  return {
    env,
    beforeAgent({ message }) {
      const { method, id, params } = message
      if (method === 'session/prompt' && id !== undefined) {
        if (active) throw new Error('STREAM_BUSY')
        active = { id, sid: params?.sessionId, requests: new Set(), checked: 0, interrupted: false, cancel: false }
      } else if (active && active.sid === params?.sessionId && id !== undefined &&
        ['session/close', 'session/delete'].includes(method)) {
        active.closingId = id
      } else if (active && active.sid === params?.sessionId && method === 'session/cancel') {
        const turn = active
        turn.cancel = true
        // Let the ACP notification reach the agent first. Even an unresponsive
        // agent must not keep its model socket alive until the ACK deadline.
        turn.abortTimer ??= setTimeout(() => {
          for (const req of turn.requests) req.destroy(new Error('STREAM_INTERRUPTED'))
        }, 250)
        turn.abortTimer.unref()
      }
    },
    fromAgent(frame) {
      const { method, id, result } = frame.message
      if (!active || method !== undefined) return frame
      if (active.closingId === id && id !== undefined) {
        delete active.closingId
        if (!frame.message.error) {
          active.cancel = true
          for (const req of active.requests) req.destroy(new Error('STREAM_INTERRUPTED'))
        }
        return frame
      }
      if (active.id !== id) return frame
      const turn = active
      const unfinished = turn.requests.size > 0
      finish()
      if (result?.stopReason === 'cancelled') return frame
      if (turn.cancel) return frame.message.error ? frame : failure(id, 'CANCEL_UNCONFIRMED')
      if (turn.interrupted) return failure(id, 'STREAM_INTERRUPTED')
      if ((!turn.checked || unfinished || turn.refused) && result?.stopReason === 'end_turn') {
        return failure(id, 'STREAM_UNVERIFIED')
      }
      return frame
    },
    close() {
      finish()
      server.close()
      server.closeAllConnections()
      for (const req of outgoing) req.destroy(new Error('STREAM_INTERRUPTED'))
    }
  }
}
