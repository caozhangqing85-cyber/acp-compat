import { collectText, confirmsVariant, isNikcliPeer, releaseText, textTrace } from './nikcli.mjs'
import { failure } from './failure.mjs'
import { randomUUID } from 'node:crypto'
import { optionIndex, resolveOption } from './config.mjs'

export const availableFixes = ['config', 'cancel', 'empty', 'nikcli', 'stream', 'control']
const setup = new Set(['session/new', 'session/load', 'session/resume', 'session/fork'])
const teardown = new Set(['session/close', 'session/delete'])
const prompt = 'session/prompt'
const configure = 'session/set_config_option'
const permission = 'session/request_permission'
const cancel = 'session/cancel'

const toClient = frame => ({ to: 'client', ...frame })
const toAgent = frame => ({ to: 'agent', ...frame })
const answer = (id, result) => ({ message: { jsonrpc: '2.0', id, result } })
const reject = (id, reason) => toClient(failure(id, reason))
const withdraw = id => toAgent(answer(id, { outcome: { outcome: 'cancelled' } }))
const validSession = id => typeof id === 'string' && id.length > 0 && id.length <= 4096

function visible(content) {
  if (content?.type === 'text') return typeof content.text === 'string' && content.text.trim().length > 0
  return ['image', 'audio', 'resource', 'resource_link'].includes(content?.type)
}

// No I/O here. Each input produces an ordered list of writes. The two RPC directions
// have independent id spaces, even when an agent and its client both start at id 0.
export class Guards {
  constructor(fixes = [], { timeout = 15000, now = Date.now } = {}) {
    this.fixes = new Set(fixes)
    this.timeout = timeout
    this.now = now
    this.sessions = new Map()
    this.pending = new Map()
    this.approvals = new Map()
    this.permissionPrefix = 'bridge-permission-' + randomUUID() + '-'
    this.counter = 0
    this.queuedBytes = 0
  }

  session(id) {
    if (!this.sessions.has(id)) {
      if (this.sessions.size >= 256) throw new Error('SESSION_LIMIT')
      this.sessions.set(id, { id, options: [], queue: [], retiring: false })
    }
    return this.sessions.get(id)
  }

  track(id, job) {
    if (this.pending.size >= 512) throw new Error('REQUEST_LIMIT')
    if (this.pending.has(id)) throw new Error('DUPLICATE_REQUEST_ID')
    this.pending.set(id, job)
    return job
  }

  retire(job) {
    // No prompt data. A stream without an ACP terminal response still owns
    // the process-wide route after its client stops waiting.
    this.pending.set(job.id, this.fixes.has('stream') && job.method === prompt
      ? { expired: true, method: prompt } : { expired: true })
  }

  receive(from, frame) {
    if (!this.fixes.size) return [from === 'agent' ? toClient(frame) : toAgent(frame)]
    const id = frame.message.id
    if (typeof id === 'number' && !Number.isSafeInteger(id)) throw new Error('UNSAFE_ID')
    const expired = this.expire()
    const writes = from === 'client' ? this.client(frame) : this.agent(frame)
    return expired.length ? [...expired, ...writes] : writes
  }

