import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { cli } from '../src/demo.mjs'
import { readFrames, writeFrame } from '../src/frames.mjs'
import { withScratch } from '../src/isolation.mjs'
import { deadline, launch } from '../src/process.mjs'

const peer = fileURLToPath(new URL('./support/mcp-agent.mjs', import.meta.url))
const clientInfo = { name: 'parallel-test', version: '1' }
const capabilities = { elicitation: { form: {} } }
const accept = { action: 'accept', content: { allow: true } }

for (const protocolVersion of ['2025-11-25', '2026-07-28']) {
  test(protocolVersion + ' cancelling one of two open forms isolates late approval on the same connection', () =>
    withScratch(async opts => {
      const modern = protocolVersion === '2026-07-28'
      const _meta = modern ? {
        'io.modelcontextprotocol/protocolVersion': protocolVersion,
        'io.modelcontextprotocol/clientInfo': clientInfo,
        'io.modelcontextprotocol/clientCapabilities': capabilities
      } : undefined
      await writeFile(join(opts.cwd, 'sample.txt'), 'test')
      const proc = launch([process.execPath, cli, 'mcp', '--permission', 'ask', '--', process.execPath, peer], opts)
      const input = readFrames(proc.child.stdout)
      const send = data => writeFrame(proc.child.stdin, { jsonrpc: '2.0', ...data })
      const read = async () => {
        const frame = (await deadline(input.next(), 5000)).value
        assert.ok(frame)
        assert.doesNotMatch(frame.raw, /PRIVATE_THOUGHT|OTHER_SESSION|private-session|PARTIAL/)
        return frame.message
      }
      const prompt = (id, session, text, extra) => send({ id, method: 'tools/call', params: {
        name: 'acp_prompt', arguments: { session, prompt: text }, _meta, ...extra
      } })
      const call = async (id, session, text) => {
        await prompt(id, session, text)
        const reply = await read()
        assert.equal(reply.id, id)
        return reply.result
      }
      const form = async (id, session) => {
        await prompt(id, session, 'ask')
        const message = await read()
        if (!modern) {
          assert.equal(message.method, 'elicitation/create')
          return { key: message.id, answer: () => send({ id: message.id, result: accept }) }
        }
        assert.equal(message.id, id)
        assert.equal(message.result.resultType, 'input_required')
        const { requestState, inputRequests } = message.result
        const [key] = Object.keys(inputRequests)
        return { key, answer: next => prompt(next, session, 'ask', {
          requestState, inputResponses: { [key]: accept }
        }) }
      }
      try {
        if (!modern) {
          await send({ id: 0, method: 'initialize', params: { protocolVersion, clientInfo, capabilities } })
          assert.equal((await read()).result.protocolVersion, protocolVersion)
          await send({ method: 'notifications/initialized' })
        }
        // Both ACP peers use identical session IDs, tool IDs, prompts and filenames.
        const first = (await call(1, undefined, 'open')).structuredContent.session
        const second = (await call(2, undefined, 'open')).structuredContent.session
        assert.notEqual(first, second)
        const a = await form(3, first)
        const b = await form(4, second)
        assert.notEqual(a.key, b.key)
        await send({ method: 'notifications/cancelled', params: { requestId: 3 } })
        if (!modern) {
          const withdrawal = await read()
          assert.equal(withdrawal.method, 'notifications/cancelled')
          assert.equal(withdrawal.params.requestId, a.key)
        }
        await a.answer(5)
        if (modern) {
          const late = await read()
          assert.equal(late.id, 5)
          assert.equal(late.error.code, -32602)
        }
        assert.match((await call(6, second, 'early')).content[0].text, /^SESSION_BUSY/)
        await b.answer(7)
        const allowed = await read()
        assert.equal(allowed.id, modern ? 7 : 4)
        assert.equal(allowed.result.structuredContent.session, second)
        assert.equal(allowed.result.structuredContent.text, 'allowed')
        assert.match((await call(8, first, 'late')).content[0].text, /^SESSION_NOT_FOUND/)
        const next = (await call(9, second, 'continue')).structuredContent
        assert.equal(next.session, second)
        assert.equal(next.text, 'turn 3')
        proc.child.stdin.end()
        assert.equal((await deadline(proc.closed, 4000)).code, 0)
        const events = (await readFile(join(opts.cwd, 'events'), 'utf8')).trim().split('\n').map(s => JSON.parse(s))
        const pids = name => events.filter(e => e.event === name).map(e => e.pid)
        const peers = new Set(pids('replied'))
        assert.equal(peers.size, 2)
        // The survivor answered both the opening and final prompt. Avoid
        // assuming an ordering between two processes appending their receipts.
        const survivor = pids('replied').find((pid, i, all) => i !== all.indexOf(pid))
        assert.ok(peers.delete(survivor))
        assert.deepEqual(pids('allowed'), [survivor])
        assert.deepEqual(pids('cancel'), [...peers])
      } finally { await proc.stop({ urgent: true }) }
    }))
}
