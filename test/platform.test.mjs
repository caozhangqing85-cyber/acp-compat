import assert from 'node:assert/strict'
import { access, cp, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises'
import { spawnSync } from 'node:child_process'
import { basename, delimiter, dirname, join, win32 } from 'node:path'
import test from 'node:test'
import { cli } from '../src/demo.mjs'
import { executable, windowsExecutable, withScratch } from '../src/isolation.mjs'
import { capture, deadline, launch } from '../src/process.mjs'

const windows = process.platform === 'win32'

test('the desktop launcher checks an extracted folder offline even with spaces and non-ASCII names', () =>
  withScratch(async ({ cwd, env }) => {
    const dir = join(cwd, '首次使用 & sample')
    await mkdir(dir)
    const launcher = windows ? 'check.cmd' : 'check.command'
    for (const name of ['bin', 'src', 'fixtures', 'package.json', launcher]) {
      await cp(new URL('../' + name, import.meta.url), join(dir, name), { recursive: true })
    }
    env.PATH = [dirname(process.execPath), env.PATH].join(delimiter)
    const run = () => spawnSync(windows ? join(env.SystemRoot, 'System32', 'cmd.exe') : '/bin/sh',
      windows ? ['/d', '/c', launcher] : [join(dir, launcher)], {
        cwd: windows ? dir : cwd, env, encoding: 'utf8', input: '\n', timeout: 20000, windowsHide: true
      })
    const check = run()
    assert.ifError(check.error)
    assert.equal(check.status, 0, check.stderr)
    assert.match(check.stdout, /acp-compat check PASS/)
    assert.match(check.stdout, /SSE samples PASS/)
    assert.doesNotMatch(check.stdout, /Exercise PASS|Exercise FAIL/)
    await writeFile(join(dir, 'bin', 'acp-compat'), 'process.exit(7)\n')
    assert.equal(run().status, 7)
  }))

test('Windows lookup handles Path casing, quoted directories and explicit paths without shell shims', () => {
  const cwd = 'C:\\Work'
  const env = { Path: 'C:\\missing;;"D:\\Apps 中文";C:\\tools', PATHEXT: '.CMD;.BAT;.EXE' }
  const find = name => windowsExecutable(name, env, cwd,
    file => ({ isFile: () => !file.startsWith('C:\\missing') }))
  assert.equal(find('agent'), 'D:\\Apps 中文\\agent.exe')
  assert.equal(find('agent.EXE'), 'D:\\Apps 中文\\agent.EXE')
  assert.equal(find('.\\test\\agent'), win32.join(cwd, 'test', 'agent.exe'))
  assert.equal(find('C:/tools/agent.exe'), 'C:\\tools\\agent.exe')
  for (const name of ['agent.cmd', 'agent.CMD', 'agent.bat', 'agent.ps1', 'agent.JS', 'agent.cmd ', 'run.bat.',
    'C:agent.exe', 'agent.cmd:other.exe']) {
    assert.equal(find(name), undefined)
  }
  assert.equal(windowsExecutable('agent', { Path: '.;relative' }, cwd, () => assert.fail()), undefined)
})

test('an isolated child sees only disposable temporary directories and receives literal arguments', async () => {
  const marker = 'a & b | c > unsafe "quoted" 中文'
  let removed
  await withScratch(async opts => {
    removed = opts.root
    const script = 'console.log(JSON.stringify([process.env.HOME, process.env.TMPDIR, process.env.TEMP, process.env.TMP, process.argv[1]]))'
    const value = await capture([process.execPath, '-e', script, marker], opts)
    assert.deepEqual(JSON.parse(value), [opts.root, opts.root, opts.root, opts.root, marker])
    assert.deepEqual(await readdir(opts.cwd), [])
    if (windows) {
      assert.equal(opts.env.USERPROFILE, opts.root)
      for (const key of ['APPDATA', 'LOCALAPPDATA']) {
        assert.ok(opts.env[key].startsWith(opts.root + '\\'))
        await access(opts.env[key])
      }
      assert.ok(opts.env.SystemRoot)
      assert.ok(opts.env.PATH.split(';').includes(dirname(process.execPath)))
    }
  })
  await assert.rejects(access(removed), { code: 'ENOENT' })
})

test('native command lookup, doctor and generated configs agree without launching the target', () =>
  withScratch(async opts => {
    const target = join(opts.cwd, windows ? 'probe-agent.exe' : 'probe-agent')
    await writeFile(target, '', { mode: 0o700 })
    opts.env.PATH = opts.cwd
    if (windows) {
      opts.env.Path = opts.env.PATH
      delete opts.env.PATH
    }
    const run = (...args) => capture([process.execPath, cli, ...args], opts)
    assert.equal(await executable(target), target)
    const result = JSON.parse(await run('doctor', '--json', '--', 'probe-agent', 'acp'))
    assert.equal(result.agentFound, true)
    assert.equal(result.agentStarted, false)
    for (const name of ['claude', 'codex', 'zcode']) {
      const config = await run('config', '--client', name, '--cwd', opts.cwd, '--', 'probe-agent', 'acp')
      const args = name === 'codex' ? JSON.parse(config.match(/^args = (.+)$/m)[1])
        : (name === 'claude' ? JSON.parse(config).mcpServers : JSON.parse(config).mcp.servers).acp_compat.args
      assert.equal(args[args.indexOf('--cwd') + 1], await realpath(opts.cwd))
      assert.deepEqual(args.slice(-3), ['--', target, 'acp'])
    }
    assert.equal(await readFile(target, 'utf8'), '')
  }))

test('a bare native program starts with a restricted PATH and no Windows script wrapper', () =>
  withScratch(async opts => {
    const name = basename(process.execPath).replace(/\.exe$/i, '')
    if (windows) {
      delete opts.env.PATH
      opts.env.Path = dirname(process.execPath)
    } else opts.env.PATH = dirname(process.execPath)
    const version = await capture([name, '--version'], opts)
    assert.equal(version.trim(), process.version)
    if (!windows) return
    for (const ext of ['cmd', 'bat']) {
      const file = join(opts.cwd, 'test.' + ext)
      await writeFile(file, '@echo ran > forbidden')
      assert.equal(await executable(file), undefined)
      assert.throws(() => launch([file], opts), /SPAWN_FAILED/)
    }
    await assert.rejects(access(join(opts.cwd, 'forbidden')), { code: 'ENOENT' })
  }))

test('stopping an offline child that ignores EOF completes and is idempotent', () =>
  withScratch(async opts => {
    const proc = launch([process.execPath, '-e', 'setInterval(() => {}, 1000)'], opts)
    try {
      const stopped = proc.stop({ urgent: true })
      assert.equal(proc.stop(), stopped)
      await deadline(stopped, 4000)
      assert.ok(proc.child.exitCode !== null || proc.child.signalCode)
    } finally { await proc.stop() }
  }))
