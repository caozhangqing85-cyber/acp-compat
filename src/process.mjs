import { spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { windowsExecutable } from './isolation.mjs'

// Start a dedicated process group where possible. No shell interpolation or stderr logging.
/** @param {string[]} command @param {{cwd?: string, env?: NodeJS.ProcessEnv, signal?: AbortSignal, boundDrain?: boolean}} [options] */
export function launch(command, { cwd, env, signal, boundDrain = false } = {}) {
  if (signal?.aborted) throw new Error('INTERRUPTED')
  const [program, ...args] = command
  const group = process.platform !== 'win32'
  const file = group ? program : windowsExecutable(program, env, cwd)
  if (!file) throw new Error('SPAWN_FAILED')
  const child = spawn(file, args, { cwd, env, detached: group, stdio: ['pipe', 'pipe', 'ignore'],
    shell: false, windowsHide: true })
  let finished = false
  let stopping, drainTimer
  function disconnect() {
    child.stdin.destroy()
    child.stdout.destroy()
  }
  const closed = new Promise(resolve => {
    child.once('error', () => resolve({ error: 'SPAWN_FAILED' }))
    // A helper may inherit stdout. Waiting for 'close' before reaping
    // that process group would wait for the helper to release the pipe.
    child.once('exit', () => {
      if (group) kill('SIGKILL')
      finished = true
      // A detached helper can keep the pipes open in another process group.
      // Bound the MCP drain without ever signalling an unrelated process.
      if (!group || boundDrain || stopping) {
        drainTimer = setTimeout(disconnect, 250)
        drainTimer.unref()
      }
    })
    child.once('close', (code, signal) => {
      clearTimeout(drainTimer)
      finished = true
      resolve({ code, signal })
    })
  })
  child.stdin.on('error', () => {}) // The pending write and/or close reports the failure.
  function kill(signal) {
    if (finished || !child.pid) return
    try {
      if (group) process.kill(-child.pid, signal)
      else child.kill(signal)
    } catch { /* The process group already exited. */ }
  }
  function stop(opts) {
    return stopping ??= terminate(opts)
  }
  async function terminate({ urgent = false } = {}) {
    if (finished) {
      disconnect()
      return closed
    }
    child.stdin.end()
    const grace = ms => Promise.race([closed, delay(ms, undefined, { ref: false })])
    if (urgent || !await grace(350)) {
      kill('SIGTERM')
      if (!await grace(urgent ? 200 : 900)) kill('SIGKILL')
    }
    return closed
  }
  if (signal) {
    const abort = () => { kill('SIGTERM'); void stop() }
    signal.addEventListener('abort', abort, { once: true })
    closed.then(() => signal.removeEventListener('abort', abort))
  }
  return { child, closed, stop, kill }
}

export function deadline(promise, ms, code = 'TIMEOUT') {
  let timer
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(code)), ms)
  })]).finally(() => clearTimeout(timer))
}

export async function capture(command, opts, maxBytes = 65536, ms = 8000) {
  const proc = launch(command, opts)
  const collect = async () => {
    let size = 0
    const chunks = []
    for await (const chunk of proc.child.stdout) {
      size += chunk.length
      if (size > maxBytes) throw new Error('OUTPUT_LIMIT')
      chunks.push(chunk)
    }
    if ((await proc.closed).code !== 0) throw new Error('COMMAND_FAILED')
    return Buffer.concat(chunks).toString('utf8')
  }
  try {
    proc.child.stdin.end()
    return await deadline(collect(), ms)
  } finally {
    await proc.stop()
  }
}
