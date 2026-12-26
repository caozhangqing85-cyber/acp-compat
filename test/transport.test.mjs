import assert from 'node:assert/strict'
import { once } from 'node:events'
import { access, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:net'
import test from 'node:test'
import { cli, fixture } from '../src/demo.mjs'
import { readFrames, writeFrame } from '../src/frames.mjs'
import { connect, hello } from '../src/client.mjs'
import { capture, deadline, launch } from '../src/process.mjs'
import { restricted, sandboxAvailable, withScratch } from '../src/isolation.mjs'

const echo = 'process.stdin.pipe(process.stdout)'
const invoke = (program, input) => spawnSync(process.execPath,
  [cli, 'run', '--', process.execPath, '-e', program],
  { input, encoding: 'utf8', timeout: 6000, maxBuffer: 4 * 1024 * 1024 })

test('stdio relay preserves large JSON lines, unknown extensions and exact numeric spelling', () => {
  const raw = ' { "jsonrpc":"2.0", "id":9007199254740993,"method":"_example","params":{"x":"' +
    '🌊'.repeat(128 * 1024) + '"}}'
  const result = invoke(echo, raw + '\r\n' + raw)
  assert.equal(result.status, 0)
  assert.equal(result.stderr, '')
  assert.ok(result.stdout === raw + '\n' + raw + '\n')
})

test('malformed agent output and private stderr never pollute the protocol channel', () => {
  const result = invoke("console.error('HIDDEN_DIAGNOSTIC');console.log('HIDDEN_BODY')", '')
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /INVALID_JSON/)
  assert.doesNotMatch(result.stderr, /HIDDEN|\.mjs/)
})

test('invalid input cannot become an agent prompt or a path-bearing trace', () => {
  const result = invoke(echo, 'PRIVATE_INPUT\n')
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.doesNotMatch(result.stderr, /PRIVATE_INPUT|\.mjs/)
})

test('SIGTERM reaps a child ignoring both EOF and SIGTERM', { skip: process.platform === 'win32' }, async () => {
  const script = `process.on('SIGTERM',()=>{}); setInterval(()=>{},1000);
    console.log(JSON.stringify({jsonrpc:'2.0',method:'_ready',params:{pid:process.pid}}))`
  const bridge = launch([process.execPath, cli, 'run', '--', process.execPath, '-e', script])
  let pid
  try {
    const [data] = await deadline(once(bridge.child.stdout, 'data'), 4000)
    pid = JSON.parse(data.toString()).params.pid
    assert.ok(Number.isSafeInteger(pid) && pid > 1)
    bridge.child.kill('SIGTERM')
    await deadline(bridge.closed, 3000)
    assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  } finally {
    await bridge.stop()
    if (pid) {
      try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ }
    }
  }
})

test('a silent agent is bounded after client EOF', () => {
  const result = invoke("process.on('SIGTERM',()=>{});setInterval(()=>{},1000)", '')
  assert.ifError(result.error)
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
})

test('an abrupt exit returns buffered original chunks, with no fabricated end_turn', async () => {
  const script = `if (process.argv.includes('--version')) {
    console.log('nikcli v1.434.0')
  } else {
    const send = data => console.log(JSON.stringify({jsonrpc:'2.0', ...data}))
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (method === 'initialize') return send({id, result:{protocolVersion:1,agentInfo:{ name:'Nikcli',version:'1.76.0' }}})
      for (const text of ['input', 'partial']) {
        const update = { sessionUpdate:'agent_message_chunk', content:{type:'text', text} }
        send({method:'session/update', params:{sessionId:'s', update}})
      }
      process.exitCode = 3
      process.stdin.destroy()
    })
  }`
  const bridge = launch([process.execPath, cli, 'run', '--fix', 'nikcli', '--', process.execPath, '-e', script, '--', 'acp'])
  const response = readFrames(bridge.child.stdout)
  try {
    await writeFrame(bridge.child.stdin, { jsonrpc: '2.0', id: 0, method: 'initialize', params: hello })
    const first = await deadline(response.next(), 3000)
    assert.equal(first.value?.message.id, 0)
    await writeFrame(bridge.child.stdin, { jsonrpc: '2.0', id: 1, method: 'session/prompt',
      params: { sessionId: 's', prompt: [{ type: 'text', text: 'input' }] } })
    const chunks = []
    const consume = async () => {
      for await (const { message } of response) chunks.push(message.params?.update?.content?.text)
    }
    const [result] = await deadline(Promise.all([bridge.closed, consume()]), 4000)
    assert.equal(result.code, 1)
    assert.deepEqual(chunks, ['input', 'partial'])
  } finally {
    bridge.child.stdout.destroy()
    await bridge.stop()
  }
})

