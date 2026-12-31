import { buildSync, transformSync } from 'esbuild'
import {
  globSync,
  readFileSync,
  writeFileSync,
  renameSync,
  existsSync,
  mkdirSync,
  symlinkSync,
  readlinkSync,
} from 'node:fs'
import { pathToFileURL } from 'node:url'
import { join, relative, dirname } from 'node:path'
import ts from 'typescript6'
import { repo, runtime } from './portable.mjs'

// Keep the CLI and the dependency-free CI action on the same packer.
const nodePacker = 'packages/session/src/node/review.mjs'

// The plugin and the shared helpers loaded through require() must expose
// their values directly. Everything else ships as an ES module.
const commonJS = new Set([
  'packages/protocol/src/wire.ts',
  'packages/client-core/src/terminal.ts',
  'packages/sidecar/src/context.ts',
  'packages/sidecar/src/host.ts',
])
export function outputPath(file) {
  const cjs = commonJS.has(file) || file.startsWith('apps/obsidian/src/')
  return file.replace('/src/', '/').replace(/\.ts$/, cjs ? '.cjs' : '.mjs')
}

// esbuild lowers static imports to require() in CommonJS modules.
function moduleSpecifier(node) {
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node))
    return node.moduleSpecifier
  if (!ts.isCallExpression(node)) return
  const callee = node.expression
  if (
    callee.kind === ts.SyntaxKind.ImportKeyword ||
    (ts.isIdentifier(callee) && callee.text === 'require')
  )
    return node.arguments[0]
}

// Rewrite only module specifiers after stripping types,
// including lazy CLI imports. Worker URLs already name their shipped files.
function link(file, code) {
  const source = ts.createSourceFile(
    file,
    code,
    ts.ScriptTarget.Latest,
    false,
    ts.ScriptKind.JS,
  )
  const parts = []
  let start = 0
  function visit(node) {
    const spec = moduleSpecifier(node)
    if (
      spec &&
      ts.isStringLiteral(spec) &&
      spec.text.startsWith('.') &&
      (spec.text.endsWith('.ts') ||
        join(dirname(file), spec.text) === nodePacker)
    ) {
      const target = outputPath(join(dirname(file), spec.text))
      const path = relative(dirname(outputPath(file)), target)
      parts.push(
        code.slice(start, spec.getStart(source)),
        JSON.stringify(path.startsWith('.') ? path : './' + path),
      )
      start = spec.end
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
  return parts.join('') + code.slice(start)
}

export function emit(file, source) {
  const cjs = outputPath(file).endsWith('.cjs')
  // These modules are also embedded directly in the browser SDK, web client
  // and offline replay. Keep their internal helpers in the standalone file.
  if (
    [
      'packages/protocol/src/wire.ts',
      'apps/web/src/frames.ts',
      'packages/client-core/src/terminal.ts',
    ].includes(file)
  ) {
    return buildSync({
      stdin: {
        contents: source,
        sourcefile: file,
        resolveDir: join(repo, dirname(file)),
        loader: 'ts',
      },
      bundle: true,
      write: false,
      platform: 'browser',
      format: cjs ? 'cjs' : 'esm',
      target: 'es2022',
      charset: 'utf8',
      footer: cjs ? { js: 'module.exports = module.exports.default;' } : {},
    }).outputFiles[0].text
  }
  const { code } = transformSync(source, {
    sourcefile: file,
    loader: 'ts',
    target: 'es2022',
    charset: 'utf8',
    format: cjs ? 'cjs' : 'esm',
    footer: cjs ? 'module.exports = module.exports.default;' : '',
  })
  return link(file, code)
}

// devenv can start tests and type checking concurrently.
function write(file, code) {
  const output = join(runtime, file)
  mkdirSync(dirname(output), { recursive: true })
  if (existsSync(output) && readFileSync(output, 'utf8') === code) return
  const temp = output + '.' + process.pid + '.tmp'
  writeFileSync(temp, code, {
    flag: 'wx',
    mode: code.startsWith('#!') ? 0o755 : 0o644,
  })
  renameSync(temp, output)
}

function buildRuntime() {
  for (const file of [
    nodePacker,
    ...globSync('{packages,apps}/*/src/**/*.ts', { cwd: repo }),
  ]) {
    if (
      file === 'apps/obsidian/src/index.ts' ||
      file === 'packages/sidecar/src/index.ts' ||
      file.endsWith('.d.ts') ||
      file.endsWith('.test.ts') ||
      /\/(types|peer)\.ts$/.test(file)
    )
      continue
    write(outputPath(file), emit(file, readFileSync(join(repo, file), 'utf8')))
  }
  for (const file of ['apps/web/index.html', 'apps/web/app.css'])
    write(file, readFileSync(join(repo, file), 'utf8'))
  // Local execution needs the same pnpm dependencies as each workspace.
  // Portable packages copy only the explicit runtime file lists.
  for (const dir of [
    'packages/sidecar/node_modules',
    'packages/session/node_modules',
    'apps/desktop/dist',
  ]) {
    const dest = join(runtime, dir)
    const target = relative(dirname(dest), join(repo, dir))
    try {
      symlinkSync(target, dest, 'dir')
    } catch (error) {
      if (error.code !== 'EEXIST' || readlinkSync(dest) !== target) throw error
    }
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url)
  buildRuntime()
