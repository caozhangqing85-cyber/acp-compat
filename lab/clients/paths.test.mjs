import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { withScratch } from '../../src/isolation.mjs'

const script = fileURLToPath(new URL('./sample.mjs', import.meta.url))
const mac = process.platform === 'darwin' && process.arch === 'arm64'

function sample(args, paths) {
  return withScratch(({ cwd, env }) => {
    const result = spawnSync(process.execPath, [script, ...args], {
      cwd, env: { ...env, ...paths }, encoding: 'utf8', timeout: 10000
    })
    assert.ifError(result.error)
    assert.equal(result.stderr.includes(script), false)
    assert.doesNotMatch(result.stderr, /private-example|hosts\.mjs|\n\s+at /)
    return result
  })
}

test('help and usage work with malformed paths for every client and OpenCode', async () => {
  const paths = { ACP_LAB_CLAUDE: 'private-example', ACP_LAB_CODEX: '', ACP_LAB_OPENCODE: '',
    ACP_LAB_ZCODE_NODE: '', ACP_LAB_ZCODE_RESOURCES: '' }
  const help = await sample(['--help'], paths)
  assert.equal(help.status, 0)
  assert.match(help.stdout, /--caller claude\|codex\|zcode/)
  assert.equal(help.stderr, '')
  const usage = await sample(['--caller', 'unknown'], paths)
  assert.equal(usage.status, 2)
  assert.match(usage.stderr, /USAGE/)
})

test('a single-client check ignores unrelated broken overrides', async () => {
  // Use Node itself as the wrong CLI version. No installed client is required.
  const row = await sample(['--caller', 'claude'], {
    ACP_LAB_CLAUDE: process.execPath, ACP_LAB_CODEX: '', ACP_LAB_ZCODE_NODE: '', ACP_LAB_OPENCODE: ''
  })
  assert.equal(row.status, 1)
  assert.match(row.stderr, mac ? /Check claude/ : /macOS/)
  assert.doesNotMatch(row.stderr, /INVALID_PATH|ACP_LAB_CODEX|ACP_LAB_ZCODE|ACP_LAB_OPENCODE/)
})

test('bad selected overrides identify only the variable and how to fix it', async () => {
  for (const [name, key, value] of [
    ['codex', 'ACP_LAB_CODEX', ''], ['claude', 'ACP_LAB_CLAUDE', 'private-example'],
    ['zcode', 'ACP_LAB_ZCODE_NODE', ''], ['zcode', 'ACP_LAB_ZCODE_RESOURCES', 'private-example']
  ]) {
    const row = await sample(['--caller', name], { [key]: value })
    assert.equal(row.status, 1)
    assert.equal(row.stdout, '')
    if (mac) {
      assert.ok(row.stderr.includes(key))
      assert.match(row.stderr, /absolute path/)
      assert.match(row.stderr, /绝对路径/)
    } else assert.match(row.stderr, /macOS/)
  }
})
