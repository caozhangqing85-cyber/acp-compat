import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { cli } from '../src/demo.mjs'
import { withScratch } from '../src/isolation.mjs'

function config({ cwd, env }, ...settings) {
  const result = spawnSync(process.execPath, [cli, 'config', '--client', 'claude', ...settings,
    '--', process.execPath, '--version'], { cwd, env, encoding: 'utf8', timeout: 5000 })
  assert.ifError(result.error)
  return result
}

test('the operator explicitly opts into tool forms and names each command in the generated config', () =>
  withScratch(async opts => {
    for (const stream of ['required', 'auto', 'off']) {
      const flags = ['--permission', 'ask-tools', '--stream', stream,
        '--allow-command', 'node verify.mjs', '--allow-command', 'npm test']
      const result = config(opts, ...flags)
      assert.equal(result.status, 0, result.stderr)
      const { args } = JSON.parse(result.stdout).mcpServers.acp_compat
      assert.deepEqual(args.slice(4, args.indexOf('--')), flags)
    }
  }))

test('unscoped command grants, ambiguous stream modes and broad command patterns fail before printing config', () =>
  withScratch(async opts => {
    for (const flags of [
      ['--stream', 'always'], ['--stream', 'off', '--fix', 'stream'],
      ['--allow-command', 'npm test'], ['--permission', 'ask', '--allow-command', 'npm test'],
      ...['', '*', 'node ../tool.js', 'node a && node b', 'npm test\n', 'cmd /c file', 'sh -c echo', 'echo $HOME']
        .map(c => ['--permission', 'ask-tools', '--allow-command', c])
    ]) {
      const result = config(opts, ...flags)
      assert.equal(result.status, 2, JSON.stringify(flags))
      assert.equal(result.stdout, '')
      assert.match(result.stderr, /USAGE|INVALID_COMMAND/)
      assert.ok(!result.stderr.includes(opts.cwd))
    }
  }))

test('a client exercise needs a single named client and uses only the dedicated lab', () =>
  withScratch(async ({ cwd, env }) => {
    for (const args of [[], ['--client', 'codex', '--', process.execPath, '--version'],
      ['--client', 'zcode', '--stream', 'off'], ['--client', 'claude', '--timeout-ms', '1234']]) {
      const result = spawnSync(process.execPath, [cli, 'check', '--json', '--exercise', ...args],
        { env, cwd, encoding: 'utf8', timeout: 5000 })
      assert.equal(result.status, 2)
      assert.deepEqual(JSON.parse(result.stdout), { ok: false, error: 'USAGE' })
    }
  }))
