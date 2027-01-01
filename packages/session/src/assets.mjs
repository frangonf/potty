import {
  constants,
  copyFile,
  lstat,
  mkdir,
  rmdir,
  readFile,
  writeFile,
  unlink,
} from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

// The same module runs from src in a checkout and dist in a packed SDK.
const guest = fileURLToPath(new URL('../dist/guest', import.meta.url))
const names = [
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

export async function copyGuestAssets(destination) {
  const target = resolve(destination)
  // Check the whole fixed set before claiming a destination. Never follow
  // linked assets or recursively publish incidental files in the SDK.
  if (!(await lstat(guest)).isDirectory()) throw Error('Invalid guest assets')
  for (const name of names)
    if (!(await lstat(join(guest, name))).isFile())
      throw Error('Invalid guest asset: ' + name)

  await mkdir(target)
  const installed = []
  try {
    for (const name of names) {
      const file = join(target, name)
      await copyFile(join(guest, name), file, constants.COPYFILE_EXCL)
      installed.push(file)
    }
  } catch (error) {
    // Only undo our own successful copies. Leave other entries alone.
    for (const file of installed) await unlink(file).catch(() => {})
    await rmdir(target).catch(() => {})
    throw error
  }
}

// The same literal goes into frame-ancestors and the installed scripts.
// Require a canonical origin rather than silently normalizing a URL.
function workspaceOrigin(hostOrigin) {
  const host = typeof hostOrigin === 'string' && URL.parse(hostOrigin)
  if (
    !host ||
    host.origin !== hostOrigin ||
    !['https:', 'http:'].includes(host.protocol) ||
    host.port === '0' ||
    host.hostname.length > 253 ||
    host.hostname
      .split('.')
      .some(
        (label) =>
          !/^[a-z0-9][a-z0-9-]{0,62}$/.test(label) || label.endsWith('-'),
      ) ||
    (host.protocol === 'http:' &&
      !['127.0.0.1', 'localhost'].includes(host.hostname))
  )
    throw Error('Expected the trusted HTTPS host origin or a loopback host')
  return host.origin
}

/** Apply to every static display response. Add Content-Type per route. */
export function previewHeaders({ hostOrigin }) {
  const origin = workspaceOrigin(hostOrigin)
  return {
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy':
      'camera=(), microphone=(), geolocation=(), usb=(), serial=(), payment=(), display-capture=(), midi=(), accelerometer=(), gyroscope=()',
    'X-Content-Type-Options': 'nosniff',
    'X-DNS-Prefetch-Control': 'off',
    'Content-Security-Policy': [
      "default-src 'none'",
      "script-src 'self'",
      "worker-src 'self'",
      "frame-src 'self'",
      "style-src 'unsafe-inline'",
      "base-uri 'none'",
      "form-action 'none'",
      'frame-ancestors ' + origin,
    ].join('; '),
  }
}

/** Install only trusted bootstrap code on a dedicated, disposable site. */
export async function copyPreviewAssets(destination, { hostOrigin }) {
  const origin = workspaceOrigin(hostOrigin)
  const target = resolve(destination)
  const source = fileURLToPath(new URL('../dist/preview', import.meta.url))
  const files = new Map()
  files.set(
    '__potty/index.html',
    '<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width, initial-scale=1"><title>Application · Potty</title><style>body{margin:0;font:14px system-ui}iframe{display:block;border:0;width:100%;height:100vh}p{padding:1rem}</style><body><p role=status>Connecting to the workspace…</p><script src="shell.js"></script>',
  )
  for (const name of ['shell.js', 'entry.js', 'ws.js', 'potty-sw.js']) {
    const file = join(source, name)
    if (!(await lstat(file)).isFile()) throw Error('Missing preview script')
    const script = await readFile(file, 'utf8')
    files.set(
      name === 'potty-sw.js' ? name : '__potty/' + name,
      script.replaceAll('https://owner.invalid', origin),
    )
  }
  await mkdir(target)
  const installed = []
  const scripts = join(target, '__potty')
  try {
    await mkdir(scripts)
    for (const [name, bytes] of files) {
      const path = join(target, name)
      await writeFile(path, bytes, { flag: 'wx' })
      installed.push(path)
    }
  } catch (error) {
    for (const path of installed) await unlink(path).catch(() => {})
    await rmdir(scripts).catch(() => {})
    await rmdir(target).catch(() => {})
    throw error
  }
}
