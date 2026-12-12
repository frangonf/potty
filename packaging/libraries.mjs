import { build } from 'esbuild'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { repo } from './portable.mjs'
import ts from 'typescript'

for (const name of ['session', 'react']) {
  const root = join(repo, 'packages', name)
  await build({
    entryPoints: [join(root, 'index.mjs')],
    outfile: join(root, 'dist/index.mjs'),
    bundle: true,
    format: 'esm',
    platform: 'browser',
    external: ['react'],
  })
}
// Ship the canonical protocol types without a transitive workspace dependency.
const protocol = readFileSync(
  join(repo, 'packages/protocol/src/index.ts'),
  'utf8',
)
const source = ts.createSourceFile('index.ts', protocol, ts.ScriptTarget.Latest)
writeFileSync(
  join(repo, 'packages/session/dist/protocol.d.mts'),
  source.statements
    .filter(ts.isTypeAliasDeclaration)
    .map((node) => node.getText(source))
    .join('\n') + '\n',
)
