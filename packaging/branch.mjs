// Turn one CI output directory into two static sites: the Potty page and the
// untrusted preview. They must be served from different origins.
import { build } from 'esbuild'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { brotliCompressSync, constants } from 'node:zlib'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { PREVIEW_CSP, RESERVED } from '../apps/workspace/src/branch-http.ts'
import { imagePrefetch } from './branch-profile.mjs'
import nodeProfile from './branch-profile.json' with { type: 'json' }
import pythonProfile from './branch-fastapi-profile.json' with { type: 'json' }

export function readManifest(text) {
  const { argv, port, backend } = JSON.parse(text)
  const strings = (value) =>
    Array.isArray(value) &&
    value.length > 0 &&
    value.every((item) => typeof item === 'string')
  if (!strings(argv) || !argv[0].startsWith('/'))
    throw Error('app.json needs argv with an absolute guest path')
  if (!Number.isInteger(port) || port < 1024 || port > 65535)
    throw Error('app.json needs a port from 1024 to 65535')
  if (!strings(backend) || !backend.every((path) => /^\/[^?#]*$/.test(path)))
    throw Error('app.json needs backend paths such as "/api"')
  return { argv, port, backend }
}

/** A link in CI output could publish a file from the machine that packages it. */
export function staticFiles(root) {
  if (existsSync(join(root, RESERVED)))
    throw Error('dist/ cannot contain ' + RESERVED)
  for (const file of readdirSync(root, {
    recursive: true,
    withFileTypes: true,
  }))
    if (!file.isFile() && !file.isDirectory())
      throw Error('Expected regular files in dist/: ' + file.name)
}

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')

export async function packageBranch(input, base, out = 'dist/branch') {
  const app = readManifest(readFileSync(join(input, 'app.json'), 'utf8'))
  staticFiles(join(input, 'dist'))
  rmSync(out, { recursive: true, force: true })
  const host = join(out, 'host')
  const preview = join(out, 'preview')
  mkdirSync(host, { recursive: true })

  cpSync(join(input, 'dist'), preview, { recursive: true })
  mkdirSync(join(preview, RESERVED))
  const workspace = 'apps/workspace/'
  copyFileSync(
    workspace + 'branch-shell.html',
    join(preview, RESERVED, 'index.html'),
  )
  copyFileSync(
    workspace + 'branch-note.html',
    join(preview, RESERVED, 'note.html'),
  )
  writeFileSync(
    join(preview, '_headers'),
    `/*\n  Content-Security-Policy: ${PREVIEW_CSP}\n${RESERVED}sw.js\n  Service-Worker-Allowed: /\n`,
  )
  const { port, backend } = app
  await build({
    entryPoints: {
      shell: workspace + 'src/branch-shell.ts',
      sw: workspace + 'src/branch-sw.ts',
    },
    bundle: true,
    // A classic service worker script. The shell page accepts either format.
    format: 'iife',
    define: { BRANCH: JSON.stringify({ port, backend }) },
    outdir: join(preview, RESERVED),
  })

  const bundle = join(host, 'app.tar.gz')
  execFileSync('tar', ['-czf', bundle, '-C', join(input, 'server'), '.'], {
    env: { ...process.env, COPYFILE_DISABLE: '1' },
  })
  cpSync('packages/session/dist/guest', join(host, 'potty'), {
    recursive: true,
  })
  // The name changes with the content, so browsers can keep the image for good.
  const image = readFileSync(join(base, 'base.erofs'))
  const imageHash = digest(image)
  const prefetch = imagePrefetch(
    app.argv[0],
    imageHash,
    nodeProfile,
    pythonProfile,
  )
  const distro = `base.${imageHash.slice(0, 16)}.erofs`
  writeFileSync(join(host, distro), image)
  copyFileSync(workspace + 'branch.html', join(host, 'index.html'))
  copyFileSync(workspace + 'preview.css', join(host, 'branch.css'))
  copyFileSync('LICENSE', join(host, 'LICENSE'))
  const archive = readFileSync(bundle)
  const sha256 = digest(archive)
  const define = {
    DISTRO: JSON.stringify('/' + distro),
    APP: JSON.stringify({
      url: '/app.tar.gz',
      sha256,
      argv: app.argv,
      port,
      prefetch,
    }),
  }
  await build({
    entryPoints: [workspace + 'src/branch.ts'],
    bundle: true,
    format: 'esm',
    define,
    outfile: join(host, 'branch.mjs'),
  })
  // Preserve originals for hosts without content negotiation. The range-
  // readable image and the application's compressed archive stay byte exact.
  const assets = [
    'branch.mjs',
    'potty/worker.mjs',
    'potty/unkernel.wasm',
    'potty/ghostty.wasm',
  ].map((file) => {
    const raw = readFileSync(join(host, file))
    const br = brotliCompressSync(raw, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 6 },
    })
    writeFileSync(join(host, file + '.br'), br)
    return {
      file,
      sha256: digest(raw),
      bytes: raw.length,
      brotliBytes: br.length,
    }
  })
  // Keep the build inventory outside both served directories. This is
  // evidence for source and notice review, not a distribution approval.
  const closure = join(base, 'node-closure.txt')
  const inventory = {
    image: {
      file: distro,
      sha256: imageHash,
      bytes: image.length,
      prefetchBytes:
        prefetch?.ranges.reduce((n, [, length]) => n + length, 0) ?? 0,
    },
    server: { file: 'app.tar.gz', sha256, bytes: archive.length },
    assets,
    nodeClosure: existsSync(closure)
      ? readFileSync(closure, 'utf8')
          .trim()
          .split(/\r?\n/)
          .filter(Boolean)
          .map((line) => line.split('/').at(-1))
      : null,
  }
  writeFileSync(
    join(out, 'inputs.json'),
    JSON.stringify(inventory, null, 2) + '\n',
  )
  return { define, inventory, port }
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const input = process.argv[2]
  const base = process.env.POTTY_BRANCH_BASE
  if (!input || !base)
    throw Error(
      'Pass a CI output directory and set POTTY_BRANCH_BASE to "$(nix-build --no-out-link nix/branch.nix)"',
    )
  await packageBranch(input, base)
}
