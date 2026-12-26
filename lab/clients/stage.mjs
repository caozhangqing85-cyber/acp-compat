// Opt-in macOS lab. The child process tree has no access to user homes,
// normal keychains, or remote endpoints. No client settings are installed.
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:net'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const checkout = fileURLToPath(new URL('../../', import.meta.url))
const manifest = readFileSync(join(checkout, 'package.json'))
const version = JSON.parse(manifest.toString('utf8')).version
const fixes = ['cancel', 'empty', 'stream']

// Pin the runtime in memory so editing this checkout during a matrix run
// cannot silently change the implementation between client cases.
const source = readdirSync(join(checkout, 'src'), { withFileTypes: true })
  .filter(item => item.isFile() && item.name.endsWith('.mjs'))
  .map(item => 'src/' + item.name)
const files = new Map()
const hash = createHash('sha256')
for (const name of ['bin/acp-compat', ...source.sort()]) {
  const content = readFileSync(join(checkout, name))
  files.set(name, content)
  hash.update(name + '\0').update(content).update('\0')
}
const runtimeSha256 = hash.digest('hex')
files.set('package.json', manifest)
files.set('policy.mjs', readFileSync(new URL('policy.mjs', import.meta.url)))

function stage(root) {
  for (const name of ['src', 'bin']) mkdirSync(join(root, name), { mode: 0o700 })
  for (const [name, content] of files) writeFileSync(join(root, name), content, { mode: 0o600, flag: 'wx' })
}

async function portsReleased(ports) {
  const free = port => new Promise(resolve => {
    const server = createServer()
    server.once('error', () => resolve(false))
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)))
  })
  for (let i = 0; i < 30; i++) {
    if ((await Promise.all(ports.map(free))).every(Boolean)) return true
    await delay(100)
  }
  return false
}

export { stage, portsReleased, runtimeSha256, version, fixes }
