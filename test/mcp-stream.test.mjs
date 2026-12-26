import assert from 'node:assert/strict'
import test from 'node:test'
import { SessionPool } from '../src/mcp-sessions.mjs'
import * as streams from '../src/stream.mjs'
import { withScratch } from '../src/isolation.mjs'
import { configure, mockProvider, answer } from '../lab/mock.mjs'

function environment(url) {
  const all = {}
  configure(all, url)
  return { OPENCODE_CONFIG_CONTENT: all.OPENCODE_CONFIG_CONTENT }
}

function isolate(t) {
  for (const name of ['OPENCODE_CONFIG_CONTENT', 'KILO_CONFIG_CONTENT', 'NIKCLI_CONFIG_CONTENT', 'ACP_COMPAT_STREAM_PORT']) {
    const previous = process.env[name]
    delete process.env[name]
    t.after(() => {
      if (previous === undefined) delete process.env[name]
      else process.env[name] = previous
    })
  }
}

test('a required verifier rejects incompatible settings before starting an agent', async t => {
  isolate(t)
  const custom = JSON.parse(environment('http://127.0.0.1:4567/v1').OPENCODE_CONFIG_CONTENT)
  custom.provider.localverify.options.headers = { 'x-demo': 'demo' }
  for (const config of ['', JSON.stringify(custom)]) {
    process.env.OPENCODE_CONFIG_CONTENT = config
    for (const settings of [{ stream: 'required', fixes: [] }, { fixes: ['stream'] }]) {
      const pool = new SessionPool(['missing-agent'], settings)
      assert.throws(() => pool.open(), /STREAM_CONFIG/)
      assert.equal(pool.sessions.size, 0)
    }
    await assert.rejects(streams.openStreamGate(process.env).then(gate => gate.close()), /STREAM_CONFIG/)
  }
})

test('MCP auto mode only selects a supported, explicitly configured loopback service', () => {
  const local = environment('http://127.0.0.1:4567/v1')
  const remote = environment('https://example.invalid/v1')
  assert.deepEqual(streams.streamStatus(local), { mode: 'auto', status: 'eligible', local: true, enabled: true })
  assert.deepEqual(streams.streamStatus(remote), { mode: 'auto', status: 'eligible', local: false, enabled: false })
  assert.equal(streams.streamStatus(remote, ['stream']).enabled, true)
  assert.equal(streams.streamStatus(remote, [], 'required').enabled, true)
  assert.equal(streams.streamStatus(local, [], 'off').enabled, false)
  assert.equal(streams.streamStatus({}).status, 'missing')
  for (const env of [{ OPENCODE_CONFIG_CONTENT: 'not JSON' }, environment('http://example.invalid'),
    { ...local, ACP_COMPAT_STREAM_PORT: 'not-a-port' },
    { ...local, NIKCLI_CONFIG_CONTENT: remote.OPENCODE_CONFIG_CONTENT }]) {
    assert.deepEqual(streams.streamStatus(env), { mode: 'auto', status: 'unsupported', enabled: false, local: false })
  }
  assert.ok(!JSON.stringify(streams.streamStatus(remote)).includes('example.invalid'))
})

// A real ACP child receives a partial response, tries once more, and reports success.
// The bridge must detect the first cut even if the agent hides it from the caller.
const peer = `
const url = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT).provider.localverify.options.baseURL
const send = body => console.log(JSON.stringify({jsonrpc:'2.0', ...body}))
require('node:readline').createInterface({ input: process.stdin }).on('line', async line => {
  const {id,method} = JSON.parse(line)
  if (method === 'initialize') send({id,result:{protocolVersion:1,agentCapabilities:{}}})
  if (method === 'session/new') send({id,result:{sessionId:'s'}})
  if (method !== 'session/prompt') return
  for (let i = 0; i < 2; i++) {
    const r = await fetch(url + '/chat/completions', {method:'POST',
      body:JSON.stringify({model:'alpha',stream:true,tools:[{}]})})
    const body = await r.text()
    if (!r.ok) continue
    for (const line of body.split('\\n')) {
      if (!line.startsWith('data: {')) continue
      const text = JSON.parse(line.slice(6)).choices[0].delta.content
      if (text) send({method:'session/update',params:{sessionId:'s',update:{
        sessionUpdate:'agent_message_chunk',content:{type:'text',text}
      }}})
    }
    if (body.includes('[DONE]')) break
  }
  send({id,result:{stopReason:'end_turn'}})
})`

test('default MCP catches a truncated local stream, blocks a retry and drops only the bad session', async t => {
  isolate(t)
  await withScratch(async ({ cwd }) => {
    const provider = await mockProvider('sample.txt')
    let pool
    try {
      process.env.OPENCODE_CONFIG_CONTENT = environment(provider.url).OPENCODE_CONFIG_CONTENT
      pool = new SessionPool([process.execPath, '-e', peer], { cwd, timeout: 5000, idle: 60000, fixes: [] })
      const ask = session => pool.prompt({ prompt: 'test', session }, { signal: new AbortController().signal, progress() {} })
      provider.begin('normal')
      const first = await ask()
      assert.equal(first.text, answer)
      const partial = provider.begin('partial')
      await assert.rejects(ask(first.session), { reason: 'STREAM_INTERRUPTED' })
      assert.equal(partial.calls, 1)
      await assert.rejects(ask(first.session), /SESSION_NOT_FOUND/)
      provider.begin('normal')
      const next = await ask()
      assert.equal(next.text, answer)
      assert.notEqual(next.session, first.session)
    } finally {
      await pool?.shutdown()
      provider.stop()
    }
  })
})
