#!/usr/bin/env node
// Optional external-client smoke test. Use a dedicated, disposable acpx installation.
import { cp, copyFile, mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { executable, restricted, unusedPort, withScratch } from '../src/isolation.mjs'
import { capture } from '../src/process.mjs'
import { safeCode } from '../src/diagnostics.mjs'
import { labFixes } from './suite.mjs'
import { answer, configure, mockProvider } from './mock.mjs'

async function smoke(args) {
  const [prefix, profile, program, ...rest] = args
  if (!prefix || !program || rest.length || !['opencode', 'opencode2', 'kilo', 'nikcli'].includes(profile)) {
    throw new Error('USAGE')
  }
  const binary = await executable(program)
  if (!binary) throw new Error('AGENT_NOT_FOUND')
  const modules = join(prefix, 'node_modules')
  const pkg = JSON.parse(await readFile(join(modules, 'acpx/package.json'), 'utf8'))
  if (pkg.name !== 'acpx' || pkg.version !== '0.27.4') throw new Error('UNKNOWN_VERSION')
  return withScratch(async opts => {
    const { root, cwd, env } = opts
    const src = fileURLToPath(new URL('../', import.meta.url))
    const bridge = join(root, 'bridge')
    await mkdir(bridge)
    for (const path of ['package.json', 'src', 'bin']) {
      await cp(join(src, path), join(bridge, path), { recursive: true })
    }
    await cp(modules, join(root, 'node_modules'), { recursive: true })
    const agent = join(root, 'agent')
    await copyFile(binary, agent)
    const provider = await mockProvider(join(cwd, 'sample.txt'))
    try {
      configure(env, provider.url)
      const v2 = profile === 'opencode2'
      const port = await unusedPort()
      const proxy = await unusedPort()
      env.ACP_COMPAT_STREAM_PORT = String(proxy)
      const fixes = labFixes(profile).join(',')
      const command = ['node', join(bridge, 'bin/acp-compat'), 'run', '--fix', fixes, '--', agent, 'acp']
      if (!v2) command.push('--port', String(port), '--hostname', '127.0.0.1')
      const cmd = await restricted([process.execPath, join(root, 'node_modules/acpx/dist/cli.js'),
        '--agent', command.join(' '), '--cwd', cwd, '--format', 'json', '--json-strict', '--deny-all',
        '--no-fs', '--no-terminal', '--auth-policy', 'skip', '--non-interactive-permissions', 'deny',
        '--prompt-retries', '0', '--timeout', '15', 'exec', 'PING'], root,
      { ports: [port, provider.port, proxy], loopback: v2 })
      const run = provider.begin('normal')
      const text = await capture(cmd, opts, 2 * 1024 * 1024, 25000)
      const frames = text.trim().split('\n').map(line => JSON.parse(line))
      const reply = frames.filter(f => f.params?.update?.sessionUpdate === 'agent_message_chunk')
        .map(f => f.params.update.content?.text).join('')
      const prompts = frames.filter(f => f.method === 'session/prompt')
      const ended = frames.some(f => f.id === prompts[0]?.id && f.result?.stopReason === 'end_turn')
      const ok = prompts.length === 1 && run.calls === 1 && ended && reply === answer
      return { ok, client: 'acpx', version: pkg.version, profile, prompts: prompts.length,
        modelCalls: run.calls, exact: reply === answer, ended }
    } finally {
      provider.stop()
    }
  })
}

if (process.argv[2] === '--help') {
  console.log('node lab/acpx.mjs TEMP_ACPX_PREFIX opencode|opencode2|kilo|nikcli TRUSTED_BINARY')
} else {
  smoke(process.argv.slice(2)).then(result => {
    console.log(JSON.stringify(result))
    if (!result.ok) process.exitCode = 1
  }).catch(error => {
    console.log(JSON.stringify({ ok: false, error: safeCode(error) }))
    process.exitCode = 1
  })
}
