import assert from 'node:assert/strict'
import test from 'node:test'
import { join } from 'node:path'
import { link, mkdir, realpath, rename, symlink, writeFile } from 'node:fs/promises'
import { withScratch } from '../src/isolation.mjs'
import * as actions from '../src/mcp-actions.mjs'
import { approvalForm } from '../src/mcp-forms.mjs'

const options = [{ kind: 'allow_once', optionId: 'once' }, { kind: 'allow_always', optionId: 'always' }]
const command = 'node verify.mjs'
function setup(run) {
  return withScratch(async opts => {
    const cwd = await realpath(opts.cwd)
    await writeFile(join(cwd, 'file.txt'), 'old\n')
    return run(cwd, new actions.ToolApprovals(cwd, [command]))
  })
}

const no = () => assert.fail('unexpected approval form')
const ask = (engine, item, decide = no, signal = new AbortController().signal) =>
  engine.approve({ toolCall: item, options }, decide, signal)
const edit = (toolCallId, path, oldText = '', newText = 'PRIVATE_MARKER\n') => ({
  toolCallId, kind: 'edit', status: 'pending', rawInput: { filepath: path, diff: '...private...' },
  locations: [{ path }], content: [{ type: 'diff', path, oldText, newText }]
})
const exec = (toolCallId, value = command) => ({
  toolCallId, kind: 'execute', status: 'pending', rawInput: { command: value }
})

test('create and edit each bind a single decision to one path without disclosing file content', () =>
  setup(async (cwd, engine) => {
    for (const [id, name, oldText, verb] of [['a', 'draft.txt', '', 'create'], ['b', 'file.txt', 'old\n', 'edit']]) {
      const path = join(cwd, name)
      const request = edit(id, path, oldText)
      const rawInput = oldText ? { filePath: path, oldString: 'old', newString: 'PRIVATE_MARKER' }
        : { filePath: path, content: 'PRIVATE_MARKER\n' }
      engine.observe({ toolCallId: id, kind: 'edit', rawInput: {} })
      engine.observe({ toolCallId: id, kind: 'edit', rawInput, locations: [{ path }] })
      const result = await ask(engine, request, details => {
        const { params } = approvalForm(details, true)
        assert.equal(params.requestedSchema.properties.allow.default, false)
        assert.ok(params.message.includes(verb) && params.message.includes(JSON.stringify(name)))
        assert.ok(!JSON.stringify(params).includes(cwd))
        assert.doesNotMatch(JSON.stringify(params), /PRIVATE_MARKER|private|old\\n/)
        return true
      })
      assert.equal(result, 'once')
      assert.equal(await ask(engine, request), undefined)
    }
  }))

test('write approval rejects changed, ambiguous, hidden, linked and out-of-scope targets', () =>
  setup(async (cwd, engine) => {
    await mkdir(join(cwd, 'folder'))
    const bad = ['.settings', 'a/.file', '../outside', './folder/../draft', 'folder', 'draft\n', 'a*b',
      join(cwd, '..', 'outside'), 'absent/child', 'file.txt:stream', 'NUL.txt', 'com1', 'nested.', 'x\u202Edir', 'dir\\elsewhere']
    if (process.platform !== 'win32') {
      await symlink('absent', join(cwd, 'dangling'))
      await symlink('folder', join(cwd, 'alias'))
      await link(join(cwd, 'file.txt'), join(cwd, 'hard'))
      bad.push('dangling', 'alias/new.txt', 'hard', 'file.txt')
    }
    for (const [i, path] of bad.entries()) assert.equal(await ask(engine, edit(String(i), path)), undefined, path)
    const base = edit('mixed', 'draft')
    for (const [i, extra] of [
      { content: [...base.content, ...base.content] }, { rawInput: { filepath: 'other' } },
      { locations: [{ path: 'elsewhere' }] }, { rawInput: { filepath: 'draft', command } },
      { content: [{ ...base.content[0], newText: 'x'.repeat(131073) }] },
      { content: [{ ...base.content[0], oldText: 'prior' }] }, { status: 'completed' }
    ].entries()) assert.equal(await ask(engine, { ...base, toolCallId: 'bad' + i, ...extra }), undefined)
    engine.observe({ toolCallId: 'switch', kind: 'edit', rawInput: { filePath: 'draft', content: 'different' } })
    assert.equal(await ask(engine, edit('switch', 'draft')), undefined)
  }))

