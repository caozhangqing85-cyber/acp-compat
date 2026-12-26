#!/usr/bin/env node
import { join } from 'node:path'
import { withScratch, sandboxAvailable } from '../src/isolation.mjs'
import { withEngine } from './engine.mjs'
import { mockProvider } from './mock.mjs'
import { meter, configureInference } from './meter.mjs'
import { dialogMeter } from './dialog.mjs'
import { configureActions } from './actions.mjs'
import { desktopFlow, restoredFlow } from './desktop-flow.mjs'
import { prepare, runtime, signedRuntime, withDesktop } from './desktop-runtime.mjs'

const help = `Disposable desktop check · macOS arm64 · pinned inputs only
  node lab/desktop.mjs --packaged --profile opencode|nikcli -- ORCA_APP PLAYWRIGHT_TGZ PROGRAM [LLAMA_TAR_GZ MODEL_GGUF]
  node lab/desktop.mjs --packaged --actions --profile opencode -- ORCA_APP PLAYWRIGHT_TGZ PROGRAM
  node lab/desktop.mjs --packaged --resend --profile opencode|nikcli -- ORCA_APP PLAYWRIGHT_TGZ PROGRAM LLAMA_TAR_GZ MODEL_GGUF
  node lab/desktop.mjs --profile opencode|nikcli -- ORCA_APP ELECTRON_ZIP PLAYWRIGHT_TGZ PROGRAM [LLAMA_TAR_GZ MODEL_GGUF]
  See docs/packaged.md and docs/desktop.md for pinned inputs. No downloads, login, or live profile.
  --actions approves fixed file operations and commands inside the disposable OpenCode workspace.
  --resend drops a local model response, then submits the same text again through the editor.
  Append both model inputs for local inference instead of scripted local faults.`

async function main(args, report) {
  const packaged = args[0] === '--packaged'
  if (packaged) args = args.slice(1)
  const actions = packaged && args[0] === '--actions'
  const resend = packaged && args[0] === '--resend'
  if (actions || resend) args = args.slice(1)
  const n = packaged ? 3 : 4
  if (resend && args.length !== n + 5) throw new Error('USAGE')
  if (actions && (args[1] !== 'opencode' || args.length !== n + 3)) throw new Error('USAGE')
  if (args[0] !== '--profile' || !['opencode', 'nikcli'].includes(args[1]) ||
    args[2] !== '--' || ![n, n + 2].includes(args.length - 3)) throw new Error('USAGE')
  if (process.arch !== 'arm64' || !await sandboxAvailable()) throw new Error('SANDBOX_UNAVAILABLE')
  const inputs = args.slice(3)
  if (resend) report.resend = true
  Object.assign(report, { profile: args[1], syntheticModel: inputs.length === n,
    orca: '1.4.321', electron: '45.6.1', packaged: false })
  const execute = engine => withScratch(async opts => {
    report.stage = 'prepare'
    const modelProvider = packaged ? dialogMeter : meter
    const provider = engine ? await modelProvider(engine) : await mockProvider(join(opts.cwd, 'sample.txt'))
    try {
      const setup = engine ? configureInference : actions ? configureActions : undefined
      const host = await prepare(opts, report.profile, inputs[n - 1], provider, setup)
      report.stage = 'runtime'
      const rt = packaged ? await signedRuntime(opts, inputs[0], inputs[1]) : await runtime(opts, inputs)
      report.stage = 'launch'
      const { resume, firstPid } = await withDesktop(opts, host, rt, async (page, check) => {
        report.packaged = check.packaged
        if (check.packaged) {
          report.singleInstanceLock = check.locked
          report.privateSocket = true
        }
        report.isolatedPaths = true
        report.boundaryChecked = true
        if (actions) report.actionSuite = true
        return { resume: await desktopFlow(page, host, opts.cwd, provider, report), firstPid: check.pid }
      })
      if (packaged && report.syntheticModel) {
        report.stage = 'restart'
        await withDesktop(opts, host, rt, async (page, check) => {
          if (!resume || check.pid === firstPid) throw new Error('DESKTOP_CHECK_FAILED')
          await restoredFlow(page, provider, report, resume)
        })
        await resume.verifyDisk?.()
      }
      report.exited = true
      if (packaged && report.requests !== provider.total()) throw new Error('UNEXPECTED_REQUEST')
      if (packaged) report.signatureVerified = true
    } finally { provider.stop() }
  })
  if (report.syntheticModel) await execute(null)
  else await withEngine(inputs[n], inputs[n + 1], execute)
  report.stage = 'complete'
  report.ok = true
}

if (process.argv[2] === '--help') console.log(help)
else {
  const report = { ok: false, stage: 'input' }
  try { await main(process.argv.slice(2), report) } catch (error) {
    const codes = ['USAGE', 'INPUT_MISMATCH', 'SANDBOX_UNAVAILABLE', 'ENGINE_UNAVAILABLE',
      'PREFIX_UNAVAILABLE', 'DESKTOP_SHUTDOWN', 'TIMEOUT', 'INTERRUPTED']
    Object.assign(report, { error: codes.includes(error.message) ? error.message : 'DESKTOP_CHECK_FAILED' })
    process.exitCode = error.message === 'USAGE' ? 2 : 1
  }
  console.log(JSON.stringify(report))
}
