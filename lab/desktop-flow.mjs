import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { challenge } from './meter.mjs'
import { realDialog } from './dialog.mjs'
import { actionFlow } from './actions.mjs'
import { answer, fragment, sample } from './mock.mjs'
import { matchesHistory, messageText } from './history.mjs'

async function until(check, timeout = 18000) {
  const limit = Date.now() + timeout
  do {
    if (await check()) return
    await delay(60)
  } while (Date.now() < limit)
  throw new Error('TIMEOUT')
}

function controls(page, report) {
  const button = name => page.getByRole('button', { name, exact: true }).last()
  const label = value => page.getByText(value, { exact: true }).last()
  const visible = key => page.locator('[data-native-chat-' + key + ']:visible').last()
  const editor = visible('prompt-editor="true"')
  const stop = visible('critical-action="stop"')
  const card = page.locator('[data-native-chat-approval-card="true"]:visible')
  const text = () => page.locator('body').innerText()
  const idle = async () => await editor.isVisible() && await editor.isEditable() &&
    !await stop.isVisible() && !await card.isVisible()
  const stage = name => { report.stage = name }
  const dismiss = async () => { if (await button('Later').isVisible()) await button('Later').click() }
  async function send(prompt) {
    await dismiss()
    await editor.click()
    await page.keyboard.insertText(prompt)
    await button('Send').click()
  }
  async function openChat() {
    await button('New tab').click()
    await page.getByRole('menuitem', { name: /^OpenCode(?:\s|$)/ }).click()
    await editor.waitFor()
    await button('Permissions Ask for approval').waitFor()
  }
  return { label, editor, stop, card, text, idle, stage, dismiss, send, openChat }
}

