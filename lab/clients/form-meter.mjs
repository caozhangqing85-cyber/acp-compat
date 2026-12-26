// Test-only preload in the disposable MCP process. Count the negotiated
// request format and input decisions without storing raw messages or IDs.
import { appendFileSync } from 'node:fs'
import { join } from 'node:path'
import { StringDecoder } from 'node:string_decoder'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('.', import.meta.url))
if (!/^\/private\/tmp\/acp-compat-[a-zA-Z0-9]+\/$/.test(root) ||
    process.env.HOME !== join(root, 'agent')) throw new Error('TEST_PROFILE_REQUIRED')
const file = join(root, 'observations')
const prefix = 'io.modelcontextprotocol/'
const decoder = new StringDecoder('utf8')
let pending = ''
let offer, legacy
function observe({ method, params }) {
  if (method === 'initialize') {
    legacy = params?.protocolVersion
    offer = params?.capabilities?.elicitation
  }
  if (method === 'notifications/cancelled') appendFileSync(file, '{"cancelled":true}\n', { mode: 0o600 })
  if (method !== 'tools/call' || params?.name !== 'acp_prompt') return
  const meta = params._meta ?? {}
  const version = meta[prefix + 'protocolVersion'] ?? legacy
  const capability = meta[prefix + 'clientCapabilities']?.elicitation ?? offer
  const form = !!capability && (Object.keys(capability).length === 0 || !!capability.form)
  const retry = typeof params.requestState === 'string' && !!params.requestState
  const answers = Object.values(params.inputResponses ?? {})
  const decision = answers.length === 1 ? answers[0]?.action : null
  const safe = { version: ['2026-07-28', '2025-11-25'].includes(version) ? version : 'unrecognized',
    form, retry, decision: ['accept', 'decline', 'cancel'].includes(decision) ? decision : null }
  appendFileSync(file, JSON.stringify(safe) + '\n', { mode: 0o600 })
}

// Mirror only bytes read by the server. Leaving the stream paused prevents
// losing early frames before the main program starts its async iterator.
process.stdin.on('data', chunk => {
  pending += decoder.write(chunk)
  if (pending.length > 2 * 1024 * 1024) throw new Error('INVALID_TEST_FRAME')
  const lines = pending.split('\n')
  pending = lines.pop()
  for (const line of lines) observe(JSON.parse(line))
}).pause()
