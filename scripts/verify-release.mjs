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
for (const path of ['bin/acp-compat', 'fixtures/agent.mjs']) await access(join(root, path), constants.X_OK)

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

let passed = 0
async function report(path, keys, check) {
  const data = JSON.parse(await read(path))
  assert.equal(data.ok, true, path)
  assert.equal(data.runtimeSha256, runtimeSha256, 'Stale runtime in ' + path)
  if (path.endsWith('sample-results.json')) {
    assert.deepEqual(data.versions, Object.fromEntries(clients.map(id => [id, versions[id]])))
    assert.equal(data.fixtureSha256, createHash('sha256').update(await read('fixtures/agent.mjs')).digest('hex'))
  } else if (path.startsWith('lab/clients/')) {
    assert.deepEqual(data.versions, versions)
  } else {
    assert.equal(data.agent, 'OpenCode')
    assert.equal(data.version, versions.opencode)
    assert.equal(data.client, 'synthetic MCP client')
  }
  if (path.startsWith('lab/clients/') && !path.endsWith('form-results.json')) {
    assert.equal(data.bridge, version)
    assert.equal(data.generatedConfig, true)
  }
  for (const row of data.runs) {
    const label = [row.caller, row.scenario ?? row.decision ?? row.action].filter(Boolean).join('/')
    assert.ok(keys.delete(label), 'Unexpected or repeated case in ' + path)
    assert.equal(row.ok, true, label)
    assert.equal(Boolean(row.caller), path.startsWith('lab/clients/'))
    if (row.caller) assert.equal(row.portsReleased, true, label)
    check(row)
    passed++
  }
  assert.equal(keys.size, 0, 'Incomplete matrix in ' + path)
}

const grid = names => new Set(clients.flatMap(id => names.map(name => id + '/' + name)))
const counts = {
  conversation: [4, 2], 'deny-read': [1, 1], 'deny-write': [1, 1], 'deny-command': [1, 1],
  'stream-fault': [4, 3], timeout: [4, 3], 'host-stop': [0, 1], 'no-grant': [1, 0],
  workspace: [2, 4], 'after-action': [4, 6]
}
function verifyCase(row) {
  const [verified, downstream] = row.scenario === 'sample' ? [4, 0] : counts[row.scenario]
  assert.equal(row.diskIntact, true)
  assert.equal(row.downstream, downstream)
  assert.equal(row.callerRequests, verified + 1)
  if (['timeout', 'host-stop'].includes(row.scenario)) assert.equal(row.disconnected, true)
  if (row.scenario === 'host-stop') assert.equal(row.signalSent, true)
  else {
    assert.equal(row.verified, verified)
    assert.equal(row.receipt, true)
  }
  if (['workspace', 'after-action'].includes(row.scenario)) {
    assert.deepEqual(row.work, { readBack: true, edited: true, testUnchanged: true, ranOnce: true, testsPassed: true })
  }
}
const lab = 'lab/clients/'
const workspace = ['workspace', 'after-action']
await report(lab + 'sample-results.json', grid(['sample']), verifyCase)
await report(lab + 'results.json', grid(Object.keys(counts).filter(name => !workspace.includes(name))), verifyCase)
await report(lab + 'workspace-results.json', grid(workspace), verifyCase)
for (const scenario of ['inference', 'local-caller']) {
  await report(lab + scenario + '-results.json', grid([scenario]), row => {
    assert.ok(row.exact && row.callerExact && row.stopped && row.replyBytes > 0 && row.modelChunks > 0)
    assert.equal(row.downstream, 1)
    assert.equal(row.callerRequests, 2)
    if (scenario === 'local-caller') {
      assert.ok(row.toolAndPromptMatched && row.finalDelivered)
      assert.equal(row.callerCompletions, 2)
    }
  })
}
function verifyRead(row) {
  const allow = row.decision === 'accept' || row.action === 'allow'
  assert.ok(row.requested)
  assert.equal(row.confirmedRead, allow)
  assert.equal(row.sampleReachedModel, allow)
  assert.equal(row.downstream ?? row.mainRequests, allow ? 2 : 1)
}
await report(lab + 'form-results.json', new Set([
  'claude/accept', 'claude/decline', 'codex/accept', 'codex/decline', 'zcode/no-form'
]), row => {
  verifyRead(row)
  assert.equal(row.result, true)
  const interactive = row.caller !== 'zcode'
  assert.equal(row.protocol, interactive ? '2026-07-28' : '2025-11-25')
  assert.equal(row.formOffered, interactive)
  assert.equal(row.inputResumed, interactive)
  if (interactive) assert.equal(row.forms, 1)
})
await report('docs/mcp-read-results.json', new Set(['deny', 'no-form', 'decline', 'allow', 'cancel-pending']), row => {
  verifyRead(row)
  assert.equal(row.form, ['decline', 'allow', 'cancel-pending'].includes(row.action))
})
console.log('Verified', passed, 'observations for', version, '· runtime SHA-256', runtimeSha256)
