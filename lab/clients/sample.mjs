// Exercise the exact quick-start prompts with the installed CLIs. No OpenCode
// or model is needed. The only permitted endpoint is the local caller fixture.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { isolatedEnv, restricted, withScratch } from '../../src/isolation.mjs'
import { capture } from '../../src/process.mjs'
import { callers, directory, finalText, verify, versions } from './hosts.mjs'
import { hostMock } from './model.mjs'
import { makeScenario } from './scenarios.mjs'
import { portsReleased, runtimeSha256, stage, version } from './stage.mjs'

const sample = readFileSync(new URL('../../fixtures/agent.mjs', import.meta.url))
const fixtureSha256 = createHash('sha256').update(sample).digest('hex')

async function check(caller) {
  try {
    await verify(caller)
  } catch (error) {
    if (error.message === 'INVALID_PATH') {
      console.error('Set ' + error.variable + ' to an absolute path or unset it to use the default.')
      console.error('请将 ' + error.variable + ' 设为绝对路径，或取消设置以使用默认位置。')
    } else {
      console.error('Check ' + caller + ' ' + versions[caller] + ' and its path in lab/clients/README.md.')
      console.error('请核对客户端版本与路径。只想试用可运行 node bin/acp-compat demo --mcp')
    }
    throw error
  }
  return withScratch(async ({ root, cwd, env, signal }) => {
    stage(root)
    writeFileSync(join(directory(join(root, 'fixtures')), 'agent.mjs'), sample, { mode: 0o600, flag: 'wx' })
    const opts = { cwd, env, signal }
    const snippet = await capture([process.execPath, join(root, 'bin', 'acp-compat'), 'config',
      '--client', caller, '--sample'], opts)
    const cfg = isolatedEnv(directory(join(root, 'agent')))
    const scenario = 'sample'
    const flow = makeScenario(caller, scenario, root, cwd)
    const actor = await hostMock(flow.next)
    let result
    try {
      const cmd = callers[caller]({ root, cwd, env, url: actor.url, snippet, cfg, scenario, prompt: flow.prompt })
      const output = await capture(await restricted(cmd, root, { ports: [actor.port] }), opts, 1024 * 1024, 45000)
      result = flow.report(finalText(caller, output), actor.count())
    } finally { actor.stop() }
    const released = await portsReleased([actor.port])
    return { caller, scenario, ...result, portsReleased: released, ok: result.ok && released }
  })
}

const usage = 'node lab/clients/sample.mjs [--caller claude|codex|zcode]'

async function main() {
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--help') {
    console.log(usage)
    console.log('macOS on Apple silicon only. Without --caller, checks all three versions.')
    for (const id of Object.keys(callers)) console.log(id, versions[id])
    return
  }
  if (args.length && (args.length !== 2 || args[0] !== '--caller' || !Object.hasOwn(callers, args[1]))) {
    process.exitCode = 2
    console.error('USAGE  ' + usage)
    return
  }
  if (process.platform !== 'darwin' || process.arch !== 'arm64') {
    console.error('This check needs macOS on Apple silicon. Try node bin/acp-compat demo --mcp')
    throw new Error()
  }
  const clients = args.length ? [args[1]] : Object.keys(callers)
  const runs = []
  for (const id of clients) {
    const row = await check(id)
    runs.push(row)
    console.error(id, 'sample', row.ok ? 'PASS' : 'FAIL')
  }
  const ok = runs.length > 0 && runs.every(row => row.ok)
  console.log(JSON.stringify({
    ok, bridge: version, runtimeSha256, fixtureSha256, platform: 'darwin-arm64', node: process.versions.node,
    versions: Object.fromEntries(clients.map(id => [id, versions[id]])), generatedConfig: true, runs
  }, null, 2))
  if (!ok) process.exitCode = 1
}

main().catch(() => {
  console.error('SAMPLE_LAB_FAILED')
  process.exitCode = 1
})
