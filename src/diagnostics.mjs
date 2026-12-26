import { setTimeout as delay } from 'node:timers/promises'
import { access } from 'node:fs/promises'
import { connect, hello } from './client.mjs'
import { inspectOptions } from './config.mjs'
import { fixture } from './demo.mjs'
import { countCatalog, hostAssessment, identify, versionOf } from './host.mjs'
import { executable, restricted, sandboxAvailable, unusedPort, withScratch } from './isolation.mjs'
import { capture } from './process.mjs'

export async function doctor(command) {
  const runtime = Number(process.versions.node.split('.')[0]) >= 20
  const offlineFixture = await access(fixture).then(() => true, () => false)
  const agentFound = command.length ? Boolean(await executable(command[0])) : null
  const sandbox = await sandboxAvailable()
  return { ok: runtime && offlineFixture && agentFound !== false, command: 'doctor',
    version: hello.clientInfo.version, node: process.versions.node, offlineFixture,
    sandbox, agentFound, agentStarted: false, authRequired: false, networkRequired: false }
}

export function capabilitiesOf(init) {
  const caps = init?.agentCapabilities
  const session = caps?.sessionCapabilities
  const supports = name => Boolean(session?.[name] && typeof session[name] === 'object')
  return { load: caps?.loadSession === true, resume: supports('resume'), list: supports('list'),
    close: supports('close'), delete: supports('delete'), fork: supports('fork') }
}

export async function probe(command, { session = false, profile = undefined, loopback = false, timeout = 15000 }) {
  return withScratch(async opts => {
    const simple = command.length === 2 && command[1] === 'acp'
    const binary = [command[0]]
    const cliVersion = simple ? versionOf(await capture(
      await restricted([...binary, '--version'], opts.root), opts, 4096, timeout
    ).catch(() => '')) : null
    const selected = profile ?? identify(command, cliVersion)
    const port = session && simple && ['opencode', 'kilo', 'nikcli'].includes(selected)
      ? await unusedPort() : null
    const args = port ? [...command, '--port', String(port), '--hostname', '127.0.0.1'] : command
    const launch = await restricted(args, opts.root, { ports: port ? [port] : [], loopback })
    const report = { command: 'probe', ok: false, cliVersion, sessionRequested: Boolean(session),
      outbound: loopback ? 'loopback' : port ? 'agent-port' : 'denied', sentPrompts: 0,
      stage: 'initialize', catalogCount: null, options: null, commandsAdvertised: null }
    if (simple && session && ['opencode', 'nikcli'].includes(selected)) {
      const models = await restricted([...binary, 'models', '--verbose'], opts.root)
      report.catalogCount = await capture(models, opts, 16 * 1024 * 1024, timeout).then(countCatalog, () => null)
    }
    const commands = new Set()
    const client = connect(launch, opts, { timeout, onUpdate(params) {
      const { sessionId, update } = params ?? {}
      if (update?.sessionUpdate === 'available_commands_update' && commands.size < 64) commands.add(sessionId)
    } })
    try {
      const init = await client.request('initialize', hello)
      if (init?.protocolVersion !== 1 || !init.agentCapabilities) throw new Error('UNSUPPORTED_PROTOCOL')
      report.protocolVersion = 1
      report.agentVersion = versionOf(init?.agentInfo?.version)
      report.versionMismatch = Boolean(cliVersion && report.agentVersion && cliVersion !== report.agentVersion)
      report.capabilities = capabilitiesOf(init)
      report.authMethods = Array.isArray(init.authMethods) ? init.authMethods.length : 0
      if (session) {
        report.stage = 'session/new'
        const result = await client.request('session/new', { cwd: opts.cwd, mcpServers: [] })
        if (!result?.sessionId || typeof result.sessionId !== 'string') throw new Error('INVALID_SESSION')
        report.options = inspectOptions(result.configOptions)
        // Some peers advertise commands just after returning the session id.
        for (let i = 0; i < 10 && !commands.has(result.sessionId); i++) await delay(40)
        report.commandsAdvertised = commands.has(result.sessionId)
      }
      report.host = hostAssessment(selected, cliVersion, report.capabilities, report.options)
      report.stage = 'complete'
      report.ok = true
    } catch (error) {
      report.error = safeCode(error)
      if (Number.isSafeInteger(error.rpcCode)) report.rpcCode = error.rpcCode
    } finally {
      await client.stop()
    }
    return report
  })
}

export const workspaceHints = {
  CWD_MISSING: 'The --cwd folder does not exist. Create it first or choose an existing folder.\n工作目录不存在。请先创建文件夹，或将 --cwd 指向已有目录。',
  CWD_NOT_DIRECTORY: 'Use a directory for --cwd. Check each part of the path.\n请将 --cwd 指向文件夹，检查路径中是否有普通文件。',
  CWD_UNAVAILABLE: 'Cannot access --cwd. Check permissions and symbolic links.\n无法访问工作目录，请检查权限和符号链接。'
}

const codes = new Set([
  ...Object.keys(workspaceHints),
  'USAGE', 'TEMP_UNAVAILABLE', 'INVALID_COMMAND', 'HOST_COMMAND', 'UNKNOWN_VERSION', 'CATALOG_UNAVAILABLE', 'CONFIG_INVALID',
  'SANDBOX_UNAVAILABLE', 'AGENT_NOT_FOUND', 'UNSUPPORTED_PROTOCOL', 'INVALID_SESSION', 'UNTESTED_AGENT',
  'AGENT_EXIT', 'SPAWN_FAILED', 'TIMEOUT', 'RPC_ERROR', 'OUTPUT_LIMIT', 'COMMAND_FAILED',
  'SESSION_LIMIT', 'REQUEST_LIMIT', 'DUPLICATE_REQUEST_ID', 'UNSAFE_ID', 'INTERRUPTED', 'READ_ERROR',
  'WRITE_ERROR', 'INVALID_JSON', 'INVALID_RPC', 'INVALID_UTF8', 'FRAME_TOO_LARGE', 'STREAM_CONFIG', 'STREAM_BIND', 'STREAM_BUSY', 'CONTROL_UNAVAILABLE'
])
export function safeCode(error) {
  return codes.has(error?.message) ? error.message : 'INTERNAL_ERROR'
}
