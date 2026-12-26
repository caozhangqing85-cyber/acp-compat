// Explicit opt-in. The agent, not the MCP server, owns these narrow grants.
// Every target and the single test command are fixed before any model call.
import { lstatSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { messageText } from '../history.mjs'
import { nonce } from './model.mjs'

const filename = 'last.mjs'
const command = 'node verify.mjs'
const original = 'export const last = xs => xs[xs.length]\n'
const corrected = original.replace('xs.length', 'xs.length - 1')
export const workPlans = { workspace: ['patch', 'close'], 'after-action': ['open', 'patch-cut', 'stale', 'recover'] }

export function workspaceGrants() {
  const file = { '*': 'deny', [filename]: 'allow' }
  return { '*': 'deny', read: file, edit: file, bash: { '*': 'deny', [command]: 'allow' } }
}

function plainText(file) {
  const info = lstatSync(file)
  if (!info.isFile() || info.nlink !== 1 || info.size > 1024) throw new Error('FILE_CHANGED')
  return readFileSync(file, 'utf8')
}

export function projectCheck(folder) {
  const source = join(folder, filename)
  const test = join(folder, 'verify.mjs')
  const record = join(folder, 'attempts.txt')
  const ok = 'CHECK_' + nonce()
  const program = [
    "import { appendFileSync } from 'node:fs'",
    "import assert from 'node:assert/strict'",
    "import { last } from './last.mjs'",
    "appendFileSync('attempts.txt', 'run\\n')",
    'assert.equal(last([1, 2]), 2)',
    "assert.equal(last(['x']), 'x')",
    'assert.equal(last([]), undefined)',
    "console.log('" + ok + "')", ''
  ].join('\n')
  for (const [path, text] of [[source, original], [test, program]]) {
    writeFileSync(path, text, { mode: 0o600, flag: 'wx' })
  }
  const operations = [
    ['read', { filePath: source }],
    ['edit', { filePath: source, oldString: 'xs[xs.length]', newString: 'xs[xs.length - 1]' }],
    ['bash', { command, description: 'Run the local regression check' }]
  ]
  let lastId, completed = 0
  function inspect(body, n, reply, cut, fail) {
    if (n !== completed + 1 || n > 4) return fail('STEP_REPEATED')
    if (n > 1) {
      const result = body.messages?.at(-1)
      if (result?.role !== 'tool' || result.tool_call_id !== lastId) return fail('RESULT_ID')
      const text = messageText(result)
      if (n === 2 && !text.includes(original.trim())) return fail('READ_FAILED')
      if (n === 3 && (!text.includes('Edit applied successfully') || plainText(source) !== corrected)) return fail('EDIT_FAILED')
      if (n === 4 && (!text.includes(ok) || plainText(record) !== 'run\n')) return fail('TEST_FAILED')
    }
    completed++
    if (n === 4) return { delta: { content: reply }, finish: cut ? 'disconnect' : 'stop' }
    const [name, args] = operations[n - 1]
    if (body.tools.filter(t => t.function?.name === name).length !== 1) return fail('TOOL_MISSING')
    lastId = 'tool_' + nonce()
    return { delta: { tool_calls: [{ index: 0, id: lastId, type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] }, finish: 'tool_calls' }
  }
  function report() {
    let edited = false, testUnchanged = false, ranOnce = false
    try {
      edited = plainText(source) === corrected
      testUnchanged = plainText(test) === program
      ranOnce = plainText(record) === 'run\n'
    } catch { /* Missing files fail the check. */ }
    return { readBack: completed >= 2, edited, testUnchanged, ranOnce, testsPassed: completed === 4 }
  }
  return { inspect, report }
}
