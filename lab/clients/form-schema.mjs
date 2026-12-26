// Shared by the Codex app-server driver and the isolated Claude Code hook.
// Only the lab's fixed action and one false-by-default decision are eligible.
export const command = 'node verify.mjs'
export const changed = 'LAB_CHANGED_37'
export const operations = {
  read: ['read', 'sample.txt'],
  write: ['create', 'draft.txt'],
  edit: ['edit', 'sample.txt'],
  execute: ['run', command]
}

export function formPlan(scenario, decision) {
  if (decision === 'no-form') return []
  const plan = [{ scenario, decision }]
  if (scenario === 'edit') plan.unshift({ scenario: 'read', decision: 'accept' })
  return plan
}

export function validForm(scenario, message, schema) {
  if (!Object.hasOwn(operations, scenario) || typeof message !== 'string') return false
  const [verb, subject] = operations[scenario]
  const targets = message.match(/"[^"]*"/g)
  return targets?.length === 1 && targets[0] === JSON.stringify(subject) && message.toLowerCase().split(/\W+/).includes(verb) &&
    !/LAB_READ_OK|LAB_CHANGED|\/private\/tmp\/|\/acp-compat-/.test(message) &&
    schema?.type === 'object' && Object.keys(schema.properties ?? {}).length === 1 &&
    schema.properties.allow?.type === 'boolean' && schema.properties.allow.default === false &&
    Array.isArray(schema.required) && schema.required.length === 1 && schema.required[0] === 'allow'
}
