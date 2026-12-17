import test from 'node:test'
import assert from 'node:assert/strict'
import { emit, outputPath } from '../packaging/emit.mjs'

test('the build selects the module format and preserves direct CommonJS exports', async () => {
  const wire = 'packages/protocol/src/wire.ts'
  assert.equal(outputPath(wire), 'packages/protocol/wire.cjs')
  assert.equal(
    outputPath('apps/obsidian/src/plugin.ts'),
    'apps/obsidian/plugin.cjs',
  )
  const target = { exports: {} }
  new Function(
    'module',
    emit(wire, 'const version: number = 6; export default { version }'),
  )(target)
  assert.deepEqual(target.exports, { version: 6 })
  const esm = emit('apps/web/src/client.ts', 'export const version: number = 6')
  assert.equal(
    (await import('data:text/javascript,' + encodeURIComponent(esm))).version,
    6,
  )
})

test('static and dynamic imports follow output paths while URLs and data stay intact', () => {
  const code = emit(
    'apps/cli/src/potty.ts',
    `
    import wire from '../../../packages/protocol/src/wire.ts'
    export { run } from './tty.ts'
    export const load = () => import('../../web/src/server.ts')
    export const data = './tty.ts'
    export const url = new URL('./worker.mjs', import.meta.url)
    console.log(wire)
  `,
  )
  assert.ok(code.includes('../../packages/protocol/wire.cjs'))
  assert.ok(code.includes('./tty.mjs'))
  assert.ok(code.includes('../web/server.mjs'))
  assert.ok(code.includes('./tty.ts'))
  assert.ok(code.includes('./worker.mjs'))
})

test('the CLI keeps its interpreter on the first line', () => {
  const script = emit(
    'apps/cli/src/potty.ts',
    '#!/usr/bin/env node\nexport const version:number=6',
  )
  assert.ok(script.startsWith('#!/usr/bin/env node\n'))
})

test('private entries load the built host and manager next to their worker files', async () => {
  const sidecar = await import('../packages/sidecar/src/index.ts')
  const obsidian = await import('../apps/obsidian/src/index.ts')
  const built = (file: string) =>
    import(new URL('../dist/runtime/' + file, import.meta.url).href)
  assert.equal(
    sidecar.connectProject,
    (await built('packages/sidecar/host.cjs')).default.connectProject,
  )
  assert.equal(
    sidecar.startManager,
    (await built('packages/sidecar/manager.mjs')).startManager,
  )
  assert.equal(
    obsidian.createPlugin,
    (await built('apps/obsidian/plugin.cjs')).default,
  )
})
