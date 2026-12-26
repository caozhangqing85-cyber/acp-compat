// Installer-free test hook. Only answer a single matching request from
// the disposable profile, with an explicit decision prepared by the test.
import { appendFileSync, readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

async function respond() {
  const root = fileURLToPath(new URL('.', import.meta.url))
  if (process.env.HOME + '/' !== root || !root.startsWith('/private/tmp/acp-compat-')) return false
  let data = ''
  for await (const chunk of process.stdin) {
    data += chunk
    if (data.length > 65536) return false
  }
  const event = JSON.parse(data)
  const schema = event.requested_schema
  const valid = event.hook_event_name === 'Elicitation' && event.mcp_server_name === 'acp_compat' &&
    event.mode === 'form' && event.message.endsWith('"sample.txt"') &&
    schema?.type === 'object' && Object.keys(schema.properties).length === 1 &&
    schema.properties.allow?.type === 'boolean' && schema.properties.allow.default === false &&
    schema.required?.length === 1 && schema.required[0] === 'allow'
  appendFileSync(join(root, 'form-events'), valid ? '1' : '0')
  if (!valid) return false
  const path = join(root, 'form-choice')
  const answer = readFileSync(path, 'utf8')
  unlinkSync(path)
  return answer === 'accept'
}

const allow = await respond().catch(() => false)
process.stdout.write(JSON.stringify({ hookSpecificOutput: {
  hookEventName: 'Elicitation', action: allow ? 'accept' : 'decline',
  ...(allow ? { content: { allow: true } } : {})
} }))
