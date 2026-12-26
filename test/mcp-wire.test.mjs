import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdir } from 'node:fs/promises'
import test from 'node:test'
import { cli, fixture } from '../src/demo.mjs'
import { readFrames, writeFrame } from '../src/frames.mjs'
import { withScratch } from '../src/isolation.mjs'
import { deadline, launch } from '../src/process.mjs'

const legacy = '2025-11-25'
const modern = '2026-07-28'
const version = 'io.modelcontextprotocol/protocolVersion'
const capabilities = 'io.modelcontextprotocol/clientCapabilities'
const meta = { [version]: modern, [capabilities]: {} }
const agent = [process.execPath, fixture, 'acp', 'healthy']
const args = (cwd, command) => [cli, 'mcp', '--cwd', cwd, '--', ...command]

async function wire(check, command = agent) {
  await withScratch(async opts => {
    const proc = launch([process.execPath, ...args(opts.cwd, command)], opts)
    const frames = readFrames(proc.child.stdout)
    let sequence = 0
    const send = message => writeFrame(proc.child.stdin, { jsonrpc: '2.0', ...message })
    async function request(method, params = {}) {
      const id = sequence++
      await send({ id, method, params })
      const response = await deadline(frames.next(), 6000)
      assert.equal(response.done, false, 'MCP server exited before replying to ' + method)
      const { message, raw } = response.value
      assert.equal(message.id, id)
      assert.doesNotMatch(raw, /PRIVATE_SENTINEL/)
      return message
    }
    async function initialize() {
      const { result } = await request('initialize', { protocolVersion: legacy, capabilities: {},
        clientInfo: { name: 'wire-test', version: '1' } })
      assert.equal(result.protocolVersion, legacy)
      assert.ok(result.capabilities.tools)
      await send({ method: 'notifications/initialized' })
    }
    try {
      await check({ request, initialize, cwd: opts.cwd })
      proc.child.stdin.end()
      assert.equal((await deadline(proc.closed, 5000)).code, 0)
      assert.ok((await frames.next()).done, 'Unexpected messages after the last response')
    } finally {
      await proc.stop()
    }
  })
}

test('legacy MCP negotiates the version, answers ping and lists strictly scoped tools', async () => {
  await wire(async ({ request, initialize }) => {
    assert.equal((await request('tools/list')).error.code, -32602)
    await initialize()
    assert.deepEqual((await request('ping')).result, {})
    assert.equal((await request('tools/list', { _meta: { [capabilities]: {} } })).error.code, -32602)
    const { tools } = (await request('tools/list')).result
    assert.deepEqual(tools.map(t => t.name).sort(), ['acp_close', 'acp_prompt'])
    for (const { name, inputSchema } of tools) {
      assert.equal(inputSchema.type, 'object')
      assert.equal(inputSchema.additionalProperties, false)
      assert.deepEqual(inputSchema.required, [name === 'acp_prompt' ? 'prompt' : 'session'])
    }
    assert.equal((await request('PRIVATE_SENTINEL')).error.code, -32601)
  })
})

test('a burst of complete ping frames drains all replies and preserves numeric and string ids', async () => {
  await withScratch(({ cwd, env }) => {
    const ids = Array.from({ length: 1024 }, (_, i) => i % 2 ? String(i >> 1) : i >> 1)
    const input = ids.map(id => JSON.stringify({ jsonrpc: '2.0', method: 'ping', id }) + '\n').join('')
    const response = spawnSync(process.execPath, args(cwd, agent), { cwd, env, input, encoding: 'utf8', timeout: 8000 })
    assert.ifError(response.error)
    assert.equal(response.status, 0)
    assert.equal(response.stderr, '')
    const lines = response.stdout.trimEnd().split('\n')
    assert.equal(lines.length, ids.length)
    for (const [index, line] of lines.entries()) {
      assert.deepEqual(JSON.parse(line), { jsonrpc: '2.0', id: ids[index], result: {} })
    }
  })
})

