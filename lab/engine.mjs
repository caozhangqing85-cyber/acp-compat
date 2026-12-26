// Optional, pinned CPU experiment. Nothing is installed, downloaded or used on a normal run.
import { createHash, randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { restricted, sandboxAvailable, unusedPort, withScratch } from '../src/isolation.mjs'
import { capture, launch } from '../src/process.mjs'

const build = 'llama-b13718'
const archiveHash = '51e7cdb802fd2cf885bee0ef85ae0af97c4d39527b25d0cc19825ac86fbfd852'
const modelHash = '2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d'

export async function verifiedCopy(source, dest, size, expected) {
  const info = await stat(source).catch(() => null)
  if (!info?.isFile() || info.size !== size) throw new Error('INPUT_MISMATCH')
  await copyFile(source, dest)
  const hash = createHash('sha256')
  for await (const part of createReadStream(dest)) hash.update(part)
  if (hash.digest('hex') !== expected) throw new Error('INPUT_MISMATCH')
}

export async function withEngine(archive, weights, job) {
  if (process.arch !== 'arm64' || !await sandboxAvailable()) throw new Error('SANDBOX_UNAVAILABLE')
  return withScratch(async opts => {
    const { root, env } = opts
    const bundle = join(root, 'engine.tar.gz')
    const model = join(root, 'model.gguf')
    await verifiedCopy(archive, bundle, 17924462, archiveHash)
    await verifiedCopy(weights, model, 105454432, modelHash)
    const unpack = await restricted(['/usr/bin/tar', '-xzf', bundle, '-C', root], root)
    await capture(unpack, opts, 65536, 20000)
    const port = await unusedPort()
    const key = randomBytes(32).toString('hex')
    const address = 'http://127.0.0.1:' + port
    Object.assign(env, { VECLIB_MAXIMUM_THREADS: '1', OMP_NUM_THREADS: '1', GGML_METAL_DISABLE: '1' })
    const args = await restricted([join(root, build, 'llama-server'),
      '--model', model, '--alias', 'alpha', '--host', '127.0.0.1', '--port', String(port), '--api-key', key,
      '--offline', '--no-webui', '--no-slots', '--no-warmup', '--log-disable',
      '--device', 'none', '--gpu-layers', '0', '--threads', '1', '--threads-batch', '1', '--threads-http', '2',
      '--seed', '914', '--temp', '0', '--parallel', '1', '--ctx-size', '16384', '--predict', '96'
    ], root)
    const proc = launch(['/usr/bin/nice', '-n', '15', ...args], opts)
    proc.child.stdout.resume()
    try {
      for (let i = 0; i < 150; i++) {
        if (proc.child.exitCode !== null || proc.child.signalCode || opts.signal.aborted) break
        const health = await fetch(address + '/health', { signal: AbortSignal.timeout(500),
          redirect: 'error', headers: { Authorization: 'Bearer ' + key } }).catch(() => null)
        await health?.body?.cancel()
        if (health?.ok) return await job({ address, key })
        await delay(100)
      }
      throw new Error('ENGINE_UNAVAILABLE')
    } finally { await proc.stop({ urgent: true }) }
  })
}
