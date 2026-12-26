import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdir, readdir, realpath, symlink, writeFile } from 'node:fs/promises'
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
      assert.deepEqual(server.args, [cli, 'mcp', '--cwd', await realpath(dir), '--stream', 'off', '--', process.execPath, fixture, 'acp', 'memory'])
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
      ...[['--permission', 'allow'], ['--approval-timeout-ms', '50'], ['--stream', 'required'], ['--fix', 'stream'], ['--timeout-ms', '99'], ['--idle-ms', '3600001'], ['--fix', 'control'],
        ['--pass-env', 'ANY=thing'], ['--pass-env', '*']]
        .map(pair => ['--client', 'zcode', '--sample', ...pair])]) {
      const output = run(opts, 'config', ...args)
      assert.notEqual(output.status, 0)
      assert.equal(output.stdout, '')
      assert.match(output.stderr, /USAGE|AGENT_NOT_FOUND/)
    }
    assert.deepEqual(await readdir(opts.cwd), [])
  }))

test('config and the server distinguish bad workspaces without printing paths or starting an agent', () =>
  withScratch(async opts => {
    const file = join(opts.cwd, 'PRIVATE_SENTINEL.txt')
    await writeFile(file, 'PRIVATE_CONTENT')
    const missing = join(opts.cwd, 'PRIVATE_SENTINEL missing 中文')
    const cases = [
      [missing, 'CWD_MISSING', 'does not exist', '不存在'],
      ['', 'CWD_MISSING', 'does not exist', '不存在'],
      [file, 'CWD_NOT_DIRECTORY', 'directory', '文件夹'],
      [join(file, 'child'), 'CWD_NOT_DIRECTORY', 'directory', '文件夹']
    ]
    if (process.platform !== 'win32') {
      const loop = join(opts.cwd, 'PRIVATE_SENTINEL-loop')
      await symlink(loop, loop)
      cases.push([loop, 'CWD_UNAVAILABLE', 'access', '访问'])
    }
    const marker = join(opts.cwd, 'unexpected')
    const cmd = ['--', process.execPath, '-e', 'require("node:fs").writeFileSync(' + JSON.stringify(marker) + ', "x")']
    for (const [cwd, code, english, chinese] of cases) {
      for (const args of [
        ['config', '--client', 'codex', '--cwd', cwd, '--sample'],
        ['config', '--client', 'claude', '--cwd', cwd, ...cmd],
        ['mcp', '--cwd', cwd, ...cmd]
      ]) {
        const result = run(opts, ...args)
        assert.equal(result.status, 2, code)
        assert.equal(result.stdout, '')
        assert.ok(result.stderr.includes(code), result.stderr)
        assert.ok(result.stderr.includes('--cwd'))
        assert.ok(result.stderr.includes(english))
        assert.ok(result.stderr.includes(chinese))
        assert.doesNotMatch(result.stderr, /PRIVATE_|USAGE|Error:|unexpected/)
        assert.ok(!result.stderr.includes(opts.root))
      }
    }
    const names = await readdir(opts.cwd)
    assert.ok(!names.includes('unexpected'))
    assert.ok(!names.some(name => name.includes('missing')))
  }))

test('a missing agent tells new users what they can try offline without echoing arguments', () =>
  withScratch(async opts => {
    const output = run(opts, 'config', '--client', 'zcode', '--', 'PRIVATE_SENTINEL', 'PRIVATE_VALUE')
    assert.equal(output.status, 1)
    assert.equal(output.stdout, '')
    assert.match(output.stderr, /AGENT_NOT_FOUND/)
    assert.match(output.stderr, /--sample/)
    assert.doesNotMatch(output.stderr, /PRIVATE_/)
  }))

test('installed entry point exercises both MCP tools offline', () => withScratch(async opts => {
  const result = run(opts, 'demo', '--mcp', '--json')
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), { command: 'demo-mcp', ok: true, turns: 2, recalled: true,
    closed: true, expired: true })
  assert.deepEqual(await readdir(opts.cwd), [])
}))
