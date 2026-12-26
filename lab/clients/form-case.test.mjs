import assert from 'node:assert/strict'
import { appendFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { withScratch } from '../../src/isolation.mjs'
import { sample } from '../mock.mjs'
import { formCase } from './form-case.mjs'
import { formPlan, validForm } from './form-schema.mjs'

const schema = { type: 'object', properties: { allow: { type: 'boolean', default: false } }, required: ['allow'] }

test('the scripted decision checks the operation, its exact target and a default-off form', () => {
  for (const [scenario, request] of Object.entries({
    read: 'read this file once? "sample.txt"', write: 'create "draft.txt" once?',
    edit: 'edit "sample.txt" once?', execute: 'run "node verify.mjs" once?'
  })) {
    assert.ok(validForm(scenario, request, schema))
    assert.equal(validForm(scenario, request.replace('.', '-other.'), schema), false)
    assert.equal(validForm(scenario, request, { ...schema, required: [] }), false)
    assert.equal(validForm(scenario, request, { ...schema, properties: { allow: { type: 'boolean', default: true } } }), false)
    assert.equal(validForm(scenario, request + ' ' + sample, schema), false)
    assert.equal(validForm(scenario, request + ' and "other.txt"', schema), false)
  }
  assert.equal(validForm('edit', 'read this file once? "sample.txt"', schema), false)
  assert.equal(validForm('execute', 'run "node verify.mjs && echo foo"', schema), false)
})

test('edit needs separate read and edit choices, with a narrow prerequisite only for a client lacking forms', async () => {
  assert.deepEqual(formPlan('edit', 'decline'), [
    { scenario: 'read', decision: 'accept' }, { scenario: 'edit', decision: 'decline' }
  ])
  assert.deepEqual(formPlan('edit', 'no-form'), [])
  assert.deepEqual(formPlan('execute', 'accept'), [{ scenario: 'execute', decision: 'accept' }])
  for (const noForm of [false, true]) {
    await withScratch(async ({ cwd }) => {
      const job = formCase(cwd, 'edit', noForm)
      assert.deepEqual(job.permission.read, noForm ? { '*': 'deny', 'sample.txt': 'allow' } : 'ask')
      assert.equal(job.permission.edit, 'ask')
      assert.equal(job.permission.bash, 'ask')
      const call = tool(job.inspect({ tools }, 1))
      assert.equal(job.pending('read'), true)
      assert.equal(job.pending('edit'), false)
      job.inspect(response(call.id, sample), 2)
      assert.equal(job.pending('read'), false)
      assert.equal(job.pending('edit'), true)
    })
  }
})

const tools = ['read', 'write', 'edit', 'bash'].map(name => ({ function: { name } }))
const tool = reply => reply.delta.tool_calls[0]
const response = (id, content) => ({ tools, messages: [{ role: 'tool', tool_call_id: id, content }] })

test('the command oracle rejects a success response without exactly one matching disk record', async () => {
  await withScratch(async ({ cwd }) => {
    const job = formCase(cwd, 'execute')
    const call = tool(job.inspect({ tools }, 1))
    assert.equal(call.function.name, 'bash')
    assert.equal(JSON.parse(call.function.arguments).command, 'node verify.mjs')
    assert.equal(job.workspaceMatches(false), true)
    const script = join(cwd, 'verify.mjs')
    const record = join(cwd, 'attempts.txt')
    assert.equal(job.workspaceMatches(true), false)
    writeFileSync(record, 'run\n')
    assert.equal(job.workspaceMatches(true), true)
    appendFileSync(record, 'run\n')
    assert.equal(job.workspaceMatches(true), false)
    writeFileSync(record, 'run\n')
    appendFileSync(script, '\n')
    assert.equal(job.workspaceMatches(true), false)
  })
})

test('the edit oracle verifies the read step and correlates the final tool result', async () => {
  await withScratch(async ({ cwd }) => {
    const job = formCase(cwd, 'edit')
    const read = tool(job.inspect({ tools }, 1))
    assert.equal(read.function.name, 'read')
    const edit = tool(job.inspect(response(read.id, sample), 2))
    assert.equal(edit.function.name, 'edit')
    assert.equal(job.requested(), true)
    const { filePath, newString } = JSON.parse(edit.function.arguments)
    writeFileSync(filePath, newString + '\n')
    assert.equal(job.workspaceMatches(true), true)
    job.inspect(response('wrong', 'Edit applied successfully.'), 3)
    assert.equal(job.confirmed(), false)
    assert.equal(job.valid(), false)
  })
})

test('a pre-existing extra file or a premature write invalidates the form check', async () => {
  await withScratch(async ({ cwd }) => {
    const job = formCase(cwd, 'write')
    const call = tool(job.inspect({ tools }, 1))
    const { filePath, content } = JSON.parse(call.function.arguments)
    assert.equal(job.workspaceMatches(false), true)
    writeFileSync(filePath, content)
    assert.equal(job.workspaceMatches(false), false)
    assert.equal(job.workspaceMatches(true), true)
    writeFileSync(join(cwd, 'unexpected.txt'), 'unexpected')
    assert.equal(job.workspaceMatches(true), false)
  })
})
