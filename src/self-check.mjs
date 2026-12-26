import { stat } from 'node:fs/promises'
import { demo } from './demo.mjs'
import { doctor, probe, safeCode, workspaceHints } from './diagnostics.mjs'
import { executable } from './isolation.mjs'
import { mcpDemo } from './mcp-demo.mjs'
import { configSnippet, resolveWorkspace } from './setup.mjs'
import { CompletionStream } from './sse.mjs'
import { streamStatus } from './stream.mjs'

const clients = ['claude', 'codex', 'zcode']

// Feed local samples to the real decoder. This cannot tell whether a host
// passes its provider settings to MCP, or whether a live endpoint streams.
function testDetector() {
  const start = Buffer.from('data: {"choices":[{"index":0,"delta":{"content":"ok"}}]}\n\n')
  const end = Buffer.from('data: {"choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
  const full = new CompletionStream()
  full.push(start)
  full.push(end)
  const cut = new CompletionStream()
  cut.push(start)
  const completeAccepted = full.finish().complete
  const truncationRejected = !cut.finish().complete
  return { ok: completeAccepted && truncationRejected, completeAccepted, truncationRejected }
}

async function checkClient(name) {
  const client = { name, found: Boolean(await executable(name)), started: false }
  if (!client.found && process.platform === 'darwin') {
    // Presence is not proof of an interactive CLI. Never launch an app here.
    const bundled = name === 'codex'
      ? await executable('/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex')
      : name === 'zcode' && await stat('/Applications/ZCode.app/Contents/Resources/glm/zcode.cjs')
        .then(file => file.isFile(), () => false)
    if (bundled) return { ...client, found: true, bundled: true }
  }
  return client
}

async function checkAgent(command, info, timeout) {
  const base = { found: info.agentFound, ok: false, handshake: false, session: false, sentPrompts: 0 }
  if (!info.agentFound) return { ...base, stage: 'lookup', error: 'AGENT_NOT_FOUND' }
  if (!info.sandbox) return { ...base, stage: 'unsupported', error: 'SANDBOX_UNAVAILABLE' }
  try {
    // The probe gets its own empty workspace and HOME. Never hand it --cwd,
    // an actual client configuration or a model request.
    const { ok, stage, error, sentPrompts } = await probe(command, { session: true, timeout })
    return { ...base, ok, stage, error, sentPrompts, handshake: ok || stage === 'session/new', session: ok }
  } catch (error) {
    return { ...base, stage: 'launch', error: safeCode(error) }
  }
}

export async function selfCheck(command = [], opts = {}) {
  const info = await doctor(command)
  const { version, node, offlineFixture } = info
  const runtime = Number(node.split('.')[0]) >= 20
  const stream = streamStatus(process.env, opts.fixes, opts.stream)
  const detector = testDetector()
  const report = { command: 'check', version, node, ok: false, runtime, offlineFixture,
    workspace: false, configs: [], mcp: null, cancellation: null, client: null, agent: null, exercise: null, stream, detector }
  const fail = error => ({ ...report, error })
  if (!runtime) return fail('NODE_TOO_OLD')
  if (!offlineFixture) return fail('FIXTURE_MISSING')
  if (opts.client && !clients.includes(opts.client)) return fail('USAGE')
  if (opts.exercise && (!opts.client || command.length)) return fail('USAGE')
  try {
    const cwd = await resolveWorkspace(opts.cwd)
    report.workspace = true
    if (opts.client && !opts.exercise) report.client = await checkClient(opts.client)
    // Do not persist or return snippets. They contain absolute local paths.
    if (info.agentFound !== false) {
      for (const client of opts.client ? [opts.client] : clients) {
        await configSnippet(command, { ...opts, cwd, client, sample: !command.length, timeout: opts.timeout ?? 60000 })
        report.configs.push(client)
      }
    }
    const { ok, turns, recalled, closed, expired } = await mcpDemo()
    report.mcp = { ok, turns, recalled, closed, expired }
    if (!ok) return fail('MCP_CHECK_FAILED')
    const race = await demo()
    const guarded = race.runs.find(run => run.mode === 'guarded')
    report.cancellation = { ok: race.ok, lateApprovals: guarded.approvalsAfterCancel, recovered: guarded.next === 'end_turn' }
    if (!race.ok) return fail('CANCELLATION_CHECK_FAILED')
  } catch (error) { return fail(safeCode(error)) }
  if (!detector.ok) return fail('DETECTOR_FAILED')
  if (stream.mode === 'required' && !stream.enabled) return fail('STREAM_CONFIG')
  if (command.length) {
    report.agent = await checkAgent(command, info, opts.timeout)
    if (!report.agent.ok) return fail(report.agent.error)
  }
  if (opts.exercise) {
    // The core MCP runtime is also distributed in temporary trees without lab/.
    // Only an explicit end-to-end check loads the installed lab scripts.
    try {
      const { exercise } = await import('../lab/clients/exercise.mjs')
      report.exercise = await exercise(opts.client)
    } catch { return fail('EXERCISE_FILES') }
    const { stage, cases, ok, error } = report.exercise
    // A failed runner may have launched the CLI before failing to return a receipt.
    report.client = { name: opts.client, found: cases ? true : null,
      started: cases ? true : stage === 'preflight' ? false : null }
    if (!ok) return fail(error)
  }
  if (report.client?.found === false) return fail('CLIENT_NOT_FOUND')
  report.ok = true
  return report
}

const streamHints = {
  missing: 'No inline provider · 未提供内联模型配置，详见 docs/mcp.zh-CN.md',
  unsupported: 'Unsupported provider · 请核对内联配置和提供方，详见 docs/behavior.md',
  disabled: 'Disabled by --stream off · 已明确关闭',
  eligible: 'HTTPS requires opt-in · 确认信任本机转发后，可选 --stream required'
}

function hint(report) {
  const code = report.error
  if (Object.hasOwn(workspaceHints, code)) return workspaceHints[code]
  switch (code) {
    case 'TEMP_UNAVAILABLE': return 'Check temporary storage and permissions · 请检查系统临时目录是否存在、可写且空间充足'
    case 'EXERCISE_UNAVAILABLE': return 'Requires Apple silicon and sandbox-exec · 请去掉 --exercise 做普通自检'
    case 'EXERCISE_PATH': return 'Check ACP_LAB_* overrides · 请使用绝对路径或移除临时路径变量'
    case 'EXERCISE_FILES':
    case 'EXERCISE_OUTPUT': return 'Check the full release · 请用同一版本的完整源码重试，运行期间不要修改文件'
    case 'EXERCISE_INTERRUPTED': return 'Check interrupted · 自检已中止，可重新运行'
    case 'EXERCISE_TIMEOUT':
    case 'EXERCISE_FAILED': return 'Check CLI paths and versions · 请按 lab/clients/README.md 核对客户端和 OpenCode 的版本与路径'
    case 'CANCELLATION_CHECK_FAILED': return 'Run demo to inspect cancellation · 请用 demo 检查中止和迟到审批'
    case 'NODE_TOO_OLD': return 'Install Node.js 20+ · 请安装 Node.js 20 或更新版本'
    case 'CLIENT_NOT_FOUND': return 'Check PATH or bundled CLI · 请按 docs/mcp.zh-CN.md 查找命令行入口'
    case 'AGENT_NOT_FOUND': return 'Check the agent command and PATH · 请检查 Agent 的安装位置和可执行权限'
    case 'SANDBOX_UNAVAILABLE': return 'Agent probe needs macOS sandbox-exec · 去掉 -- 及后面的命令仅做离线自检'
    case 'STREAM_CONFIG': return 'Required SSE check unavailable · 查看 docs/behavior.md 的内联配置要求'
    case 'TIMEOUT': return 'Check startup time or increase --timeout-ms · 请检查启动耗时或延长超时'
    default: return report.agent
      ? 'Check ACP support with probe --session · 请确认程序支持 ACP 并能在空白配置中启动'
      : 'Check the extracted files and run demo --mcp · 请检查解压目录并重试离线演示'
  }
}

export function describeCheck(report) {
  const { client, agent, exercise, mcp, cancellation, stream, detector } = report
  const lines = [
    'acp-compat check ' + (report.ok ? 'PASS · 自检通过' : 'FAIL · 自检未通过 · ' + report.error),
    'v' + report.version + ' · Node ' + report.node + (report.workspace ? ' · Workspace OK · 工作目录可用' : '')
  ]
  if (mcp) lines.push('MCP ' + (mcp.ok ? 'PASS · Two turns, close, stale rejection · 两轮对话、关闭和旧会话拒绝通过' : 'FAIL'))
  if (cancellation) lines.push('Cancel sample ' + (cancellation.ok ? 'PASS · 取消后拦截迟到批准，下一轮正常' : 'FAIL'))
  if (report.configs.length) lines.push('Config preview · 仅在内存生成配置 · ' + report.configs.join(', '))
  if (client && !exercise) {
    const label = client.bundled ? ' bundled · 仅发现应用内置文件，PATH 中没有此命令，详见 docs/mcp.zh-CN.md'
      : client.found ? ' found · 已找到' : ' missing · 未找到'
    lines.push('CLI ' + client.name + label + ' · 未启动客户端')
  }
  if (exercise) {
    if (exercise.ok) {
      lines.push('Exercise PASS · ' + client.name + ' + OpenCode · ' + exercise.cases + ' 项 · 真实 CLI 和本地模拟模型')
      lines.push('对话、断流后重开、' + (exercise.readApproval === 'denied-no-form'
        ? '无表单时拒绝读取' : '脚本确认和拒绝读取') + '均通过。未测试桌面界面。')
    } else {
      const required = exercise.requiredVersions
      lines.push('Exercise FAIL · ' + client.name + ' · ' + exercise.stage)
      lines.push('Required · ' + client.name + ' ' + required[client.name] + ' + OpenCode ' + required.opencode)
      lines.push('Optional paths · 可指定的路径变量 · ' + exercise.pathVariables.join(', '))
    }
  }
  if (agent) lines.push('ACP ' + agent.stage + ' · handshake ' + (agent.handshake ? 'OK' : '—') +
    ' · session ' + (agent.session ? 'OK' : '—') + ' · 仅探测握手和会话')
  lines.push('SSE samples ' + (detector.ok ? 'PASS' : 'FAIL') + ' · 离线检查正常与截断样例')
  const missingLocal = stream.mode === 'auto' && stream.status === 'missing'
  const hintText = missingLocal ? 'Normal for offline checks · 离线自检时属正常情况，真实断流检测条件见 docs/mcp.zh-CN.md'
    : streamHints[stream.status]
  lines.push((exercise ? '当前终端 · ' : '') + 'SSE ' + stream.mode +
    (stream.enabled ? ' ON · 当前环境符合断流检测条件' : ' OFF · ' + hintText))
  lines.push('Host settings may differ · 助手环境可能不同。未发送真实模型请求，也未验证登录或模型回复。')
  if (!report.ok) lines.push(hint(report))
  return lines.join('\n')
}
