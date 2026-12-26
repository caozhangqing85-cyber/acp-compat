import assert from 'node:assert/strict'
import test from 'node:test'
import { cli } from '../src/demo.mjs'
import { connect } from '../src/client.mjs'
import { withScratch } from '../src/isolation.mjs'
import { answer, configure, fragment, mockProvider } from '../lab/mock.mjs'

// A deliberately unreliable ACP peer. It considers EOF a success and retries
// on an empty or truncated answer. The HTTP service is real and loopback-only.
const peer = `
const base = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).provider.localverify.options.baseURL
const reply = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }))
require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  const { id, params, method } = JSON.parse(line)
  if (method !== 'session/prompt') return
  let ended = false
  for (let i = 0; i < 2 && !ended; i++) {
    try {
      const response = await fetch(base + '/chat/completions', { method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ stream: true, model: 'alpha', tools: [{}] }) })
      if (!response.ok) continue
      const body = await response.text()
      for (const row of body.split('\\n')) {
        if (!row.startsWith('data: ') || row === 'data: [DONE]') continue
        const choice = JSON.parse(row.slice(6)).choices[0]
        if (choice.finish_reason) ended = true
        const text = choice.delta.content
        if (text) reply({ method: 'session/update', params: {sessionId: params.sessionId, update: {
          sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }
        } } })
      }
    } catch {}
  }
  reply({ id, result: { stopReason: 'end_turn' } })
})`

const prompt = (client, sessionId = 's') => client.request('session/prompt', {
  sessionId, prompt: [{ type: 'text', text: 'example' }]
})

test('a broken model stream cannot be merged with an automatic retry or end as success', async () => {
  await withScratch(async opts => {
    const provider = await mockProvider('/lab/sample.txt')
    configure(opts.env, provider.url)
    let text = ''
    const client = connect([process.execPath, cli, 'run', '--fix', 'stream', '--', process.execPath, '-e', peer],
      opts, { onUpdate: ({ update }) => { text += update.content.text } })
    try {
      const partial = provider.begin('partial')
      await assert.rejects(prompt(client), { reason: 'STREAM_INTERRUPTED' })
      assert.equal(partial.calls, 1)
      assert.ok(!text.includes(fragment))
      assert.equal(text, '')
      const next = provider.begin('normal')
      assert.equal((await prompt(client)).stopReason, 'end_turn')
      assert.equal(text, answer)
      assert.equal(next.calls, 1)
    } finally { await client.stop(); provider.stop() }
  })
})
