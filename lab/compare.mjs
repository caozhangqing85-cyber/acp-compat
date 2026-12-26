#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { safeCode } from '../src/diagnostics.mjs'
import { availableFixes } from '../src/guards.mjs'
import { gaps, runMode } from './suite.mjs'

const help = `Local, synthetic-model integration lab (macOS only)
  node lab/compare.mjs --profile opencode|opencode2|nikcli|kilo [--mode direct|transparent|guarded]
                      [--fix config,cancel,empty,stream] [--json] [--strict] -- /path/to/trusted-binary
  Runs all three modes unless --mode is set. No login or installation.
  --fix selects one or more guards for the guarded run only, e.g. --fix empty
  OpenCode 2 requires loopback access. Other profiles use dedicated local ports.
  The pending test cancels a synthetic read, then replies once to that same request.
  Normal exit checks completion. --strict also fails on compatibility gaps.`

function difference(before, after) {
  if (!before || !after || before.error || after.error) return null
  return {
    resolved: before.gaps.filter(key => !after.gaps.includes(key)),
    introduced: after.gaps.filter(key => !before.gaps.includes(key))
  }
}

function explain(report) {
  const { runs, guardedChange, compatible, completed } = report
  const selected = runs.at(-1)
  if (!completed) return console.log('测试中断，请先检查出错步骤和版本。')
  if (guardedChange) {
    console.log('保护选项 ' + selected.fixes.join(',') + '    通过的新检查 ' +
      (guardedChange.resolved.join(', ') || '无') + '    新增缺口 ' + (guardedChange.introduced.join(', ') || '无'))
  }
  if (selected.skipped.length) console.log('未执行 ' + selected.skipped.join(', ') + '。上一步没有完成授权交互。')
  if (selected.gaps.some(key => ['pending', 'pendingFollow', 'deny', 'allow', 'cancel'].includes(key))) {
    console.log('停止或审批仍有缺口，建议留在隔离环境。')
  } else if (['opencode', 'opencode2', 'kilo'].includes(report.profile)) {
    console.log('常规聊天优先使用原生入口。需要识别空回复时，可单独复测 --fix empty。')
  }
  if (selected.gaps.includes('partial')) console.log('断流测试仍有异常。检查客户端显示和后端调用次数，避免直接重发。')
  console.log('测试已完成 · 所选路径' + (compatible ? '均通过本次检查' : '存在未通过或未执行的检查') +
    ' · 本命令只测 ACP 与本机模拟模型')
}

async function main() {
  const args = process.argv.slice(2)
  const cut = args.indexOf('--')
  if (!args.length || args[0] === '--help') return console.log(help)
  if (cut < 1 || cut !== args.length - 2) throw new Error('USAGE')
  const { values } = parseArgs({ args: args.slice(0, cut), options: {
    profile: { type: 'string' }, mode: { type: 'string' }, fix: { type: 'string' },
    json: { type: 'boolean' }, strict: { type: 'boolean' }
  } })
  const { profile, mode } = values
  const all = ['direct', 'transparent', 'guarded']
  if (!['opencode', 'opencode2', 'nikcli', 'kilo'].includes(profile) || (mode !== undefined && !all.includes(mode))) {
    throw new Error('USAGE')
  }
  const requestedFixes = values.fix?.split(',')
  if (requestedFixes && ((mode && mode !== 'guarded') ||
    (requestedFixes.includes('control') && (!requestedFixes.includes('nikcli') || !requestedFixes.includes('cancel'))) ||
    requestedFixes.some(f => !availableFixes.includes(f) || (f === 'nikcli' && profile !== 'nikcli')))) {
    throw new Error('USAGE')
  }
  const runs = []
  for (const name of mode ? [mode] : all) {
    const run = await runMode(profile, args.at(-1), name, requestedFixes)
    run.gaps = gaps(run, profile)
    runs.push(run)
    if (!values.json) {
      console.log(name, run.cliVersion ?? '-', 'ACP', run.agentVersion ?? '-', 'stage', run.stage,
        'prompts', run.prompts, 'HTTP', run.httpRequests, 'gaps', run.gaps.join(', ') || 'none')
    }
    if (['AGENT_NOT_FOUND', 'SANDBOX_UNAVAILABLE'].includes(run.error)) break
  }
  const completed = runs.every(r => r.stage === 'complete' && !r.error)
  const compatible = completed && runs.every(r => !r.gaps.length)
  const ok = completed && (!values.strict || compatible)
  const byMode = name => runs.find(run => run.mode === name)
  const report = { ok, completed, compatible, profile, syntheticModel: true, runs,
    prefixChange: difference(byMode('direct'), byMode('transparent')),
    guardedChange: difference(byMode('transparent'), byMode('guarded')) }
  if (values.json) console.log(JSON.stringify(report))
  else explain(report)
  if (!ok) process.exitCode = 1
}

main().catch(error => {
  const code = error.code?.startsWith('ERR_PARSE_ARGS') ? 'USAGE' : safeCode(error)
  if (process.argv.includes('--json')) console.log(JSON.stringify({ ok: false, error: code }))
  else console.error(code + '\n' + help)
  process.exitCode = 2
})
