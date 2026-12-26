import { randomUUID } from 'node:crypto'
import { setImmediate as yieldIO } from 'node:timers/promises'
import { resolveWorkspace } from './setup.mjs'
import { hello } from './client.mjs'
import { readFrames, writeFrame } from './frames.mjs'
import { deadline } from './process.mjs'
import { accepted, approvalForm, formPrefix, offersForm, PendingForms, supportsForm } from './mcp-forms.mjs'
import { SessionPool } from './mcp-sessions.mjs'
import { callTool, object, tools } from './mcp-tools.mjs'

const modern = '2026-07-28'
const legacy = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05']
const versions = [modern, ...legacy]
const prefix = 'io.modelcontextprotocol/'
const serverInfo = hello.clientInfo
const capabilities = { tools: { listChanged: false } }
function instructions(pool) {
  const status = pool.stream.enabled ? 'Inline SSE verification enabled.'
    : pool.stream.mode === 'required' ? 'Stream verification required but the configuration is unavailable.'
      : 'Model stream completion is unverified. Check tool effects before continuing.'
  return 'Start with acp_prompt, pass its session for follow-ups, then acp_close. Do not retry failed turns automatically. ' + status
}
const cache = { ttlMs: 0, cacheScope: 'private' }
const validId = id => (typeof id === 'string' && id.length <= 512) || Number.isSafeInteger(id)

class Connection {
  constructor(pool, fail) {
    this.pool = pool
    this.fail = fail
    this.active = new Map()
    this.forms = new Map()
    this.pending = new PendingForms()
    this.tail = Promise.resolve()
    this.queued = 0
    this.stopping = false
  }

  send(body, signal = undefined, onWrite = undefined) {
    if (this.stopping) return Promise.resolve()
    if (++this.queued > 64) {
      this.fail()
      return Promise.resolve()
    }
    this.tail = this.tail.then(() => {
      if (signal?.aborted) return
      onWrite?.()
      return writeFrame(process.stdout, { jsonrpc: '2.0', ...body })
    }).finally(() => { this.queued-- })
    this.tail.catch(this.fail)
    return this.tail
  }

  error(id, code, message, data = undefined) {
    return this.send({ id, error: { code, message, data } })
  }

  approve(label, signal) {
    if (signal.aborted || this.stopping || this.forms.size >= 4) return false
    const id = formPrefix(label) + randomUUID()
    return new Promise(resolve => {
      const settle = approved => {
        signal.removeEventListener('abort', cancel)
        this.forms.delete(id)
        resolve(approved)
      }
      let sent = false
      const cancel = () => {
        settle(false)
        if (sent) this.send({ method: 'notifications/cancelled', params: { requestId: id } })
      }
      signal.addEventListener('abort', cancel, { once: true })
      this.forms.set(id, settle)
      this.send({ id, ...approvalForm(label, this.version === '2025-11-25') }, signal, () => { sent = true })
    })
  }

