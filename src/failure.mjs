// Preserve stable RPC codes for clients. Some desktop surfaces only show
// error.data.details. Never interpolate provider text or request metadata.
const descriptions = {
  STREAM_INTERRUPTED: 'The model stream was interrupted. The answer may be incomplete. Check tool results before retrying.',
  STREAM_UNVERIFIED: 'No complete model stream was verified. Check the selected provider and tool results.',
  STREAM_BUSY: 'The previous request has not finished. Wait for it to end or restart the agent.',
  CANCEL_UNCONFIRMED: 'The agent did not confirm the stop. Check for pending work before retrying.',
  CANCEL_TIMEOUT: 'The agent did not confirm the stop in time. Check tool results and restart the agent.',
  NO_VISIBLE_OUTPUT: 'The agent finished without a visible answer or a tool call.',
  ECHO_ONLY: 'The agent returned the prompt without a visible answer.'
}

export function failure(id, reason) {
  const details = descriptions[reason]
  const error = { code: -32070, message: reason, ...(details ? { data: { details } } : {}) }
  return { message: { jsonrpc: '2.0', id, error } }
}
