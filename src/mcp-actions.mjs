import { lstat, realpath } from 'node:fs/promises'
import { dirname, relative } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { ReadApprovals, onceChoice, workspaceFile } from './mcp-read.mjs'

// A launch-time candidate still needs an explicit form approval on every use.
// Do not interpret, expand, normalize or execute a command in the bridge.
export function simpleCommand(value) {
  if (typeof value !== 'string' || value.length > 240 ||
      !/^[a-zA-Z0-9][a-zA-Z0-9_.-]*(?: [a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*)*$/u.test(value)) return false
  const name = value.split(' ')[0].toLowerCase().replace(/\.exe$/, '')
  return !['sh', 'bash', 'zsh', 'fish', 'dash', 'cmd', 'powershell', 'pwsh', 'env', 'sudo'].includes(name) &&
    !value.split(/[ /]/).includes('..')
}

const record = value => !!value && typeof value === 'object' && !Array.isArray(value)
const only = (value, keys) => record(value) && Object.keys(value).every(k => keys.includes(k))
const text = value => typeof value === 'string' && !value.includes('\0') && Buffer.byteLength(value) <= 128 * 1024

// All observed versions must agree. A permission request may arrive before
// the corresponding update, and a later update can withdraw a pending form.
function bind(item, key, value) {
  if (value === undefined) return
  if (item[key] !== undefined && item[key] !== value) item.invalid = true
  else item[key] = value
}

function filePath(cwd, item, path) {
  if (path === undefined) return
  const file = workspaceFile(cwd, path)
  if (!file) item.invalid = true
  else bind(item, 'file', file)
}

function inspectEdit(cwd, item, call, raw, locations) {
  if (!only(raw, ['filePath', 'filepath', 'path', 'content', 'diff', 'oldString', 'newString', 'replaceAll']) ||
      (raw.diff !== undefined && !text(raw.diff)) || (raw.replaceAll !== undefined && raw.replaceAll !== false)) return false
  for (const path of [raw.filePath, raw.filepath, raw.path, locations[0]?.path]) filePath(cwd, item, path)
  if (raw.content !== undefined) {
    if (!text(raw.content)) return false
    bind(item, 'write', raw.content)
  }
  if (raw.oldString !== undefined || raw.newString !== undefined) {
    if (!text(raw.oldString) || !raw.oldString || !text(raw.newString)) return false
    bind(item, 'find', raw.oldString)
    bind(item, 'replace', raw.newString)
  }
  if (item.find !== undefined && item.write !== undefined) return false
  if (call.content !== undefined) {
    if (!Array.isArray(call.content) || call.content.length > 1) return false
    const diff = call.content[0]
    if (call.content.length) {
      if (!only(diff, ['type', 'path', 'oldText', 'newText']) || diff.type !== 'diff' ||
          !text(diff.oldText) || !text(diff.newText) || typeof diff.path !== 'string') return false
      filePath(cwd, item, diff.path)
      bind(item, 'before', diff.oldText)
      bind(item, 'after', diff.newText)
    }
  }
  if (item.after !== undefined) {
    if (item.write !== undefined && item.write !== item.after) return false
    if (item.find !== undefined && (!item.before.includes(item.find) ||
        item.before.replace(item.find, () => item.replace) !== item.after)) return false
  }
  return true
}

function inspectCommand(cwd, item, call, raw, locations) {
  if (!only(raw, ['command', 'cwd', 'description']) ||
      (raw.description !== undefined && !text(raw.description)) ||
      (call.content !== undefined && (!Array.isArray(call.content) || call.content.length))) return false
  for (const dir of [raw.cwd, locations[0]?.path]) {
    if (dir === undefined) continue
    if (dir !== cwd) return false
    item.atRoot = true
  }
  if (raw.command !== undefined && !simpleCommand(raw.command)) return false
  bind(item, 'command', raw.command)
  return true
}

const stamp = info => [info.dev, info.ino, info.ctimeNs].join('-')

// Never open the target or send its contents to the host. Confirm the same
// directory, absent target or ordinary single-link file after the decision.
async function snapshot(item, cwd) {
  const dir = item.file ? dirname(item.file) : cwd
  if (await realpath(dir) !== dir) return
  const parent = await lstat(dir, { bigint: true })
  if (!parent.isDirectory()) return
  const folder = stamp(parent)
  if (!item.file) return { identity: folder, kind: 'execute', label: item.command }
  let info
  try { info = await lstat(item.file, { bigint: true }) }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (info && (!info.isFile() || info.nlink !== 1n || await realpath(item.file) !== item.file)) return
  const bytes = Buffer.byteLength(item.before)
  if (bytes !== Number(info?.size ?? 0)) return
  return { identity: folder + '/' + (info ? stamp(info) : 'absent'),
    kind: info ? 'edit' : 'create', label: relative(cwd, item.file), before: bytes, after: Buffer.byteLength(item.after) }
}

export class ToolApprovals {
  constructor(cwd, commands = []) {
    this.cwd = cwd
    this.commands = new Set(commands)
    this.calls = new Map()
    this.reads = new ReadApprovals(cwd)
  }

  observe(call) {
    this.reads.observe(call)
    const id = call?.toolCallId
    if (typeof id !== 'string' || !id || id.length > 512) return
    if (!this.calls.has(id)) {
      if (this.calls.size >= 64) return
      this.calls.set(id, {})
    }
    const item = this.calls.get(id)
    bind(item, 'kind', call.kind)
    if (item.kind === 'read') return item
    const raw = call.rawInput ?? {}
    const places = call.locations ?? []
    if ((call.status !== undefined && !['pending', 'in_progress'].includes(call.status)) ||
        !Array.isArray(places) || places.length > 1 ||
        places.some(p => !only(p, ['path']) || typeof p.path !== 'string')) item.invalid = true
    if (item.invalid) return
    if (item.kind === 'edit') {
      if (!inspectEdit(this.cwd, item, call, raw, places)) item.invalid = true
    } else if (item.kind === 'execute') {
      if (!inspectCommand(this.cwd, item, call, raw, places)) item.invalid = true
    } else if (call.kind !== undefined || places.length || Object.keys(raw).length) item.invalid = true
    return item
  }

  async approve(request, ask, signal) {
    const { toolCall, options } = request
    const choice = onceChoice(options)
    if (!choice || signal.aborted) return
    if (!['read', 'edit', 'execute'].includes(toolCall?.kind)) return
    const item = this.observe(toolCall)
    if (!item || item.kind !== toolCall.kind || item.used) return
    item.used = true
    if (item.kind === 'read') return this.reads.approve(request, ask, signal)
    if (item.invalid) return
    if (item.kind === 'execute' && !this.commands.has(toolCall.rawInput?.command)) return
    if (item.kind === 'edit' && !toolCall.content?.length) return
    const ready = () => item.kind === 'execute' ? item.command && item.atRoot : item.file && item.after !== undefined
    for (let i = 0; i < 30 && !ready() && !item.invalid; i++) await delay(10, null, { signal })
    if (!ready() || item.invalid || signal.aborted) return
    const inspect = () => snapshot(item, this.cwd).catch(() => undefined)
    const target = await inspect()
    if (!target || item.invalid || signal.aborted) return
    const { identity, ...details } = target
    if (!await ask(details, signal) || signal.aborted || item.invalid) return
    if ((await inspect())?.identity === identity && !item.invalid && !signal.aborted) return choice
  }
}
