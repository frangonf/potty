import { createReadStream } from 'node:fs'
import { Readable } from 'node:stream'
import {
  MAX_BUNDLE_BYTES,
  parseBundle,
} from '../../packages/protocol/src/bundle.ts'
import { MAX_PATCH_BYTES } from '../../packages/protocol/src/patch.ts'
import { parseProposal } from './src/withheld.ts'
import { approval } from './src/api.ts'
import { readBounded } from './src/provider.ts'

export async function prepare(endpoint, body) {
  const url = new URL(endpoint)
  const verifying = url.pathname === '/verify'
  if (
    endpoint !== url.origin + (verifying ? '/verify' : '/run') ||
    url.protocol !== 'https:'
  )
    throw Error('Use an exact HTTPS /run or /verify endpoint.')
  const { base, ...details } = verifying
    ? await parseProposal(body)
    : { base: await parseBundle(body) }
  if (base.recipe !== 'filter') throw Error('Expected a shell filter.')
  const files = Object.fromEntries(
    base.files.map((f) => [f.path, new TextDecoder().decode(f.bytes)]),
  )
  return {
    endpoint,
    base: base.id,
    files,
    ...details,
    approval: await approval(endpoint, body),
  }
}

async function readFile(file, limit) {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(
    await readBounded(Readable.toWeb(createReadStream(file)), limit),
  )
}

async function main(args) {
  const [endpoint, bundleFile] = args
  const verifying = endpoint?.endsWith('/verify')
  const count = verifying ? 3 : 2
  const [flag, hash] = args.slice(count)
  if (!(
    args.length === count ||
    (args.length === count + 2 && flag === '--approve')
  ))
    throw Error(
      'Usage: node client.mjs ENDPOINT BUNDLE [PATCH] [--approve HASH]',
    )
  const bundle = await readFile(bundleFile, MAX_BUNDLE_BYTES)
  const body = verifying
    ? JSON.stringify({
        bundle,
        patch: await readFile(args[2], MAX_PATCH_BYTES),
      })
    : bundle
  const preview = await prepare(endpoint, body)
  if (!flag) return console.log(JSON.stringify(preview, null, 2))
  if (preview.approval !== hash)
    throw Error('Changed destination or inputs. Review again.')
  if (process.stdin.isTTY) throw Error('Pipe the Worker secret on stdin.')
  const token = new TextDecoder()
    .decode(await readBounded(Readable.toWeb(process.stdin), 512))
    .trim()
  if (token.length < 32) throw Error('Missing Worker secret.')
  const response = await fetch(endpoint, {
    method: 'POST',
    redirect: 'error',
    headers: {
      authorization: 'Bearer ' + token,
      'x-potty-approval': hash,
      'content-type': 'application/json',
    },
    body,
    signal: AbortSignal.timeout(verifying ? 120000 : 60000),
  })
  if (response.status === 422)
    throw Error('A script exceeded the 64 KiB output limit.')
  if (!response.ok)
    throw Error(
      'Verifier returned ' + response.status + '. No automatic retry.',
    )
  const result = JSON.parse(
    new TextDecoder().decode(await readBounded(response.body, 4096)),
  )
  if (
    result.base !== preview.base ||
    result.target !== 'cloudflare' ||
    result.patchSha256 !== preview.patchSha256
  )
    throw Error('Unexpected verification reply.')
  console.log(JSON.stringify(result))
  if (result.matches !== true || (verifying && result.passed !== true))
    process.exitCode = 1
}

if (import.meta.main)
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message)
    process.exitCode = 2
  })
