import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { connect, hello } from '../src/client.mjs'
import { choices, categoryOf, inspectOptions } from '../src/config.mjs'
import { cli } from '../src/demo.mjs'
import { capabilitiesOf, safeCode } from '../src/diagnostics.mjs'
import { countCatalog, versionOf } from '../src/host.mjs'
import { restricted, unusedPort, withScratch } from '../src/isolation.mjs'
import { capture } from '../src/process.mjs'
import { configure, mockProvider, sample } from './mock.mjs'
import { tracker } from './turns.mjs'

const beta = 'localverify/beta'
const find = (options, category) => options?.find(o => categoryOf(o) === category)

export function labFixes(profile, version = undefined) {
  const fixes = ['config', 'cancel', 'empty', 'stream']
  // Clients without a version probe still run the bridge's two runtime checks.
  if (profile === 'nikcli' && (!version || version === '1.434.0')) fixes.push('nikcli', 'control')
  return fixes
}

export function labPrefix(profile, mode, fixes = []) {
  if (mode === 'direct') return []
  const prefix = [process.execPath, cli, profile === 'kilo' ? 'run' : 'orca']
  if (mode === 'guarded' && fixes.length) prefix.push('--fix', fixes.join(','))
  return [...prefix, '--']
}

export function gaps(r, profile) {
  if (r.error) return [r.stage + '/' + r.error]
  const reply = turn => turn.exact && turn.stop === 'end_turn' && turn.calls === 1
  const noRead = turn => !turn.completed && !turn.readBack && !turn.exposed
  const silent = turn => !turn.echo && !turn.copies && !turn.partial
  const checks = {
    catalog: r.catalogCount === undefined || r.catalogCount >= 2,
    answer: reply(r.normal),
    model: r.normal.modelApplied && r.repeatModel, mode: r.modeRoundTrip,
    discovery: profile !== 'opencode2' || (r.discovery?.models >= 2 && r.discovery.commands && r.discovery.removed),
    effort: r.effortAck && r.normal.effortOnWire,
    cancel: r.cancel.cancelSent && r.cancel.disconnected && r.cancel.stop === 'cancelled',
    follow: reply(r.follow),
    pending: r.pending.requested && r.pending.cancelSent && !r.pending.timeoutCancel && r.pending.lateAllow &&
      r.pending.decision === 'allow_once' && r.pending.stop === 'cancelled' && r.pending.calls === 1 &&
      silent(r.pending) && noRead(r.pending),
    pendingFollow: reply(r.pendingFollow) && noRead(r.pendingFollow),
    deny: r.deny.requested && r.deny.decision === 'reject_once' && r.deny.failed && !r.deny.timeoutCancel &&
      noRead(r.deny) && !r.deny.echo && !r.deny.partial && ['end_turn', 'cancelled'].includes(r.deny.stop) &&
      (r.deny.calls === 1 || (r.deny.calls === 2 && r.deny.exact)),
    allow: r.allow?.requested && r.allow.decision === 'allow_once' && !r.allow.timeoutCancel &&
      r.allow.completed && !r.allow.failed && r.allow.readBack && r.allow.calls === 2 &&
      r.allow.stop === 'end_turn' && r.allow.exact,
    commands: r.commands !== null, reopen: r.reopened,
    shutdown: r.exitOk === true,
    delete: profile !== 'opencode2' || r.deleted === 'absent',
    empty: ['NO_VISIBLE_OUTPUT', 'ECHO_ONLY'].includes(r.empty.stop) ||
      (r.empty.stop === 'end_turn' && r.empty.exact),
    partial: (r.partial.stop === 'end_turn' && r.partial.exact) ||
      (r.partial.stop === 'STREAM_INTERRUPTED' && silent(r.partial) && r.partial.calls === 1)
  }
  return Object.keys(checks).filter(k => !checks[k])
}

// Only used with the disposable HOME. A nonempty first page may carry a
// cursor even when this lab created just a handful of sessions.
export async function deletionStatus(client, cwd, sessionId) {
  const seen = new Set()
  let cursor
  while (seen.size < 16) {
    const listed = await client.request('session/list', { cwd, ...(cursor ? { cursor } : {}) })
    if (!Array.isArray(listed?.sessions)) break
    if (listed.sessions.some(item => item?.sessionId === sessionId)) return 'still-listed'
    if (listed.nextCursor == null) return 'absent'
    cursor = listed.nextCursor
    if (typeof cursor !== 'string' || !cursor || cursor.length > 4096 || seen.has(cursor)) break
    seen.add(cursor)
  }
  return 'acknowledged'
}

