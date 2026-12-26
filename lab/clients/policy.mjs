// ZCode test profile only. Consume a one-use, argument-specific ticket.
// Outside a fresh restricted test profile, always decline.
import { isDeepStrictEqual } from 'node:util'
import { readFileSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
const ticket = join(root, 'ticket.json')
async function check() {
  if (process.env.HOME + '/' !== root || !root.startsWith('/private/tmp/acp-compat-')) return false
  let input = ''
  for await (const chunk of process.stdin) {
    input += chunk
    if (input.length > 512 * 1024) return false
  }
  const event = JSON.parse(input)
  const expected = JSON.parse(readFileSync(ticket, 'utf8'))
  if (event.hook_event_name !== 'PreToolUse' || !['acp_prompt', 'acp_close'].includes(expected.tool) ||
    event.tool_name !== 'mcp__acp_compat__' + expected.tool || !isDeepStrictEqual(event.tool_input, expected.args)) return false
  unlinkSync(ticket)
  return true
}
const ok = await check().catch(() => false)
process.stdout.write(JSON.stringify({ hookSpecificOutput: {
  hookEventName: 'PreToolUse', permissionDecision: ok ? 'allow' : 'deny',
  permissionDecisionReason: ok ? 'One synthetic test call' : 'Outside the test scope'
} }))
