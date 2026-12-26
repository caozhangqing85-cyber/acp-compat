import { randomBytes } from 'node:crypto'
import { ToolApprovals } from './mcp-actions.mjs'
import { ReadApprovals } from './mcp-read.mjs'
import { PassThrough } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import { connectStreams, hello } from './client.mjs'
import { deadline } from './process.mjs'
import { relay } from './relay.mjs'
import { streamStatus } from './stream.mjs'

const cancelled = { outcome: 'cancelled' }
const maxAnswerBytes = 128 * 1024
const fail = code => { throw new Error(code) }

// Start one trusted executable per handle. Keep the relay in this process so
// EOF, cancellation and timeouts can also reap its whole Unix process group.
function startPeer(command, options, handlers) {
  const input = new PassThrough()
  const output = new PassThrough()
  const abort = new AbortController()
  let error
  const done = relay(command, options.fixes, { ...options, input, output, signal: abort.signal })
    .catch(cause => { error = cause })
    .finally(() => { input.destroy(); output.end() })
  const peer = connectStreams(output, input, async () => {
    abort.abort()
    await done
    return !error
  }, handlers)
  return {
    ...peer, done,
    async request(method, params) {
      try { return await peer.request(method, params) }
      catch (cause) { throw error ?? cause }
    }
  }
}

// Only pass the environment needed to locate the program and its local state.
// Named extras are a launch-time choice, never a model-controlled tool argument.
export function agentEnv(source, extras = []) {
  const names = new Set(['PATH', 'HOME', 'USERPROFILE', 'SystemRoot', 'SYSTEMROOT', 'PATHEXT',
    'LOCALAPPDATA', 'APPDATA', 'TMP', 'TEMP', 'TMPDIR', 'LANG', 'LC_ALL', 'LC_CTYPE', 'TZ',
    'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME', 'XDG_DATA_HOME', 'XDG_RUNTIME_DIR',
    'NO_PROXY', 'no_proxy', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'DO_NOT_TRACK',
    'GIT_CONFIG_NOSYSTEM', 'GIT_CONFIG_GLOBAL', 'GIT_TERMINAL_PROMPT', 'ACP_COMPAT_STREAM_PORT', ...extras])
  const clean = {}
  for (const [key, value] of Object.entries(source)) {
    const name = process.platform === 'win32' && key.toUpperCase() === 'PATH' ? 'PATH' : key
    if (names.has(name) || /^(OPENCODE|NIKCLI|KILO)_(CONFIG|CONFIG_DIR|CONFIG_CONTENT|TEST_HOME|DISABLE_[A-Z_]+)$/.test(name)) {
      clean[name] = value
    }
  }
  return clean
}

export class SessionPool {
  constructor(command, opts) {
    this.command = command
    const env = agentEnv(process.env, opts['pass-env'])
    this.stream = streamStatus(env, opts.fixes, opts.stream)
    const fixes = new Set(['cancel', 'empty', ...opts.fixes])
    if (this.stream.enabled) fixes.add('stream')
    this.options = { cwd: opts.cwd, env, timeout: opts.timeout, fixes: [...fixes] }
    this.idle = opts.idle
    this.permissionMode = opts.permission
    this.commands = opts['allow-command']
    this.approvalTimeout = opts.approvalTimeout ?? 30000
    this.sessions = new Map()
    this.closing = new Set()
    this.stopped = false
  }

  open() {
    if (this.stream.mode === 'required' && !this.stream.enabled) fail('STREAM_CONFIG')
    if (this.sessions.size + this.closing.size >= 4) fail('SESSION_LIMIT')
    const handle = 's_' + randomBytes(16).toString('hex')
    const entry = { handle, sid: undefined, active: undefined, peer: undefined, timer: undefined }
    const onInterrupt = () => entry.active?.abort('STREAM_INTERRUPTED')
    entry.peer = startPeer(this.command, { ...this.options, onInterrupt }, {
      timeout: this.options.timeout,
      onUpdate: params => {
        const turn = entry.active
        if (!turn?.prompting || !entry.sid || params?.sessionId !== entry.sid || turn.signal.aborted) return
        const update = params.update
        if (['tool_call', 'tool_call_update'].includes(update?.sessionUpdate)) turn.approvals?.observe(update)
        if (update?.sessionUpdate !== 'agent_message_chunk' || update.content?.type !== 'text') return
        const text = update.content.text
        if (typeof text !== 'string') fail('INVALID_RESPONSE')
        turn.size += Buffer.byteLength(text)
        if (turn.size > maxAnswerBytes) fail('OUTPUT_LIMIT')
        turn.text += text
        if (text) turn.progress()
      },
      onPermission: params => this.permission(entry, params)
    })
    this.sessions.set(handle, entry)
    entry.peer.done.then(() => {
      entry.exited = true
      if (!entry.active) void this.dispose(entry)
    })
    return entry
  }