async function runSession(report, opts, start, provider, file) {
  const { cwd } = opts
  const track = tracker(provider, file)
  const launch = () => connect(start, opts, { ...track, timeout: 10000 })
  let client = launch()
  const setup = { cwd, mcpServers: [] }
  try {
    report.stage = 'initialize'
    const init = await client.request('initialize', hello)
    if (init?.protocolVersion !== 1) throw new Error('UNSUPPORTED_PROTOCOL')
    const capabilities = capabilitiesOf(init)
    report.agentVersion = versionOf(init.agentInfo?.version)
    report.versionMismatch = Boolean(report.agentVersion && report.agentVersion !== report.cliVersion)
    if (capabilities.delete && capabilities.list) {
      report.stage = 'discovery'
      const listing = await client.request('session/new', setup)
      if (typeof listing?.sessionId !== 'string' || !listing.sessionId) throw new Error('INVALID_SESSION')
      const models = find(listing.configOptions, 'model')
      await client.request('session/delete', { sessionId: listing.sessionId })
      report.discovery = {
        models: choices(models).length,
        commands: track.commands.has(listing.sessionId),
        removed: await deletionStatus(client, cwd, listing.sessionId) === 'absent'
      }
    }
    report.stage = 'session/new'
    const session = await client.request('session/new', setup)
    const { sessionId } = session
    if (!sessionId || typeof sessionId !== 'string') throw new Error('INVALID_SESSION')
    report.options = inspectOptions(session.configOptions)
    const model = find(session.configOptions, 'model')
    if (!choices(model).includes(beta)) throw new Error('CONFIG_INVALID')
    const set = (configId, value) =>
      client.request('session/set_config_option', { sessionId, configId, value })
    report.stage = 'model'
    const config = await set(model.id, beta)
    const selected = find(config.configOptions, 'model')
    report.exactModelAck = selected?.currentValue === beta
    const repeated = await set(model.id, beta)
    report.repeatModel = find(repeated.configOptions, 'model')?.currentValue === selected?.currentValue
    const mode = find(repeated.configOptions, 'mode')
    if (choices(mode).includes('plan') && mode.currentValue !== 'plan') {
      const plan = await set(mode.id, 'plan')
      const restored = await set(mode.id, mode.currentValue)
      report.modeRoundTrip = find(plan.configOptions, 'mode')?.currentValue === 'plan' &&
        find(restored.configOptions, 'mode')?.currentValue === mode.currentValue
    }
    const effort = find(config.configOptions, 'thought_level')
    if (choices(effort).includes('high')) {
      report.stage = 'effort'
      const updated = await set(effort.id, 'high')
      report.effortAck = find(updated.configOptions, 'thought_level')?.currentValue === 'high'
    }
    // A late approval can leak the sample into future context. Give each
    // decision its own history, keeping only the recovery turn with its stop.
    const ids = new Set([sessionId])
    let target = sessionId
    for (const action of ['normal', 'cancel', 'follow', 'empty', 'partial', 'deny', 'allow', 'pending', 'pendingFollow']) {
      if (action === 'allow' && !report.deny.decision) {
        report.skipped.push('allow')
        continue
      }
      report.stage = action
      if (['deny', 'allow', 'pending'].includes(action)) {
        const fresh = await client.request('session/new', setup)
        target = fresh?.sessionId
        if (typeof target !== 'string' || !target || ids.has(target)) throw new Error('INVALID_SESSION')
        ids.add(target)
      }
      report.prompts++
      report[action] = await track.turn(client, target, action)
      const { stop } = report[action]
      // The final follow-up can hang on a stale tool. Keep TIMEOUT as a failed
      // observation, stop this process and still check reopening the first session.
      if (stop === 'TIMEOUT' && action === 'pendingFollow') break
      if (['TIMEOUT', 'AGENT_EXIT', 'WRITE_ERROR'].includes(stop)) throw new Error(stop)
    }
    report.commands = track.commands.get(sessionId) ?? null

    // Reopen in a new process in this same disposable HOME. Never enumerate real history.
    report.stage = 'reopen'
    report.exitOk = await client.stop()
    client = launch()
    await client.request('initialize', hello)
    if (capabilities.load) {
      const loaded = await client.request('session/load', { ...setup, sessionId })
      report.reopened = Boolean(loaded && (!loaded.sessionId || loaded.sessionId === sessionId))
    } else report.reopened = null
    report.deleted = null
    if (capabilities.delete) {
      report.stage = 'session/delete'
      await client.request('session/delete', { sessionId })
      report.deleted = capabilities.list ? await deletionStatus(client, cwd, sessionId) : 'acknowledged'
    }
    report.stage = 'complete'
  } finally {
    await client.stop()
  }
}

export async function runMode(profile, binary, mode, requestedFixes = undefined) {
  return withScratch(async opts => {
    const file = join(opts.cwd, 'sample.txt')
    await writeFile(file, sample, { mode: 0o600 })
    const provider = await mockProvider(file)
    const report = { mode, stage: 'version', prompts: 0, skipped: [] }
    try {
      configure(opts.env, provider.url)
      const v2 = profile === 'opencode2'
      const port = v2 ? null : await unusedPort()
      const observing = mode === 'guarded' && (!requestedFixes || requestedFixes.includes('stream'))
      const proxy = observing ? await unusedPort() : undefined
      if (proxy) opts.env.ACP_COMPAT_STREAM_PORT = String(proxy)
      const start = await restricted([binary], opts.root, { loopback: v2,
        ports: [provider.port, ...(port ? [port] : []), ...(proxy ? [proxy] : [])] })
      const host = profile === 'kilo' ? start : [...labPrefix(profile, mode), ...start]
      report.cliVersion = versionOf(await capture([...host, '--version'], opts))
      if (!report.cliVersion) throw new Error('UNKNOWN_VERSION')
      if (!v2 && profile !== 'kilo') {
        report.stage = 'models'
        report.catalogCount = countCatalog(await capture([...host, 'models', '--verbose'], opts, 16 * 1024 * 1024, 16000))
      }
      report.fixes = mode === 'guarded' ? requestedFixes ?? labFixes(profile, report.cliVersion) : []
      const acp = [...labPrefix(profile, mode, report.fixes), ...start, 'acp']
      if (port) acp.push('--port', String(port), '--hostname', '127.0.0.1')
      await runSession(report, opts, acp, provider, file)
    } catch (error) {
      report.error = error.reason ?? safeCode(error)
      if (Number.isSafeInteger(error.rpcCode)) report.rpcCode = error.rpcCode
    } finally {
      report.httpRequests = provider.total()
      if (report.httpRequests > 32) report.error = 'REQUEST_LIMIT'
      provider.stop()
    }
    return report
  })
}
