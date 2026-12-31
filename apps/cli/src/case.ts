// Source-tree CLI for CI. The portable host executable ships no Linux image.
import {
  constants,
  closeSync,
  fstatSync,
  lstatSync,
  openSync,
  readFileSync,
  realpathSync,
  readSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import {
  parsePatch,
  MAX_PATCH_BYTES,
  withScript,
} from '../../../packages/protocol/src/patch.ts'
import { verifyPatch } from '../../../packages/session/src/verify.ts'
import { prepareWithheld } from '../../../packages/session/src/withheld.ts'
import { createKernel } from 'unkernel/web'
import {
  createBundle,
  MAX_BUNDLE_BYTES,
  parseBundle,
} from '../../../packages/protocol/src/bundle.ts'
import {
  digest,
  filterPasses,
  GUEST_BUILD,
  MAX_RECIPE_BYTES,
  MAX_WORK_BYTES,
  recipePaths,
  validateRecipe,
  type WorkFile,
} from '../../../packages/protocol/src/files.ts'
import {
  executeRecipe,
  WorkFiles,
} from '../../../packages/session/src/work-files.ts'

function read(file: string, limit: number) {
  const fd = openSync(
    file,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || stat.size > limit)
      throw Error('Expected a bounded regular file.')
    const data = new Uint8Array(stat.size)
    let offset = 0
    while (offset < data.length) {
      const n = readSync(fd, data, offset, data.length - offset, null)
      if (!n) throw Error('File changed during capture.')
      offset += n
    }
    if (fstatSync(fd).size !== stat.size)
      throw Error('File changed during capture.')
    return data
  } finally {
    closeSync(fd)
  }
}

// The only bytes a filter guest receives are its script and its own input.
async function runGuest(script: Uint8Array, input: Uint8Array) {
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  if ((await digest(kernel)) !== GUEST_BUILD)
    throw Error('Incompatible guest image.')
  const vm = await createKernel({
    kernel,
    worker: false,
    cpus: 1,
    memoryMiB: 384,
  })
  try {
    if (vm.stats().net !== undefined) throw Error('Expected an offline guest.')
    await vm.mount(
      '/work',
      new WorkFiles([
        { path: 'filter.sh', bytes: script },
        { path: 'input.txt', bytes: input },
      ]),
      { readOnly: true },
    )
    return await executeRecipe(vm, 'filter')
  } finally {
    await vm.stop()
  }
}

function run(files: WorkFile[]) {
  validateRecipe('filter', files)
  return runGuest(files[0]!.bytes, files[1]!.bytes)
}

const target = 'offline-withheld'
const encode = (text: string) => new TextEncoder().encode(text)
const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

async function selectSuite(
  path: string | undefined,
  base: Awaited<ReturnType<typeof parseBundle>>,
  script: string,
  patchSha256: string,
) {
  if (!path) throw Error('Expected --suite FILE.')
  // Capture once. Reject duplicate keys and hidden fields, and bind the
  // approval to these exact bytes without exposing case-specific digests.
  const text = decode.decode(read(path, MAX_WORK_BYTES))
  const suite = JSON.parse(text)
  if (JSON.stringify(suite) !== text || Object.keys(suite).length !== 2)
    throw Error('Invalid suite.')
  const check = prepareWithheld(base.id, withScript(base, script), suite)
  const approval = await digest(
    encode(JSON.stringify([target, 1, base.id, patchSha256, text])),
  )
  return { approval, check }
}

async function main(args: string[]) {
  const [command, directory, output] = args
  if ((command === 'inspect' || command === 'verify') && directory && output) {
    const base = await parseBundle(
      decode.decode(read(directory, MAX_BUNDLE_BYTES)),
    )
    const patch = decode.decode(read(output, MAX_PATCH_BYTES))
    const script = parsePatch(base, patch)
    const patchSha256 = await digest(encode(patch))
    const suite =
      args[3] === '--suite'
        ? await selectSuite(args[4], base, script, patchSha256)
        : undefined
    const end = suite ? 5 : 3
    const approval = suite?.approval ?? patchSha256
    if (command === 'inspect' && args.length === end) {
      const files = Object.fromEntries(
        base.files.map((f) => [f.path, decode.decode(f.bytes)]),
      )
      console.log(
        JSON.stringify(
          {
            base: base.id,
            files,
            proposedScript: script,
            ...(suite ? { target } : {}),
            approval,
          },
          null,
          2,
        ),
      )
      return 0
    }
    if (
      command !== 'verify' ||
      args.length !== end + 2 ||
      args[end] !== '--approve' ||
      args[end + 1] !== approval
    )
      throw Error(
        'Review with pnpm case inspect BUNDLE PATCH, then use verify BUNDLE PATCH --approve HASH.',
      )
    const proof = await verifyPatch(base, patch, run)
    if (suite) {
      const publicPassed = proof.passed
      const passed = publicPassed && (await suite.check(runGuest))
      console.log(
        JSON.stringify({
          target,
          base: base.id,
          patchSha256,
          approval,
          publicPassed,
          passed,
        }),
      )
      return passed ? 0 : 1
    }
    console.log(JSON.stringify(proof))
    return proof.passed ? 0 : 1
  }
  if (command !== 'capture' || !directory || !output || args.length !== 3)
    throw Error('Usage: pnpm case capture TRUSTED_DIRECTORY NEW_BUNDLE.json')
  if (!lstatSync(directory).isDirectory()) throw Error('Expected a directory.')
  if (lstatSync(output, { throwIfNoEntry: false }))
    throw Error('Output already exists.')
  const root = realpathSync.native(directory)
  const files = recipePaths('filter').map((path) => ({
    path,
    bytes: read(join(root, path), MAX_RECIPE_BYTES),
  }))
  const result = await run(files)
  const text = await createBundle('filter', files, result)
  const { id } = await parseBundle(text)
  writeFileSync(output, text, { flag: 'wx', mode: 0o600 })
  const passed = filterPasses(files, result)
  console.log(
    JSON.stringify({
      id,
      check: passed ? 'passed' : 'failed',
      exitCode: result.exitCode,
    }),
  )
  return passed ? 0 : 1
}
const args = process.argv.slice(2)
try {
  process.exitCode = await main(args)
} catch (e) {
  // Parser errors can include the suite path or fragments of private JSON.
  // Guest errors may contain private stdout or stderr. Never echo either.
  console.error(
    args.includes('--suite')
      ? 'Offline suite check unavailable. Inspect BUNDLE PATCH --suite FILE, then verify with the matching --approve HASH.'
      : e.message,
  )
  process.exitCode = 2
}
