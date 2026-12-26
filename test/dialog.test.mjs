import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { dialogMeter, livePrefix, realDialog } from '../lab/dialog.mjs'

const replies = ['One.', 'Two.', 'One again.']
const data = (delta, finish_reason) => 'data: ' + JSON.stringify({ choices: [{ index: 0, delta, finish_reason }] }) + '\n\n'

// Stand in for the pinned inference server and the visible chat. The meter,
// its request history checks and the actual HTTP exchange are exercised.
async function exercise(scenario, report, seen) {
  const sent = []
  const resend = scenario.startsWith('resend')
  report.resend = resend
  const server = createServer(async (req, res) => {
    let body = ''
    for await (const chunk of req) body += chunk
    const n = seen.push(body)
    assert.equal(req.headers.authorization, 'Bearer test-only')
    assert.equal(body, sent.at(-1))
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    if (resend && n === 3) {
      res.write(data({ content: 'A broken' }, null) + data({ content: ' response.' }, null))
    } else res.write(data({ content: replies[resend && n === 4 ? 2 : n - 1] }, null))
    if (scenario === 'truncated') return res.end()
    const finish = scenario === 'tool' ? 'tool_calls' : 'stop'
    res.end(data({}, finish) + 'data: [DONE]\n\n')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const provider = await dialogMeter({ address: 'http://127.0.0.1:' + server.address().port, key: 'test-only' })
  const messages = [{ role: 'system', content: 'SYNTHETIC_CONTEXT' }]
  const bubbles = []
  let failure = false
  let pending
  const page = { locator: selector => ({
    isVisible: async () => selector.includes('approval') && scenario === 'approval',
    innerText: async () => { await pending; return failure ? 'Failed. The model stream was interrupted.' : '' },
    allInnerTexts: async () => bubbles.slice()
  }) }
  const send = async prompt => {
    const index = sent.length
    if (index === 1) {
      if (scenario === 'lost') messages.splice(1)
      if (scenario === 'reordered') messages.push(...messages.splice(1).reverse())
      if (scenario === 'changed') messages.at(-1).content = 'Wrong.'
      if (scenario === 'duplicate') messages.push(...messages.slice(1))
    }
    if (resend && index === 3) {
      if (scenario === 'resend') messages.pop()
      if (scenario === 'resend-stale') messages.push({ role: 'assistant', content: 'A broken' })
      if (scenario === 'resend-triple') messages.push(messages.at(-1))
    }
    messages.push({ role: 'user', content: [{ type: 'text', text: prompt }] })
    const raw = JSON.stringify({ messages, model: 'alpha', stream: true })
    sent.push(raw)
    const post = async () => {
      const res = await fetch(provider.url + '/chat/completions', { method: 'POST', body: raw })
      await res.text()
      return res.status
    }
    if (resend && index === 2) {
      const res = await fetch(provider.url + '/chat/completions', { method: 'POST', body: raw })
      const reader = res.body.getReader()
      const first = new TextDecoder().decode((await reader.read()).value)
      assert(first.includes('A broken') && !first.includes('response.') && !first.includes('[DONE]'))
      bubbles.push('A broken')
      pending = reader.read().then(() => assert.fail('expected a reset'), () => {
        bubbles.pop()
        failure = true
      })
      return
    }
    await post()
    if (scenario === 'retry') assert.notEqual(await post(), 200)
    const reply = replies[resend && index === 3 ? 2 : index]
    messages.push({ role: 'assistant', content: reply })
    bubbles.push(scenario === 'changed-render' ? 'Wrong.' : reply)
    if (scenario === 'double-bubble') bubbles.push(replies[index])
  }
  const until = async check => {
    for (let n = 0; n < 3; n++) if (await check()) return
    throw new Error('TIMEOUT')
  }
  try {
    await realDialog({ page, send, idle: async () => true, provider, report, until, stage: () => {} })
    if (scenario === 'late') {
      const res = await fetch(provider.url + '/chat/completions', { method: 'POST', body: sent.at(-1) })
      assert.equal(res.status, 400)
      await res.text()
    }
  } finally {
    server.close()
    server.closeAllConnections()
    provider.stop()
  }
}

test('three UI sends preserve ordered user/assistant history and report counts without text', async () => {
  const report = {}
  const seen = []
  await exercise('normal', report, seen)
  assert.equal(seen.length, 3)
  assert.equal(new Set(seen.map(body => JSON.parse(body).messages.at(-1).content[0].text)).size, 3)
  assert.equal(report.requests, 3)
  assert.equal(report.prompts, 3)
  assert.deepEqual(report.dialog.map(x => x.priorPairs), [0, 1, 2])
  assert(report.dialog.every((r, i) => r.historyExact && r.stopped && r.exact && r.bubbles === i + 1))
  assert(!JSON.stringify(report).match(/test-only|One\.|SYNTHETIC_CONTEXT/))
})

test('missing, rearranged, repeated or altered history is rejected before forwarding', async () => {
  for (const scenario of ['lost', 'reordered', 'changed', 'duplicate', 'retry']) {
    const seen = []
    await assert.rejects(exercise(scenario, {}, seen))
    assert.equal(seen.length, 1, scenario)
  }
})

test('truncation, tool activity and duplicate or altered bubbles cannot count as success', async () => {
  for (const scenario of ['truncated', 'tool', 'approval', 'double-bubble', 'changed-render']) {
    await assert.rejects(exercise(scenario, {}, []))
  }
})

test('a replay during desktop shutdown invalidates an apparently complete conversation', async () => {
  const seen = []
  await assert.rejects(exercise('late', {}, seen), /UNEXPECTED_REQUEST/)
  assert.equal(seen.length, 3)
})

test('a visible real prefix is cut once and the same question is resent only after failure', async () => {
  for (const scenario of ['resend', 'resend-retained']) {
    const report = {}, seen = []
    await exercise(scenario, report, seen)
    assert.equal(seen.length, 4)
    assert.deepEqual(JSON.parse(seen[2]).messages.at(-1), JSON.parse(seen[3]).messages.at(-1))
    assert.equal(report.requests, 4)
    assert.equal(report.prompts, 4)
    assert.equal(report.recovery.questionCopies, scenario === 'resend' ? 1 : 2)
    assert.equal(report.recovery.prefixChars, 'A broken'.length)
    assert.equal(report.recovery.sourceChars, 'A broken response.'.length)
    assert(report.recovery.visible && report.recovery.manual && report.recovery.exact)
    assert(report.dialog[2].priorPairsExact)
    assert.equal(report.dialog[2].historyExact, scenario === 'resend')
    assert.equal(report.dialog.length, 3)
    assert(!JSON.stringify(report).includes('A broken'))
  }
})

test('the reset must remove visible text, never just a trailing space or terminal event', () => {
  const frames = (...parts) => parts.map(content => data({ content }, null)).join('') + data({}, 'stop')
  for (const parts of [['Single'], ['Complete', ' \n'], ['  ', 'Answer'], ['Blue', '.']]) {
    assert.throws(() => livePrefix(frames(...parts), parts.join('')), /PREFIX_UNAVAILABLE/)
  }
  assert.equal(livePrefix(frames('Bl', 'ue'), 'Blue').text, 'Bl')
  const first = livePrefix(frames('This', ' is', ' an answer.'), 'This is an answer.')
  assert.equal(first.text, 'This is')
  assert.equal(first.bytes, data({ content: 'This' }, null) + data({ content: ' is' }, null))
})

test('a stale assistant prefix or third copy of a question cannot pass a manual retry', async () => {
  for (const scenario of ['resend-stale', 'resend-triple']) {
    const seen = []
    await assert.rejects(exercise(scenario, {}, seen))
    assert.equal(seen.length, 3)
  }
})
