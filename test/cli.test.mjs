import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { cli, fixture } from '../src/demo.mjs'
import { connect, hello } from '../src/client.mjs'
import { withScratch, sandboxAvailable } from '../src/isolation.mjs'
import { countCatalog, hostAssessment, identify, versionOf } from '../src/host.mjs'

function run(args, opts = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 8000, ...opts })
  assert.ifError(result.error)
  return result
}

test('entry works outside the repository, reports its own version and discovers subcommands', async () => {
  await withScratch(({ cwd, env }) => {
    const options = { cwd, env }
    assert.equal(run(['--version'], options).stdout.trim(), hello.clientInfo.version)
    for (const name of ['doctor', 'probe', 'demo', 'mcp', 'run', 'orca']) {
      assert.match(run(['--help'], options).stdout, new RegExp('acp-compat ' + name))
    }
    const result = run(['--json', 'doctor', '--', fixture], options)
    assert.equal(result.status, 0)
    assert.equal(JSON.parse(result.stdout).offlineFixture, true)
  })
})

test('doctor only checks availability and never executes a program', async () => {
  await withScratch(async ({ cwd, env }) => {
    const script = join(cwd, 'not invoked')
    const marker = join(cwd, 'ran')
    await writeFile(script, '#!/bin/sh\ntouch ran\n', { mode: 0o700 })
    const check = run(['doctor', '--json', '--', script], { cwd, env })
    assert.equal(JSON.parse(check.stdout).agentFound, true)
    assert.equal(JSON.parse(check.stdout).agentStarted, false)
    await assert.rejects(access(marker))
    const missing = run(['doctor', '--json', '--', marker], { cwd, env })
    assert.equal(missing.status, 1)
    assert.equal(JSON.parse(missing.stdout).agentFound, false)
    assert.ok(!missing.stdout.includes(cwd))
  })
})

test('invalid flags, argument mixups and missing executables produce constant errors', () => {
  for (const args of [['run', '--fix', 'unknown', '--', fixture], ['probe'], ['demo', '--', 'ignored'],
    ['orca', '--fix', 'control,nikcli', '--', fixture, 'acp'], ['run', '--timeout-ms', '1', '--', fixture], ['probe', '--profile', 'bad', '--', fixture],
    ['--json', 'probe', '--unsupported', 'PRIVATE_SENTINEL'], ['constructor'], ['orca']]) {
    const result = run(args)
    assert.equal(result.status, 2)
    assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_SENTINEL/)
    if (args.includes('--json')) assert.deepEqual(JSON.parse(result.stdout), { ok: false, error: 'USAGE' })
  }
  const missing = run(['run', '--', './PRIVATE_SENTINEL_no_such_file'])
  assert.equal(missing.status, 1)
  assert.equal(missing.stdout, '')
  assert.doesNotMatch(missing.stderr, /PRIVATE_SENTINEL/)
})

test('demo compares a faulty peer with a healthy control without any model calls', () => {
  const result = run(['demo', '--json'])
  assert.equal(result.status, 0)
  const report = JSON.parse(result.stdout)
  assert.equal(report.ok, true)
  assert.deepEqual(report.runs.map(r => r.approvalsAfterCancel), [1, 1, 0, 0])
  assert.ok(report.runs.every(r => r.next === 'end_turn' && r.prompts === 2))
})

test('host preserves the selected binary version and model catalog and rejects unrelated commands', () => {
  const prefix = ['orca', '--', process.execPath, fixture]
  assert.equal(run([...prefix, '--version']).stdout, '1.20.0\n')
  assert.equal(countCatalog(run([...prefix, 'models', '--verbose']).stdout), 1)
  const bad = run([...prefix, 'auth', 'login'])
  assert.equal(bad.status, 1)
  assert.equal(bad.stdout, '')
  assert.match(bad.stderr, /HOST_COMMAND/)
  assert.equal(run(['run', '--fix', 'nikcli', '--', process.execPath, fixture, 'acp']).status, 1)
})

