import { parseArgs } from 'node:util'
import { hello } from './client.mjs'
import { demo } from './demo.mjs'
import { doctor, probe, safeCode, workspaceHints } from './diagnostics.mjs'
import { availableFixes } from './guards.mjs'
import { hostEntry } from './host.mjs'
import { configSnippet } from './setup.mjs'
import { mcpDemo } from './mcp-demo.mjs'
import { serveMcp } from './mcp.mjs'
import { relay } from './relay.mjs'
import { describe } from './report.mjs'
import { selfCheck, describeCheck } from './self-check.mjs'
import { simpleCommand } from './mcp-actions.mjs'

const help = `acp-compat  ${hello.clientInfo.version}   Local ACP v1 bridge

  acp-compat check [--json] [--client claude|codex|zcode] [--cwd DIR] [-- PROGRAM acp]
  acp-compat check --client claude|codex|zcode --exercise [--json]
  acp-compat doctor [--json] [-- PROGRAM ...]      Check files without launching an agent
  acp-compat demo [--mcp] [--json]                 Try an offline cancellation or MCP round trip
  acp-compat config --client claude|codex|zcode [--cwd DIR] (--sample | -- PROGRAM acp)
  acp-compat probe [--session] [--json] -- PROGRAM acp
  acp-compat mcp [--cwd DIR] [--permission deny|ask|ask-tools] -- PROGRAM acp
  acp-compat run [--fix config,cancel,empty] -- PROGRAM acp
  acp-compat orca [--fix config,cancel,empty] -- PROGRAM <host arguments>

check   Run the offline MCP demo, validate configs and test cancellation and SSE.
        --client also looks for that CLI. An explicit trusted agent is probed on
        macOS in a temporary sandbox without sending a model prompt.
        --exercise runs that CLI and OpenCode against local fixtures in an
        isolated workspace on Apple silicon Macs. No account or key needed.
config  Print a local stdio snippet with absolute paths. No settings are changed.
        --sample uses the offline example. Other MCP flags work here as well.
mcp     Serve acp_prompt and acp_close over stdio. Configure only trusted agents.
        --cwd DIR       Existing workspace directory (default: current directory)
        --permission    deny (default), ask (one read), ask-tools (one read, write or command)
        --allow-command "node verify.mjs"  Exact candidate for ask-tools. Repeat for more.
        --stream        auto (compatible local inline SSE), required (strict), or off
        --pass-env KEY  Forward an additional named variable (repeatable)
        --approval-timeout-ms N  Approval wait per form, 100..600000 (default 30000)
        --timeout-ms N  Total time per turn, 100..600000 (default 60000)
        --idle-ms N     Lifetime of an idle session, 100..3600000 (default 600000)
        --fix stream    Alias for --stream required. cancel and empty are always on.
probe   macOS only, temporary HOME and workspace, no prompts. Only use trusted programs.
        --profile opencode|opencode2|nikcli|kilo   Select the diagnostic profile
        --session                                 Create a disposable session
        --loopback                                Allow all loopback ports (OpenCode 2)
run     Transparent by default. Inherits the caller's environment and working directory.
        config   Check option values and wait for the matching ACK before a prompt
        cancel   Withdraw stale approvals and wait for the original cancellation result
        empty    Flag end_turn without visible output or tool activity
        stream   Check a single inline OpenAI-compatible SSE provider (see docs/behavior.md)
        nikcli   Handle text echo and model variants in Nikcli 1.434.0 only
        control  Verify stops and expose single-file read decisions (macOS, needs nikcli,cancel)
orca    Configure only the prefix in a separate host. Host appends --version, acp or
        models --verbose. Does not install, modify settings or spoof versions.
        --timeout-ms N   Probe request or guard ACK limit, 100..120000 (default 15000)
        --help, --version, --json (check, doctor, probe and demo only)`

const args = process.argv.slice(2)
const separator = args.indexOf('--')
const flags = separator === -1 ? args : args.slice(0, separator)
const command = separator === -1 ? [] : args.slice(separator + 1)
const json = flags.includes('--json')
const usage = () => { throw new Error('USAGE') }

