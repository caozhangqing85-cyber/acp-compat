const MAX_EVENT = 1024 * 1024
const reasons = new Set(['stop', 'length', 'tool_calls', 'function_call', 'content_filter'])
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

// Inspect one Chat Completions response. Neither a clean HTTP EOF nor [DONE]
// alone tells us that the model actually finished its choice.
export class CompletionStream {
  #bytes = Buffer.alloc(1024)
  #used = 0
  #cr = false
  #first = true
  #ended = false
  #invalid = false
  #done = false
  #reason = null
  #tool = false
  #content = false

  get invalid() { return this.#invalid }

  /** @param {Uint8Array} chunk */
  push(chunk) {
    if (this.#invalid) return
    if (this.#ended || !(chunk instanceof Uint8Array)) {
      this.#invalid = true
      return
    }
    // CR, LF, and CRLF can each delimit a line, including across reads.
    for (const byte of chunk) {
      const skip = this.#cr && byte === 10
      this.#cr = byte === 13
      if (skip) continue
      const value = this.#cr ? 10 : byte
      if (value === 10 && (!this.#used || this.#bytes[this.#used - 1] === 10)) {
        if (!this.#used) continue
        try {
          const data = decoder.decode(this.#bytes.subarray(0, this.#used - 1))
          if (!this.#event(this.#first ? data.replace(/^\uFEFF/, '') : data)) this.#invalid = true
        } catch {
          this.#invalid = true
        }
        this.#first = false
        this.#bytes.fill(0, 0, this.#used)
        this.#used = 0
        if (this.#invalid) return
        continue
      }
      if (this.#used >= MAX_EVENT) {
        this.#invalid = true
        this.#bytes = Buffer.alloc(0)
        return
      }
      if (this.#used === this.#bytes.length) {
        const larger = Buffer.allocUnsafe(this.#used * 2)
        this.#bytes.copy(larger)
        this.#bytes = larger
      }
      this.#bytes[this.#used++] = value
    }
  }

  #event(block) {
    const parts = []
    for (const line of block.split('\n')) {
      if (!line || line.startsWith(':')) continue
      const colon = line.indexOf(':')
      const field = colon < 0 ? line : line.slice(0, colon)
      const value = colon < 0 ? '' : line.slice(colon + 1).replace(/^ /, '')
      if (field === 'data') parts.push(value)
      else if (field === 'event') {
        if (value && value !== 'message') return false
      } else if (field !== 'id' && field !== 'retry') return false
    }
    if (!parts.length) return true
    if (this.#done) return false
    const data = parts.join('\n')
    if (data.trim() === '[DONE]') {
      this.#done = true
      return this.#reason !== null
    }
    const packet = JSON.parse(data)
    if (packet?.error != null || !Array.isArray(packet?.choices)) return false
    if (!packet.choices.length) return this.#reason !== null && record(packet.usage)
    if (this.#reason !== null || packet.choices.length !== 1) return false
    const [choice] = packet.choices
    if (choice?.index !== 0 || !record(choice.delta)) return false
    const { content, tool_calls, function_call } = choice.delta
    if (content != null && typeof content !== 'string') return false
    if (tool_calls != null && (!Array.isArray(tool_calls) || !tool_calls.every(record))) return false
    if (function_call != null && !record(function_call)) return false
    this.#content ||= Boolean(content?.trim())
    this.#tool ||= Boolean(tool_calls?.length || function_call)
    if (choice.finish_reason == null) return true
    if (!reasons.has(choice.finish_reason)) return false
    this.#reason = choice.finish_reason
    this.#tool ||= ['tool_calls', 'function_call'].includes(this.#reason)
    return true
  }

  finish() {
    // Never dispatch an event that lacks its empty terminating line.
    this.#ended = true
    this.#invalid ||= this.#used > 0
    this.#bytes = Buffer.alloc(0)
    return { complete: !this.#invalid && this.#reason !== null, done: this.#done, reason: this.#reason,
      invalid: this.#invalid, tool: this.#tool, content: this.#content }
  }
}
