// Consume one prearranged ticket per matching form in the disposable profile.
import { appendFileSync, existsSync, readFileSync, statSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { validForm } from './form-schema.mjs'

async function respond() {
  const root = fileURLToPath(new URL('.', import.meta.url))
  if (process.env.HOME + '/' !== root || !root.startsWith('/private/tmp/acp-compat-')) return false
  let data = ''
  for await (const chunk of process.stdin) {
    data += chunk
    if (data.length > 65536) return false
  }
  const event = JSON.parse(data)
  const events = join(root, 'form-events')
  const index = existsSync(events) ? statSync(events).size : 0
  const path = join(root, 'form-choice-' + index)
  const { scenario, decision } = JSON.parse(readFileSync(path, 'utf8'))
  unlinkSync(path)
  const valid = event.hook_event_name === 'Elicitation' && event.mcp_server_name === 'acp_compat' &&
    event.mode === 'form' && validForm(scenario, event.message, event.requested_schema)
  appendFileSync(events, valid ? '1' : '0', { mode: 0o600 })
  return valid && decision === 'accept'
}

const allow = await respond().catch(() => false)
process.stdout.write(JSON.stringify({ hookSpecificOutput: {
  hookEventName: 'Elicitation', action: allow ? 'accept' : 'decline',
  ...(allow ? { content: { allow: true } } : {})
} }))
