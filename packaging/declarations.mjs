import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import ts from 'typescript6'
import { repo } from './portable.mjs'

// Declarations sit next to the packed ES modules. No source path or private
// workspace dependency should be needed to resolve a public signature.
function localImports(context) {
  function visit(node) {
    if (
      ts.isStringLiteral(node) &&
      node.parent &&
      (ts.isImportDeclaration(node.parent) ||
        ts.isExportDeclaration(node.parent))
    ) {
      const specifier = node.text
      if (specifier.startsWith('.')) {
        const path = specifier
          .replace('../types.mjs', './types.mjs')
          .replace('../dist/', './')
          .replace(/\.ts$/, '.mjs')
        if (!/^\.\/[\w-]+\.mjs$/.test(path))
          throw Error('Non-local SDK dependency: ' + specifier)
        return context.factory.createStringLiteral(path)
      }
    }
    return ts.visitEachChild(node, visit, context)
  }
  return (node) => ts.visitNode(node, visit)
}

export function declarations() {
  const netbird = join(repo, 'packages/netbird')
  mkdirSync(join(netbird, 'dist'), { recursive: true })
  cpSync(join(netbird, 'types.d.mts'), join(netbird, 'dist/types.d.mts'))
  for (const [name, modules] of Object.entries({
    session: [
      'index',
      'guest',
      'agent',
      'terminal',
      'review-types',
      'review-disk-plan',
      'review-prepare',
      'review-egress',
      'framebuffer',
      'environment',
      'capabilities',
      'review-files',
      'preview',
      'composition',
      'peer-service',
    ],
    react: ['index', 'preview'],
    network: [
      'index',
      'server',
      'connect',
      'connect-proxy',
      'connect-private',
      'review-gateway',
    ],
    netbird: ['index', 'errors'],
    'unkernel-netbird': ['index', 'publish'],
  })) {
    const root = join(repo, 'packages', name)
    mkdirSync(join(root, 'dist'), { recursive: true })
    for (const entry of modules) {
      const fileName = join(root, 'src', entry + '.ts')
      const result = ts.transpileDeclaration(readFileSync(fileName, 'utf8'), {
        fileName,
        compilerOptions: {
          target: ts.ScriptTarget.ES2022,
          allowImportingTsExtensions: true,
        },
        transformers: { afterDeclarations: [localImports] },
      })
      if (result.diagnostics?.length)
        throw Error(
          ts.formatDiagnostics(result.diagnostics, ts.createCompilerHost({})),
        )
      writeFileSync(join(root, 'dist', entry + '.d.mts'), result.outputText)
    }
  }
}
