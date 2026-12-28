// Optional, private WASM assets. Use upstream's pinned go.mod, replacements
// and checksums without vendoring a fork or a prebuilt VPN binary.
import { buildSync } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { repo } from './portable.mjs'
import { goNotices, rejectCopyleftImports } from './go-notices.mjs'

// NetBird v0.86.0. The WASM peer and the loopback relay use the same source.
const revision = '238c80ebf915cd3492dd06eac0d2db18592d8590'
const src = join(repo, 'packages/netbird')
const dest = join(repo, 'dist/netbird-assets')
const root = mkdtempSync(join(tmpdir(), 'potty-netbird-'))
const environment = {
  ...process.env,
  GIT_TERMINAL_PROMPT: '0',
  GOWORK: 'off',
  GOTOOLCHAIN: 'local',
}
const run = (bin, ...args) =>
  execFileSync(bin, args, {
    cwd: root,
    env: {
      ...environment,
      GOOS: 'js',
      GOARCH: 'wasm',
      // Nix on Linux can enable host cgo, which drops the JS os/user stubs.
      CGO_ENABLED: '0',
    },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
  }).trim()
const flags = [
  'build',
  '-trimpath',
  '-mod=readonly',
  '-buildvcs=false',
  '-ldflags=-s -w',
  '-o',
]
function compile(out, provider) {
  mkdirSync(out, { recursive: true })
  cpSync(provider, join(root, 'peer.go'))
  const binary = join(out, 'netbird.wasm')
  run('go', ...flags, binary, 'main.go', 'peer.go')
  const digest = createHash('sha256')
    .update(readFileSync(binary))
    .digest('base64')
  writeFileSync(
    join(out, 'netbird.mjs'),
    readFileSync(
      join(repo, 'dist/runtime/packages/netbird/loader.mjs'),
      'utf8',
    ).replace('NETBIRD_DIGEST', digest),
  )
  buildSync({
    entryPoints: [join(repo, 'dist/runtime/packages/netbird/runtime.mjs')],
    outfile: join(out, 'netbird-worker.mjs'),
    bundle: true,
    format: 'esm',
    external: ['./netbird.mjs'],
  })
  cpSync(
    join(run('go', 'env', 'GOROOT'), 'lib/wasm/wasm_exec.js'),
    join(out, 'wasm_exec.mjs'),
  )
}

try {
  const version = run('go', 'env', 'GOVERSION')
  if (version !== 'go1.26.12') throw Error('Use Go 1.26.12 from devenv')
  run('git', 'init', '-q')
  run(
    'git',
    'fetch',
    '--quiet',
    '--depth=1',
    'https://github.com/netbirdio/netbird.git',
    revision,
  )
  run('git', 'checkout', '--quiet', '--detach', revision)
  cpSync(join(src, 'extension'), join(root, 'client/embed'), {
    recursive: true,
  })
  cpSync(join(src, 'main.go'), join(root, 'main.go'))
  compile(dest, join(src, 'peer.go'))
  cpSync(join(root, 'LICENSE'), join(dest, 'netbird-LICENSE'))
  const deps = run(
    'go',
    'list',
    '-mod=readonly',
    '-deps',
    '-f',
    '{{with .Module}}{{$.ImportPath}}\t{{.String}}\t{{.Path}}\t{{with .Replace}}{{.Path}}{{else}}{{.Path}}{{end}}\t{{with .Replace}}{{.Version}}{{else}}{{.Version}}{{end}}\t{{.Dir}}{{end}}',
    'main.go',
    'peer.go',
  )
    .split('\n')
    .filter(Boolean)
    .map((line) => line.split('\t'))
  rejectCopyleftImports(deps.map(([path]) => path))
  const modules = [...new Set(deps.map(([, name]) => name))].sort().join('\n')
  const linked = new Map(
    deps
      .filter(([, , path]) => path !== 'github.com/netbirdio/netbird')
      .map(([, , , path, version, dir]) => [path, { path, version, dir }]),
  )
  writeFileSync(
    join(dest, 'netbird-THIRD-PARTY.txt'),
    goNotices([...linked.values()].sort((a, b) => (a.path < b.path ? -1 : 1))),
  )
  const goRoot = run('go', 'env', 'GOROOT')
  // Nix omits the top-level copy. Its bundled x/sys carries the same license.
  const license = readFileSync(
    join(goRoot, 'src/cmd/vendor/golang.org/x/sys/LICENSE'),
  )
  if (
    createHash('sha256').update(license).digest('hex') !==
    '911f8f5782931320f5b8d1160a76365b83aea6447ee6c04fa6d5591467db9dad'
  )
    throw Error('Go license changed')
  writeFileSync(join(dest, 'go-LICENSE'), license)
  writeFileSync(
    join(dest, 'netbird-modules.txt'),
    [
      'https://github.com/netbirdio/netbird/tree/' + revision,
      'https://go.dev/LICENSE',
      version,
      modules,
    ].join('\n') + '\n',
  )
  // Nix ships wasm_exec as read-only. Copy files individually so repeat
  // builds replace the generated file instead of opening it for writing.
  mkdirSync(join(src, 'dist'), { recursive: true })
  for (const name of readdirSync(dest))
    cpSync(join(dest, name), join(src, 'dist', name))
  if (process.argv.includes('--fixture'))
    compile(
      join(repo, 'dist/netbird-fixture'),
      join(repo, 'testbench/netbird-fixture.go'),
    )
  if (process.argv.includes('--relay')) {
    // The test server and target are separate, never in the static site.
    const lab = join(repo, 'dist/netbird-lab')
    const bench = join(repo, 'testbench/netbird-relay')
    mkdirSync(lab, { recursive: true })
    run('go', ...flags, join(lab, 'target.wasm'), join(bench, 'target.go'))
    execFileSync('go', [...flags, join(lab, 'lab'), join(bench, 'server.go')], {
      cwd: root,
      env: environment,
      stdio: 'inherit',
    })
  }
} finally {
  rmSync(root, { recursive: true, force: true })
}
