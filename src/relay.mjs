import { readFrames, writeFrame } from './frames.mjs'
import { verifyNikcli } from './nikcli.mjs'
import { prepareNikControl } from './nik-control.mjs'
import { Guards } from './guards.mjs'
import { openStreamGate } from './stream.mjs'
import { launch } from './process.mjs'

/**
 * @param {string[]} command
 * @param {string[]} fixes
 * @param {{input?:import('node:stream').Readable, output?:import('node:stream').Writable,
 *   timeout?:number, cwd?:string, env?:NodeJS.ProcessEnv, signal?:AbortSignal, onInterrupt?:()=>void}} [options]
 */
export async function relay(command, fixes, {
  input = process.stdin, output = process.stdout, timeout = 15000, cwd, env = process.env, signal, onInterrupt
} = {}) {
  if (fixes.includes('nikcli')) await verifyNikcli(command)
  const guard = new Guards(fixes, { timeout })
  const gate = fixes.includes('stream') ? await openStreamGate(env, undefined, onInterrupt) : undefined
  let control, proc
  try {
    if (fixes.includes('control')) {
      if (!fixes.includes('nikcli') || !fixes.includes('cancel')) throw new Error('USAGE')
      control = await prepareNikControl(command, gate?.env ?? env)
    }
    if (signal?.aborted) throw new Error('INTERRUPTED')
    proc = launch(control?.command ?? command, { cwd, env: control?.env ?? gate?.env ?? env, boundDrain: !!signal })
    if (!proc.child.pid) {
      await proc.closed
      throw new Error('SPAWN_FAILED')
    }
  } catch (error) {
    control?.close()
    gate?.close()
    throw error
  }
  const { child } = proc
  let ended = false
  let shutdown, idleTimer, stoppedListener = false
  let fail
  const failed = new Promise((_, reject) => { fail = reject })
  const interrupt = () => {
    // A caller may terminate the bridge soon after closing stdin. Stop descendants
    // within that caller's grace window, even if the agent ignores SIGTERM.
    proc.kill('SIGTERM')
    fail(new Error('INTERRUPTED'))
  }
  const broken = () => fail(new Error('WRITE_ERROR'))
  const signals = signal ? [] : ['SIGTERM', 'SIGINT', 'SIGHUP']
  signal?.addEventListener('abort', interrupt, { once: true })
  for (const signal of signals) process.on(signal, interrupt)
  output.on('error', broken)

  // Backpressure per destination. A full pipe must not block the opposite pump.
  const tails = { client: Promise.resolve(), agent: Promise.resolve() }
  function write(writes) {
    return Promise.all(writes.map(({ to, message, raw }) => {
      const stream = to === 'client' ? output : child.stdin
      tails[to] = tails[to].then(async () => {
        let frame = { message, raw }
        if (to === 'agent') {
          if (control) frame = await control.beforeAgent(frame)
          if (!frame || ended) return
          gate?.beforeAgent(frame)
        }
        return writeFrame(stream, frame.message, frame.raw)
      })
      return tails[to]
    }))
  }
  const inject = async frame => {
    if (!ended) await write(guard.receive('agent', frame))
  }
  control?.attach(child.pid, inject, fail)
  const pump = async (from, source) => {
    for await (const frame of readFrames(source)) {
      if (ended) return
      if (from === 'client') await write(guard.receive('client', frame))
      else {
        const response = control ? await control.fromAgent(frame) : frame
        if (response) await inject(gate ? gate.fromAgent(response) : response)
      }
    }
  }
  // Never infer a model completion from inactivity. Only bound explicit ACKs.
  const clock = fixes.length ? setInterval(() => {
    try {
      const writes = guard.expire()
      if (writes.length) write(writes).catch(fail)
    } catch (error) { fail(error) }
  }, 100) : undefined

  const inputTask = pump('client', input).then(() => {
    if (ended) return
    child.stdin.end()
    // The verified listener can keep an otherwise idle Nikcli alive after EOF.
    // Only accept our own shutdown after all request and approval work drained.
    if (control) idleTimer = setTimeout(() => {
      if (!ended && control.idle() && !guard.pending.size && !guard.approvals.size &&
        child.exitCode === null && !child.signalCode) {
        stoppedListener = true
        void proc.stop({ urgent: true })
      }
    }, 50)
    shutdown = setTimeout(() => fail(new Error('AGENT_EXIT')), 1200)
    shutdown.unref()
  })
  inputTask.catch(fail)
  const outputTask = pump('agent', child.stdout).catch(error => {
    if (error.code === 'READ_ERROR' && (child.exitCode !== null || child.signalCode)) throw new Error('AGENT_EXIT')
    throw error
  }).finally(async () => {
    if (!ended) await write(guard.drainText())
  }).then(() => {
    if (!ended && !shutdown) shutdown = setTimeout(() => fail(new Error('AGENT_EXIT')), 1200)
  })
  try {
    const [, exit] = await Promise.race([Promise.all([outputTask, proc.closed]), failed])
    if (exit.error) throw new Error(exit.error)
    const reaped = stoppedListener && ['SIGTERM', 'SIGKILL'].includes(exit.signal)
    if (exit.code !== 0 && !reaped) throw new Error('AGENT_EXIT')
  } finally {
    ended = true
    control?.close()
    gate?.close()
    clearInterval(clock)
    clearTimeout(idleTimer)
    clearTimeout(shutdown)
    input.destroy()
    await proc.stop({ urgent: true })
    output.off('error', broken)
    signal?.removeEventListener('abort', interrupt)
    for (const signal of signals) process.off(signal, interrupt)
  }
}