  async permission(entry, params) {
    const turn = entry.active
    if (!turn?.prompting || turn.signal.aborted || turn.denied || params?.sessionId !== entry.sid) return cancelled
    if (turn.approvals && turn.ask && !turn.waiting && ++turn.requests <= 8) {
      turn.waiting = true
      try {
        const ask = async (target, signal) => {
          // A client can abandon a form without ever sending a cancellation.
          const timer = setTimeout(() => turn.abort('APPROVAL_TIMEOUT'), this.approvalTimeout)
          try { return await turn.ask(target, signal) }
          finally { clearTimeout(timer) }
        }
        const optionId = await turn.approvals.approve(params, ask, turn.signal)
        if (optionId && entry.active === turn && !turn.signal.aborted && !turn.denied) {
          return { outcome: 'selected', optionId }
        }
      } catch { /* An absent file or an unavailable approval UI means deny. */ }
      finally { turn.waiting = false }
    }
    if (turn.signal.aborted || entry.active !== turn) return cancelled
    turn.denied = true
    // Let the negative reply reach the agent. Do not wait for it to try a
    // different tool or produce an apparent success after a denial.
    if (!turn.signal.aborted) turn.refuse ??= setTimeout(() => turn.abort('PERMISSION_DENIED'), 75)
    return cancelled
  }

  dispose(entry, cancel = false) {
    if (entry.disposing) return entry.disposing
    this.sessions.delete(entry.handle)
    clearTimeout(entry.timer)
    const turn = entry.active
    turn?.abort('INTERRUPTED')
    const close = async () => {
      if (cancel && turn?.prompting && entry.sid) {
        // Try the ACP notification first. An agent with a blocked pipe still
        // has a hard shutdown bound, independent of the prompt timeout.
        await deadline(entry.peer.notify('session/cancel', { sessionId: entry.sid }), 80).catch(() => {})
        await Promise.race([turn.reply?.catch(() => {}), delay(70)])
      }
      await entry.peer.stop()
    }
    entry.disposing = close().finally(() => this.closing.delete(entry.disposing))
    this.closing.add(entry.disposing)
    return entry.disposing
  }

  async close(handle) {
    const entry = this.sessions.get(handle)
    if (!entry) fail('SESSION_NOT_FOUND')
    if (entry.active) fail('SESSION_BUSY')
    await this.dispose(entry)
    return { closed: true }
  }

  async prompt({ prompt, session }, { signal, ask, progress }) {
    if (this.stopped || signal.aborted) fail('INTERRUPTED')
    const entry = session ? this.sessions.get(session) : this.open()
    if (!entry) fail('SESSION_NOT_FOUND')
    if (entry.active) fail('SESSION_BUSY')
    clearTimeout(entry.timer)
    const controller = new AbortController()
    const abort = reason => controller.abort(Object.assign(new Error(reason), { reason }))
    const cancel = () => abort('INTERRUPTED')
    const turn = { signal: controller.signal, abort, ask, progress, requests: 0, text: '', size: 0 }
    if (ask && this.permissionMode === 'ask') turn.approvals = new ReadApprovals(this.options.cwd)
    if (ask && this.permissionMode === 'ask-tools') turn.approvals = new ToolApprovals(this.options.cwd, this.commands)
    entry.lastTurn = undefined
    entry.active = turn
    signal.addEventListener('abort', cancel, { once: true })
    const timeout = setTimeout(() => abort('TIMEOUT'), this.options.timeout)
    const aborted = new Promise((_, reject) =>
      turn.signal.addEventListener('abort', () => reject(turn.signal.reason), { once: true }))
    try {
      const result = await Promise.race([this.run(entry, turn, prompt), aborted])
      if (turn.signal.aborted) throw turn.signal.reason
      entry.active = undefined
      if (entry.exited) await this.dispose(entry)
      else {
        // A successful response may still be queued behind a blocked stdout.
        // Reclaim an undelivered handle on cancel, but never cancel a newer turn.
        const token = Symbol()
        entry.lastTurn = token
        signal.addEventListener('abort', () => {
          if (entry.lastTurn === token) void this.dispose(entry)
        }, { once: true })
        entry.timer = setTimeout(() => { void this.dispose(entry) }, this.idle)
        entry.timer.unref()
      }
      return result
    } catch (error) {
      await this.dispose(entry, true)
      if (turn.denied) fail('PERMISSION_DENIED')
      throw error
    } finally {
      clearTimeout(timeout)
      clearTimeout(turn.refuse)
      signal.removeEventListener('abort', cancel)
      abort('INTERRUPTED')
    }
  }

  async run(entry, turn, text) {
    const { peer } = entry
    if (!entry.sid) {
      const init = await peer.request('initialize', hello)
      turn.signal.throwIfAborted()
      if (init?.protocolVersion !== 1 || !init.agentCapabilities) fail('UNSUPPORTED_PROTOCOL')
      const result = await peer.request('session/new', { cwd: this.options.cwd, mcpServers: [] })
      turn.signal.throwIfAborted()
      if (!result || typeof result.sessionId !== 'string' || !result.sessionId || result.sessionId.length > 4096) {
        fail('INVALID_SESSION')
      }
      entry.sid = result.sessionId
    }
    turn.prompting = true
    turn.reply = peer.request('session/prompt', { sessionId: entry.sid, prompt: [{ type: 'text', text }] })
    const result = await turn.reply
    turn.prompting = false
    if (turn.denied || turn.waiting) fail('PERMISSION_DENIED')
    if (result?.stopReason === 'cancelled') fail('CANCELLED')
    if (result?.stopReason !== 'end_turn') fail('INCOMPLETE_TURN')
    if (!turn.text.trim()) fail('NO_VISIBLE_OUTPUT')
    return { text: turn.text, session: entry.handle, stopReason: result.stopReason }
  }

  async shutdown() {
    this.stopped = true
    for (const entry of this.sessions.values()) this.dispose(entry, true)
    await Promise.all(this.closing)
  }
}