  client(frame, expected = new Map()) {
    const { message: m } = frame
    const { method, params, id } = m
    if (method === undefined && typeof id === 'string' && id.startsWith(this.permissionPrefix)) {
      const approval = this.approvals.get(id)
      if (!approval) return [] // Withdrawn or duplicated client reply.
      this.approvals.delete(id)
      return [toAgent({ message: { ...m, id: approval.id } })]
    }
    if (method !== undefined && id !== undefined && this.pending.has(id)) throw new Error('DUPLICATE_REQUEST_ID')
    if (method === 'initialize' && id !== undefined && this.fixes.has('nikcli')) {
      this.track(id, { method })
      return [toAgent(frame)]
    }
    const sid = params?.sessionId
    if (setup.has(method) && id !== undefined) {
      const state = validSession(sid) && method !== 'session/fork' ? this.session(sid) : undefined
      if (state && (state.active || state.retiring || state.unsafe)) return [reject(id, 'SESSION_BUSY')]
      const job = this.track(id, { id, method, state, sid, initial: params?.configOptions })
      if (state) state.active = job
      return [toAgent(frame)]
    }
    if (!validSession(sid)) return [toAgent(frame)]
    if (method === cancel) return this.cancel(frame, this.sessions.get(sid))
    if (id === undefined) return [toAgent(frame)]
    if (teardown.has(method)) {
      const state = this.sessions.get(sid)
      if (!state) return [toAgent(frame)]
      if (state.retiring) return [reject(id, 'SESSION_CLOSING')]
      state.retiring = true
      this.track(id, { method, state })
      return [toAgent(frame), ...this.withdrawAll(state), ...this.flush(state, 'SESSION_CLOSING')]
    }
    if (method !== prompt && !(method === configure && this.fixes.has('config'))) return [toAgent(frame)]
    const state = this.session(sid)
    if (state.retiring || state.unsafe) return [reject(id, 'SESSION_UNAVAILABLE')]
    if (state.active) {
      if (state.active.method !== configure) return [reject(id, 'SESSION_BUSY')]
      const bytes = Buffer.byteLength(frame.raw ?? JSON.stringify(m))
      if (state.queue.length >= 16 || this.queuedBytes + bytes > 8 * 1024 * 1024) {
        return [reject(id, 'QUEUE_LIMIT')]
      }
      this.track(id, { method: 'queued' })
      state.queue.push({ frame, bytes })
      this.queuedBytes += bytes
      return []
    }
    if (method === prompt) {
      if (this.fixes.has('stream') && [...this.pending.values()].some(job => job.method === prompt)) {
        return [reject(id, 'STREAM_BUSY')]
      }
      if (state.unconfirmed) return [reject(id, 'CONFIG_UNCONFIRMED')]
      state.active = this.track(id, { method, state, id, output: false,
        trace: this.nikcli ? textTrace(params.prompt, this.fixes.has('control')) : undefined })
      return [toAgent(frame)]
    }

    const { configId, value } = params
    const selected = resolveOption(state.options, configId)
    const key = selected?.id ?? configId
    if (state.unconfirmed && state.unconfirmed !== key) return [reject(id, 'CONFIG_UNCONFIRMED')]
    if (typeof key !== 'string' || !key || !['string', 'boolean'].includes(typeof value) ||
      (selected?.values.size && !selected.values.has(value))) {
      state.unconfirmed = key || true
      return [reject(id, 'CONFIG_INVALID')]
    }
    state.active = this.track(id, { method, state, id, key, value, expected, deadline: this.now() + this.timeout })
    return [toAgent(key === configId ? frame : { message: { ...m, params: { ...params, configId: key } } })]
  }

  flush(state, reason) {
    return state.queue.splice(0).map(({ frame, bytes }) => {
      const { id, method } = frame.message
      this.queuedBytes -= bytes
      this.pending.delete(id)
      if (reason === 'CANCELLED' && method === prompt) return toClient(answer(id, { stopReason: 'cancelled' }))
      return reject(id, reason)
    })
  }

  release(state, expected) {
    if (!state.queue.length) return []
    const { frame, bytes } = state.queue.shift()
    this.queuedBytes -= bytes
    this.pending.delete(frame.message.id)
    const writes = this.client(frame, expected)
    if (state.active?.method !== configure) {
      writes.push(...this.flush(state, state.unconfirmed ? 'CONFIG_UNCONFIRMED' : 'SESSION_BUSY'))
    }
    return writes
  }

  withdrawAll(state) {
    const writes = []
    for (const [id, approval] of this.approvals) {
      if (approval.state !== state) continue
      this.approvals.delete(id)
      writes.push(withdraw(approval.id))
    }
    return writes
  }

  cancel(frame, state) {
    const writes = state ? this.flush(state, 'CANCELLED') : []
    if (!this.fixes.has('cancel')) return [toAgent(frame), ...writes]
    const { id, ...notification } = frame.message
    if (id !== undefined) writes.push(reject(id, 'CANCEL_IS_NOTIFICATION'))
    if (state?.active?.cancelling) return writes
    if (state?.active?.method === prompt) {
      state.active.cancelling = true
      state.active.deadline = this.now() + this.timeout
    }
    // Notify first so the agent sees the cancel before any pending decision resolves.
    return [toAgent(id === undefined ? frame : { message: notification }), ...(state ? this.withdrawAll(state) : []), ...writes]
  }

  agent(frame) {
    const { message: m } = frame
    const { method, params, id } = m
    const state = this.sessions.get(params?.sessionId)
    if (method === permission && id !== undefined && this.fixes.has('cancel')) {
      for (const [token, approval] of this.approvals) {
        if (id === approval.id) {
          this.approvals.delete(token)
          return [withdraw(id)]
        }
      }
      if (state?.active?.method !== prompt || state.active.cancelling || state.retiring ||
        this.approvals.size >= 128) return [withdraw(id)]
      // Never reuse a permission id on the client side, even if the agent does.
      const token = this.permissionPrefix + this.counter++
      this.approvals.set(token, { id, state })
      return [toClient({ message: { ...m, id: token } })]
    }
    if (method === 'session/update' && state) {
      const update = params.update
      if (update?.sessionUpdate === 'config_option_update' && this.fixes.has('config')) {
        state.options = optionIndex(update.configOptions)
      }
      if (state.active?.method === prompt) {
        const job = state.active
        if (['tool_call', 'tool_call_update'].includes(update?.sessionUpdate)) job.tool = true
        const events = collectText(job.trace, frame)
        if (update?.sessionUpdate === 'agent_message_chunk' && visible(update.content) &&
          (!job.trace?.controlled || events.length)) job.output = true
        // Once a potential answer has arrived, bound the extra latency. A
        // delayed third chunk is ambiguous, so prefer the original stream.
        if (job.trace?.frames.length === 2) job.releaseAt = this.now() + 500
        return events.map(toClient)
      }
    }
    if (method !== undefined || !this.pending.has(id)) return [toClient(frame)]
    const job = this.pending.get(id)
    if (job.method === 'queued') return []
    this.pending.delete(id)
    if (job.expired) return []
    return this.finish(job, frame)
  }