function parse() {
  const bool = Object.freeze({ type: 'boolean' })
  const str = Object.freeze({ type: 'string' })
  let parsed
  try {
    parsed = parseArgs({ args: flags, allowPositionals: true, options: {
      json: bool, mcp: bool, sample: bool, client: str, exercise: bool, session: bool, loopback: bool, fix: str, profile: str, 'timeout-ms': str,
      cwd: str, permission: str, stream: str, 'allow-command': { type: 'string', multiple: true }, 'idle-ms': str, 'approval-timeout-ms': str, 'pass-env': { type: 'string', multiple: true }
    } })
  } catch { usage() }
  const { values, positionals } = parsed
  const [verb] = positionals
  const mcpFlags = ['cwd', 'permission', 'allow-command', 'stream', 'pass-env', 'fix', 'idle-ms', 'approval-timeout-ms', 'timeout-ms']
  const allowed = {
    check: ['json', 'client', 'exercise', 'cwd', 'fix', 'stream', 'timeout-ms'],
    doctor: ['json'], demo: ['json', 'mcp'], probe: ['json', 'session', 'loopback', 'profile', 'timeout-ms'],
    mcp: mcpFlags, config: [...mcpFlags, 'client', 'sample'],
    run: ['fix', 'timeout-ms'], orca: ['fix', 'timeout-ms']
  }
  if (positionals.length !== 1 || !Object.hasOwn(allowed, verb) ||
    Object.keys(values).some(k => !allowed[verb].includes(k))) usage()
  if (verb === 'demo' && separator !== -1) usage()
  if (verb === 'config') {
    if (!['claude', 'codex', 'zcode'].includes(values.client) ||
        (values.sample ? separator !== -1 : !command[0])) usage()
  } else if ((separator !== -1 || !['check', 'doctor', 'demo'].includes(verb)) && !command[0]) usage()
  if (verb === 'check' && values.client !== undefined && !['claude', 'codex', 'zcode'].includes(values.client)) usage()
  if (values.exercise && (!values.client || separator !== -1 ||
      Object.keys(values).some(k => !['exercise', 'client', 'json'].includes(k)))) usage()
  if (values.profile !== undefined && !['opencode', 'opencode2', 'nikcli', 'kilo'].includes(values.profile)) usage()
  const mcp = verb === 'mcp' || verb === 'config'
  const timeout = Number(values['timeout-ms'] ?? (mcp ? 60000 : 15000))
  if (!Number.isInteger(timeout) || timeout < 100 || timeout > (mcp ? 600000 : 120000)) usage()
  const idle = Number(values['idle-ms'] ?? 600000)
  if (!Number.isInteger(idle) || idle < 100 || idle > 3600000 ||
    !['deny', 'ask', 'ask-tools'].includes(values.permission ?? 'deny') ||
    values['pass-env']?.some(key => !/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key))) usage()
  const approvalTimeout = Number(values['approval-timeout-ms'] ?? 30000)
  if (!Number.isInteger(approvalTimeout) || approvalTimeout < 100 || approvalTimeout > 600000) usage()
  const candidates = values['allow-command'] ?? []
  if (candidates.length && (values.permission !== 'ask-tools' || candidates.length > 16 ||
      candidates.some(c => !simpleCommand(c)))) throw new Error('INVALID_COMMAND')
  const fixes = values.fix?.split(',') ?? []
  if (!['auto', 'off', 'required'].includes(values.stream ?? 'auto') ||
      (values.stream && fixes.includes('stream')) ||
      (verb === 'check' && fixes.some(f => f !== 'stream'))) usage()
  if (values.sample && (fixes.includes('stream') || values.stream === 'required')) usage()
  if (fixes.some(name => !availableFixes.includes(name)) ||
    (fixes.includes('control') && (!fixes.includes('nikcli') || !fixes.includes('cancel')))) usage()
  if (mcp && fixes.some(f => !['config', 'cancel', 'empty', 'stream'].includes(f))) usage()
  return { verb, ...values, fixes, timeout, idle, approvalTimeout }
}

function show(report) {
  if (!report.ok) process.exitCode = 1
  if (json) return console.log(JSON.stringify(report))
  if (report.command === 'check') return console.log(describeCheck(report))
  if (report.command === 'demo-mcp') {
    return console.log(report.ok
      ? 'MCP offline demo passed\n1  acp_prompt   Remember blue  → Saved\n2  acp_prompt   Recall         → blue\n3  acp_close    Closed         → old handle rejected'
      : 'MCP offline demo failed')
  }
  if (report.command === 'demo') {
    console.log('取消后迟到的批准 · 离线模拟，未执行真实工具')
    const names = ['故障直连', '透明转发', '保护开启', '正常直连']
    report.runs.forEach((r, i) => console.log(
      names[i] + '    迟到批准 ' + r.approvalsAfterCancel + '    取消 ' + r.stop + '    下一轮 ' + r.next
    ))
    console.log(report.ok ? '验证通过。保护开启后，迟到批准未送达，下一轮正常完成。' : '验证失败。')
  } else console.log(describe(report))
}

async function main() {
  if (!args.length || flags.includes('--help') || flags.includes('-h')) return console.log(help)
  if (flags.length === 1 && flags[0] === '--version') return console.log(hello.clientInfo.version)
  const opts = parse()
  switch (opts.verb) {
    case 'check': return show(await selfCheck(command, opts))
    case 'doctor': return show(await doctor(command))
    case 'demo': return show(opts.mcp ? await mcpDemo() : await demo())
    case 'config': return console.log(await configSnippet(command, opts))
    case 'probe': return show(await probe(command, opts))
    case 'mcp': return serveMcp(command, opts)
    case 'run': return relay(command, opts.fixes, opts)
    case 'orca': return hostEntry(command, opts.fixes, opts.timeout)
  }
}

main().catch(error => {
  const code = safeCode(error)
  const workspaceError = Object.hasOwn(workspaceHints, code)
  process.exitCode = code === 'USAGE' || code === 'INVALID_COMMAND' || workspaceError ? 2 : 1
  if (json) return console.log(JSON.stringify({ ok: false, error: code }))
  console.error('acp-compat · ' + code + (code === 'USAGE' ? '  (see --help)' : ''))
  if (workspaceError) console.error(workspaceHints[code])
  if (code === 'INVALID_COMMAND') {
    console.error('Use --permission ask-tools with an exact simple command, e.g. --allow-command "node verify.mjs".')
    console.error('请用 --permission ask-tools 并指定完整的单条命令，不支持通配符、管道和命令组合。')
  }
  if (code === 'AGENT_NOT_FOUND' && flags.includes('config')) {
    console.error('Check the agent executable. For the offline example, replace "-- PROGRAM acp" with "--sample".')
    console.error('找不到 Agent。请检查程序是否已安装，或把 -- 及其后面的命令换成 --sample 试用内置样例。')
  }
})