// The only direct IPC here seeds a new project and its Chat preference. All
// messages, model changes, stops and decisions must travel through the real UI.
export async function desktopFlow(page, host, cwd, provider, report) {
  const { label, editor, stop, card, text, idle, stage, dismiss, send, openChat } = controls(page, report)
  stage('empty-profile')
  const welcome = label('Add a project to get started.')
  await welcome.waitFor()
  assert(await page.evaluate(async command => {
    const api = Reflect.get(window, 'api')
    const prefs = await api.settings.get()
    if ((await api.repos.list()).length || prefs.agentCmdOverrides.opencode !== command ||
      prefs.agentPermissionDefault !== 'ask' || prefs.agentPermissionOverrides.opencode !== 'ask' ||
      prefs.nativeChatPermissionMode !== 'ask') return false
    await api.settings.set({ agentDefaultSurface: 'chat', agentDefaultSurfaceChosen: true,
      nativeChatProviders: { opencode: true } })
    return true
  }, host.command))
  await page.reload()
  await welcome.waitFor()
  stage('add-project')
  assert(await page.evaluate(async path => Boolean((await Reflect.get(window, 'api').repos.add({ path })).repo?.id), cwd))
  await page.getByText('main', { exact: true }).first().click()
  stage('open-chat')
  await openChat()
  report.ask = true
  if (report.actionSuite) {
    assert(report.packaged && report.syntheticModel && report.profile === 'opencode')
    return actionFlow({ page, cwd, send, stop, idle, card, text, editor, until, stage, report, provider })
  }
  if (!report.syntheticModel) {
    if (report.packaged) return realDialog({ page, send, idle, provider, report, until, stage })
    stage('local-inference')
    await send(challenge)
    const agent = page.locator('[data-native-chat-message-author="agent"] [data-native-chat-find-entry]:visible')
    // Idle can precede the last paint of the typewriter animation.
    await until(async () => {
      if (!await agent.count() || !await idle()) return false
      assert.equal(await agent.count(), 1)
      report.inference = provider.compare(await agent.innerText())
      return report.inference.stopped && report.inference.clientChars >= report.inference.modelChars
    }, 90000)
    assert(report.inference.mainCalls === 1 && report.inference.stopped && report.inference.exact)
    return
  }
  let prompt
  const history = []
  const check = { prompts: 0, completedPairs: 0, pairsAtReload: 0, fragmentsInNextRequest: {} }
  const faults = { afterStop: 'stop', afterPartial: 'partial', afterSlow: 'slow', afterReset: 'reset' }
  if (report.packaged) report.history = check
  async function begin(name, action = name) {
    stage(name)
    prompt = 'Local check ' + name + '.'
    const question = prompt
    const response = answer + '_' + name
    const plan = {
      fragment: fragment + '_' + name,
      verified: false,
      inspect(body, calls) {
        if (calls !== 1) return
        plan.verified = matchesHistory(body.messages, history, question)
        if (!plan.verified) return { delta: { content: 'History mismatch' }, finish: 'stop' }
        check.prompts++
        if (name === 'afterReload') check.pairsAtReload = history.length
        const fault = faults[name]
        if (fault) check.fragmentsInNextRequest[fault] = body.messages.some(m =>
          m?.role === 'assistant' && messageText(m).includes(fragment + '_' + fault))
        if (action === 'normal') return { delta: { content: response }, finish: 'stop' }
      }
    }
    const run = provider.begin(action, report.packaged ? plan : undefined)
    await send(prompt)
    await until(() => run.calls > 0)
    if (report.packaged) assert(plan.verified, 'HISTORY_MISMATCH')
    if (name !== 'initial') assert(run.changedModel && run.effort)
    return run
  }
  async function latest() {
    const message = await text()
    const start = message.indexOf(prompt + '\n\n')
    if (start < 0) return ''
    const body = message.slice(start + prompt.length)
    return report.stage === 'initial' && body.includes(prompt) ? body.slice(body.indexOf(prompt) + prompt.length) : body
  }
  async function settled(pattern) {
    await until(async () => await idle() && pattern.test(await latest()))
    const content = await latest()
    assert(!content.includes(prompt))
    return content
  }
  async function checkAnswer(name) {
    const run = await begin(name, 'normal')
    const expected = report.packaged ? answer + '_' + name : answer
    const content = await settled(new RegExp(expected))
    assert.equal(content.split(expected).length, 2)
    assert.equal(run.calls, 1)
    if (name !== 'afterReload') assert(!run.hasSample)
    history.push([prompt, expected])
    check.completedPairs++
    report[name] = true
  }
  await checkAnswer('initial')
  stage('model')
  await page.locator('button[aria-label*="Alpha"][aria-label*="OpenCode"]:visible').last().click()
  if (report.profile === 'nikcli') await label(/^(?:localverify|Local verification)\/Beta \(High\)$/i).click()
  else {
    await label(/^(?:localverify|Local verification)\/Beta$/i).click()
    await page.getByRole('slider', { name: 'Effort' }).press('End')
  }
  await page.keyboard.press('Escape')
  await page.locator('button[aria-label*="Beta"][aria-label*="High"]:visible').last().waitFor()
  if (report.packaged) {
    await checkAnswer('continueOne')
    await checkAnswer('continueTwo')
  }
  for (const name of ['stop', 'beforeHeaders']) {
    const live = await begin(name, name === 'stop' ? 'cancel' : name)
    await until(async () => (name !== 'stop' || (await latest()).includes(fragment)) && await stop.isVisible())
    assert(!live.disconnected)
    const started = performance.now()
    await stop.click()
    await until(async () => live.disconnected && await idle())
    const stopMs = Math.round(performance.now() - started)
    const content = await settled(/Interrupted/)
    assert.equal(live.calls, 1)
    report[name] = { stopMs, disconnected: live.disconnected, calls: live.calls }
    if (report.packaged) report[name].prefixRetained = content.includes(fragment + '_' + name)
    await checkAnswer(name === 'stop' ? 'afterStop' : 'afterEarlyStop')
  }
  const empty = await begin('empty')
  const notice = await settled(/without a visible answer/)
  assert(/Failed/.test(notice) && !notice.includes(answer) && empty.calls === 1)
  report.empty = { calls: empty.calls, failed: true }
  await checkAnswer('afterEmpty')
  for (const fault of ['partial', 'slow', 'reset']) {
    const run = await begin(fault)
    if (fault !== 'partial') {
      await until(async () => (await latest()).includes(fragment) && await stop.isVisible())
      run.interrupt()
    }
    const content = await settled(/The model stream was interrupted/)
    assert(!content.includes(answer) && /Failed/.test(content))
    assert.equal(run.calls, 1)
    const prefixRetained = content.includes(fragment)
    if (fault === 'partial') assert(!prefixRetained)
    report[fault] = { calls: run.calls, livePrefix: fault !== 'partial', prefixRetained, failed: true }
    await checkAnswer({ partial: 'afterPartial', slow: 'afterSlow', reset: 'afterReset' }[fault])
  }
  for (const decision of ['cancelRead', 'rejectRead', 'allowRead', 'askAgain']) {
    const run = await begin(decision, 'deny')
    await card.waitFor()
    assert(run.readRequested && run.calls === 1)
    // Some native cards place the path on the current tool row above the
    // decision buttons. Never accept an older turn's path as evidence.
    await until(async () => (await latest()).includes(host.file))
    assert(!(await latest()).includes(sample))
    if (decision !== 'askAgain') assert(!run.hasSample)
    const choice = name => card.getByRole('button', { name, exact: true })
    if (report.profile === 'nikcli') assert(!await choice('Always allow').isVisible())
    const permit = decision === 'allowRead'
    const cancel = ['cancelRead', 'askAgain'].includes(decision)
    const reject = report.profile === 'nikcli' ? 'Reject once' : 'Reject'
    assert.equal(await card.count(), 1)
    assert((await latest()).includes(host.file))
    await choice(permit ? 'Allow once' : cancel ? 'Cancel' : reject).click()
    const content = await settled(cancel ? /cancelled/ : permit ? /LAB_REPLY_OK/ : /You denied/)
    if (cancel) assert(/Interrupted/.test(content))
    if (permit) assert(run.confirmedRead && /You allowed/.test(content) && content.split(answer).length === 2)
    assert.equal(run.calls, permit ? 2 : 1)
    if (decision !== 'askAgain') assert.equal(run.hasSample, permit)
    report[decision] = { card: true, calls: run.calls, ...(decision === 'askAgain' ? {} : { readBack: run.hasSample }) }
    if (decision === 'cancelRead') await checkAnswer('afterReadCancel')
  }
  stage('reload')
  await dismiss()
  const count = provider.total()
  await page.reload()
  await editor.waitFor()
  await until(async () => (await text()).includes('Local check askAgain.') && await idle())
  assert.equal(count, provider.total())
  report.reloadWithoutReplay = true
  await checkAnswer('afterReload')
  report.modelAndEffort = true
  report.requests = provider.total()
  if (report.packaged) {
    assert.equal(check.prompts, 21)
    assert.equal(report.requests, 22)
    report.prompts = check.prompts
    return { history }
  }
}