  dispatch(frame) {
    if (frame.invalid) return frame.invalid === 'INVALID_RPC'
      ? this.error(null, -32600, 'Invalid request') : this.error(null, -32700, 'Parse error')
    const { id, method, params = {}, result } = frame.message
    if (method === undefined) {
      this.forms.get(id)?.(accepted(result))
      return
    }
    if (id === undefined) {
      if (method === 'notifications/cancelled') this.active.get(params.requestId)?.abort()
      if (method === 'notifications/initialized' && this.version) this.ready = true
      return
    }
    if (!validId(id)) return this.error(null, -32600, 'Invalid request id')
    if (this.active.has(id)) return this.error(id, -32600, 'Request id in use')
    const invalid = () => this.error(id, -32602, 'Invalid params')
    if (!object(params) || (params._meta !== undefined && !object(params._meta))) return invalid()
    const requested = params._meta?.[prefix + 'protocolVersion']
    const current = requested !== undefined || method === 'server/discover' ||
      params._meta?.[prefix + 'clientCapabilities'] !== undefined || params._meta?.[prefix + 'clientInfo'] !== undefined
    if (current) {
      if (typeof requested !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(requested) ||
        !object(params._meta?.[prefix + 'clientCapabilities'])) return invalid()
      if (requested !== modern) return this.error(id, -32022, 'Unsupported protocol version', {
        requested, supported: versions
      })
    } else {
      if (method === 'initialize') {
        if (this.version || typeof params.protocolVersion !== 'string' || !object(params.capabilities)) return invalid()
        this.version = legacy.includes(params.protocolVersion) ? params.protocolVersion : legacy[0]
        const offer = params.capabilities.elicitation
        this.canAsk = offersForm(offer) && ['2025-11-25', '2025-06-18'].includes(this.version)
        return this.send({ id, result: { protocolVersion: this.version, capabilities, serverInfo, instructions: instructions(this.pool) } })
      }
      if (method === 'ping') return this.send({ id, result: {} })
      if (!this.ready) return invalid()
    }
    const reply = (data, signal = undefined, target = id, onWrite = undefined) => this.send({ id: target, result: current ?
      { resultType: 'complete', ...data, _meta: { [prefix + 'serverInfo']: serverInfo } } : data }, signal, onWrite)
    if (method === 'server/discover') return reply({ ...cache, supportedVersions: versions,
      serverInfo, capabilities, instructions: instructions(this.pool) })
    if (method === 'tools/list') {
      const advertised = !current && this.version < '2025-06-18'
        ? tools.map(({ outputSchema, ...t }) => t) : tools
      return reply({ tools: advertised, ...(current ? cache : {}) })
    }
    if (method !== 'tools/call') return this.error(id, -32601, 'Method not found')
    if (!tools.some(t => t.name === params.name) || params.task !== undefined) return invalid()
    if (params.inputResponses !== undefined || params.requestState !== undefined) {
      if (!current || !this.pending.resume(id, params, this.active)) return invalid()
      return
    }
    if (this.active.size >= 16) return this.error(id, -32000, 'Too many requests')

    // Keep stdin responsive while the agent is working or awaiting approval.
    const controller = new AbortController()
    this.active.set(id, controller)
    const job = { id, controller, token: params._meta?.progressToken, form: undefined }
    let count = 0
    let last = 0
    const progress = () => {
      const { token } = job
      if (job.form || !validId(token) || controller.signal.aborted || Date.now() - last < 500) return
      last = Date.now()
      this.send({ method: 'notifications/progress', params: {
        progressToken: token, progress: ++count, message: 'Receiving agent output'
      } }, controller.signal)
    }
    let ask
    if (!current && this.canAsk) ask = (label, signal) => this.approve(label, signal)
    if (current && supportsForm(params)) {
      ask = (label, signal) => this.pending.request(job, params, label, signal,
        (data, signal, onWrite) => reply(data, signal, job.id, onWrite))
    }
    void callTool(this.pool, params, { signal: controller.signal, ask, progress }).then(result => {
      // An expired form still in the output queue is skipped by send().
      // Only a form already written completed the original JSON-RPC call.
      if (job.form === 'sent' || controller.signal.aborted || this.stopping) return
      if (!current && this.version < '2025-06-18') delete result.structuredContent
      return reply(result, controller.signal, job.id)
    }).catch(this.fail).finally(() => this.active.delete(job.id))
  }

  async shutdown() {
    this.stopping = true
    for (const controller of this.active.values()) controller.abort()
    for (const settle of this.forms.values()) settle(false)
    await this.pool.shutdown()
  }
}

export async function serveMcp(command, opts) {
  const cwd = await resolveWorkspace(opts.cwd)

  const pool = new SessionPool(command, { ...opts, cwd })
  let interrupted = false
  let broken = false
  const interrupt = () => {
    if (interrupted) return
    interrupted = true
    process.stdin.destroy()
    process.stdout.destroy()
  }
  const fail = () => { if (!interrupted) { broken = true; interrupt() } }
  const connection = new Connection(pool, fail)
  const signals = ['SIGTERM', 'SIGINT', 'SIGHUP']
  for (const signal of signals) process.on(signal, interrupt)
  process.stdout.on('error', fail)
  try {
    for await (const frame of readFrames(process.stdin, 1024 * 1024, true)) {
      if (interrupted) break
      // A blocked output pipe must not prevent a cancel, EOF or process signal.
      // send() serializes frames, observes rejection and bounds the queue.
      if (connection.queued >= 32) await yieldIO()
      connection.dispatch(frame)
    }
  } catch (error) {
    if (!interrupted) throw error
  } finally {
    await connection.shutdown()
    if (!interrupted) await deadline(connection.tail, 1000).catch(fail)
    for (const signal of signals) process.off(signal, interrupt)
    process.stdout.off('error', fail)
  }
  // Node treats the process stdio streams specially. A peer that never
  // drains stdout can keep the event loop alive even after destroy().
  // At this point every owned child and stream gate has been stopped.
  if (interrupted) process.exit(broken ? 1 : 0)
}
