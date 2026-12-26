import assert from 'node:assert/strict'
import { createServer, request } from 'node:http'
import { once } from 'node:events'
import { randomBytes } from 'node:crypto'
import { CompletionStream } from '../src/sse.mjs'
import { challenge, measureStream } from './meter.mjs'

const prompts = [challenge, 'What is the color of fresh grass? Answer with just one word.',
  'What was the first color you mentioned? Answer with just one word.']

function textOnly(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content) && content.every(p => p?.type === 'text' && typeof p.text === 'string')) {
    return content.map(p => p.text).join('')
  }
}

function matches(body, turns) {
  if (body?.stream !== true || !Array.isArray(body.messages)) return false
  const messages = body.messages.filter(m => !['system', 'developer'].includes(m?.role))
  if (messages.length !== 2 * turns.length + 1) return false
  return messages.every((m, i) => {
    const turn = Math.floor(i / 2)
    if (m?.tool_calls?.length || m?.function_call) return false
    return i % 2 === 0 ? m?.role === 'user' && textOnly(m.content) === prompts[turn]
      : m?.role === 'assistant' && textOnly(m.content) === turns[turn].text
  })
}

// Use complete SSE events from a verified local response. The client must see
// real text, never the final event. Nothing is added to the model's output.
export function livePrefix(raw, fullText) {
  const full = fullText.trim()
  let short
  for (const end of raw.matchAll(/\r?\n\r?\n/g)) {
    const bytes = raw.slice(0, end.index + end[0].length)
    const { text, stopped } = measureStream(bytes)
    const visible = text.trim()
    if (stopped || !full.startsWith(visible) || !/[\p{L}\p{N}]/u.test(full.slice(visible.length))) break
    if (!visible) continue
    short = { bytes, text: visible }
    if (visible.length >= 5) break
  }
  if (short) return short
  throw new Error('PREFIX_UNAVAILABLE')
}

// Some agents retain the unanswered user message. Account for it only if it
// exactly matches the resubmission, and forward the original bytes unchanged.
function retryCopies(body, turns) {
  if (matches(body, turns)) return 1
  const messages = body.messages
  const last = messages.at(-1)
  if (last?.role === 'user' && !last.tool_calls?.length && !last.function_call && textOnly(last.content) === prompts.at(-1) &&
    matches({ ...body, messages: messages.slice(0, -1) }, turns)) return 2
  throw new Error('DIALOG_HISTORY')
}