test('real-time config deadline terminates its queue without forwarding the prompt', async () => {
  await withScratch(async opts => {
    const client = connect([process.execPath, cli, 'run', '--fix', 'config', '--timeout-ms', '120', '--',
      process.execPath, fixture, 'acp', 'hang'], opts)
    try {
      await client.request('initialize', hello)
      const { sessionId } = await client.request('session/new', { cwd: opts.cwd, mcpServers: [] })
      const replies = await Promise.allSettled([
        client.request('session/set_config_option', { sessionId, configId: 'model', value: 'example/beta' }),
        client.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'ok' }] })
      ])
      assert.ok(replies.every(r => r.status === 'rejected' && r.reason.reason === 'CONFIG_TIMEOUT'))
      assert.equal((await client.request('_fixture/stats', {})).prompts, 0)
    } finally { await client.stop() }
  })
})

test('scratch environment is narrow and the directory is deleted even on error', async () => {
  let root
  await assert.rejects(withScratch(async opts => {
    root = opts.root
    assert.equal(opts.env.HOME, root)
    assert.equal(opts.env.TMPDIR, root)
    assert.ok(Object.keys(opts.env).every(key => !key.includes('TOKEN') && !key.includes('API_KEY')))
    throw new Error('synthetic failure')
  }), /synthetic failure/)
  await assert.rejects(access(root), { code: 'ENOENT' })
})

test('sandbox blocks access to a sibling scratch file and an unlisted loopback listener', {
  skip: !await sandboxAvailable()
}, async () => {
  const socket = createServer(conn => conn.end())
  socket.listen(0, '127.0.0.1')
  await once(socket, 'listening')
  try {
    const address = socket.address()
    assert.ok(address && typeof address !== 'string')
    await withScratch(async outside => {
      const other = join(outside.cwd, 'synthetic')
      await writeFile(other, 'example')
      await withScratch(async opts => {
        const code = `const fs = require('node:fs')
          for (const check of [() => fs.readFileSync(process.argv[1]), () => fs.writeFileSync(process.argv[1],'other')]) {
            try { check(); process.exit(3) } catch (e) { if (!['EPERM', 'EACCES'].includes(e.code)) process.exit(4) }
          }
          const s = require('node:net').connect(Number(process.argv[2]), '127.0.0.1')
          s.on('connect', () => process.exit(5))
          s.on('error', () => console.log('blocked'))`
        const cmd = await restricted([process.execPath, '-e', code, other, String(address.port)], opts.root)
        assert.equal((await capture(cmd, opts)).trim(), 'blocked')
      })
    })
  } finally { socket.close() }
})

// This version keeps a local HTTP listener alive even after the ACP client
// has closed stdin. An unanswered request must never qualify as idle.
const listeningPeer = `
if (process.argv.includes('--version')) console.log('nikcli v1.434.0')
else {
  const http = require('node:http')
  const port = Number(process.argv[process.argv.indexOf('--port') + 1])
  process.on('SIGTERM', () => {})
  const server = http.createServer((req, res) => res.writeHead(401).end())
  server.listen(port, '127.0.0.1', () => {
    require('node:readline').createInterface({input:process.stdin}).on('line', line => {
      const { id, method } = JSON.parse(line)
      if (method === 'initialize') console.log(JSON.stringify({jsonrpc:'2.0',id,result:{
        protocolVersion:1,agentInfo:{ name:'Nikcli',version:'1.76.0' },_meta:{pid:process.pid}}}))
    })
  })
}`

for (const pending of [false, true]) {
  test('listener shutdown with ' + (pending ? 'pending work' : 'an idle client'), { skip: process.platform !== 'darwin' },
    async () => {
      const bridge = launch([process.execPath, cli, 'run', '--fix', 'nikcli,cancel,control', '--',
        process.execPath, '-e', listeningPeer, '--', 'acp'])
      const frames = readFrames(bridge.child.stdout)
      try {
        await writeFrame(bridge.child.stdin, { jsonrpc: '2.0', id: 0, method: 'initialize', params: hello })
        const first = await deadline(frames.next(), 4000)
        const pid = first.value?.message.result._meta.pid
        assert.ok(Number.isSafeInteger(pid) && pid > 1)
        if (pending) await writeFrame(bridge.child.stdin, { jsonrpc: '2.0', id: 1, method: 'session/list', params: {} })
        bridge.child.stdin.end()
        assert.equal((await deadline(bridge.closed, 4000)).code, pending ? 1 : 0)
        assert.equal((await frames.next()).done, true)
        assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
      } finally { await bridge.stop() }
    })
}
