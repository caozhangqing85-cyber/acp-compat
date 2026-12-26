// Offline smoke tests for an ordinary checkout. No client installation, model,
// package manager or OS-specific sandbox is required.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { cli } from '../src/demo.mjs'
import { withScratch } from '../src/isolation.mjs'
import { capture } from '../src/process.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const suites = ['platform', 'config', 'frames', 'guards', 'mcp-wire', 'mcp-read', 'mcp-actions',
  'mcp-parallel', 'mcp-stream', 'mcp-cut-approval', 'action-cli', 'self-check', 'sse', 'stream', 'stream-edge']
const tests = suites.map(name => 'test/' + name + '.test.mjs')
console.log(process.platform, process.arch, 'Node', process.versions.node)
await withScratch(async opts => {
  const run = (...args) => capture([process.execPath, cli, ...args], opts, 65536, 30000)
  const demo = JSON.parse(await run('demo', '--json'))
  assert.equal(demo.ok, true)
  const mcp = JSON.parse(await run('demo', '--mcp', '--json'))
  assert.ok(mcp.ok && mcp.recalled && mcp.closed && mcp.expired)
  const check = JSON.parse(await run('check', '--json'))
  assert.ok(check.ok && check.mcp.recalled && check.mcp.expired && check.detector.truncationRejected)
  console.log('Offline demos and self-check passed')
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', ...tests], {
    cwd: root, env: opts.env, stdio: 'inherit', timeout: 240000, windowsHide: true
  })
  assert.ifError(result.error)
  assert.equal(result.status, 0, 'Offline test suite failed')
})
