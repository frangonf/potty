// Exercise the actual publication exports and declarations without installing
// the workspace dependencies into the consumer. Requires a built SDK.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const root = mkdtempSync(join(tmpdir(), 'potty-build-consumer-'))
const env = {
  HOME: root,
  TMPDIR: root,
  PATH: process.env.PATH,
  LANG: 'C.UTF-8',
  npm_config_offline: 'true',
}
const opts = { cwd: root, env, encoding: 'utf8' as const, timeout: 60000 }
function write(file: string, text: string) {
  writeFileSync(join(root, file), text, { flag: 'wx' })
}
try {
  execFileSync(
    'pnpm',
    ['--filter', '@potty/session', 'pack', '--pack-destination', root],
    { env, timeout: 60000 },
  )
  const archive = readdirSync(root).find((name) => name.endsWith('.tgz'))
  assert(archive)
  const pkg = join(root, 'node_modules/@potty/session')
  mkdirSync(pkg, { recursive: true })
  execFileSync(
    'tar',
    ['-xzf', archive, '--strip-components=1', '-C', pkg],
    opts,
  )
  const metadata = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'))
  assert.equal(metadata.private, true)
  assert.deepEqual(metadata.exports['./build'], {
    types: './dist/build.d.mts',
    browser: null,
    import: './dist/build.mjs',
  })
  write('package.json', JSON.stringify({ type: 'module', private: true }))
  write(
    'tsconfig.json',
    JSON.stringify({
      files: ['consumer.ts'],
      compilerOptions: {
        strict: true,
        noEmit: true,
        lib: ['ES2024'],
        types: [],
        module: 'NodeNext',
        target: 'ES2024',
      },
    }),
  )
  write(
    'consumer.ts',
    `
    import {
      packReview, inspectReview, reviewMetadata, buildDiskPlan, buildReviewWarm, splitReviewWarm, buildReviewLayer,
      type ReviewDisk,type ReviewMetadata,type ReviewProfile,
    } from '@potty/session/build'

    export function compile(source:string, image:Uint8Array, profile:ReviewProfile){
      const bytes: Uint8Array<ArrayBuffer> = packReview(source)
      const info = inspectReview(bytes)
      const disk: ReviewDisk = buildDiskPlan(image, '/runtime/guest.erofs', profile)
      const pack = buildReviewWarm(image,disk,undefined,512)
      const split = pack && splitReviewWarm(disk,pack)
      if (pack) disk.template = pack.template
      return { bytes, info, disk,pack,split }
    }
    export { splitReviewWarm, buildReviewWarm }
    export function segmented(image:Uint8Array,profile:ReviewProfile){
      const disk = buildDiskPlan(image, '/runtime/guest.erofs', profile)
      const pack = buildReviewWarm(image,disk)
      if (!pack) throw Error()
      const {segments,files} = splitReviewWarm(disk,pack)
      disk.segments = segments
      return {disk,files,pack}
    }
    export function layer(id:string, metadata:unknown, bytes:Uint8Array) {
      const checked: ReviewMetadata = reviewMetadata(metadata)
      return buildReviewLayer(id,checked,bytes)
    }
  `,
  )
  execFileSync(
    resolve('node_modules/.bin/tsc'),
    ['--project', 'tsconfig.json'],
    { ...opts, stdio: 'inherit' },
  )
  mkdirSync(join(root, 'fixture/dist'), { recursive: true })
  mkdirSync(join(root, 'fixture/server'))
  write(
    'fixture/app.json',
    JSON.stringify({
      argv: ['/usr/local/bin/node', 'index.mjs'],
      port: 3000,
      backend: ['/api'],
    }),
  )
  write('fixture/dist/index.html', '<!doctype html><title>Synthetic</title>')
  write('fixture/server/index.mjs', 'throw Error("project code must not run")')
  write('fixture/server/seed.db', 'x'.repeat(8192))
  write(
    'run.mjs',
    `
    import assert from 'node:assert/strict'
    import { hash } from 'node:crypto'
    import { symlinkSync } from 'node:fs'
    import { registerHooks } from 'node:module'

    // Reject even ambient resolution from an ancestor's node_modules.
    const expected = new URL('./node_modules/@potty/session/dist/build.mjs',import.meta.url).href
    registerHooks({ resolve(specifier,context,next) {
      if(specifier.startsWith('node:')||specifier==='./consumer.ts')return next(specifier,context)
      assert.equal(specifier,'@potty/session/build')
      const resolved=next(specifier,context)
      assert.equal(resolved.url,expected)
      return resolved
    }})
    const { compile, layer, segmented, splitReviewWarm, buildReviewWarm }=await import('./consumer.ts')
    const image=new Uint8Array(8192)
    image.fill(77,4096)
    const profile={sha256:hash('sha256',image),bytes:image.length,ranges:[[4096,4096]]}
    const {bytes,info,disk,pack}=compile('fixture',image,profile)
    assert.deepEqual(compile('fixture',image,profile).bytes,bytes)
    assert.deepEqual(info,{version:1,runtime:'node',services:['app']})
    assert.equal(disk.sha256,profile.sha256)
    assert.equal(disk.template.memoryMiB,512)
    assert.equal(disk.template.sha256,hash('sha256',image.subarray(4096)))
    assert.equal(Buffer.compare(pack.bytes,image.subarray(4096)),0)
    const multi = new Uint8Array(2*524288)
    multi.fill(77,524288)
    const result = segmented(multi, {bytes:multi.length,sha256:hash('sha256',multi), ranges:[[524288,524288],[0,524288]]})
    assert.equal(result.files.length,2)
    assert.equal(result.disk.segments.parts.length,2)
    for(const [i,file] of result.files.entries()) {
      assert.equal(file.url,'/'+hash('sha256',file.bytes)+'.pack')
      assert.equal(file.url,result.disk.segments.parts[i].url)
      assert.equal(file.bytes[0], i===0 ? 77 : 0)
    }
    const clean = {...disk,template:undefined}
    assert.throws(()=>splitReviewWarm(disk,pack))
    assert.throws(()=>splitReviewWarm({...clean,url:'//outside.invalid'},pack))
    assert.throws(()=>splitReviewWarm(clean,{...pack,template:{...pack.template,kernel:'a'.repeat(64)}}))
    assert.throws(()=>splitReviewWarm(clean,{...pack,template:{...pack.template,memoryMiB:0}}))
    assert.throws(()=>splitReviewWarm(clean,{...pack,bytes:new Uint8Array(4096)}))
    assert.throws(()=>buildReviewWarm(multi,result.disk))
    assert.throws(()=>splitReviewWarm(result.disk,result.pack))
    const metadata={version:1,repository:'test/project',pr:7,sha:'a'.repeat(40),
      digest:hash('sha256',bytes),bytes:bytes.length,expiresAt:Date.now()+60000,visibility:'public'}
    const id=hash('sha256',JSON.stringify(metadata))
    assert.equal(layer(id,metadata,bytes).length,80)
    assert.equal(layer(id,{...metadata,visibility:'private'},bytes),undefined)
    assert.throws(()=>compile('fixture',image,{...profile,ranges:[[0,Infinity]]}))
    symlinkSync('index.mjs','fixture/server/link')
    assert.throws(()=>compile('fixture',image,profile))
  `,
  )
  execFileSync(process.execPath, ['run.mjs'], { ...opts, stdio: 'inherit' })
  const entry = join(pkg, 'dist/build.mjs')
  assert.equal(
    execFileSync(process.execPath, [entry, 'inspect', 'absent.bin'], opts),
    '',
  )
  assert(!readFileSync(entry, 'utf8').includes('Use pack <CI directory>'))
  execFileSync(
    process.execPath,
    [
      '--conditions=browser',
      '--input-type=module',
      '-e',
      `
    import assert from 'node:assert/strict'
    await assert.rejects(import('@potty/session/build'),{code:'ERR_PACKAGE_PATH_NOT_EXPORTED'})
  `,
    ],
    { ...opts, stdio: 'inherit' },
  )
  console.log(
    'Packed Node build entry passed standalone TypeScript, artifact, disk, pack, layer, CLI and browser exclusion checks.',
  )
} finally {
  rmSync(root, { recursive: true, force: true })
}
