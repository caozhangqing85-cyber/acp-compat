import { randomUUID } from 'node:crypto'
import { object, validArgs } from './mcp-tools.mjs'

export const offersForm = offer => object(offer) && (!Object.keys(offer).length || object(offer.form))
export const accepted = answer => answer?.action === 'accept' && answer.content?.allow === true

export function readForm(label, includeMode) {
  return { method: 'elicitation/create', params: {
    ...(includeMode ? { mode: 'form' } : {}),
    message: 'Allow the configured agent to read this workspace file once? ' + JSON.stringify(label),
    requestedSchema: { type: 'object', properties: {
      allow: { type: 'boolean', title: 'Allow one read', default: false }
    }, required: ['allow'] }
  } }
}

const clientInfo = params => params._meta?.['io.modelcontextprotocol/clientInfo']
export const supportsForm = params => offersForm(params._meta?.['io.modelcontextprotocol/clientCapabilities']?.elicitation)

// A modern client retries tools/call with the answer. Keep the original ACP
// turn paused, bound to this stdio connection. State is a random lookup key,
// never client-supplied authorization data or a serialized prompt.
export class PendingForms {
  entries = new Map()

  request(job, params, label, signal, send) {
    if (signal.aborted || this.entries.size >= 4) return false
    const state = randomUUID()
    const key = 'read-' + randomUUID()
    job.form = 'queued'
    return new Promise(resolve => {
      const settle = allow => {
        this.entries.delete(state)
        signal.removeEventListener('abort', cancel)
        resolve(allow)
      }
      const cancel = () => settle(false)
      signal.addEventListener('abort', cancel, { once: true })
      this.entries.set(state, { job, params, key, settle })
      send({ resultType: 'input_required', requestState: state, inputRequests: { [key]: readForm(label, true) } },
        signal, () => { job.form = 'sent' })
    })
  }

  resume(id, params, active) {
    const { requestState, inputResponses, name, arguments: args } = params
    const entry = this.entries.get(requestState)
    if (!entry || !supportsForm(params) || !object(inputResponses) || !validArgs(name, args)) return false
    const { job, params: original, key, settle } = entry
    const answer = inputResponses[key]
    if (job.form !== 'sent' || job.id === id || name !== original.name || job.controller.signal.aborted ||
      args.prompt !== original.arguments.prompt || args.session !== original.arguments.session ||
      clientInfo(params)?.name !== clientInfo(original)?.name ||
      clientInfo(params)?.version !== clientInfo(original)?.version ||
      !object(answer) || !['accept', 'decline', 'cancel'].includes(answer.action)) return false
    active.delete(job.id)
    job.id = id
    job.token = params._meta?.progressToken
    job.form = undefined
    active.set(id, job.controller)
    settle(accepted(answer))
    return true
  }
}