test('a write is withdrawn on file replacement, new target creation, cancellation or conflicting updates', () =>
  setup(async (cwd, engine) => {
    const target = join(cwd, 'file.txt')
    await writeFile(join(cwd, 'other'), 'old\n')
    const ctl = new AbortController()
    for (const [key, change] of Object.entries({
      switched: () => engine.observe(edit('switched', 'other')),
      changed: () => engine.observe(edit('changed', target, 'old\n', 'other')),
      replaced: () => rename(join(cwd, 'other'), target),
      cancelled: () => ctl.abort()
    })) {
      let seen = false
      const result = await ask(engine, edit(key, target, 'old\n'), async () => {
        seen = true
        await change()
        return true
      }, ctl.signal)
      assert.ok(seen, key)
      assert.equal(result, undefined, key)
    }
    assert.equal(await ask(engine, edit('new', 'draft'), async () => {
      await writeFile(join(cwd, 'draft'), 'created elsewhere')
      return true
    }), undefined)
  }))

test('a tool call identifier cannot be reused across different operations', () =>
  setup(async (cwd, engine) => {
    engine.observe({ toolCallId: 'early', locations: [{ path: 'file.txt', line: 1 }] })
    assert.equal(await ask(engine, { toolCallId: 'early', kind: 'read' }, () => true), 'once')
    const read = { toolCallId: 'same', kind: 'read', locations: [{ path: 'file.txt', line: 1 }] }
    assert.equal(await ask(engine, read, () => true), 'once')
    assert.equal(await ask(engine, edit('same', 'draft')), undefined)
    engine.observe({ toolCallId: 'earlier', kind: 'execute', rawInput: { cwd } })
    assert.equal(await ask(engine, { ...read, toolCallId: 'earlier' }), undefined)
  }))

test('execution needs a matching command, root workspace, fresh one-shot approval and active turn', () =>
  setup(async (cwd, engine) => {
    const observed = (id, dir = cwd, value = command) => ({ toolCallId: id, kind: 'execute',
      rawInput: { command: value, cwd: dir, description: 'PRIVATE_MARKER' }, locations: [{ path: dir }] })
    const pending = ask(engine, exec('late'), item => {
      const form = approvalForm(item, true).params
      assert.ok(form.message.includes('run') && form.message.includes(JSON.stringify(command)))
      assert.ok(!form.message.includes(cwd) && !form.message.includes('PRIVATE_MARKER'))
      return true
    })
    engine.observe(observed('late'))
    assert.equal(await pending, 'once')
    assert.equal(await ask(engine, exec('late')), undefined)
    for (const [id, update] of [
      ['wrong', observed('wrong', join(cwd, 'nested'))],
      ['different', observed('different', cwd, 'node other.mjs')],
      ['type', edit('type', 'draft')], ['no-command', observed('no-command', cwd, 'npm test')]
    ]) {
      engine.observe(update)
      assert.equal(await ask(engine, exec(id, id === 'no-command' ? 'npm test' : command)), undefined)
    }
    engine.observe(observed('deny'))
    assert.equal(await ask(engine, exec('deny'), () => false), undefined)
    engine.observe(observed('race'))
    assert.equal(await ask(engine, exec('race'), () => {
      engine.observe(observed('race', cwd, 'npm test'))
      return true
    }), undefined)
    engine.observe(observed('perm'))
    assert.equal(await engine.approve({ toolCall: exec('perm'), options: [options[1]] }, no,
      new AbortController().signal), undefined)
    assert.equal(await ask(engine, exec('missing-cwd')), undefined)
  }))
