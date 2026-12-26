// Inspect only synthetic turns in memory. Keep role, order and multiplicity
// significant, including across a stop, tool response or renderer reload.
export function messageText(message) {
  const value = message?.content
  if (typeof value === 'string') return value.trim()
  if (!Array.isArray(value)) return ''
  return value.filter(p => p?.type === 'text' && typeof p.text === 'string').map(p => p.text).join('').trim()
}

export function matchesHistory(messages, expected, prompt) {
  if (!Array.isArray(messages)) return false
  const relevant = []
  const known = new Set([prompt, ...expected.flat()])
  for (const item of messages) {
    const text = messageText(item)
    if (known.has(text)) relevant.push([item.role, text])
  }
  const sequence = expected.flatMap(([q, a]) => [['user', q], ['assistant', a]])
  sequence.push(['user', prompt])
  return messages.at(-1)?.role === 'user' && messageText(messages.at(-1)) === prompt &&
    relevant.length === sequence.length &&
    relevant.every(([role, value], i) => role === sequence[i][0] && value === sequence[i][1])
}
