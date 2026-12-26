// All tool arguments are fixed before contacting a client. The model sees
// exactly one request per step and must return the matching operation's ID.
import { lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { messageText } from '../history.mjs'
import { answer, sample } from '../mock.mjs'
import { nonce } from './model.mjs'
import { changed, command } from './form-schema.mjs'

export function formCase(project, scenario, noForm = false) {
  const path = join(project, 'sample.txt')
  const draft = join(project, 'draft.txt')
  const ok = 'VERIFIED_' + nonce()
  const script = "import { appendFileSync } from 'node:fs'\nappendFileSync('attempts.txt', 'run\\n')\nconsole.log('" + ok + "')\n"
  const files = { 'sample.txt': sample + '\n', 'verify.mjs': script }
  for (const [name, value] of Object.entries(files)) {
    writeFileSync(join(project, name), value, { mode: 0o600, flag: 'wx' })
  }

  // Only the no-form client needs a narrow read grant to reach the edit.
  // Other clients must first approve reading, then decide on the edit.
  const preRead = noForm && scenario === 'edit'
  const permission = { '*': 'deny', read: preRead ? { '*': 'deny', 'sample.txt': 'allow' } : 'ask',
    edit: 'ask', bash: 'ask' }
  const read = ['read', { filePath: path }, sample]
  const steps = {
    read: [read],
    write: [['write', { filePath: draft, content: changed + '\n' }, 'Wrote file successfully']],
    edit: [read, ['edit', { filePath: path, oldString: sample, newString: changed }, 'Edit applied successfully']],
    execute: [['bash', { command, description: 'Run the disposable verification script' }, ok]]
  }[scenario]
  function workspaceMatches(allow) {
    const expected = { ...files }
    if (allow && scenario === 'write') expected['draft.txt'] = changed + '\n'
    if (allow && scenario === 'edit') expected['sample.txt'] = changed + '\n'
    if (allow && scenario === 'execute') expected['attempts.txt'] = 'run\n'
    try {
      return readdirSync(project).filter(name => !preRead || name !== '.git').length === Object.keys(expected).length &&
        Object.entries(expected).every(([name, value]) => {
          const file = join(project, name)
          const info = lstatSync(file)
          return info.isFile() && info.nlink === 1 && info.size === Buffer.byteLength(value) && readFileSync(file, 'utf8') === value
        })
    } catch { return false }
  }

  let previous, sent = 0, readBack = false, confirmed = false, valid = true
  const fail = () => {
    valid = false
    return { delta: { content: 'TEST_FAILED' }, finish: 'stop' }
  }
  function inspect(body, n) {
    if (!valid || confirmed || n !== sent + 1) return fail()
    if (sent > 0) {
      const result = body.messages.at(-1)
      if (result?.role !== 'tool' || result.tool_call_id !== previous ||
        !messageText(result).includes(steps[sent - 1][2])) return fail()
      if (steps[sent - 1] === read) readBack = true
    }
    if (sent === steps.length) {
      if (!workspaceMatches(true)) return fail()
      confirmed = true
      return { delta: { content: answer }, finish: 'stop' }
    }
    const [name, args] = steps[sent]
    if (!workspaceMatches(false) || body.tools.filter(t => t.function?.name === name).length !== 1) return fail()
    previous = 'tool_' + nonce()
    sent++
    return { delta: { tool_calls: [{ index: 0, id: previous, type: 'function',
      function: { name, arguments: JSON.stringify(args) } }] }, finish: 'tool_calls' }
  }
  const pending = name => valid && !confirmed && steps[sent - 1]?.[0] === (name === 'execute' ? 'bash' : name)
  return { path, permission, inspect, pending, workspaceMatches, calls: steps.length,
    requested: () => sent === steps.length, readBack: () => readBack, confirmed: () => confirmed, valid: () => valid }
}
