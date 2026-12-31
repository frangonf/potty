// Local file operations only. Run before terminal or manager setup.
import { hash } from 'node:crypto'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve, sep } from 'node:path'
import { parseArgs } from 'node:util'
import {
  MAX_REVIEW_BYTES,
  packReview,
  regular,
} from '../../../packages/session/src/node/review.mjs'
import {
  parseReview,
  serviceOrder,
  type ReviewManifest,
} from '../../../packages/protocol/src/review.ts'

const help = {
  version: 1,
  usage: [
    'potty review init NEW_DIRECTORY [--json]',
    'potty review pack DIRECTORY NEW_FILE.potty [--json]',
    'potty review inspect FILE [--json]',
  ],
  description: [
    'Init creates an editable Node.js and SQLite example.',
    'Pack reads app.json, dist/ and server/ from a prepared directory.',
    'Inspect verifies the file format and computes its SHA-256.',
    'Use a new destination. No commands run and no files are uploaded.',
  ],
} as const

const messages = {
  usage: 'Check the arguments with potty review --help.',
  init: 'Use a new directory under an existing, writable parent without links.',
  pack: 'Cannot pack this review. Check app.json, dist/, server/ and the 64 MiB limit. Use regular files without links.',
  output:
    'Use a new .potty file outside dist/ and server/ under a writable parent without links.',
  inspect:
    'Cannot inspect this review. Choose a valid regular review file up to 64 MiB without links.',
} as const

/** Shared JSON output from init, pack and inspect. The summary deliberately
 * excludes commands, arguments, file names and paths from untrusted input. */
export interface ReviewSummary {
  version: 1
  protocol: ReviewManifest['version']
  sha256: string
  bytes: number
  files: number
  editableFiles: number
  runtime: ReviewManifest['runtime']
  memoryMiB: number
  network: ReviewManifest['network']
  preview: ReviewManifest['preview']
  services: {
    name: string
    port: number
    health: 'listener' | 'http'
    development: boolean
  }[]
}

function describe(bytes: Uint8Array): ReviewSummary {
  const { manifest, files } = parseReview(bytes)
  const names = serviceOrder(manifest, false)
  if (manifest.development) names.push(manifest.development)
  return {
    version: 1,
    protocol: manifest.version,
    sha256: hash('sha256', bytes),
    bytes: bytes.length,
    files: files.length,
    editableFiles: manifest.editable.length,
    runtime: manifest.runtime,
    memoryMiB: manifest.memoryMiB,
    network: manifest.network,
    preview: manifest.preview,
    services: names.map((name) => {
      const service = manifest.services[name]!
      return {
        name,
        port: service.port,
        health: service.health ? 'http' : 'listener',
        development: name === manifest.development,
      }
    }),
  }
}

function describeText(action: string, info: ReviewSummary) {
  const runtime = info.runtime === 'node' ? 'Node.js' : 'FastAPI'
  return [
    action === 'init'
      ? 'Created a Node.js and SQLite example. Pack it with potty review pack DIRECTORY NEW_FILE.potty.'
      : action === 'pack'
        ? 'Packed a new local review.'
        : 'Inspected a local review.',
    runtime +
      ' · ' +
      info.memoryMiB +
      ' MiB · ' +
      info.network +
      ' · ' +
      info.files +
      ' files · ' +
      info.bytes +
      ' bytes',
    'SHA-256  ' + info.sha256,
    'Preview  ' + info.preview.service + ' · ' + info.preview.layout,
    ...info.services.map(
      (service) =>
        '  ' +
        service.name +
        ' · port ' +
        service.port +
        ' · ' +
        (service.health === 'http' ? 'HTTP health check' : 'HTTP listener') +
        (service.development ? ' · development only' : ''),
    ),
    'Treat the application as untrusted. Its commands have not been run.',
  ].join('\n')
}

const server = `import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'

const db = new DatabaseSync('counter.db')
db.exec('CREATE TABLE IF NOT EXISTS counter(id INTEGER PRIMARY KEY, value INTEGER)')
db.exec('INSERT OR IGNORE INTO counter VALUES(1, 0)')
const count = db.prepare('SELECT value FROM counter WHERE id = 1')

createServer((request, response) => {
  if (request.url !== '/api/count') return response.writeHead(404).end()
  if (request.method === 'POST') db.exec('UPDATE counter SET value = value + 1')
  else if (request.method !== 'GET') return response.writeHead(405).end()
  response.writeHead(200, { 'content-type': 'application/json' })
  response.end(JSON.stringify(count.get()))
}).listen(Number(process.env.PORT), '127.0.0.1')
`

