import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readdir, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { cli, fixture } from '../src/demo.mjs'
import { withScratch } from '../src/isolation.mjs'

function run({ cwd, env }, ...args) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, env: { ...env, EXTRA_NAME: 'SECRET_SENTINEL' }, encoding: 'utf8', timeout: 10000
  })
  assert.ifError(result.error)
  assert.doesNotMatch(result.stderr + result.stdout, /SECRET_SENTINEL/)
  return result
}

function configured(opts, name, ...args) {
  const { status, stderr, stdout } = run(opts, 'config', '--client', name, ...args)
  assert.equal(status, 0, stderr)
  assert.equal(stderr, '')
  if (name === 'codex') {
    const [section, command, argv, timeout, enabled] = stdout.trim().split('\n')
    assert.equal(section, '[mcp_servers.acp_compat]')
    assert.equal(enabled, 'enabled_tools = ["acp_prompt", "acp_close"]')
    return { command: JSON.parse(command.slice('command = '.length)),
      args: JSON.parse(argv.slice('args = '.length)),
      timeout: Number(timeout.slice('tool_timeout_sec = '.length)) }
  }
  const data = JSON.parse(stdout)
  if (name === 'claude') return data.mcpServers.acp_compat
  return data.mcp.servers.acp_compat
}

test('sample snippets select the shipped example and preserve the working directory', () =>
  withScratch(async opts => {
    const dir = join(opts.cwd, 'working folder 中文')
    await mkdir(dir)
    for (const name of ['claude', 'codex', 'zcode']) {
      const server = configured(opts, name, '--cwd', dir, '--sample')
      assert.equal(server.command, process.execPath)
      assert.deepEqual(server.args, [cli, 'mcp', '--cwd', await realpath(dir), '--', process.execPath, fixture, 'acp', 'memory'])
      if (name === 'zcode') {
        assert.equal(server.enabled, true)
        assert.equal(server.protocolVersion, 'legacy')
        assert.equal(server.timeoutMs, 75000)
      }
      if (name === 'codex') assert.equal(server.timeout, 75)
      else assert.equal(server.type, 'stdio')
    }
    assert.deepEqual(await readdir(dir), [])
    assert.deepEqual(await readdir(opts.cwd), ['working folder 中文'])
  }))

test('config escapes arguments, propagates named flags and never starts the program', () =>
  withScratch(async opts => {
    const code = 'require("node:fs").writeFileSync("unexpected", "a\\\\b")'
    for (const name of ['claude', 'codex', 'zcode']) {
      const args = ['--permission', 'ask', '--timeout-ms', '1501', '--idle-ms', '30000', '--fix', 'stream',
        '--pass-env', 'EXTRA_NAME', '--pass-env', 'SECOND', '--', process.execPath, '-e', code]
      const server = configured(opts, name, ...args)
      assert.deepEqual(server.args, [cli, 'mcp', '--cwd', await realpath(opts.cwd), ...args])
      assert.equal(server.env, undefined)
      if (name === 'codex') assert.equal(server.timeout, 17)
      if (name === 'zcode') assert.equal(server.timeoutMs, 16501)
    }
    assert.deepEqual(await readdir(opts.cwd), [])
  }))

test('bad client, command and privilege flags fail before any configuration is printed', () =>
  withScratch(async opts => {
    for (const args of [['--sample'], ['--client', 'unknown', '--sample'], ['--client', 'claude'],
      ['--client', 'claude', '--sample', '--', process.execPath], ['--client', 'claude', '--', 'nonexistent-example'],
      ...[['--permission', 'allow'], ['--timeout-ms', '99'], ['--idle-ms', '3600001'], ['--fix', 'control'],
        ['--pass-env', 'ANY=thing'], ['--pass-env', '*'], ['--cwd', 'missing']]
        .map(pair => ['--client', 'zcode', '--sample', ...pair])]) {
      const output = run(opts, 'config', ...args)
      assert.notEqual(output.status, 0)
      assert.equal(output.stdout, '')
      assert.match(output.stderr, /USAGE|AGENT_NOT_FOUND/)
    }
    assert.deepEqual(await readdir(opts.cwd), [])
  }))

test('installed entry point exercises both MCP tools offline', () => withScratch(async opts => {
  const result = run(opts, 'demo', '--mcp', '--json')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { command: 'demo-mcp', ok: true, turns: 2, recalled: true,
    closed: true, expired: true })
  assert.deepEqual(await readdir(opts.cwd), [])
}))
