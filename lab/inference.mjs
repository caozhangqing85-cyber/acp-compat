#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { connect, hello } from '../src/client.mjs'
import { restricted, unusedPort, withScratch } from '../src/isolation.mjs'
import { safeCode } from '../src/diagnostics.mjs'
import { versionOf } from '../src/host.mjs'
import { withEngine } from './engine.mjs'
import { challenge, meter, configureInference } from './meter.mjs'
import { labFixes, labPrefix } from './suite.mjs'

const usage = `Optional macOS arm64 local inference check. Supply the two pinned files in docs/validation.md.
  node lab/inference.mjs --profile opencode|opencode2|kilo|nikcli [--mode direct|transparent|guarded]
                        [--strict] -- LLAMA_TAR_GZ MODEL_GGUF TRUSTED_PROGRAM
  No downloads. Uses loopback and a low-priority, single-threaded CPU model. JSON output only.`

async function run(engine, profile, mode, binary) {
  return withScratch(async opts => {
    const server = await meter(engine)
    const report = { mode, stage: 'launch', toolCalls: 0, permissionRequests: 0 }
    let client
    let text = ''
    let sessionId
    try {
      configureInference(opts.env, server.url)
      const v2 = profile === 'opencode2'
      const port = v2 ? null : await unusedPort()
      const proxy = mode === 'guarded' ? await unusedPort() : undefined
      if (proxy) opts.env.ACP_COMPAT_STREAM_PORT = String(proxy)
      const agent = await restricted([binary], opts.root,
        { loopback: v2, ports: [server.port, ...(port ? [port] : []), ...(proxy ? [proxy] : [])] })
      const cmd = [...labPrefix(profile, mode, labFixes(profile)), ...agent, 'acp']
      if (port) cmd.push('--port', String(port), '--hostname', '127.0.0.1')
      client = connect(cmd, opts, { timeout: 75000,
        onUpdate(params) {
          if (!sessionId || params?.sessionId !== sessionId) return
          const update = params.update
          if (update?.sessionUpdate === 'agent_message_chunk' && typeof update.content?.text === 'string') {
            if (text.length + update.content.text.length > 1024 * 1024) throw new Error('OUTPUT_LIMIT')
            text += update.content.text
          }
          if (update?.sessionUpdate === 'tool_call') report.toolCalls++
        },
        onPermission() { report.permissionRequests++; return { outcome: 'cancelled' } }
      })
      report.stage = 'initialize'
      const init = await client.request('initialize', hello)
      if (init?.protocolVersion !== 1) throw new Error('UNSUPPORTED_PROTOCOL')
      report.agentVersion = versionOf(init?.agentInfo?.version)
      report.stage = 'session/new'
      const session = await client.request('session/new', { cwd: opts.cwd, mcpServers: [] })
      sessionId = session?.sessionId
      if (!sessionId || typeof sessionId !== 'string') throw new Error('INVALID_SESSION')
      report.stage = 'session/prompt'
      const result = await client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: challenge }] })
      report.endTurn = result?.stopReason === 'end_turn'
      report.stage = 'complete'
    } catch (error) {
      report.error = error.reason ?? safeCode(error)
      if (Number.isSafeInteger(error.rpcCode)) report.rpcCode = error.rpcCode
    } finally {
      try { await client?.stop() } finally { server.stop() }
    }
    return { ...report, ...server.compare(text) }
  })
}

async function main(args) {
  if (args[0] === '--help') return console.log(usage)
  const cut = args.indexOf('--')
  if (cut < 1 || args.length !== cut + 4) throw new Error('USAGE')
  const { values: { profile, mode, strict } } = parseArgs({ args: args.slice(0, cut), options: {
    profile: { type: 'string' }, mode: { type: 'string' }, strict: { type: 'boolean' }
  } })
  const paths = ['direct', 'transparent', 'guarded']
  if (!['opencode', 'opencode2', 'kilo', 'nikcli'].includes(profile) || (mode !== undefined && !paths.includes(mode))) {
    throw new Error('USAGE')
  }
  const [archive, model, binary] = args.slice(cut + 1)
  const runs = await withEngine(archive, model, async engine => {
    const items = []
    for (const path of mode ? [mode] : paths) {
      const result = await run(engine, profile, path, binary)
      items.push(result)
      if (result.error || result.toolCalls || result.permissionRequests) break
    }
    return items
  })
  const completed = runs.every(r => r.stage === 'complete' && !r.toolCalls && !r.permissionRequests)
  const matched = completed && runs.every(r => r.endTurn && r.stopped && r.exact)
  const ok = completed && (!strict || matched)
  console.log(JSON.stringify({ ok, completed, matched, profile, syntheticModel: false, runs }))
  if (!ok) process.exitCode = 1
}

main(process.argv.slice(2)).catch(error => {
  const reason = error.code?.startsWith('ERR_PARSE_ARGS') ? 'USAGE' : error.message
  const code = ['INPUT_MISMATCH', 'ENGINE_UNAVAILABLE', 'USAGE'].includes(reason) ? reason : safeCode(error)
  console.log(JSON.stringify({ ok: false, error: code }))
  process.exitCode = code === 'USAGE' ? 2 : 1
})