  finish(job, frame) {
    const { method, state } = job
    const { id, result, error } = frame.message
    const reply = toClient(frame)
    if (method === 'initialize') {
      this.nikcli = isNikcliPeer(result)
      if (!error && !this.nikcli) throw new Error('UNTESTED_AGENT')
      return [reply]
    }
    if (state?.active === job) state.active = undefined
    if (setup.has(method)) {
      const sid = result?.sessionId ?? job.sid
      if (error || !validSession(sid)) return [reply]
      const opened = this.session(sid)
      if (this.fixes.has('config')) {
        opened.options = optionIndex(result?.configOptions)
        if (Array.isArray(job.initial)) {
          for (const entry of job.initial) {
            const matches = opened.options.filter(option => option.id === entry?.configId)
            if (matches.length !== 1 || matches[0].currentValue !== entry.value) {
              opened.unsafe = true
              return [reject(id, 'CONFIG_UNCONFIRMED')]
            }
          }
        }
        opened.unconfirmed = undefined
      }
      return [reply]
    }
    if (teardown.has(method)) {
      state.retiring = false
      if (error) return [reply]
      const active = state.active
      this.sessions.delete(state.id)
      if (!active || active.id === undefined) return [reply]
      this.retire(active)
      return [...releaseText(active.trace).map(toClient), reject(active.id, 'SESSION_CLOSED'), reply]
    }
    if (method === configure) {
      if (!error) state.options = optionIndex(result?.configOptions)
      // A series of queued changes is one dependency chain. A later ACK must
      // not silently undo an earlier choice before the first dependent prompt.
      const selected = state.options.find(option => option.id === job.key)
      if (selected?.category === 'model') {
        for (const [key, entry] of job.expected) {
          if (['thought_level', 'speed'].includes(entry.category)) job.expected.delete(key)
        }
      }
      job.expected.set(job.key, { value: job.value, category: selected?.category })
      for (const [key, { value }] of job.expected) {
        const matches = state.options.filter(option => option.id === key)
        const variant = this.nikcli && confirmsVariant(state.options, key, value)
        if (error || matches.length !== 1 || (matches[0].currentValue !== value && !variant)) {
          state.unconfirmed = error ? job.key : key
          return [error ? reply : reject(id, 'CONFIG_UNCONFIRMED'), ...this.flush(state, 'CONFIG_UNCONFIRMED')]
        }
      }
      state.unconfirmed = undefined
      return [reply, ...this.release(state, job.expected)]
    }
    const complete = !job.cancelling && result?.stopReason === 'end_turn'
    const echoOnly = complete && !job.trace?.done &&
      (job.trace?.frames.length === 1 || (job.trace?.matched && !job.output && !job.tool))
    const writes = [...releaseText(job.trace, complete).map(toClient), ...this.withdrawAll(state)]
    if (echoOnly && this.fixes.has('empty')) {
      writes.push(reject(id, 'ECHO_ONLY'))
    } else if (!error && job.cancelling && result?.stopReason !== 'cancelled') {
      writes.push(reject(id, 'CANCEL_UNCONFIRMED'))
    } else if (this.fixes.has('empty') && !job.output && !job.tool && result?.stopReason === 'end_turn') {
      writes.push(reject(id, 'NO_VISIBLE_OUTPUT'))
    } else writes.push(reply)
    return writes
  }

  // A broken stream is never evidence for a text rewrite or a successful turn.
  drainText() {
    const writes = []
    for (const state of this.sessions.values()) {
      writes.push(...releaseText(state.active?.trace).map(toClient))
    }
    return writes
  }

  expire() {
    const writes = []
    for (const state of this.sessions.values()) {
      const job = state.active
      if (job?.releaseAt && job.releaseAt <= this.now()) {
        writes.push(...releaseText(job.trace).map(toClient))
        job.releaseAt = undefined
      }
      if (!job?.deadline || job.deadline > this.now()) continue
      state.active = undefined
      state.unsafe = true
      this.retire(job)
      writes.push(...releaseText(job.trace).map(toClient))
      const reason = job.cancelling ? 'CANCEL_TIMEOUT' : 'CONFIG_TIMEOUT'
      writes.push(reject(job.id, reason), ...this.withdrawAll(state), ...this.flush(state, reason))
    }
    return writes
  }
}