test('invalid tool names and arguments never start a downstream program or echo inputs', async () => {
  await wire(async ({ request, initialize, cwd }) => {
    await initialize()
    const call = (name, input) => request('tools/call', { name, arguments: input })
    assert.equal((await call('PRIVATE_SENTINEL', {})).error.code, -32602)
    // One beyond the limit in Unicode code points but under twice the UTF-16 length limit.
    const oversized = '🚀'.repeat(17000) + '文'.repeat(15769)
    for (const input of [{}, { prompt: '  ' }, { prompt: 1 }, { prompt: oversized },
      { prompt: 'x'.repeat(65537) }, { prompt: 'PRIVATE_SENTINEL', cwd: '/' },
      { prompt: 'x', command: 'PRIVATE_SENTINEL' }, { prompt: 'x', session: false }]) {
      const { result } = await call('acp_prompt', input)
      assert.equal(result.isError, true)
      assert.match(result.content[0].text, /INVALID_ARGUMENTS/)
    }
    assert.match((await call('acp_close', {})).result.content[0].text, /INVALID_ARGUMENTS/)
    assert.deepEqual(await readdir(cwd), [])
  }, [process.execPath, '-e', 'require("node:fs").writeFileSync("unexpected-launch", "1")'])
})

test('modern MCP uses per-request metadata without an initialize handshake and cleans up on EOF', async () => {
  await wire(async ({ request }) => {
    async function complete(method, params = {}) {
      const { result } = await request(method, { _meta: meta, ...params })
      assert.equal(result.resultType, 'complete')
      assert.equal(result._meta['io.modelcontextprotocol/serverInfo'].name, 'acp-compat')
      if (method !== 'tools/call') {
        assert.ok(Number.isFinite(result.ttlMs) && result.ttlMs >= 0)
        assert.ok(['private', 'public'].includes(result.cacheScope))
      }
      return result
    }
    assert.equal((await request('server/discover', { _meta: { ...meta, [version]: 'PRIVATE_SENTINEL' } })).error.code, -32602)
    const discovery = await complete('server/discover')
    assert.ok(discovery.supportedVersions.includes(modern))
    assert.ok(discovery.capabilities.tools)
    assert.ok((await complete('tools/list')).tools.some(t => t.name === 'acp_prompt'))
    const result = await complete('tools/call', { name: 'acp_prompt', arguments: { prompt: '🚀'.repeat(32768) } })
    assert.equal(result.structuredContent.text, 'OK')
    assert.equal(result.structuredContent.stopReason, 'end_turn')
    assert.ok(result.structuredContent.session)
    assert.deepEqual(JSON.parse(result.content[0].text), result.structuredContent)
    // Leave the session open. An earlier request cannot supply capabilities for a later one.
    assert.equal((await request('tools/list', { _meta: { [version]: modern } })).error.code, -32602)
    const { error } = await request('server/discover', { _meta: { ...meta, [version]: '2099-01-01' } })
    assert.equal(error.code, -32022)
    assert.ok(error.data.supported.includes(modern))
  })
})

test('bad MCP frames are bounded and carry no prompt content into diagnostics', async () => {
  await withScratch(({ cwd, env }) => {
    const run = input => {
      const result = spawnSync(process.execPath, args(cwd, agent), { cwd, env, input, encoding: 'utf8', timeout: 6000 })
      assert.ifError(result.error)
      assert.doesNotMatch(result.stdout + result.stderr, /PRIVATE_SENTINEL|\.mjs/)
      return result
    }
    for (const [input, code] of [['{PRIVATE_SENTINEL\n', -32700], ['{"bad":"PRIVATE_SENTINEL"}\n', -32600]]) {
      const reply = JSON.parse(run(input).stdout)
      assert.equal(reply.id, null)
      assert.equal(reply.error.code, code)
    }
    // End at the first oversized byte. Extra writes after the server closes
    // race with the intended diagnostic (EOF on Windows, EPIPE on Unix).
    const ping = JSON.stringify({ jsonrpc: '2.0', method: 'ping', id: 9, params: { text: 'PRIVATE_SENTINEL' } })
    const boundary = ping.padEnd(1024 * 1024, ' ')
    const exact = run(boundary + '\n')
    assert.equal(exact.status, 0)
    assert.equal(exact.stderr, '')
    assert.deepEqual(JSON.parse(exact.stdout), { jsonrpc: '2.0', id: 9, result: {} })
    const large = run(boundary + ' ')
    assert.equal(large.status, 1)
    assert.equal(large.stdout, '')
    assert.equal(large.stderr.trim(), 'acp-compat · FRAME_TOO_LARGE')
  })
})
