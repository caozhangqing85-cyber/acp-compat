import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { readdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { join } from 'node:path'
import test from 'node:test'
import { cli } from '../src/demo.mjs'
import { sandboxAvailable, withScratch } from '../src/isolation.mjs'
import { capture } from '../src/process.mjs'

function run({ cwd, env, root }, ...args) {
  const { status, stdout, stderr, error } = spawnSync(process.execPath, [cli, 'check', ...args], {
    cwd, env, encoding: 'utf8', timeout: 15000
  })
  assert.ifError(error)
  assert.equal(stderr, '')
  assert.doesNotMatch(stdout, /PRIVATE_|agent\.mjs|provider\.model|apiKey|127\.0\.0\.1|example\.invalid/)
  assert.ok(!stdout.includes(root))
  if (!args.includes('--json')) return { status, stdout }
  const report = JSON.parse(stdout)
  assert.equal(status, report.ok ? 0 : 1, stdout)
  assert.equal(report.command, 'check')
  return report
}

test('check works offline with only Node, no client and no user files', () =>
  withScratch(async opts => {
    opts.env.PATH = opts.cwd
    const report = run(opts, '--json')
    assert.ok(report.ok && report.runtime && report.offlineFixture && report.workspace)
    assert.deepEqual(report.configs, ['claude', 'codex', 'zcode'])
    assert.equal(report.client, null)
    assert.equal(report.agent, null)
    assert.ok(report.mcp.ok && report.mcp.recalled && report.mcp.closed && report.mcp.expired)
    assert.equal(report.mcp.turns, 2)
    assert.deepEqual(report.cancellation, { ok: true, lateApprovals: 0, recovered: true })
    assert.deepEqual(report.detector, { ok: true, completeAccepted: true, truncationRejected: true })
    assert.equal(report.stream.status, 'missing')
    assert.equal(report.stream.enabled, false)
    const text = run(opts)
    assert.equal(text.status, 0)
    assert.match(text.stdout, /^acp-compat check PASS · 自检通过/)
    assert.match(text.stdout, /MCP/)
    assert.match(text.stdout, /SSE auto OFF .*normal for offline checks/i)
    assert.deepEqual(await readdir(opts.cwd), [])
  }))

test('check reports a missing or unwritable scratch directory without echoing it', () =>
  withScratch(async ({ cwd, env, root }) => {
    const args = [process.execPath, cli, 'check']
    if (process.platform === 'darwin') {
      if (!await sandboxAvailable()) return
      const policy = '(version 1)(allow default)(deny file-write* (subpath "/private/tmp"))'
      args.unshift('/usr/bin/sandbox-exec', '-p', policy)
    } else {
      const file = join(cwd, 'PRIVATE_FILE')
      await writeFile(file, '')
      Object.assign(env, { TMPDIR: file, TEMP: file, TMP: file })
    }
    for (const json of [false, true]) {
      const result = spawnSync(args[0], [...args.slice(1), ...(json ? ['--json'] : [])],
        { cwd, env, encoding: 'utf8', timeout: 10000 })
      assert.ifError(result.error)
      assert.equal(result.status, 1, result.stderr)
      assert.equal(result.stderr, '')
      assert.ok(!result.stdout.includes(root))
      assert.doesNotMatch(result.stdout, /PRIVATE_FILE|[.]mjs/)
      if (json) assert.equal(JSON.parse(result.stdout).error, 'TEMP_UNAVAILABLE')
      else assert.match(result.stdout, /TEMP_UNAVAILABLE[\s\S]*临时目录/)
    }
  }))

test('check searches only the requested client without executing it', () =>
  withScratch(async opts => {
    opts.env.PATH = opts.cwd
    const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
    await writeFile(join(opts.cwd, name), '#!/bin/sh\n: > PRIVATE_RAN\n', { mode: 0o700 })
    const found = run(opts, '--json', '--client', 'codex')
    assert.equal(found.ok, true)
    assert.deepEqual(found.configs, ['codex'])
    assert.deepEqual(found.client, { name: 'codex', found: true, started: false })
    const missing = run(opts, '--json', '--client', 'claude')
    assert.equal(missing.error, 'CLIENT_NOT_FOUND')
    assert.equal(missing.client.found, false)
    assert.deepEqual(missing.configs, ['claude'])
    assert.ok(missing.mcp.ok)
    assert.match(run(opts, '--client', 'claude').stdout, /PATH/)
    assert.deepEqual(await readdir(opts.cwd), [name])
  }))

test('check identifies missing workspace and agent without creating folders or printing paths', () =>
  withScratch(async opts => {
    const name = join(opts.cwd, 'PRIVATE_MISSING')
    const workspace = run(opts, '--json', '--cwd', name)
    assert.equal(workspace.error, 'CWD_MISSING')
    assert.equal(workspace.workspace, false)
    assert.match(run(opts, '--cwd', name).stdout, /--cwd/)
    const agent = run(opts, '--json', '--', name, 'acp')
    assert.equal(agent.error, 'AGENT_NOT_FOUND')
    assert.equal(agent.agent.found, false)
    assert.equal(agent.agent.sentPrompts, 0)
    assert.deepEqual(await readdir(opts.cwd), [])
  }))

test('check distinguishes detection samples from live stream eligibility without sending requests', () =>
  withScratch(async opts => {
    const set = baseURL => {
      opts.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({
        enabled_providers: ['PRIVATE_PROVIDER'], model: 'PRIVATE_PROVIDER/example',
        provider: { PRIVATE_PROVIDER: { npm: '@ai-sdk/openai-compatible', options: { baseURL, apiKey: 'PRIVATE_KEY' } } }
      })
    }
    const missing = run(opts, '--json', '--fix', 'stream')
    assert.equal(missing.error, 'STREAM_CONFIG')
    assert.ok(missing.detector.ok && !missing.stream.enabled)
    let connections = 0
    const server = createServer(socket => { connections++; socket.destroy() })
    server.listen(0, '127.0.0.1')
    try {
      await once(server, 'listening')
      set('http://127.0.0.1:' + server.address().port + '/PRIVATE_URL')
      const text = await capture([process.execPath, cli, 'check', '--json'], opts, 65536, 15000)
      const local = JSON.parse(text)
      assert.ok(local.ok && local.stream.enabled && local.stream.local)
      assert.doesNotMatch(text, /PRIVATE_|127\.0\.0\.1/)
      assert.equal(connections, 0)
    } finally { server.close() }
    const off = run(opts, '--json', '--stream', 'off')
    assert.ok(off.ok && !off.stream.enabled)
    set('https://example.invalid/PRIVATE_URL')
    const remote = run(opts, '--json')
    assert.ok(remote.ok && !remote.stream.enabled && !remote.stream.local)
    assert.match(run(opts).stdout, /--stream required/)
    const required = run(opts, '--json', '--stream', 'required')
    assert.ok(required.ok && required.stream.enabled && !required.stream.local)
    opts.env.OPENCODE_CONFIG_CONTENT = 'PRIVATE_INVALID'
    const invalid = run(opts, '--json', '--stream', 'required')
    assert.equal(invalid.error, 'STREAM_CONFIG')
    assert.equal(invalid.stream.status, 'unsupported')
  }))

test('check distinguishes agent discovery, ACP handshake and session creation', () =>
  withScratch(async opts => {
    if (!await sandboxAvailable()) {
      const skipped = run(opts, '--json', '--', process.execPath, 'acp')
      assert.equal(skipped.error, 'SANDBOX_UNAVAILABLE')
      assert.equal(skipped.agent.stage, 'unsupported')
      assert.ok(skipped.agent.found && !skipped.agent.handshake && !skipped.agent.session)
      return
    }
    const closed = run(opts, '--json', '--', '/usr/bin/false', 'acp')
    assert.ok(!closed.ok && closed.agent.found && !closed.agent.handshake && !closed.agent.session)
    assert.equal(closed.agent.stage, 'initialize')
    const program = join(opts.cwd, 'PRIVATE_PEER')
    const start = [
      '#!/bin/sh', 'if [ "$1" = "--version" ]; then exit 0; fi',
      'read -r hello',
      'echo \'{"jsonrpc":"2.0","id":0,"result":{"protocolVersion":1,"agentCapabilities":{}}}\'',
      'read -r session'
    ].join('\n')
    const reply = message => writeFile(program,
      start + '\necho \'' + JSON.stringify({ jsonrpc: '2.0', id: 1, ...message }) + '\'\n', { mode: 0o700 })
    await reply({ result: { sessionId: 'PRIVATE_SESSION' } })
    const peer = run(opts, '--json', '--', program, 'acp')
    assert.ok(peer.ok && peer.agent.handshake && peer.agent.session)
    assert.equal(peer.agent.stage, 'complete')
    assert.equal(peer.agent.sentPrompts, 0)
    await reply({ error: { code: -32000, message: 'PRIVATE_ERROR' } })
    const failed = run(opts, '--json', '--', program, 'acp')
    assert.ok(!failed.ok && failed.agent.handshake && !failed.agent.session)
    assert.equal(failed.agent.stage, 'session/new')
    assert.equal(failed.agent.sentPrompts, 0)
    assert.equal(failed.error, 'RPC_ERROR')
  }))

test('check can find a bundled CLI without launching it or promising PATH access', () =>
  withScratch(async opts => {
    opts.env.PATH = opts.cwd
    for (const client of ['codex', 'zcode']) {
      const result = run(opts, '--json', '--client', client)
      assert.equal(result.client.started, false)
      assert.equal(result.client.found, result.client.bundled === true)
      assert.equal(result.ok, result.client.found)
      if (result.client.bundled) {
        assert.equal(process.platform, 'darwin')
        assert.match(run(opts, '--client', client).stdout, /bundled.*PATH/)
      }
    }
  }))

test('exercise rejects invalid selections before starting a client', () =>
  withScratch(async opts => {
    const name = process.platform === 'win32' ? 'codex.exe' : 'codex'
    await writeFile(join(opts.cwd, name), '#!/bin/sh\n: > PRIVATE_RAN\n', { mode: 0o700 })
    opts.env.PATH = opts.cwd
    opts.env.ACP_LAB_CODEX = 'PRIVATE_BAD'
    const selected = ['--client', 'codex']
    for (const args of [[], ['--client', 'unknown'], [...selected, '--', name, 'acp'],
      [...selected, '--cwd', opts.cwd], [...selected, '--timeout-ms', '5000'],
      [...selected, '--stream', 'off'], [...selected, '--fix', 'stream']]) {
      const result = spawnSync(process.execPath, [cli, 'check', '--exercise', '--json', ...args], {
        cwd: opts.cwd, env: opts.env, encoding: 'utf8', timeout: 10000
      })
      assert.equal(result.status, 2)
      assert.equal(result.stderr, '')
      assert.deepEqual(JSON.parse(result.stdout), { ok: false, error: 'USAGE' })
    }
    const failed = run(opts, '--json', '--client', 'codex', '--exercise')
    const supported = process.platform === 'darwin' && process.arch === 'arm64' && await sandboxAvailable()
    assert.equal(failed.error, supported ? 'EXERCISE_PATH' : 'EXERCISE_UNAVAILABLE')
    assert.equal(failed.exercise.stage, 'preflight')
    const { versions } = await import('../lab/clients/hosts.mjs')
    assert.deepEqual(failed.exercise.requiredVersions, { codex: versions.codex, opencode: versions.opencode })
    assert.deepEqual(failed.exercise.pathVariables, ['ACP_LAB_CODEX', 'ACP_LAB_OPENCODE'])
    opts.env.ACP_LAB_CODEX = join(opts.cwd, 'PRIVATE_MISSING')
    const message = run(opts, '--client', 'codex', '--exercise')
    assert.equal(message.status, 1)
    assert.ok(message.stdout.includes('codex ' + versions.codex + ' + OpenCode ' + versions.opencode))
    assert.match(message.stdout, /ACP_LAB_CODEX, ACP_LAB_OPENCODE/)
    assert.doesNotMatch(message.stdout, /ACP_LAB_CLAUDE|ACP_LAB_ZCODE/)
    assert.equal(failed.client.started, false)
    assert.equal(failed.ok, false)
    assert.deepEqual(await readdir(opts.cwd), [name])
  }))

test('exercise only forwards the selected lab paths, never ambient provider settings', async () => {
  const { labOverrides } = await import('../lab/clients/exercise.mjs')
  const source = { OPENAI_API_KEY: 'PRIVATE_KEY', OPENCODE_CONFIG_CONTENT: 'PRIVATE_PROVIDER',
    NODE_OPTIONS: 'PRIVATE_NODE', ACP_LAB_CLAUDE: '', ACP_LAB_CODEX: cli, ACP_LAB_OPENCODE: process.execPath,
    ACP_LAB_ZCODE_NODE: cli, ACP_LAB_ZCODE_RESOURCES: cli }
  assert.deepEqual(labOverrides('codex', source), { ACP_LAB_CODEX: cli, ACP_LAB_OPENCODE: process.execPath })
  assert.deepEqual(labOverrides('zcode', source), {
    ACP_LAB_ZCODE_NODE: cli, ACP_LAB_ZCODE_RESOURCES: cli, ACP_LAB_OPENCODE: process.execPath
  })
  assert.equal(labOverrides('claude', source), undefined)
  assert.equal(labOverrides('codex', { ACP_LAB_CODEX: cli + '\n' }), undefined)
})

test('exercise verifies runtime, client, protocol, request counts, recovery and approval effects', async () => {
  const { validExercise } = await import('../lab/clients/exercise.mjs')
  const { versions } = await import('../lab/clients/hosts.mjs')
  const { runtimeSha256, version } = await import('../lab/clients/stage.mjs')
  const caller = 'codex'
  const shared = { ok: true, runtimeSha256, versions: { codex: versions.codex, opencode: versions.opencode } }
  const flow = { ...shared, bridge: version, platform: 'darwin-arm64', generatedConfig: true, fixes: [],
    models: { caller: 'loopback fixture', agent: 'loopback fixture' }, transport: 'stdio', invocation: 'mcp',
    runs: [{ ok: true, portsReleased: true, caller, scenario: 'stream-fault', receipt: true,
      diskIntact: true, verified: 4, callerRequests: 5, downstream: 3 }] }
  assert.equal(validExercise(flow, caller, 'stream-fault'), true)
  assert.equal(validExercise(flow, caller, 'conversation'), false)
  assert.equal(validExercise({ ...flow, runtimeSha256: 'stale' }, caller, 'stream-fault'), false)
  assert.equal(validExercise({ ...flow, fixes: ['stream'] }, caller, 'stream-fault'), false)
  for (const delta of [{ caller: 'claude' }, { downstream: 4 }, { portsReleased: false }, { verified: 3 }]) {
    const changed = { ...flow, runs: [{ ...flow.runs[0], ...delta }] }
    assert.equal(validExercise(changed, caller, 'stream-fault'), false)
  }
  const approve = { ...shared, models: 'loopback fixtures', runs: ['decline', 'accept'].map(decision => {
    const allow = decision === 'accept'
    return { ok: true, caller, decision, scenario: 'read', result: true, protocol: '2026-07-28', formOffered: true,
      inputResumed: true, forms: 1, requested: true, effectConfirmed: allow, workspaceIntact: true,
      sampleReachedModel: allow, confirmedRead: allow, callerRequests: 2, downstream: allow ? 2 : 1, portsReleased: true }
  }) }
  assert.equal(validExercise(approve, caller, 'read'), true)
  const [declined, accepted] = approve.runs
  for (const runs of [[declined], [accepted, accepted], [{ ...declined, sampleReachedModel: true }, accepted],
    [declined, { ...accepted, protocol: 'wrong' }], [declined, { ...accepted, valid: false }],
    [declined, { ...accepted, forms: 2 }]]) {
    assert.equal(validExercise({ ...approve, runs }, caller, 'read'), false)
  }
  const noForm = { ...approve, versions: { zcode: versions.zcode, opencode: versions.opencode },
    runs: [{ ...declined, caller: 'zcode', decision: 'no-form', protocol: '2025-11-25', formOffered: false,
      inputResumed: false, forms: undefined, valid: true }] }
  assert.equal(validExercise(noForm, 'zcode', 'read'), true)
  noForm.runs[0].confirmedRead = true
  assert.equal(validExercise(noForm, 'zcode', 'read'), false)
})
