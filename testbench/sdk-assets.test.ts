import assert from 'node:assert/strict'
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { pathToFileURL } from 'node:url'

const files = [
  'worker.mjs',
  'ghostty.wasm',
  'unkernel.wasm',
  'ghostty-LICENSE',
  'ghostty-THIRD_PARTY_NOTICES.md',
  'unkernel-LICENSE',
  'unkernel-LICENSE-MIT',
  'unkernel-THIRD-PARTY.md',
  'hashes-LICENSE',
  'fflate-LICENSE',
  'SOURCES.txt',
]

// pnpm test only builds the runtime. Exercise the published exports in an
// independent consumer with small binary fixtures standing in for SDK assets.
async function consumer(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), 'potty-assets-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const pkg = join(root, 'node_modules/@potty/session')
  const assets = join(pkg, 'dist/guest')
  await mkdir(assets, { recursive: true })
  const source = new URL('../packages/session/', import.meta.url)
  const manifest = JSON.parse(
    await readFile(new URL('package.json', source), 'utf8'),
  )
  manifest.exports = manifest.publishConfig.exports
  assert.ok(manifest.exports['./assets'], 'Missing packed asset installer')
  await writeFile(join(pkg, 'package.json'), JSON.stringify(manifest))
  for (const name of ['assets.mjs', 'assets.d.mts'])
    await copyFile(new URL('src/' + name, source), join(pkg, 'dist', name))
  for (const [i, name] of files.entries())
    await writeFile(join(assets, name), Uint8Array.of(i, 0, 0xff))
  const entry = join(root, 'consumer.mjs')
  await writeFile(
    entry,
    "export { copyGuestAssets } from '@potty/session/assets'",
  )
  const { copyGuestAssets } = (await import(
    pathToFileURL(entry).href
  )) as typeof import('../packages/session/src/assets.mjs')
  return { copyGuestAssets, assets, destination: join(root, 'public assets') }
}

test('a relocated SDK installs only the worker, WASM and matching notices byte-for-byte', async (t) => {
  const { assets, destination, copyGuestAssets } = await consumer(t)
  await writeFile(join(assets, 'unrelated.txt'), 'extra')
  await symlink(assets, join(assets, 'loop'))
  await copyGuestAssets(destination)
  assert.deepEqual((await readdir(destination)).sort(), files.toSorted())
  for (const name of files)
    assert.deepEqual(
      await readFile(join(destination, name)),
      await readFile(join(assets, name)),
    )
})

test('only one installer can claim a new directory and existing paths stay untouched', async (t) => {
  const { destination, copyGuestAssets } = await consumer(t)
  const attempts = await Promise.allSettled([
    copyGuestAssets(destination),
    copyGuestAssets(destination),
  ])
  assert.equal(attempts.filter((a) => a.status === 'fulfilled').length, 1)
  const worker = join(destination, 'worker.mjs')
  await writeFile(worker, 'keep')
  const link = destination + '-link'
  await symlink(destination, link)
  for (const path of [destination, worker, link])
    await assert.rejects(copyGuestAssets(path), { code: 'EEXIST' })
  assert.equal(await readFile(worker, 'utf8'), 'keep')
})

test('a missing or linked package asset cannot create a partial installation', async (t) => {
  const { assets, destination, copyGuestAssets } = await consumer(t)
  const notice = join(assets, 'SOURCES.txt')
  const outside = assets + '-notice'
  await rename(notice, outside)
  await assert.rejects(copyGuestAssets(destination))
  await symlink(outside, notice)
  await assert.rejects(copyGuestAssets(destination))
  await assert.rejects(readdir(destination), { code: 'ENOENT' })
})

test('installation uses an existing parent and never follows a linked guest directory', async (t) => {
  const { assets, destination, copyGuestAssets } = await consumer(t)
  await assert.rejects(copyGuestAssets(join(destination, 'nested')), {
    code: 'ENOENT',
  })
  await rename(assets, assets + '-elsewhere')
  await symlink(assets + '-elsewhere', assets)
  await assert.rejects(copyGuestAssets(destination), /Invalid guest assets/)
  await assert.rejects(readdir(destination), { code: 'ENOENT' })
})
