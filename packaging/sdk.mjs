import { mkdirSync, cpSync, writeFileSync, readFileSync } from 'node:fs'
import { join, isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import { repo, runtime, checksums } from './portable.mjs'

export function packageSdk(target) {
  if (!isAbsolute(target)) throw new Error('SDK output must be absolute')
  mkdirSync(target)
  const write = (name, contents) =>
    writeFileSync(join(target, name), contents, { flag: 'wx' })
  const moduleText = (path, names) =>
    'const module={exports:{}}\n' +
    readFileSync(join(runtime, path), 'utf8') +
    '\nexport { ' +
    names +
    ' }\n'
  write(
    'core.mjs',
    moduleText(
      'packages/client-core/terminal.cjs',
      'mountTerminal, fontStack, keyEvent',
    ),
  )
  write(
    'wire.mjs',
    moduleText(
      'packages/protocol/wire.cjs',
      'VERSION, validateRequest, validateSnapshot, lineReader',
    ),
  )
  write(
    'index.mjs',
    "export * from './wire.mjs'\nexport * from './core.mjs'\nexport {projectClient} from './client.mjs'\n",
  )
  for (const name of ['client.mjs', 'element.mjs', 'frames.mjs'])
    cpSync(join(runtime, 'apps/web', name), join(target, name))
  write(
    'package.json',
    JSON.stringify(
      {
        name: '@potty/browser',
        version: '1.0.0-rc.1',
        type: 'module',
        private: true,
        license: 'MIT',
        exports: { '.': './index.mjs', './element': './element.mjs' },
      },
      null,
      2,
    ) + '\n',
  )
  cpSync(join(repo, 'LICENSE'), join(target, 'LICENSE'))
  cpSync(join(repo, 'packaging/SDK.md'), join(target, 'README.md'))
  return checksums(target)
}
if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  if (process.argv.length !== 3)
    throw new Error('Usage: package:sdk ABSOLUTE_NEW_DIRECTORY')
  console.log(JSON.stringify(packageSdk(process.argv[2])))
}
