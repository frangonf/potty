// Import the tarballs from a consumer outside the monorepo. Only Unkernel
// and type dependencies come from the pinned install. No registry or live tenant is used.
import { execFileSync } from 'node:child_process'
import {
  copyFileSync,
  statSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildSync } from 'esbuild'
import { repo } from '../packaging/portable.mjs'
import assert from 'node:assert/strict'

const root = mkdtempSync(join(tmpdir(), 'potty-netbird-consumer-'))
try {
  const modules = join(root, 'node_modules')
  const packages = [
    'netbird',
    'unkernel-netbird',
    'session',
    'react',
    'network',
  ]
  execFileSync(
    'pnpm',
    [
      ...packages.flatMap((name) => ['--filter', '@potty/' + name]),
      'pack',
      '--pack-destination',
      root,
    ],
    { cwd: repo },
  )
  for (const name of packages) {
    const pkg = join(modules, '@potty', name)
    const { version } = JSON.parse(
      readFileSync(join(repo, 'packages', name, 'package.json'), 'utf8'),
    )
    mkdirSync(pkg, { recursive: true })
    execFileSync('tar', [
      '-xzf',
      join(root, 'potty-' + name + '-' + version + '.tgz'),
      '--strip-components=1',
      '-C',
      pkg,
    ])
    const manifest = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
    assert.equal(manifest.private, true)
    const source = JSON.parse(
      readFileSync(join(repo, 'packages', name, 'package.json'), 'utf8'),
    )
    assert.deepEqual(manifest.exports, source.publishConfig.exports)
    for (const entry of Object.values<{ types: string; import: string }>(
      manifest.exports,
    )) {
      for (const file of [entry.types, entry.import])
        assert.ok(statSync(join(pkg, file)).isFile())
    }
    assert.ok(
      !JSON.stringify(manifest.dependencies ?? {}).includes('workspace:'),
    )
  }
  symlinkSync(
    join(repo, 'node_modules/unkernel'),
    join(modules, 'unkernel'),
    'dir',
  )
  mkdirSync(join(modules, '@types'))
  for (const name of ['node', 'react']) {
    symlinkSync(
      join(repo, 'node_modules/@types', name),
      join(modules, '@types', name),
      'dir',
    )
  }
  const contracts = join(root, 'contracts.mts')
  copyFileSync(join(repo, 'testbench/contracts/sdk.ts'), contracts)
  const example = join(root, 'consumer.mts')
  writeFileSync(
    example,
    `
 import {createNetbird, type NetbirdStatus} from '@potty/netbird'
 import {netbirdBackend,publishGuest} from '@potty/unkernel-netbird'
 import {createGuest} from '@potty/session/guest'
 import type {createKernel,NetBackend} from 'unkernel/web'
 export async function standalone(assets:string,setupKey:string,vm:Awaited<ReturnType<typeof createKernel>>) {
   const peer=createNetbird({assets,setupKey,listenPorts:[8081]})
   await peer.connect()
   const net:NetBackend=netbirdBackend(peer)
   const listener=await publishGuest(peer,vm,{port:8081,guestPort:3000})
   await listener.close()
   await peer.close()
   return net
 }
 export async function guest(assets:string,setupKey:string,update:(s:NetbirdStatus|null)=>void){
   const g=await createGuest({assets,netbird:{setupKey}})
   const off=g.onNetbirdStatus?.(update)
   off?.()
   await g.dispose()
 }
 export {createNetbird,netbirdBackend}
 export {forgetIdentity} from '@potty/netbird'
 `,
  )
  execFileSync(
    join(repo, 'node_modules/.bin/tsc'),
    [
      '--strict',
      '--noEmit',
      '--module',
      'nodenext',
      '--target',
      'es2022',
      example,
      contracts,
    ],
    { cwd: root, stdio: 'inherit' },
  )
  // Browser entries must also typecheck in a worker without DOM types.
  const session = JSON.parse(
    readFileSync(join(modules, '@potty/session/package.json'), 'utf8'),
  )
  const entries = Object.entries<{ browser?: null }>(session.exports)
    .filter(([, entry]) => entry.browser !== null)
    .map(([name]) => '@potty/session' + name.slice(1))
  assert.ok(entries.length > 1)
  const browser = join(root, 'browser.mts')
  writeFileSync(
    browser,
    entries.map((name) => `export type {} from '${name}'\n`).join(''),
  )
  for (const lib of ['dom', 'webworker'])
    execFileSync(
      join(repo, 'node_modules/.bin/tsc'),
      [
        ...['--strict', '--noEmit', '--module', 'nodenext'],
        ...['--target', 'es2024', '--types', '', '--lib', 'es2024,' + lib],
        browser,
      ],
      { cwd: root, stdio: 'inherit' },
    )
  // The graphics entry runs only in a worker. Its declarations must not need
  // DOM or Node types, which the contracts above always have available.
  const worker = join(root, 'worker.mts')
  writeFileSync(
    worker,
    `
 import {openFramebuffer, type Framebuffer} from '@potty/session/experimental/graphics'
 // @ts-expect-error A page global would hide a DOM dependency in the entry.
 void document
 export const open=(signal:AbortSignal):Promise<Framebuffer>=>openFramebuffer({
   size:{width:640,height:360},argv:['/usr/bin/app'],signal,
 })
 `,
  )
  execFileSync(
    join(repo, 'node_modules/.bin/tsc'),
    [
      '--strict',
      '--noEmit',
      '--module',
      'nodenext',
      '--target',
      'es2024',
      '--lib',
      'es2024,webworker',
      worker,
    ],
    { cwd: root, stdio: 'inherit' },
  )
  console.log('Packed SDK type contracts passed')
  if (!process.argv.includes('--types-only')) {
    buildSync({
      entryPoints: [example],
      bundle: true,
      format: 'esm',
      platform: 'browser',
      outfile: join(root, 'consumer.mjs'),
    })
    execFileSync(
      process.execPath,
      [join(repo, 'testbench/netbird-smoke.ts'), '--consumer', root],
      { cwd: root, stdio: 'inherit' },
    )
    console.log('NetBird packed SDK, adapter and session consumer passed')
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