const frontend = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Review counter</title>
<style>
  body { margin: 0; display: grid; min-height: 100dvh; place-items: center; background: #f3f5ef; color: #173c36; font: 16px system-ui; text-align: center }
  h1 { margin: 0; font-size: 1.3rem }
  output { display: block; margin: .2em 0; font: 600 4rem system-ui }
  button { border: 0; border-radius: .6rem; padding: .8em 2em; background: #15574e; color: white; font: inherit; cursor: pointer }
  button:disabled { opacity: .6 }
</style>
<main>
  <h1>Review counter</h1>
  <output aria-live="polite">…</output>
  <button disabled>Add one</button>
  <p>Stored in this review's SQLite database.</p>
</main>
<script type="module">
  const output = document.querySelector('output')
  const button = document.querySelector('button')
  async function update(method) {
    button.disabled = true
    try {
      const result = await fetch('/api/count', { method })
      if (!result.ok) throw Error()
      output.textContent = String((await result.json()).value)
      button.disabled = false
    } catch {
      output.textContent = 'Offline'
    }
  }
  button.onclick = () => update('POST')
  update('GET')
</script>
</html>
`

function createFile(path: string, data: string | Uint8Array) {
  writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
}

function initialize(directory: string) {
  const manifest: ReviewManifest = {
    version: 1,
    runtime: 'node',
    memoryMiB: 384,
    network: 'offline',
    services: {
      api: {
        argv: ['/usr/local/bin/node', 'index.mjs'],
        port: 3000,
        paths: ['/api'],
        health: '/api/count',
        cwd: '.',
        dependsOn: [],
        restart: 'never',
      },
    },
    preview: { service: 'api', layout: 'split' },
    editable: ['index.mjs'],
  }
  // An exclusive mkdir claims the whole tree. Never populate an existing
  // directory or recursively delete it on failure.
  mkdirSync(directory, { mode: 0o700 })
  for (const name of ['dist', 'server'])
    mkdirSync(join(directory, name), { mode: 0o700 })
  createFile(
    join(directory, 'app.json'),
    JSON.stringify(manifest, null, 2) + '\n',
  )
  createFile(join(directory, 'server/index.mjs'), server)
  createFile(join(directory, 'dist/index.html'), frontend)
}

function path(input: string) {
  const full = resolve(input)
  if (realpathSync(dirname(full)) !== dirname(full)) throw Error()
  return full
}

export function reviewCommand(args: string[]) {
  let failure: keyof typeof messages = 'usage'
  try {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        help: { type: 'boolean', short: 'h' },
        json: { type: 'boolean' },
      },
    })
    if (values.help) {
      console.log(
        values.json
          ? JSON.stringify(help)
          : help.usage.join('\n') + '\n\n' + help.description.join('\n'),
      )
      return
    }
    const [command, input, output] = positionals
    if (
      !input ||
      (command !== 'pack' && command !== 'inspect' && command !== 'init') ||
      (command === 'pack'
        ? positionals.length !== 3 || !output
        : positionals.length !== 2)
    )
      throw Error()
    failure = command
    const source = path(input)
    if (command === 'init') initialize(source)
    const bytes =
      command === 'inspect'
        ? regular(source, MAX_REVIEW_BYTES)
        : packReview(source)
    const info = describe(bytes)
    if (command === 'pack') {
      failure = 'output'
      const file = path(output!)
      if (
        !file.endsWith('.potty') ||
        ['server', 'dist'].some((name) =>
          file.startsWith(join(source, name) + sep),
        )
      )
        throw Error()
      createFile(file, bytes)
    }
    console.log(
      values.json ? JSON.stringify(info) : describeText(command, info),
    )
  } catch {
    // OS, JSON and argument parser errors may contain arbitrary user text.
    const message = messages[failure]
    if (!args.includes('--json')) throw Error(message)
    process.exitCode = 1
    console.error(JSON.stringify({ version: 1, error: failure, message }))
  }
}
