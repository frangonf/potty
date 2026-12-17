/** @param {string} model */
export function codexArgs(model) {
  if (
    typeof model !== 'string' ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,95}$/.test(model)
  )
    throw Error('Invalid model identifier')
  return [
    '-c',
    'model_provider="potty"',
    '-c',
    'model_providers.potty={name="Potty",base_url="http://127.0.0.1:8123/v1",wire_api="responses",supports_websockets=false,request_max_retries=0,stream_max_retries=0}',
    '-c',
    'web_search="disabled"',
    '-m',
    model,
  ]
}
