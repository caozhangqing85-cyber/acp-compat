// A small, reproducible routing exercise. Translate only the synthetic
// user question and the verified tool reply to a local model. Client system
// prompts, account state and unrelated tool schemas never go to the model.
export function localCaller({ address, key }) {
  let calls = 0
  async function complete(content, format = undefined) {
    if (++calls > 2) throw new Error('CALL_LIMIT')
    const response = await fetch(address + '/v1/chat/completions', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(30000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key },
      body: JSON.stringify({ model: 'alpha', stream: false, temperature: 0, max_tokens: 96,
        messages: [{ role: 'user', content }], response_format: format })
    })
    if (!response.ok) throw new Error('LOCAL_MODEL_FAILED')
    const choice = (await response.json()).choices[0]
    if (choice.finish_reason !== 'stop' || !choice.message?.content) throw new Error('INCOMPLETE_OUTPUT')
    return choice.message.content
  }
  return {
    count: () => calls,
    async select(question, tools) {
      const choices = [...tools.keys()].sort().concat('answer')
      const format = { type: 'json_schema', json_schema: { name: 'next', strict: true, schema: {
        type: 'object', properties: { tool: { type: 'string', enum: choices }, prompt: { type: 'string' } },
        required: ['tool', 'prompt']
      } } }
      return JSON.parse(await complete(question, format))
    },
    repeat: text => complete('Copy the sentence below.\n\n' + text)
  }
}
