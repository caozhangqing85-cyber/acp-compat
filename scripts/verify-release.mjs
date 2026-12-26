// Check the aggregate reports offline. This is deliberately separate from
// ordinary development checks, which do not require pinned external CLIs.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { access, constants, readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runtimeSha256, version } from '../lab/clients/stage.mjs'
import { versions } from '../lab/clients/hosts.mjs'
import { hello } from '../src/client.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = path => readFile(join(root, path), 'utf8')
const clients = ['claude', 'codex', 'zcode']
assert.equal(version, hello.clientInfo.version)
assert.equal(JSON.parse(await read('package.json')).license, 'MIT')
assert.ok((await read('LICENSE')).startsWith('MIT License'))
for (const path of ['bin/acp-compat', 'fixtures/agent.mjs', 'check.command']) await access(join(root, path), constants.X_OK)
await access(join(root, 'check.cmd'), constants.R_OK)

let links = 0
async function checkLinks(dir) {
  for (const entry of await readdir(join(root, dir), { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (dir || ['docs', 'examples', 'lab', '.github'].includes(entry.name)) await checkLinks(path)
    } else if (entry.name.endsWith('.md')) {
      const text = await read(path)
      for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
        if (target.startsWith('https://')) continue
        const [local, anchor] = target.split('#')
        const file = local ? relative(root, resolve(root, dirname(path), local)) : path
        assert.ok(!file.startsWith('..'), 'Link outside project in ' + path)
        // GitHub renders a directory such as ./ as a file URL in standalone Markdown.
        assert.ok((await stat(join(root, file))).isFile(), 'Expected a file link in ' + path)
        if (anchor) {
          const headings = (await read(file)).split('\n').filter(line => line.startsWith('#'))
          assert.ok(headings.some(line => line.replace(/^#+\s*/, '').toLowerCase().replaceAll(' ', '-') === anchor),
            'Missing heading in ' + file + ' for ' + path)
        }
        links++
      }
      for (const [, body] of text.matchAll(/^```json\n([\s\S]*?)^```/gm)) JSON.parse(body)
    }
  }
}
await checkLinks('')
console.log('Documentation references checked:', links)

const lab = 'lab/clients/'
const explicit = ['cancel', 'empty', 'stream']
let passed = 0
async function report(path, keys, check, fixes) {
  const data = JSON.parse(await read(path))
  const isRun = fixes !== undefined
  const isSample = path === lab + 'sample-results.json'
  assert.equal(data.ok, true, path)
  assert.equal(data.runtimeSha256, runtimeSha256, 'Stale runtime in ' + path)
  if (isSample) {
    assert.deepEqual(data.versions, Object.fromEntries(clients.map(id => [id, versions[id]])))
    assert.equal(data.fixtureSha256, createHash('sha256').update(await read('fixtures/agent.mjs')).digest('hex'))
  } else if (path === lab + 'interrupt-results.json') {
    assert.deepEqual(data.versions, { codex: versions.codex, opencode: versions.opencode })
  } else if (path.startsWith(lab)) {
    assert.deepEqual(data.versions, versions)
  } else {
    assert.equal(data.agent, 'OpenCode')
    assert.equal(data.version, versions.opencode)
    assert.equal(data.client, 'synthetic MCP client')
    assert.equal(data.model, 'loopback fixture')
  }
  if (isRun || isSample) {
    assert.equal(data.bridge, version)
    assert.equal(data.generatedConfig, true)
    assert.equal(data.platform, 'darwin-arm64')
  } else if (path.startsWith(lab)) {
    assert.equal(data.models, 'loopback fixtures')
    assert.equal(data.callerInput, 'scripted app-server response or hook, no GUI')
  }
  if (isRun) {
    assert.deepEqual(data.fixes, fixes, 'Wrong stream mode in ' + path)
    assert.equal(data.transport, 'stdio')
    assert.equal(data.invocation, 'mcp')
    const local = path === lab + 'local-caller-results.json'
    const inference = local || path === lab + 'inference-results.json'
    assert.deepEqual(data.models, {
      caller: local ? 'SmolLM2 135M Instruct (constrained JSON routing)' : 'loopback fixture',
      agent: inference ? 'SmolLM2 135M Instruct Q4_K_M (llama.cpp b13718)' : 'loopback fixture'
    })
  }
  for (const row of data.runs) {
    const label = path.startsWith(lab)
      ? [row.caller, row.scenario, ...(isRun || isSample ? [] : [row.decision])].join('/')
      : row.action
    assert.ok(keys.delete(label), 'Unexpected or repeated case in ' + path + ' · ' + label)
    assert.equal(row.ok, true, label)
    assert.equal(row.error, undefined, label)
    assert.equal(row.failure, undefined, label)
    assert.equal(Boolean(row.caller), path.startsWith(lab))
    if (row.caller) assert.equal(row.portsReleased, true, label)
    check(row)
    passed++
  }
  assert.equal(keys.size, 0, 'Incomplete matrix in ' + path + ' · ' + [...keys].join(', '))
}

const grid = names => new Set(clients.flatMap(id => names.map(name => id + '/' + name)))
const counts = {
  conversation: [4, 2], 'long-conversation': [12, 10],
  'deny-read': [1, 1], 'deny-write': [1, 1], 'deny-command': [1, 1],
  'stream-fault': [4, 3], timeout: [4, 3], 'host-stop': [0, 1], 'no-grant': [1, 0],
  workspace: [2, 4], 'after-action': [4, 6]
}
function verifyCase(row) {
  const [verified, downstream] = row.scenario === 'sample' ? [4, 0] : counts[row.scenario]
  assert.equal(row.decision, undefined)
  assert.equal(row.formOffered, undefined)
  assert.equal(row.diskIntact, true)
  assert.equal(row.downstream, downstream)
  assert.equal(row.callerRequests, verified + 1)
  assert.equal(row.disconnected, ['timeout', 'host-stop'].includes(row.scenario) ? true : undefined)
  assert.equal(row.signalSent, row.scenario === 'host-stop' ? true : undefined)
  if (row.scenario !== 'host-stop') {
    assert.equal(row.verified, verified)
    assert.equal(row.receipt, true)
  }
  if (['workspace', 'after-action'].includes(row.scenario)) {
    assert.deepEqual(row.work, { readBack: true, edited: true, testUnchanged: true, ranOnce: true, testsPassed: true })
  }
}
const workspace = ['workspace', 'after-action']
await report(lab + 'sample-results.json', grid(['sample']), verifyCase)
await report(lab + 'results.json', grid(Object.keys(counts).filter(name => !workspace.includes(name))), verifyCase, [])
await report(lab + 'workspace-results.json', grid(workspace), verifyCase, [])
await report(lab + 'stream-results.json', grid(['stream-fault']), verifyCase, explicit)
for (const scenario of ['inference', 'local-caller']) {
  await report(lab + scenario + '-results.json', grid([scenario]), row => {
    assert.ok(row.exact && row.callerExact && row.stopped && row.replyBytes > 0 && row.modelChunks > 0)
    assert.equal(row.downstream, 1)
    assert.equal(row.callerRequests, 2)
    if (scenario === 'local-caller') {
      assert.ok(row.toolAndPromptMatched && row.finalDelivered)
      assert.equal(row.callerCompletions, 2)
    }
  }, explicit)
}

// An edit needs a separate read, even when the edit is subsequently denied.
// The no-form client can only read that fixture via the narrow agent policy.
const forms = new Set()
for (const scenario of ['read', 'write', 'edit', 'execute']) {
  for (const caller of clients) {
    for (const decision of caller === 'zcode' ? ['no-form'] : ['accept', 'decline']) {
      forms.add([caller, scenario, decision].join('/'))
    }
  }
}
function verifyForm(row) {
  const { caller, scenario, decision } = row
  const interactive = caller !== 'zcode'
  const accept = decision === 'accept'
  const stopped = decision === 'interrupt'
  const edit = scenario === 'edit'
  const read = edit || (scenario === 'read' && accept)
  assert.deepEqual(row, {
    caller, scenario, decision, ok: true, result: true, requested: true, portsReleased: true,
    protocol: interactive ? '2026-07-28' : '2025-11-25',
    formOffered: interactive, inputResumed: interactive && !stopped,
    effectConfirmed: accept, workspaceIntact: true, sampleReachedModel: read, confirmedRead: read,
    callerRequests: stopped ? 3 : 2, downstream: 1 + Number(edit) + Number(accept || stopped),
    ...(interactive ? { forms: edit ? 2 : 1 } : {}),
    ...(caller === 'codex' ? {} : { valid: true }),
    ...(edit ? { prerequisiteRead: interactive ? 'form' : 'agent-policy' } : {}),
    ...(stopped ? {
      approvalTimeoutMs: 3500, turnTimeoutMs: 30000, interrupted: true, lateAttempt: true,
      cancelForwarded: false, timeoutReleased: true, releasedBeforeTurnTimeout: true, recovered: true
    } : {})
  })
}
await report(lab + 'form-results.json', forms, verifyForm)
await report(lab + 'interrupt-results.json', new Set(['codex/execute/interrupt']), verifyForm)
assert.equal(passed, 66, 'Incomplete client checks')
await report('docs/mcp-read-results.json', new Set(['deny', 'no-form', 'decline', 'allow', 'cancel-pending']), row => {
  const allow = row.action === 'allow'
  assert.equal(row.requested, true)
  assert.equal(row.confirmedRead, allow)
  assert.equal(row.sampleReachedModel, allow)
  assert.equal(row.mainRequests, allow ? 2 : 1)
  assert.equal(row.form, ['decline', 'allow', 'cancel-pending'].includes(row.action))
})
assert.equal(passed, 71, 'Incomplete release checks')
console.log('Verified', passed, 'observations for', version, '· runtime SHA-256', runtimeSha256)

// The signed desktop uses the direct ACP path. Keep its receipts separate
// from the installed MCP CLI observations and the synthetic MCP client.
const desktop = JSON.parse(await read('docs/packaged-current.json'))
assert.equal(desktop.bridge, version)
assert.equal(desktop.runtimeSha256, runtimeSha256)
assert.equal(desktop.agent, versions.opencode)
const { chat, actions, inference, resend } = desktop.runs
assert.deepEqual(Object.keys(desktop.runs).sort(), ['actions', 'chat', 'inference', 'resend'])
for (const row of Object.values(desktop.runs)) {
  assert.equal(row.profile, 'opencode')
  assert.equal(row.orca, '1.4.321')
  assert.equal(row.stage, 'complete')
  for (const key of ['ok', 'packaged', 'singleInstanceLock', 'privateSocket', 'isolatedPaths',
    'boundaryChecked', 'signatureVerified', 'exited']) assert.equal(row[key], true, key)
}
for (const run of [chat, actions]) {
  assert.ok(run.syntheticModel && run.reloadWithoutReplay && run.restart.withoutReplay &&
    run.restart.continued && run.restart.freshChat)
}
for (const fault of ['partial', 'slow', 'reset']) {
  assert.ok(chat[fault].failed && chat[fault].calls === 1 && !chat[fault].prefixRetained)
  assert.equal(chat.history.fragmentsInNextRequest[fault], false)
}
assert.ok(chat.stop.disconnected && chat.beforeHeaders.disconnected && chat.afterStop && chat.afterEarlyStop)
assert.equal(chat.history.completedPairs, 11)
assert.deepEqual(actions.commandControl, { starts: 2, finishes: 1, stoppedRunCompleted: false })
assert.equal(actions.actions.length, 19)
assert.ok(actions.actions.every(row => row.diskChecked && row.unchangedUntilClick))
for (const run of [inference, resend]) {
  assert.equal(run.syntheticModel, false)
  assert.equal(run.dialog.length, 3)
  assert.equal(run.requests, run === resend ? 4 : 3)
  assert.equal(run.requests, run.prompts)
  assert.ok(run.dialog.every((row, i) => row.exact && row.stopped && row.priorPairsExact &&
    row.priorPairs === i && row.modelChars > 0 && row.modelChars === row.clientChars))
}
assert.ok(resend.recovery.visible && resend.recovery.manual && resend.recovery.exact)
assert.ok([1, 2].includes(resend.recovery.questionCopies))
assert.equal(resend.dialog[2].historyExact, resend.recovery.questionCopies === 1)
console.log('Verified four additional signed desktop runs over direct ACP')
