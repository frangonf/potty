import {
  MAX_BUNDLE_BYTES,
  parseBundle,
} from '../../../packages/protocol/src/bundle.ts'
import { digest, filterPasses } from '../../../packages/protocol/src/files.ts'
import { readBounded } from './provider.ts'

type Settings = { POTTY_TOKEN?: string }
type Run = (
  script: Uint8Array,
  input: Uint8Array,
) => Promise<{ exitCode: number; stdout: Uint8Array }>

const encode = (value: string) => new TextEncoder().encode(value)
export function approval(url: string, body: string) {
  return digest(encode(url + '\n' + body))
}

export async function handle(request: Request, env: Settings, run: Run) {
  const url = new URL(request.url)
  if (
    request.method !== 'POST' ||
    url.protocol !== 'https:' ||
    url.pathname !== '/run' ||
    url.search
  )
    return new Response(null, { status: 404 })
  const key = env.POTTY_TOKEN
  const sent = request.headers.get('authorization')
  if (
    !key ||
    key.length < 32 ||
    !sent ||
    (await digest(encode(sent))) !== (await digest(encode('Bearer ' + key)))
  )
    return new Response(null, { status: 403 })
  let base
  try {
    const data = await readBounded(request.body, MAX_BUNDLE_BYTES)
    const body = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(data)
    if (
      request.headers.get('x-potty-approval') !==
      (await approval(request.url, body))
    )
      return new Response(null, { status: 403 })
    base = await parseBundle(body)
    if (base.recipe !== 'filter') return new Response(null, { status: 400 })
  } catch {
    return new Response(null, { status: 400 })
  }
  try {
    const result = await run(base.files[0]!.bytes, base.files[1]!.bytes)
    const outputSha256 = await digest(result.stdout)
    return Response.json(
      {
        target: 'cloudflare',
        base: base.id,
        matches:
          base.exitCode === result.exitCode &&
          base.outputSha256 === outputSha256,
        passed: filterPasses(base.files, result),
        exitCode: result.exitCode,
        outputSha256,
      },
      { headers: { 'cache-control': 'no-store' } },
    )
  } catch {
    return new Response(null, { status: 502 })
  }
}
