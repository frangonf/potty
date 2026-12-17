import { codexArgs } from './codex.mjs'
import type { GatewayOptions } from './server.mjs'

// Support local tool calls and inline text only. Never accept remote tools,
// stored item references, file IDs, image URLs or caller-selected destinations.

function textContent(value: any): boolean {
  return (
    typeof value === 'string' ||
    (Array.isArray(value) &&
      value.every(
        (part) =>
          ['input_text', 'output_text'].includes(part?.type) &&
          typeof part.text === 'string',
      ))
  )
}

function allowedItem(item: any): boolean {
  switch (item?.type) {
    case 'message':
      return textContent(item.content)
    case 'function_call_output':
    case 'custom_tool_call_output':
      return textContent(item.output)
    case 'reasoning':
      return typeof item.encrypted_content === 'string'
    case 'function_call':
    case 'custom_tool_call':
      return typeof item.name === 'string'
    default:
      return false
  }
}

function localTool(tool: any): boolean {
  return ['function', 'custom'].includes(tool?.type)
}

function allowedTool(tool: any): boolean {
  return (
    localTool(tool) ||
    (tool?.type === 'namespace' &&
      Array.isArray(tool.tools) &&
      tool.tools.every(localTool))
  )
}

export function openaiResponses(
  { apiKey, model }: { apiKey: string; model: string },
  send: typeof fetch = fetch,
): GatewayOptions['upstream'] {
  codexArgs(model)
  if (typeof apiKey !== 'string' || !/^[\x21-\x7e]{1,1024}$/.test(apiKey))
    throw Error('Expected a provider API key')
  return async (data: any, signal) => {
    const {
      input,
      tools = [],
      instructions,
      parallel_tool_calls,
      reasoning,
    } = data
    if (
      data.model !== model ||
      !(
        typeof input === 'string' ||
        (Array.isArray(input) && input.every(allowedItem))
      ) ||
      !Array.isArray(tools) ||
      !tools.every(allowedTool)
    )
      return new Response(null, { status: 403 })
    const body = {
      model,
      input,
      tools,
      stream: true,
      store: false,
      max_output_tokens: 4096,
      instructions: typeof instructions === 'string' ? instructions : undefined,
      parallel_tool_calls:
        typeof parallel_tool_calls === 'boolean'
          ? parallel_tool_calls
          : undefined,
      reasoning: reasoning
        ? { effort: reasoning.effort, summary: reasoning.summary }
        : undefined,
      include: reasoning ? ['reasoning.encrypted_content'] : undefined,
    }
    return send('https://api.openai.com/v1/responses', {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: {
        Authorization: 'Bearer ' + apiKey,
        'Content-Type': 'application/json',
        Accept: 'text/event-stream',
      },
      body: JSON.stringify(body),
    })
  }
}
