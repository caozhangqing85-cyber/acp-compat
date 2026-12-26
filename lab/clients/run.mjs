// Opt-in macOS lab. The child process tree has no access to user homes,
// normal keychains, or remote endpoints. No client settings are installed.
import { spawn } from 'node:child_process'
import { stage, portsReleased, runtimeSha256, version, fixes as explicitFixes } from './stage.mjs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { capture, deadline } from '../../src/process.mjs'
import { isolatedEnv, restricted, unusedPort, withScratch } from '../../src/isolation.mjs'
import { configure, mockProvider } from '../mock.mjs'
import { callers, directory, finalText, opencode, verify, versions } from './hosts.mjs'
import { workPlans, workspaceGrants } from './workspace.mjs'
import { localCaller } from './local-model.mjs'
import { hostMock } from './model.mjs'
import { withEngine } from '../engine.mjs'
import { meter, challenge, configureInference } from '../meter.mjs'
import { makeInference, makeScenario, scripts } from './scenarios.mjs'

// Deliver SIGINT only to the temporary CLI. Confirm its downstream socket
// and listeners have closed before any fallback process-group cleanup.
async function stopDuringCall(cmd, opts, flow, ports, actor) {
  // Use a plain child for this measurement. The usual launch() helper
  // automatically reaps descendants on exit, which would mask a leak.
  const child = spawn(cmd[0], cmd.slice(1), { ...opts, detached: true, stdio: 'ignore' })
  let exited = false
  child.once('exit', () => { exited = true })
  const closed = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('close', resolve)
  })
  let released = false
  try {
    const started = await deadline(Promise.race([
      flow.streaming.then(() => true), closed.then(() => false)
    ]), 25000)
    if (!started || !flow.stillOpen() || !child.kill('SIGINT')) throw new Error('STOP_NOT_SENT')
    await deadline(closed, 8000)
    released = await portsReleased(ports)
    return { ...flow.report(null, actor.count()), portsReleased: released, signalSent: true }
  } finally {
    if (!released && !exited && child.pid) {
      try { process.kill(-child.pid, 'SIGKILL') } catch { /* Already shut down. */ }
      await closed
    }
  }
}

async function run(caller, scenario, engine, fixes) {
  return withScratch(async ({ root, cwd, env, signal }) => {
    stage(root)
    const home = directory(join(root, 'agent'))
    const project = directory(join(home, 'work'))
    const cfg = isolatedEnv(home)
    if (Object.hasOwn(workPlans, scenario)) {
      // Make worktree-relative permission matches unambiguous. No remotes,
      // hooks or commits are needed in this disposable repository.
      const init = await restricted(['/usr/bin/git', 'init', '--quiet', '--template=', '.'], root)
      await capture(init, { cwd: project, env: cfg, signal })
    }
    const service = engine ? await meter(engine) : await mockProvider(join(project, 'sample.txt'))
    let actor
    try {
      if (engine) configureInference(cfg, service.url)
      else {
        configure(cfg, service.url)
        const config = JSON.parse(cfg.OPENCODE_CONFIG_CONTENT)
        config.permission = Object.hasOwn(workPlans, scenario) ? workspaceGrants()
          : { '*': 'deny', read: 'ask', edit: 'ask', bash: 'ask' }
        cfg.OPENCODE_CONFIG_CONTENT = JSON.stringify(config)
      }
      delete cfg.NIKCLI_CONFIG_CONTENT
      delete cfg.KILO_CONFIG_CONTENT
      const flow = engine
        ? makeInference(caller, root, challenge, service, scenario === 'local-caller' ? localCaller(engine) : undefined)
        : makeScenario(caller, scenario, root, project, service)
      // The caller makes one request per planned tool call, then returns its receipt.
      const plan = scripts[scenario] ?? workPlans[scenario]
      actor = await hostMock(flow.next, plan ? plan.length + 1 : 2)
      const port = await unusedPort()
      let gate
      do { gate = await unusedPort() } while (port === gate)
      cfg.ACP_COMPAT_STREAM_PORT = String(gate)
      // Use the same snippet users generate, then add only the isolated
      // environment and the host's test-specific approval settings.
      const snippet = await capture([process.execPath, join(root, 'bin', 'acp-compat'), 'config',
        '--client', caller, '--cwd', project, '--timeout-ms', scenario === 'timeout' ? '9000' : '30000',
        ...(fixes.length ? ['--fix', fixes.join(',')] : []),
        '--', opencode, 'acp', '--hostname', '127.0.0.1', '--port', String(port)],
      { cwd, env, signal })
      const command = callers[caller]({ root, cwd, env, url: actor.url, snippet, cfg, scenario, prompt: flow.prompt })
      const cmd = await restricted(command, root, { ports: [actor.port, service.port, port, gate] })
      if (scenario === 'host-stop') {
        try {
          const report = await stopDuringCall(cmd, { cwd, env, signal }, flow, [port, gate], actor)
          return { caller, scenario, ...report, ok: report.ok && report.portsReleased }
        } catch {
          return { caller, scenario, ok: false, error: 'HOST_STOP_FAILED', portsReleased: await portsReleased([port, gate]) }
        }
      }
      let text, failure
      try {
        const output = await capture(cmd, { cwd, env, signal }, 1024 * 1024, 60000)
        text = finalText(caller, output)
      } catch (err) {
        failure = ['TIMEOUT', 'OUTPUT_LIMIT', 'COMMAND_FAILED'].includes(err.message) ? err.message : 'CLI_FAILED'
      }
      const released = await portsReleased([port, gate])
      const result = flow.report(text, actor.count())
      if (failure || !released) Object.assign(result, { ok: false, failure: failure ?? 'PORT_STILL_IN_USE' })
      return { caller, scenario, ...result, portsReleased: released }
    } finally {
      actor?.stop()
      service.stop()
    }
  })
}