// This is a different app process using only the just-closed disposable
// profile. Do not seed settings, add a project or load a session via IPC.
export async function restoredFlow(page, provider, report, state) {
  const { idle, editor, send, text, openChat, dismiss, stage } = controls(page, report)
  const { history } = state
  stage('restore-chat')
  await editor.waitFor()
  const [previous, answer] = history.at(-1)
  await until(async () => {
    const ui = await text()
    return ui.includes(previous) && ui.includes(answer) && await idle()
  })
  await delay(250)
  assert.equal(provider.total(), report.requests)
  await state.verifyDisk?.()
  async function verify(fresh) {
    const prompt = fresh ? 'Check new chat.' : 'Check restored chat.'
    const reply = fresh ? 'FRESH_OK' : 'RESTORED_OK'
    let checked = false
    const run = provider.begin('planned', { inspect(body, n) {
      assert(n === 1 && matchesHistory(body.messages, fresh ? [] : history, prompt))
      if (fresh) {
        const userTurns = body.messages.filter(m => m.role === 'user')
        assert.equal(userTurns.length, 1)
        assert(!body.messages.some(m => ['assistant', 'tool'].includes(m.role)))
        const raw = JSON.stringify(body.messages)
        for (const marker of [sample, 'RESTORED_OK', 'Check restored chat.', ...history.flat()]) {
          assert(!raw.includes(marker))
        }
      }
      checked = true
      return { delta: { content: reply }, finish: 'stop' }
    } })
    await send(prompt)
    await until(() => run.calls > 0)
    assert(checked)
    await until(async () => await idle() && (await text()).includes(reply))
    const ui = await text()
    assert.equal(ui.split(reply).length, 2)
    if (fresh) assert(!ui.includes('RESTORED_OK'))
    else if (!report.actionSuite) assert(run.changedModel && run.effort)
    assert.equal(run.calls, 1)
    await state.verifyDisk?.()
  }
  stage('resume-chat')
  await verify(false)
  stage('separate-chat')
  await dismiss()
  await openChat()
  await verify(true)
  assert.equal(provider.total(), report.requests + 2)
  report.prompts += 2
  report.requests += 2
  report.restart = { withoutReplay: true, priorPairs: history.length, continued: true, freshChat: true }
}
