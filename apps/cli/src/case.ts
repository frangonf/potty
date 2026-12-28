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
} from '../../../packages/protocol/src/patch.ts'
import { verifyPatch } from '../../../packages/session/src/verify.ts'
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
  recipePaths,
  runtimeFiles,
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

async function run(files: WorkFile[]) {
  validateRecipe('filter', files)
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
    await vm.mount('/work', new WorkFiles(runtimeFiles('filter', files)), {
      readOnly: true,
    })
    return await executeRecipe(vm, 'filter')
  } finally {
    await vm.stop()
  }
}

async function main(args: string[]) {
  const [command, directory, output] = args
  if ((command === 'inspect' || command === 'verify') && directory && output) {
    const decode = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    const base = await parseBundle(
      decode.decode(read(directory, MAX_BUNDLE_BYTES)),
    )
    const patch = decode.decode(read(output, MAX_PATCH_BYTES))
    const script = parsePatch(base, patch)
    const approval = await digest(new TextEncoder().encode(patch))
    if (command === 'inspect' && args.length === 3) {
      const files = Object.fromEntries(
        base.files.map((f) => [f.path, decode.decode(f.bytes)]),
      )
      console.log(
        JSON.stringify(
          { base: base.id, files, proposedScript: script, approval },
          null,
          2,
        ),
      )
      return 0
    }
    if (
      command !== 'verify' ||
      args.length !== 5 ||
      args[3] !== '--approve' ||
      args[4] !== approval
    )
      throw Error(
        'Review with pnpm case inspect BUNDLE PATCH, then use verify BUNDLE PATCH --approve HASH.',
      )
    const proof = await verifyPatch(base, patch, run)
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
try {
  process.exitCode = await main(process.argv.slice(2))
} catch (e) {
  console.error(e.message)
  process.exitCode = 2
}
