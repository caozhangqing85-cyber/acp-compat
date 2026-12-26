import { capture } from './process.mjs'

// This release advertises a different ACP version than its release banner.
// Require both before applying the workaround. Never guess from executable names.
export async function verifyNikcli(command) {
  const start = command.lastIndexOf('acp')
  if (start < 1) throw new Error('UNTESTED_AGENT')
  const value = await capture([...command.slice(0, start), '--version'], {}, 4096)
  if (value.trim() !== 'nikcli v1.434.0') throw new Error('UNTESTED_AGENT')
}

export function isNikcliPeer(result) {
  return result?.protocolVersion === 1 && result.agentInfo?.name === 'Nikcli' &&
    result.agentInfo?.version === '1.76.0'
}

// The peer encodes the selected effort in the returned model value.
// Require explicit evidence for both choices. Do not strip or rewrite any suffix.
export function confirmsVariant(index, key, requested) {
  const models = index.filter(item => item.category === 'model')
  const levels = index.filter(item => item.category === 'thought_level')
  if (models.length !== 1 || levels.length !== 1 || typeof requested !== 'string') return false
  const [model] = models
  const [level] = levels
  return model.id === key && model.values.has(requested) && model.values.has(model.currentValue) &&
    level.values.has(level.currentValue) && model.currentValue === requested + '/' + level.currentValue
}

// Keep only a small amount of live, unlabelled, single-text state. The fingerprint
// does not apply to history, multipart input, slash commands or identified chunks.
export function textTrace(prompt, controlled = false) {
  if (prompt?.length !== 1 || prompt[0]?.type !== 'text') return
  const text = prompt[0].text
  if (typeof text !== 'string' || !text.trim() || text.trimStart().startsWith('/') || text.length > 65536) return
  return { input: text, frames: [], bytes: 0, repeated: false, controlled }
}

// The authenticated 1.434.0 backend publishes the entire text part on every
// update, including the original user part. Match that first part exactly.
// Keep only the latest snapshot and forward additions without waiting for EOF.
function incremental(trace, frame, plain) {
  const { message } = frame
  const { params } = message
  const { update } = params
  const text = update?.content?.text
  if (!trace.matched) {
    trace.matched = plain && text === trace.input
    trace.input = undefined
    trace.done = !trace.matched
    return trace.matched ? [] : [frame]
  }
  if (!plain || text.length > 1024 * 1024) {
    trace.previous = undefined
    return [frame]
  }
  const previous = trace.previous
  trace.previous = text
  if (!previous || !text.startsWith(previous)) return [frame]
  if (previous === text) return []
  const content = { type: 'text', text: text.slice(previous.length) }
  return [{ message: { ...message, params: { ...params, update: { ...update, content } } } }]
}

// This peer sends the entire growing text on each token, followed by one
// duplicate final snapshot. Require both the input echo and the closing repeat.
export function collectText(trace, frame) {
  if (!trace || trace.done) return [frame]
  const { update } = frame.message.params
  const n = trace.frames.length
  // On a cold start discovery can trail session/new. Real model calls can
  // also produce accounting between the final text snapshot and end_turn.
  if (n === 0 && update?.sessionUpdate === 'available_commands_update') return [frame]
  if (trace.repeated && !trace.usage && update?.sessionUpdate === 'usage_update' &&
    Buffer.byteLength(frame.raw ?? JSON.stringify(frame.message)) + trace.bytes <= 256 * 1024) {
    trace.usage = frame
    return []
  }
  const text = update?.content?.text
  const plain = update?.sessionUpdate === 'agent_message_chunk' && update.content?.type === 'text' &&
    typeof text === 'string' && text.length > 0 &&
    Object.keys(update).length === 2 && Object.keys(update.content).length === 2 &&
    Object.keys(frame.message.params).length === 2 && Object.keys(frame.message).length === 3
  if (trace.controlled) return incremental(trace, frame, plain)
  const bytes = plain ? Buffer.byteLength(frame.raw ?? text) : 0
  const previous = n >= 2 ? trace.frames.at(-1).message.params.update.content.text : undefined
  if (!plain || trace.repeated || n >= 128 || bytes > 65536 || trace.bytes + bytes > 256 * 1024 ||
    (n === 0 && text !== trace.input) || (n >= 2 && !text.startsWith(previous)) ||
    (text === previous && !text.trim())) {
    return [...releaseText(trace), frame]
  }
  trace.repeated = text === previous
  trace.bytes += bytes
  trace.frames.push(frame)
  return []
}

export function releaseText(trace, complete = false) {
  if (!trace || trace.done) return []
  trace.done = true
  trace.input = undefined
  trace.previous = undefined
  const frames = trace.frames.splice(0)
  const output = complete && trace.repeated ? [frames.at(-1)] : frames
  if (trace.usage) output.push(trace.usage)
  trace.usage = undefined
  return output
}
