import { realpath, stat } from 'node:fs/promises'
import { isAbsolute, relative, resolve, sep } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const index = value => value === undefined || (Number.isSafeInteger(value) && value >= 0)
const location = value => value && typeof value.path === 'string' && index(value.line) &&
  Object.keys(value).every(key => key === 'path' || key === 'line')

// Keep only file identities from this turn. Some peers send the read path
// solely in a tool_call_update, before or after the permission request.
export class ReadApprovals {
  constructor(cwd) {
    this.cwd = cwd
    this.calls = new Map()
  }

  observe(call) {
    const id = call?.toolCallId
    if (typeof id !== 'string' || !id || id.length > 512) return
    if (!this.calls.has(id)) {
      if (this.calls.size >= 64) return
      this.calls.set(id, { invalid: false, used: false, file: undefined })
    }
    const item = this.calls.get(id)
    const raw = call.rawInput
    const locations = call.locations ?? []
    if ((call.kind !== undefined && call.kind !== 'read') ||
      (call.status !== undefined && !['pending', 'in_progress'].includes(call.status)) ||
      !Array.isArray(locations) || locations.length > 1 || !locations.every(location) ||
      (raw != null && (typeof raw !== 'object' || Array.isArray(raw) || !index(raw.offset) || !index(raw.limit) ||
      Object.keys(raw).some(k => !['filePath', 'path', 'offset', 'limit'].includes(k))))) {
      item.invalid = true
      return
    }
    const paths = [raw?.filePath, raw?.path].filter(x => x !== undefined).concat(locations.map(l => l?.path))
    for (const path of paths) {
      if (typeof path !== 'string' || !path || path.length > 4096 ||
        /[\p{C}\p{Zl}\p{Zp}*?[\]{}]/u.test(path) || path.split(sep).includes('..')) {
        item.invalid = true
        break
      }
      const file = resolve(this.cwd, path)
      if (item.file && file !== item.file) item.invalid = true
      item.file = file
    }
    return item
  }

  async approve({ toolCall, options }, ask, signal) {
    if (toolCall?.kind !== 'read' || !Array.isArray(options) || options.length > 16) return
    const choices = options.filter(o => o?.kind === 'allow_once')
    const optionId = choices[0]?.optionId
    if (choices.length !== 1 || typeof optionId !== 'string' || !optionId ||
      options.some(o => !o || typeof o.optionId !== 'string') ||
      new Set(options.map(o => o.optionId)).size !== options.length) return
    const item = this.observe(toolCall)
    if (!item || item.used || item.invalid) return
    item.used = true
    for (let i = 0; i < 30 && !item.file && !item.invalid; i++) await delay(10, null, { signal })
    if (!item.file || item.invalid || signal.aborted) return
    const file = item.file
    const label = relative(this.cwd, file)
    if (!label || label.length > 240 || isAbsolute(label) || label.split(sep).some(n => n.startsWith('.'))) return
    const inspect = async () => {
      if (await realpath(file) !== file) return
      const info = await stat(file, { bigint: true })
      if (info.isFile() && info.nlink === 1n) return [info.dev, info.ino, info.ctimeNs].join('-')
    }
    const initial = await inspect()
    if (!initial || item.invalid || signal.aborted || !await ask(label, signal)) return
    if (await inspect() === initial && !item.invalid && !signal.aborted) return optionId
  }
}
