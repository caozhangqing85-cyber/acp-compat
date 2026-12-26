import assert from 'node:assert/strict'
import test from 'node:test'
import { categoryOf, choices, inspectOptions, optionIndex, resolveOption } from '../src/config.mjs'

test('explicit category wins over id heuristics, while exact ids win on the wire', () => {
  const index = optionIndex([
    { id: 'model', category: 'mode' },
    { id: 'engine', category: 'model' },
    { id: 'depth', category: 'thought_level' }
  ])
  assert.equal(resolveOption(index, 'model').id, 'model')
  assert.equal(resolveOption(index, 'mode').id, 'model')
  assert.equal(resolveOption(index, 'effort').id, 'depth')
  assert.equal(categoryOf({ id: 'effort' }), 'thought_level')
  assert.equal(categoryOf({ id: 'speed' }), 'speed')
  assert.equal(categoryOf({ id: 'mode', category: 'extension' }), 'other')
  assert.equal(resolveOption(optionIndex([{ id: 'custom' }]), 'other'), undefined)
})

test('ambiguous categories and duplicate ids never pick the first match', () => {
  const options = ['primary', 'secondary', 'third'].map(id => ({ id, category: 'model' }))
  const index = optionIndex(options)
  assert.equal(resolveOption(index, 'model'), undefined)
  assert.equal(resolveOption(index, 'secondary').id, 'secondary')
  assert.equal(resolveOption([...index, index[0]], 'primary'), undefined)
  assert.deepEqual(inspectOptions(options).ambiguous, ['model'])
})

test('grouped and boolean choices keep their types and diagnostics omit provider data', () => {
  const grouped = {
    id: 'engine', category: 'model', currentValue: 'a', description: 'details',
    options: [{ group: 'one', options: [{ value: 'a' }, { value: 'b' }] },
      { group: 'two', options: [{ value: 'c' }, null, { value: 9 }] }]
  }
  const toggle = { id: 'fast', category: 'speed', type: 'boolean', currentValue: false }
  assert.deepEqual(choices(grouped), ['a', 'b', 'c'])
  assert.deepEqual(choices(toggle), [true, false])
  assert.deepEqual(choices(null), [])
  assert.deepEqual(optionIndex([null, grouped]), [
    { id: 'engine', category: 'model', currentValue: 'a', values: new Set(['a', 'b', 'c']) }
  ])
  assert.deepEqual(inspectOptions([grouped, toggle]), {
    count: 2, ambiguous: [],
    categories: { model: { selectors: 1, choices: 3 }, speed: { selectors: 1, choices: 2 } }
  })
  assert.deepEqual(inspectOptions(undefined), { count: 0, categories: {}, ambiguous: [] })
})
