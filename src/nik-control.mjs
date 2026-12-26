import { randomUUID } from 'node:crypto'
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { isNikcliPeer } from './nikcli.mjs'
import { privateApi, unavailable } from './nik-api.mjs'

const setup = new Set(['session/new', 'session/load', 'session/fork', 'session/resume'])
const teardown = new Set(['session/close', 'session/delete'])
const identifier = id => typeof id === 'string' && /^[\w-]{1,256}$/.test(id)

// The 1.434.0 ACP service returns end_turn even if the backend aborted.
// An idle session or the previous turn's error cannot establish cancellation.
async function latest(turn) {
  const rows = await turn.query('/session/' + turn.sid + '/message?limit=1')
  if (!Array.isArray(rows)) throw unavailable()
  return rows.at(-1)
}

function fresh(turn, info) {
  return info?.role === 'assistant' && info.sessionID === turn.sid && identifier(info.id) &&
    identifier(info.parentID) && info.id !== turn.previous?.id &&
    info.parentID !== turn.previous?.parentID && info.parentID !== turn.previous?.id &&
    Number.isSafeInteger(info.time?.created) && info.time.created >= turn.started
}

const choices = [
  { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
  { optionId: 'reject', name: 'Reject once', kind: 'reject_once' }
]

async function permissions(turn) {
  const list = await turn.query('/permission')
  if (!Array.isArray(list)) throw unavailable()
  return list.filter(p => p?.sessionID === turn.sid && identifier(p.id))
}

async function respond(turn, id, allow = false) {
  if (turn.answered.has(id)) return
  if (turn.answered.size >= 128) throw unavailable()
  turn.answered.add(id)
  let granted = false
  const ok = await turn.query('/permission/' + id + '/reply', allow ? 'once' : 'reject', () => {
    granted = !turn.closed && !turn.cancelling && !turn.closing && turn.ask?.request === id &&
      turn.calls.get(turn.ask.callID) === turn.ask.file && fileIdentity(turn, turn.ask.file) === turn.ask.identity
    return granted
  })
  if (ok !== true) throw unavailable()
  if (!granted && turn.stopping?.request === id) turn.stopping.rejected = true
}

// A read may only name an existing regular file under the session root.
// Recheck the path and identity immediately before sending the decision too.
function fileIdentity(turn, file) {
  if (typeof file !== 'string' || file.length > 4096 || /[\x00-\x1f\x7f*?\u202a-\u202e\u2066-\u2069]/.test(file) ||
    !isAbsolute(file) || file !== resolve(file)) return
  const sub = relative(turn.cwd, file)
  if (!sub || isAbsolute(sub) || sub.split('/').includes('..')) return
  try {
    if (!turn.root || realpathSync.native(file) !== resolve(turn.root, sub)) return
    const stat = lstatSync(file, { bigint: true })
    if (stat.isFile() && stat.nlink === 1n) return [stat.dev, stat.ino, stat.ctimeNs].join('/')
  } catch { /* An unverifiable path must not be approved. */ }
}

function nativeFile(update) {
  const file = update.rawInput?.filePath
  if (update.kind === 'read' && typeof file === 'string' && file.length <= 4096 &&
    (update.rawInput.path === undefined || update.rawInput.path === file) &&
    Array.isArray(update.locations) && update.locations.length && update.locations.every(l => l?.path === file)) {
    return file
  }
}

// A different turn's request is left untouched, not rejected. Unsupported
// permissions from the active call receive a refusal without presenting UI.
async function currentTool(turn, request, message = undefined) {
  if (!turn.calls.has(request.tool?.callID)) return
  const last = message ?? await latest(turn)
  if (!fresh(turn, last?.info) || last.info.id !== request.tool.messageID || !Array.isArray(last.parts)) return
  const matches = last.parts.filter(p => p?.type === 'tool' && p.callID === request.tool.callID)
  if (matches.length === 1 && matches[0].state?.status === 'running') return matches[0]
}

function readTarget(turn, request, part) {
  const { tool, patterns } = request
  const file = Array.isArray(patterns) && patterns.length === 1 ? patterns[0] : undefined
  if (request.permission !== 'read' || part.tool !== 'read' || part.state.input?.filePath !== file ||
    turn.calls.get(tool.callID) !== file) return
  const identity = fileIdentity(turn, file)
  if (identity) return { file, identity }
}

function observeTools(turn, emit, fail, prefix) {
  let timer, busy = false
  function start(ms) {
    if (turn.closed || turn.cancelling || turn.closing || busy || timer || turn.ask || !turn.calls.size) return
    timer = setTimeout(() => {
      timer = undefined
      background(scan)
    }, ms)
    timer.unref()
  }

  function background(job) {
    busy = true
    job().then(() => { busy = false; start(180) }, error => {
      if (!turn.closed && !turn.cancelling) fail(error)
    })
  }

  async function scan() {
    const list = await permissions(turn)
    const candidates = list.filter(p => !turn.answered.has(p.id) && turn.calls.has(p.tool?.callID))
    if (!candidates.length || turn.closed || turn.closing) return
    const last = await latest(turn)
    const target = candidates.find(p => p.tool.messageID === last?.info?.id)
    if (!target || !last) return
    const part = await currentTool(turn, target, last)
    if (!part || turn.closed || turn.closing) return
    const read = readTarget(turn, target, part)
    if (!read || turn.cancelling) return respond(turn, target.id)
    const { file, identity } = read
    const token = prefix + randomUUID()
    const { callID, messageID } = target.tool
    turn.ask = { token, request: target.id, file, identity, callID, messageID }
    await emit({ message: { jsonrpc: '2.0', id: token, method: 'session/request_permission', params: {
      sessionId: turn.sid, options: choices,
      toolCall: { toolCallId: callID, kind: 'read', status: 'pending', title: 'Read ' + file,
        rawInput: { filePath: file }, locations: [{ path: file }] }
    } } })
  }

  async function decide(ask, allow) {
    const list = await permissions(turn)
    const target = list.find(p => p.id === ask.request)
    if (target && target.tool?.callID === ask.callID && target.tool?.messageID === ask.messageID && !turn.closed) {
      const part = await currentTool(turn, target)
      if (part && !turn.closed) {
        const read = readTarget(turn, target, part)
        await respond(turn, ask.request, allow && !turn.cancelling &&
          read?.file === ask.file && read?.identity === ask.identity)
      }
    }
    turn.ask = undefined
  }

  return {
    update(update) {
      if (update?.sessionUpdate !== 'tool_call' && update?.sessionUpdate !== 'tool_call_update') return
      const id = update.toolCallId
      if (update.status !== 'in_progress') {
        if (update.status === 'completed' || update.status === 'failed') turn.calls.delete(id)
        return
      }
      if (turn.calls.size >= 128 || typeof id !== 'string' || !id || id.length > 4096) throw unavailable()
      // A title-only delta carries no new identity. A conflicting path or
      // tool kind, however, must invalidate the old candidate.
      if (!turn.calls.has(id) || update.sessionUpdate === 'tool_call' ||
        ['kind', 'rawInput', 'locations'].some(key => Object.hasOwn(update, key))) {
        turn.calls.set(id, nativeFile(update))
      }
      start(0)
    },
    answer(message) {
      const ask = turn.ask
      if (!ask || ask.token !== message.id || ask.deciding) return
      ask.deciding = true
      const outcome = message.result?.outcome
      background(() => decide(ask, !message.error && outcome?.outcome === 'selected' && outcome.optionId === 'once'))
    },
    resume() { start(0) },
    close() { turn.closed = true; clearTimeout(timer) }
  }
}

// In this release an aborted read can remain marked running indefinitely.
// Close only the exact read that was waiting when the user stopped the turn.
async function closeWithheldRead(turn, last, emit) {
  const ask = turn.stopping
  if (!ask?.rejected || ask.messageID !== last.info.id || turn.calls.get(ask.callID) !== ask.file ||
    !Array.isArray(last.parts)) return
  const parts = last.parts.filter(p => p?.type === 'tool' && p.callID === ask.callID)
  if (parts.length !== 1 || parts[0].tool !== 'read' || parts[0].state?.status !== 'running' ||
    parts[0].state.input?.filePath !== ask.file) return
  const update = { sessionUpdate: 'tool_call_update', toolCallId: ask.callID, kind: 'read', status: 'failed',
    content: [{ type: 'content', content: { type: 'text', text: 'Read cancelled before approval.' } }] }
  await emit({ message: { jsonrpc: '2.0', method: 'session/update', params: { sessionId: turn.sid, update } } })
}

async function confirmed(turn) {
  for (let n = 0; n < 4; n++) {
    if (n) await delay(40)
    const pending = await permissions(turn)
    for (const p of pending) {
      if (await currentTool(turn, p)) await respond(turn, p.id)
    }
    if (pending.length) continue
    const last = await latest(turn)
    if (!fresh(turn, last?.info) || last.info.error?.name !== 'MessageAbortedError' ||
      !Number.isSafeInteger(last.info.time.completed) || last.info.time.completed < last.info.time.created) continue
    const status = await turn.query('/session/status')
    if (status && typeof status === 'object' && !Array.isArray(status) &&
      (!Object.hasOwn(status, turn.sid) || status[turn.sid]?.type === 'idle')) return last
  }
}

export async function prepareNikControl(command, env) {
  const api = await privateApi(command, env)
  const pending = new Map()
  const sessions = new Map()
  const prefix = 'nik-permission-' + randomUUID() + '-'
  let pid, emit, fail
  let verified = false

  async function beforeAgent(frame) {
    const { id, method, params } = frame.message
    if (method === undefined && typeof id === 'string' && id.startsWith(prefix)) {
      for (const state of sessions.values()) state.turn?.tools.answer(frame.message)
      return null
    }
    const sid = params?.sessionId
    const session = sessions.get(sid)
    if (method !== undefined && id !== undefined) {
      if (pending.has(id) || pending.size >= 512) throw unavailable()
      if (method !== 'session/prompt') pending.set(id, { method, sid, cwd: params?.cwd })
    }
    if (method === 'session/prompt') {
      if (!verified || !session || id === undefined || session.turn) throw unavailable()
      const query = (path, reply = undefined, allow = undefined) => api.exchange(pid,
        path + (path.includes('?') ? '&' : '?') + 'directory=' + encodeURIComponent(session.cwd), reply, allow)
      const previous = (await latest({ sid, query }))?.info
      let root
      try { root = realpathSync.native(session.cwd) } catch { /* Decline local read permissions. */ }
      session.turn = { sid, query, cwd: session.cwd, root, started: Date.now(),
        previous: { id: previous?.id, parentID: previous?.parentID },
        calls: new Map(), answered: new Set() }
      session.turn.tools = observeTools(session.turn, emit, fail, prefix)
      pending.set(id, { method, session })
    }
    if (method === 'session/cancel' && session?.turn) {
      session.turn.stopping = session.turn.ask
      session.turn.cancelling = true
    }
    if (teardown.has(method) && id !== undefined && session?.turn) session.turn.closing = true
    return frame
  }

  async function fromAgent(frame) {
    const { id, method, result, params } = frame.message
    if (method === 'session/update') sessions.get(params?.sessionId)?.turn?.tools.update(params?.update)
    if (method !== undefined || !pending.has(id)) return frame
    const job = pending.get(id)
    pending.delete(id)
    if (job.method === 'initialize' && result) {
      if (!isNikcliPeer(result)) throw new Error('UNTESTED_AGENT')
      await api.exchange(pid, '/permission', undefined, undefined)
      verified = true
    }
    if (setup.has(job.method) && result) {
      const sid = result.sessionId ?? job.sid
      if (!verified || !identifier(sid) || typeof job.cwd !== 'string' || !isAbsolute(job.cwd)) throw unavailable()
      sessions.set(sid, { cwd: job.cwd })
    }
    if (teardown.has(job.method)) {
      const turn = sessions.get(job.sid)?.turn
      if (!frame.message.error) {
        turn?.tools.close()
        sessions.delete(job.sid)
      } else if (turn) {
        turn.closing = false
        turn.tools.resume()
      }
    }
    if (job.method === 'session/prompt') {
      const { turn } = job.session
      turn.tools.close()
      job.session.turn = undefined
      if (turn.cancelling && result?.stopReason === 'end_turn') {
        const proof = await confirmed(turn).catch(() => undefined)
        if (!proof) return frame
        await closeWithheldRead(turn, proof, emit)
        return { message: { ...frame.message, result: { ...result, stopReason: 'cancelled' } } }
      }
    }
    return frame
  }

  return {
    command: api.command, env: api.env,
    attach(childPid, send, onError) { pid = childPid; emit = send; fail = onError },
    idle: () => verified && !pending.size && ![...sessions.values()].some(state => state.turn),
    beforeAgent, fromAgent, close() {
      for (const state of sessions.values()) state.turn?.tools.close()
      api.close()
    }
  }
}