// Only accept the next planned turn after the UI has verified the last one.
// The original bytes go straight to the local engine. Text stays in memory.
export async function dialogMeter({ address, key }) {
  assert(/^http:\/\/127\.0\.0\.1:\d+$/.test(address))
  const route = '/' + randomBytes(16).toString('hex') + '/v1'
  const turns = []
  let requests = 0, armed = false, failed = false
  let cut
  const sends = completed => completed + (cut ? 1 : 0)
  async function serve(req, res) {
    if (req.method !== 'POST' || req.url !== route + '/chat/completions') return res.writeHead(404).end()
    if (++requests > sends(prompts.length) || !armed || failed) throw new Error('UNEXPECTED_REQUEST')
    armed = false
    const chunks = []
    let size = 0
    for await (const part of req) {
      if ((size += part.length) > 1024 * 1024) throw new Error('INPUT_LIMIT')
      chunks.push(part)
    }
    const raw = Buffer.concat(chunks)
    const body = JSON.parse(raw.toString('utf8'))
    if (cut?.reset) cut.copies = retryCopies(body, turns)
    else if (!matches(body, turns)) throw new Error('DIALOG_HISTORY')
    const interrupt = cut && !cut.reset
    const upstream = request(address + '/v1/chat/completions', {
      method: 'POST', signal: AbortSignal.timeout(60000), agent: false,
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key }
    })
    res.on('close', () => { if (!res.writableEnded) upstream.destroy() })
    const waiting = once(upstream, 'response')
    upstream.on('error', () => res.destroy())
    upstream.end(raw)
    const [response] = await waiting
    const type = response.headers['content-type']
    if (response.statusCode !== 200 || !/^text\/event-stream(?:;|$)/i.test(type ?? '')) {
      response.destroy()
      throw new Error('MODEL_RESPONSE')
    }
    res.writeHead(200, { 'Content-Type': type })
    const stream = new CompletionStream()
    const parts = []
    let total = 0
    for await (const part of response) {
      if ((total += part.length) > 1024 * 1024) throw new Error('OUTPUT_LIMIT')
      stream.push(part)
      parts.push(part)
      if (!interrupt) res.write(part)
    }
    const end = stream.finish()
    if (!response.complete || !end.complete || end.reason !== 'stop' || end.tool || !end.content) {
      throw new Error('MODEL_STREAM')
    }
    const data = Buffer.concat(parts).toString('utf8')
    const measured = measureStream(data)
    if (!measured.stopped || !measured.text.trim()) throw new Error('MODEL_TEXT')
    if (interrupt) {
      const prefix = livePrefix(data, measured.text)
      cut.text = prefix.text
      cut.sourceChars = measured.text.trim().length
      cut.res = res
      res.write(prefix.bytes)
      return
    }
    turns.push(measured)
    res.end()
  }
  const server = createServer((req, res) => serve(req, res).catch(error => {
    if (cut && error.message === 'PREFIX_UNAVAILABLE') cut.unavailable = true
    failed = true
    if (res.headersSent) res.destroy()
    else res.writeHead(400).end()
  }))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const local = server.address()
  assert(local && typeof local === 'object')
  return {
    port: local.port, url: 'http://127.0.0.1:' + local.port + route,
    begin(i, interrupt = false) {
      assert(!failed && !armed && requests === sends(i) && turns.length === i && i < prompts.length)
      if (interrupt) {
        assert(!cut && i === prompts.length - 1)
        cut = { reset: false }
      } else if (cut) assert(cut.reset && !cut.copies)
      armed = true
    },
    interrupt(bubbles) {
      if (cut?.unavailable) throw new Error('PREFIX_UNAVAILABLE')
      assert(!failed && cut && !cut.reset)
      if (!cut.res || bubbles.length !== prompts.length || bubbles.at(-1) !== cut.text) return false
      assert(!cut.res.destroyed && requests === prompts.length)
      cut.res.destroy()
      cut.reset = true
      return true
    },
    recovery() {
      assert(!failed && cut?.reset && cut.copies && turns.length === prompts.length)
      return { questionCopies: cut.copies, prefixChars: cut.text.length, sourceChars: cut.sourceChars }
    },
    compare(i, bubbles) {
      assert(!failed && requests <= sends(i + 1) && bubbles.length <= i + 1)
      const turn = turns[i]
      if (!turn || bubbles.length < i + 1) return
      return { priorPairs: i, priorPairsExact: true, historyExact: cut?.copies !== 2,
        stopped: turn.stopped, bubbles: bubbles.length,
        modelChunks: turn.chunks, modelChars: turn.text.length, clientChars: bubbles[i].length,
        exact: turns.every((reply, n) => reply.text === bubbles[n]) }
    },
    total: () => requests,
    stop() {
      server.close()
      server.closeAllConnections()
      // Include retries that arrived while the desktop was closing.
      if (turns.length === prompts.length && requests !== sends(prompts.length)) throw new Error('UNEXPECTED_REQUEST')
    }
  }
}

export async function realDialog({ page, send, idle, provider, report, until, stage }) {
  const agent = page.locator('[data-native-chat-message-author="agent"] [data-native-chat-find-entry]:visible')
  const approval = page.locator('[data-native-chat-approval-card="true"]:visible')
  report.dialog = []
  report.prompts = 0
  for (const [i, prompt] of prompts.entries()) {
    const resend = report.resend && i === prompts.length - 1
    if (resend) {
      stage('model-cut')
      provider.begin(i, true)
      await send(prompt)
      report.prompts++
      await until(async () => provider.interrupt(await agent.allInnerTexts()), 90000)
      stage('model-failure')
      await until(async () => {
        const body = await page.locator('body').innerText()
        return body.includes('Failed') && body.includes('The model stream was interrupted') &&
          (await agent.allInnerTexts()).length === i && await idle()
      })
      assert.equal(provider.total(), i + 1)
    }
    stage('local-inference-' + (i + 1))
    provider.begin(i)
    await send(prompt)
    report.prompts++
    await until(async () => {
      assert(!await approval.isVisible())
      const result = provider.compare(i, await agent.allInnerTexts())
      if (result) report.dialog[i] = result
      // A visible response can still be animating after the editor goes idle.
      return result?.exact && await idle()
    }, 90000)
    report.requests = provider.total()
    assert(report.requests === report.prompts && report.dialog[i]?.exact)
    if (resend) report.recovery = { visible: true, manual: true, exact: true, ...provider.recovery() }
  }
}
