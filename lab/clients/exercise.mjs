// Opt-in check for one installed CLI. Only fixed, packaged lab scripts receive
// these overrides. Each script verifies its versions inside the macOS sandbox.
import { isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isDeepStrictEqual } from 'node:util'
import { sandboxAvailable, withScratch } from '../../src/isolation.mjs'
import { capture } from '../../src/process.mjs'
import { versions } from './hosts.mjs'
import { runtimeSha256, version } from './stage.mjs'

const paths = { claude: ['CLAUDE'], codex: ['CODEX'], zcode: ['ZCODE_NODE', 'ZCODE_RESOURCES'] }
const selectedVersions = client => ({ [client]: versions[client], opencode: versions.opencode })
const variables = client => [...paths[client], 'OPENCODE'].map(name => 'ACP_LAB_' + name)

export function labOverrides(client, source) {
  if (!Object.hasOwn(paths, client)) return
  const env = {}
  for (const key of variables(client)) {
    const value = source[key]
    if (value === undefined) continue
    if (!isAbsolute(value) || /[\x00-\x1f\x7f]/.test(value)) return
    env[key] = value
  }
  return env
}

export function validExercise(data, client, scenario) {
  if (data?.ok !== true || data.runtimeSha256 !== runtimeSha256 ||
      !isDeepStrictEqual(data.versions, selectedVersions(client)) || !Array.isArray(data.runs) ||
      !data.runs.every(row => row?.ok === true && row.caller === client &&
        row.scenario === scenario && row.portsReleased === true)) return false
  if (scenario === 'read') {
    const forms = client !== 'zcode'
    const decisions = forms ? ['decline', 'accept'] : ['no-form']
    return data.models === 'loopback fixtures' && data.runs.length === decisions.length &&
      data.runs.every((row, index) => {
        const allow = decisions[index] === 'accept'
        return row.decision === decisions[index] && row.result === true && row.requested === true &&
          row.protocol === (forms ? '2026-07-28' : '2025-11-25') && row.formOffered === forms &&
          row.inputResumed === forms && row.forms === (forms ? 1 : undefined) &&
          row.valid === (client === 'codex' ? undefined : true) && row.workspaceIntact === true &&
          row.effectConfirmed === allow && row.sampleReachedModel === allow && row.confirmedRead === allow &&
          row.callerRequests === 2 && row.downstream === (allow ? 2 : 1)
      })
  }
  const [row] = data.runs
  return ['conversation', 'stream-fault'].includes(scenario) && data.runs.length === 1 &&
    data.bridge === version && data.platform === 'darwin-arm64' && data.generatedConfig === true &&
    data.invocation === 'mcp' && data.transport === 'stdio' && isDeepStrictEqual(data.fixes, []) &&
    data.models?.caller === 'loopback fixture' && data.models.agent === 'loopback fixture' &&
    row.receipt === true && row.diskIntact === true && row.verified === 4 && row.callerRequests === 5 &&
    row.downstream === (scenario === 'conversation' ? 2 : 3)
}

export async function exercise(client) {
  const report = { ok: false, client, stage: 'preflight', cases: 0 }
  const fail = error => ({ ...report, error, requiredVersions: selectedVersions(client), pathVariables: variables(client) })
  if (process.platform !== 'darwin' || process.arch !== 'arm64' || !await sandboxAvailable()) {
    return fail('EXERCISE_UNAVAILABLE')
  }
  const overrides = labOverrides(client, process.env)
  if (!overrides) return fail('EXERCISE_PATH')
  for (const scenario of ['conversation', 'stream-fault', 'read']) {
    report.stage = scenario
    const read = scenario === 'read'
    const script = fileURLToPath(new URL(read ? 'forms.mjs' : 'run.mjs', import.meta.url))
    const command = [process.execPath, script, '--caller', client, '--scenario', scenario]
    if (!read) command.push('--defaults')
    let output, signal
    try {
      output = await withScratch(opts => {
        signal = opts.signal
        return capture(command, { ...opts, env: { ...opts.env, ...overrides } }, 65536, read ? 150000 : 100000)
      })
    } catch (error) {
      if (signal?.aborted) return fail('EXERCISE_INTERRUPTED')
      return fail(error.message === 'TIMEOUT' ? 'EXERCISE_TIMEOUT' : 'EXERCISE_FAILED')
    }
    let data
    try { data = JSON.parse(output) } catch { return fail('EXERCISE_OUTPUT') }
    if (!validExercise(data, client, scenario)) return fail('EXERCISE_OUTPUT')
    report.cases += data.runs.length
    if (read) report.protocol = data.runs[0].protocol
  }
  return { ...report, ok: true, stage: 'complete', versions: selectedVersions(client), agent: 'opencode',
    models: 'loopback fixtures', conversation: true, streamRecovery: true, portsReleased: true,
    readApproval: client === 'zcode' ? 'denied-no-form' : 'accept-decline' }
}
