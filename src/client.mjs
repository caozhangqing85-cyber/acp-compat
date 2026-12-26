import { readFrames, writeFrame } from './frames.mjs'
import { deadline, launch } from './process.mjs'

export const hello = {
  protocolVersion: 1,
  clientInfo: { name: 'acp-compat', version: '0.3.1' },
  clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }
}

export class PeerError extends Error {
  constructor(code, message) {
    super('RPC_ERROR')
    if (code === -32070 && ['CANCEL_UNCONFIRMED', 'CANCEL_TIMEOUT', 'CONFIG_UNCONFIRMED',
      'CONFIG_INVALID', 'CONFIG_TIMEOUT', 'NO_VISIBLE_OUTPUT', 'ECHO_ONLY', 'STREAM_INTERRUPTED', 'STREAM_UNVERIFIED', 'STREAM_BUSY'].includes(message)) this.reason = message
    this.rpcCode = code
  }
}

// The client never implements filesystem or terminal callbacks.
/** @typedef {{onUpdate?: (params: any) => void, onPermission?: (params: any) => object, timeout?: number}} Handlers */
/**
 * @param {string[]} command
 * @param {{cwd?:string, env?:NodeJS.ProcessEnv}} opts
 * @param {Handlers} [handlers]
 */
export function connect(command, opts, handlers = {}) {
  const proc = launch(command, opts)
  return connectStreams(proc.child.stdout, proc.child.stdin, async () => (await proc.stop()).code === 0, handlers)
}

// Shared by the standalone diagnostic client and the in-process MCP relay.
/**
 * @param {import('node:stream').Readable} input
 * @param {import('node:stream').Writable} output
 * @param {() => Promise<boolean>} stop
 * @param {Handlers} [handlers]
 */
export function connectStreams(input, output, stop, { onUpdate, onPermission, timeout = 10000 } = {}) {
  const pending = new Map()
  const send = message => writeFrame(output, { jsonrpc: '2.0', ...message })
  let nextId = 0
  let failure
  let answering = 0
  const fail = err => {
    failure ??= err
    for (const pair of pending.values()) pair.reject(failure)
  }
  async function answerPermission(id, params) {
    answering++
    try {
      const outcome = await onPermission?.(params) ?? { outcome: 'cancelled' }
      if (!failure) await send({ id, result: { outcome } })
    } catch (error) { fail(error) }
    finally { answering-- }
  }
  const pump = async () => {
    for await (const { message } of readFrames(input)) {
      const { id, method, params, result, error } = message
      if (method === undefined) {
        const pair = pending.get(id)
        if (!pair) continue
        if (error) pair.reject(new PeerError(error.code, error.message))
        else pair.resolve(result)
      } else if (id !== undefined) {
        if (method === 'session/request_permission') {
          // The matching tool update can arrive *after* the approval request.
          // Keep reading while the diagnostic client waits for the file identity.
          if (answering >= 32) throw new Error('REQUEST_LIMIT')
          void answerPermission(id, params)
        } else {
          await send({ id, error: { code: -32601, message: 'Unsupported callback' } })
        }
      } else if (method === 'session/update') onUpdate?.(params)
    }
    throw new Error('AGENT_EXIT')
  }
  const drained = pump().catch(fail)
  async function request(method, params) {
    if (failure) throw failure
    const id = nextId++
    const reply = new Promise((resolve, reject) => pending.set(id, { resolve, reject }))
    try {
      const [, result] = await deadline(Promise.all([send({ id, method, params }), reply]), timeout)
      return result
    } finally { pending.delete(id) }
  }
  return {
    request, notify: (method, params) => send({ method, params }),
    async stop() {
      const ok = await stop()
      await drained
      return ok
    }
  }
}
