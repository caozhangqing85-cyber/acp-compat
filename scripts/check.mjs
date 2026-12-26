// Offline release checks for this local tree. Never print file contents or absolute paths.
import { spawnSync } from 'node:child_process'
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hello } from '../src/client.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
if (!manifest.private || manifest.version !== hello.clientInfo.version ||
  Object.keys(manifest.dependencies ?? {}).length) throw new Error('Unexpected package settings')

const code = []
const tests = []
const leaks = [
  /\/(?:Users|home)\/[^\s"'`/]+\//,
  /(?:BEGIN [A-Z ]+PRIVATE KEY|gh[pousr]_[a-zA-Z0-9]{25,}|sk-[a-zA-Z0-9_-]{24,})/,
  /\b(?:https?|ssh):\/\/[^\s/]+:[^\s/@]+@/,
  /\b(?:file:\/\/|[A-Z]:\\Users\\)/,
  /[\w.+-]+@[\w-]+\.[a-z]{2,}/i
]

async function inspect(dir) {
  for (const item of await readdir(join(root, dir), { withFileTypes: true })) {
    if (!dir && ['.git', 'node_modules', 'coverage', '.DS_Store', 'reports'].includes(item.name)) continue
    const path = join(dir, item.name)
    if (item.isDirectory()) {
      await inspect(path)
      continue
    }
    if (!item.isFile() || /(^\.env|^\.npmrc$|\.(?:log|jsonl|ndjson|db|zip|tgz|tar\.gz|sqlite|gguf|dylib|key|pem))/.test(item.name) ||
      (await stat(join(root, path))).size > 1024 * 1024) throw new Error('Unexpected local artifact')
    const text = await readFile(join(root, path), 'utf8')
    if (leaks.some(pattern => pattern.test(text))) throw new Error('Review sensitive data in ' + path)
    if (/\.[cm]js$/.test(path) || path === manifest.bin['acp-compat']) {
      if (/^import .* from ['"](?!node:|\.\.?\/)/m.test(text)) throw new Error('Non-local module in ' + path)
      if (/[\t ]+$/m.test(text)) throw new Error('Trailing spaces in ' + path)
      code.push(path)
      if (path.endsWith('.test.mjs')) tests.push(path)
    }
  }
}

function node(args) {
  const result = spawnSync(process.execPath, args, { cwd: root, stdio: 'inherit' })
  if (result.status !== 0) process.exit(1)
}

await inspect('')
if (!tests.length) throw new Error('Test files missing')
for (const path of code) node(['--check', path])
console.log('Local source checks passed · ' + code.length + ' JS files')
node(['--test', ...tests.sort()])
