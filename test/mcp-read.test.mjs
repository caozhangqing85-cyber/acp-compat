import assert from 'node:assert/strict'
import { link, mkdir, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { join, sep } from 'node:path'
import test from 'node:test'
import { withScratch } from '../src/isolation.mjs'
import { ReadApprovals } from '../src/mcp-read.mjs'

const once = { optionId: 'once', kind: 'allow_once' }
const always = { optionId: 'always', kind: 'allow_always' }
const options = [always, { optionId: 'no', kind: 'reject_once' }, once]
const read = (toolCallId, data = {}) => ({ toolCallId, kind: 'read', ...data })
const file = (toolCallId, path = 'sample.txt') => read(toolCallId, { rawInput: { filePath: path } })
const signal = () => new AbortController().signal
const noForm = () => assert.fail('an ambiguous or unsafe read must not prompt the user')

function workspace(run) {
  return withScratch(async opts => {
    const cwd = await realpath(opts.cwd)
    await writeFile(join(cwd, 'sample.txt'), 'sample')
    await run({ cwd, root: opts.root, reads: new ReadApprovals(cwd) })
  })
}

test('read approvals bind one answer to one tool call even when its file update arrives late', async () => {
  await workspace(async ({ cwd, reads }) => {
    const request = { toolCall: read('first'), options }
    const labels = []
    const pending = reads.approve(request, label => { labels.push(label); return true }, signal())
    reads.observe({ toolCallId: 'unrelated', locations: [{ path: 'other.txt' }] })
    reads.observe({ toolCallId: 'first', locations: [{ path: join(cwd, 'sample.txt') }] })
    assert.equal(await reads.approve(request, noForm, signal()), undefined)
    assert.equal(await pending, 'once')
    assert.deepEqual(labels, ['sample.txt'])
    assert.equal(await reads.approve(request, noForm, signal()), undefined)

    reads.observe(file('second'))
    const next = { toolCall: read('second'), options }
    assert.equal(await reads.approve(next, () => false, signal()), undefined)
    assert.equal(await reads.approve(next, noForm, signal()), undefined)
  })
})

test('an unrelated update cannot supply the missing path and conflicting identities stay invalid', async () => {
  await workspace(async ({ reads }) => {
    reads.observe(file('other'))
    assert.equal(await reads.approve({ toolCall: read('missing'), options }, noForm, signal()), undefined)
    reads.observe(file('mismatch', 'elsewhere.txt'))
    reads.observe(file('mismatch'))
    assert.equal(await reads.approve({ toolCall: file('mismatch'), options }, noForm, signal()), undefined)
    const mixed = { ...file('mixed'), locations: [{ path: 'elsewhere.txt' }] }
    assert.equal(await reads.approve({ toolCall: mixed, options }, noForm, signal()), undefined)
  })
})

test('read approval excludes paths outside the workspace, hidden paths, directories and patterns', async () => {
  await workspace(async ({ reads, root, cwd }) => {
    await writeFile(join(root, 'outside'), 'outside')
    await mkdir(join(cwd, '.settings'))
    await writeFile(join(cwd, '.settings', 'secret'), 'hidden')
    await mkdir(join(cwd, 'folder'))
    const paths = [join(root, 'outside'), ['folder', '..', 'sample.txt'].join(sep), join('.settings', 'secret'),
      'folder', '*.txt', 'sample.txt\n', 'file\u2028name']
    for (const [id, path] of paths.entries()) {
      assert.equal(await reads.approve({ toolCall: file('path-' + id, path), options }, noForm, signal()), undefined)
    }
  })
})

test('a link to another file is never a single-file read target', async () => {
  await workspace(async ({ cwd, root, reads }) => {
    const windows = process.platform === 'win32'
    const sibling = join(root, 'sibling')
    await mkdir(sibling)
    await writeFile(join(sibling, 'other.txt'), 'outside')
    // Windows directory junctions work without permission to create file symlinks.
    await symlink(sibling, join(cwd, 'linked'), windows ? 'junction' : 'dir')
    const throughLink = file('parent', join('linked', 'other.txt'))
    assert.equal(await reads.approve({ toolCall: throughLink, options }, noForm, signal()), undefined)
    if (!windows) {
      await symlink('sample.txt', join(cwd, 'alias'))
      assert.equal(await reads.approve({ toolCall: file('sym', 'alias'), options }, noForm, signal()), undefined)
    }
    await link(join(cwd, 'sample.txt'), join(cwd, 'hard'))
    assert.equal(await reads.approve({ toolCall: file('hard', 'hard'), options }, noForm, signal()), undefined)
  })
})

test('a pending read cannot be approved after replacement, changed tool identity or cancellation', async () => {
  await workspace(async ({ cwd, reads }) => {
    await writeFile(join(cwd, 'replacement.txt'), 'changed')
    const changes = {
      replace: () => rename(join(cwd, 'replacement.txt'), join(cwd, 'sample.txt')),
      switchPath: () => reads.observe(file('switchPath', 'other.txt')),
      completed: () => reads.observe({ toolCallId: 'completed', status: 'completed' }),
      cancel: controller => controller.abort()
    }
    for (const [id, change] of Object.entries(changes)) {
      const controller = new AbortController()
      let asked = false
      const answer = await reads.approve({ toolCall: file(id), options }, async () => {
        asked = true
        await change(controller)
        return true
      }, controller.signal)
      assert.ok(asked, id)
      assert.equal(answer, undefined, id)
    }
  })
})

test('only a single unambiguous allow_once choice for a read may reach the approval form', async () => {
  await workspace(async ({ reads }) => {
    const requests = [
      { toolCall: file('permanent'), options: [always] },
      { toolCall: file('duplicate'), options: [once, { ...once, optionId: 'second' }] },
      { toolCall: file('collision'), options: [once, { ...always, optionId: once.optionId }] },
      { toolCall: { ...file('execute'), kind: 'execute' }, options },
      { toolCall: { ...file('edit'), kind: 'edit' }, options },
      { toolCall: { ...file('content'), content: [{ type: 'diff', path: 'other' }] }, options },
      { toolCall: read('compound', { rawInput: { filePath: 'sample.txt', command: 'extra' } }), options },
      { toolCall: read('batch', { locations: [{ path: 'sample.txt' }, { path: 'other.txt' }] }), options }
    ]
    for (const request of requests) assert.equal(await reads.approve(request, noForm, signal()), undefined)
  })
})

test('read ranges and location metadata cannot smuggle a second operation into a file approval', async () => {
  await workspace(async ({ reads }) => {
    const path = 'sample.txt'
    const valid = read('range', { rawInput: { path, offset: 0, limit: 10 }, locations: [{ path, line: 1 }] })
    assert.equal(await reads.approve({ toolCall: valid, options }, () => true, signal()), 'once')
    const malformed = [
      { rawInput: { path, limit: { path: 'other.txt' } } },
      { rawInput: { path, offset: ['other.txt'] } },
      { rawInput: { path, offset: -1 } },
      { rawInput: { path, limit: 1.5 } },
      { locations: [{ path, line: { path: 'other.txt' } }] },
      { locations: [{ path, command: 'extra' }] }
    ]
    for (const [i, data] of malformed.entries()) {
      const toolCall = read('malformed-' + i, data)
      assert.equal(await reads.approve({ toolCall, options }, noForm, signal()), undefined)
    }
  })
})