async function main() {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') throw new Error('MACOS_ARM64_REQUIRED')
  const str = { type: 'string' }
  const bool = { type: 'boolean' }
  const { values } = parseArgs({ options: { caller: str, scenario: str, engine: str, model: str,
    'local-caller': bool, workspace: bool, defaults: bool } })
  const fixes = values.defaults ? [] : explicitFixes
  const infer = Boolean(values.engine && values.model)
  if ((values['local-caller'] && !infer) || (values.workspace && (infer || values.scenario))) throw new Error('INVALID_SELECTION')
  if ((values.engine !== undefined || values.model !== undefined) && (!infer || values.scenario !== undefined)) {
    throw new Error('INVALID_SELECTION')
  }
  const chosen = values.caller ? [values.caller] : Object.keys(callers)
  const plans = values.workspace ? workPlans : scripts
  const cases = values.scenario ? [values.scenario] : Object.keys(plans)
  if (!chosen.every(id => Object.hasOwn(callers, id)) || !cases.every(name => Object.hasOwn(plans, name))) {
    throw new Error('INVALID_SELECTION')
  }
  const profiles = Object.fromEntries([...chosen, 'opencode'].map(id => [id, versions[id]]))
  for (const id of Object.keys(profiles)) {
    try { await verify(id) } catch { throw new Error('CHECK_' + id.toUpperCase()) }
  }
  const runs = []
  async function runCases(engine = undefined) {
    for (const scenario of engine ? [values['local-caller'] ? 'local-caller' : 'inference'] : cases) {
      for (const id of chosen) {
        const result = await run(id, scenario, engine, fixes)
        runs.push(result)
        console.error([id, scenario, result.ok ? 'PASS' : 'FAIL', result.error, result.failure].filter(Boolean).join(' '))
        if (!result.portsReleased) throw new Error('PORT_STILL_IN_USE')
      }
    }
  }
  if (infer) await withEngine(values.engine, values.model, runCases)
  else await runCases()
  if (!runs.length) throw new Error('INVALID_SELECTION')
  const ok = runs.every(row => row.ok)
  console.log(JSON.stringify({
    ok, bridge: version, runtimeSha256, platform: 'darwin-arm64', node: process.versions.node,
    versions: profiles, transport: 'stdio', invocation: 'mcp', generatedConfig: true, fixes,
    models: { caller: values['local-caller'] ? 'SmolLM2 135M Instruct (constrained JSON routing)' : 'loopback fixture',
      agent: infer ? 'SmolLM2 135M Instruct Q4_K_M (llama.cpp b13718)' : 'loopback fixture' },
    runs
  }, null, 2))
  if (!ok) process.exitCode = 1
}

main().catch(err => {
  const safe = /^(CHECK_(CLAUDE|CODEX|ZCODE|OPENCODE)|MACOS_ARM64_REQUIRED|INVALID_SELECTION|PORT_STILL_IN_USE|INTERRUPTED|INPUT_MISMATCH|ENGINE_UNAVAILABLE)$/
  console.error(safe.test(err.message) ? err.message : 'LAB_FAILED')
  process.exitCode = 1
})