test('host version rules separate native entry, missing features and unknown release', () => {
  const probe = version => hostAssessment('opencode', version, {})
  assert.equal(versionOf('tool v1.18.31'), '1.18.31')
  assert.equal(versionOf('long private banner 1.18.31'), null)
  assert.equal(probe('1.18.30').versionGate, false)
  assert.equal(probe('1.18.31').recommendation, 'native')
  assert.equal(probe('2.0.13').versionGate, false)
  assert.equal(probe('2.0.14').discovery, 'chat-only')
  assert.equal(probe('3.0.0').versionGate, null)
  assert.equal(hostAssessment('kilo', '7.11.3', {}).recommendation, 'native')
  assert.equal(countCatalog('bad\nitem\n{}\n'), 0)
})

test('host floors distinguish OpenCode 2, prerelease tags and build metadata without logging tags', () => {
  const gate = (entry, version) => hostAssessment(entry, versionOf(version), {}).versionGate
  assert.equal(identify(['opencode2'], '1.20.0'), 'opencode2')
  assert.equal(gate('opencode2', '1.20.0'), false)
  assert.equal(gate('opencode', '1.18.31-rc.1'), false)
  assert.equal(gate('opencode2', '2.0.14-rc.1+demo'), false)
  assert.equal(gate('opencode2', '2.0.14+build'), true)
  assert.equal(gate('opencode2', '2.0.15-test-only'), true)
  assert.equal(versionOf('tool v1.20.0-private.tag+example'), '1.20.0-prerelease')
  assert.equal(versionOf('1.20.0-rc..2'), null)
})

test('model listings tolerate absent metadata and count each ID once', () => {
  const catalog = ['local/alpha', 'local/beta', '{}', 'local/gamma', '{', '  "variants": {}', '}',
    'local/alpha', 'local/delta — window 1M', '{', 'invalid', '}', 'local/epsilon', 'unrelated line']
  assert.equal(countCatalog(catalog.join('\r\n')), 5)
  assert.equal(countCatalog('local/alpha\n{\n  "name": "Other/provider"\n}'), 1)
  assert.equal(countCatalog('invalid\n/empty\nempty/\n'), 0)
})

test('probe discards sensitive metadata and observes asynchronous command updates', {
  skip: !await sandboxAvailable()
}, () => {
  const result = run(['probe', '--session', '--json', '--', fixture, 'acp'])
  const report = JSON.parse(result.stdout)
  assert.equal(result.status, 0)
  assert.equal(report.options.categories.model.choices, 2)
  assert.equal(report.sentPrompts, 0)
  assert.equal(report.commandsAdvertised, true)
  assert.doesNotMatch(result.stdout, /example|provider.model|fixture|alpha/)
})

test('wrong model ACK rejects both calls, leaves no queued prompt and never retries', async () => {
  await withScratch(async opts => {
    const client = connect([process.execPath, cli, 'run', '--fix', 'config', '--',
      process.execPath, fixture, 'acp', 'wrong'], opts)
    try {
      await client.request('initialize', hello)
      const { sessionId } = await client.request('session/new', { cwd: opts.cwd, mcpServers: [] })
      const result = await Promise.allSettled([
        client.request('session/set_config_option', { sessionId, configId: 'model', value: 'example/beta' }),
        client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'sample' }] })
      ])
      assert.ok(result.every(r => r.status === 'rejected' && r.reason?.reason === 'CONFIG_UNCONFIRMED'))
      assert.equal((await client.request('_fixture/stats', {})).prompts, 0)
    } finally { await client.stop() }
  })
})

test('control requires the verified peer guard and cancellation guard together', () => {
  for (const fixes of ['control', 'control,cancel', 'control,nikcli']) {
    const result = run(['run', '--fix', fixes, '--', fixture, 'acp'])
    assert.equal(result.status, 2)
    assert.match(result.stderr, /USAGE/)
  }
})

test('stream protection refuses missing configuration without running the program or printing paths', async () => {
  await withScratch(async ({ cwd, env }) => {
    const script = join(cwd, 'unexpected')
    await writeFile(script, '#!/bin/sh\ntouch ran\n', { mode: 0o700 })
    for (const verb of ['run', 'orca']) {
      const result = run([verb, '--fix', 'stream', '--', script, 'acp'], { cwd, env })
      assert.equal(result.status, 1)
      assert.equal(result.stdout, '')
      assert.match(result.stderr, /STREAM_CONFIG/)
      assert.ok(!result.stderr.includes(cwd))
      await assert.rejects(access(join(cwd, 'ran')))
    }
  })
})
