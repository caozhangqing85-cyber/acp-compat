// Category is a hint. An option's own id is always authoritative on the wire.
const known = new Set(['model', 'mode', 'thought_level', 'speed'])
export function categoryOf(option) {
  if (known.has(option?.category)) return option.category
  if (option?.category) return 'other'
  if (option?.id === 'effort') return 'thought_level'
  return known.has(option?.id) ? option.id : 'other'
}

export function choices(option) {
  if (option?.type === 'boolean') return [true, false]
  if (!Array.isArray(option?.options)) return []
  return option.options.flatMap(item => Array.isArray(item?.options) ? item.options : [item])
    .map(entry => entry?.value).filter(value => typeof value === 'string')
}

export function inspectOptions(options) {
  const summary = { count: 0, categories: {}, ambiguous: [] }
  if (!Array.isArray(options)) return summary
  for (const option of options) {
    const category = categoryOf(option)
    const group = summary.categories[category] ??= { selectors: 0, choices: 0 }
    group.selectors++
    group.choices += choices(option).length
    summary.count++
    if (category !== 'other' && group.selectors === 2) summary.ambiguous.push(category)
  }
  return summary
}

// Build a small, disposable index. Never retain descriptions or provider metadata.
export function optionIndex(options) {
  if (!Array.isArray(options)) return []
  return options.flatMap(option => {
    if (typeof option?.id !== 'string') return []
    return [{ id: option.id, category: categoryOf(option), currentValue: option.currentValue,
      values: new Set(choices(option)) }]
  })
}

export function resolveOption(index, configId) {
  const direct = index.filter(option => option.id === configId)
  if (direct.length) return direct.length === 1 ? direct[0] : undefined
  const category = configId === 'effort' ? 'thought_level' : configId
  if (!known.has(category)) return
  const matching = index.filter(option => option.category === category)
  if (matching.length !== 1) return
  return index.filter(option => option.id === matching[0].id).length === 1 ? matching[0] : undefined
}
