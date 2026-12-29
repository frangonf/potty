import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import {
  accessSync,
  closeSync,
  constants,
  fstatSync,
  linkSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as sleep } from 'node:timers/promises'
import { parseArgs } from 'node:util'
import {
  MAX_BUNDLE_BYTES,
  parseBundle,
} from '../../../packages/protocol/src/bundle.ts'
import {
  digest,
  GUEST_BUILD,
  MAX_RECIPE_BYTES,
} from '../../../packages/protocol/src/files.ts'
import host from '../../../packages/sidecar/src/host.ts'

const help = `potty target inspect FILE (--local | --ssh [user@]host)
potty target run FILE (--local | --ssh [user@]host) --approve HASH [--id UUID]
potty target status UUID (--local | --ssh [user@]host)
potty target compare FILE LOCAL_JSON PEER_JSON --expect-ssh [user@]host

Inspect reveals the input. Review the target and data before approving the transfer.
Compare checks saved CLI receipts offline. It cannot authenticate their origin.
Only the portable ASCII sort recipe is supported. Use trusted test accounts.
If a reply is lost, check status on the same target. Never retry automatically.`
const sort = '/usr/bin/sort'
const sha = (s: unknown): s is string =>
  typeof s === 'string' && /^[a-f0-9]{64}$/.test(s)
function runId(s: unknown): string {
  if (
    typeof s !== 'string' ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(s)
  )
    throw Error('Expected a lowercase UUID')
  return s
}

function readDocument(path: string, limit = MAX_BUNDLE_BYTES) {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  )
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > limit)
      throw Error('Expected a regular file up to ' + limit / 1024 + ' KiB')
    const bytes = Buffer.alloc(stat.size)
    if (readSync(fd, bytes) !== stat.size || fstatSync(fd).size !== stat.size)
      throw Error('File changed during review')
    return bytes.toString('utf8')
  } finally {
    closeSync(fd)
  }
}

async function portable(text: string) {
  const bundle = await parseBundle(text)
  if (bundle.recipe !== 'sort')
    throw Error('Host targets only accept portable sort bundles')
  return bundle
}

async function fingerprint() {
  try {
    accessSync(sort, constants.X_OK)
    return await digest(readFileSync(sort))
  } catch {
    return null
  }
}

type Probe = { version: 1; action: 'probe' }
type Status = { version: 1; action: 'status'; id: string }
type Submit = {
  version: 1
  action: 'run'
  id: string
  bundle: string
  bundleId: string
  toolSha256: string
}
type Request = Probe | Status | Submit

// The peer accepts exactly one request on stdin. The SSH command never contains user data.
async function peerRequest(): Promise<Request> {
  if (process.stdin.isTTY) throw Error('Expected a peer request on stdin')
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of process.stdin) {
    size += chunk.length
    if (size > 2 * MAX_BUNDLE_BYTES + 1024)
      throw Error('Peer request too large')
    chunks.push(chunk)
  }
  try {
    const r = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    const n = Object.keys(r).length
    if (r.version === 1) {
      if (r.action === 'probe' && n === 2) return r
      runId(r.id)
      if (r.action === 'status' && n === 3) return r
      if (
        r.action === 'run' &&
        n === 6 &&
        typeof r.bundle === 'string' &&
        sha(r.bundleId) &&
        sha(r.toolSha256)
      )
        return r
    }
  } catch {
    /* Do not echo request contents. */
  }
  throw Error('Invalid peer request')
}

const runTable = 'CREATE TABLE runs(id TEXT PRIMARY KEY, result TEXT NOT NULL)'

// Two independent CLI processes can submit the very first run. Publish a
// complete SQLite file without ever replacing the other process's reservations.
function createLedger(file: string) {
  const draft = file + '.' + randomUUID() + '.new'
  closeSync(openSync(draft, 'wx', 0o600))
  try {
    const db = new DatabaseSync(draft)
    try {
      db.exec(runTable)
    } finally {
      db.close()
    }
    try {
      linkSync(draft, file)
    } catch (error) {
      if (error.code !== 'EEXIST') throw error
    }
  } finally {
    unlinkSync(draft)
  }
}

// Only a new submission can create history. A lookup must never turn a
// missing or damaged ledger into an apparently fresh one.
async function ledger(action: 'run' | 'status') {
  const root = host.defaultStateRoot()
  const file = join(root, 'targets.sqlite')
  if (action === 'run') mkdirSync(root, { recursive: true, mode: 0o700 })
  const dir = lstatSync(root, { throwIfNoEntry: false })
  if (!dir) throw Error('No recorded attempts on this target')
  if (
    !dir.isDirectory() ||
    dir.uid !== process.getuid?.() ||
    (dir.mode & 0o777) !== 0o700
  )
    throw Error('Unsafe target state directory')
  let stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat && action === 'run') {
    createLedger(file)
    stat = lstatSync(file)
  }
  if (!stat) throw Error('No recorded attempts on this target')
  // A concurrent creator may still be unlinking its private draft.
  if (stat.nlink === 2) {
    await sleep(10)
    stat = lstatSync(file)
  }
  if (
    !stat.isFile() ||
    stat.nlink !== 1 ||
    stat.uid !== process.getuid?.() ||
    (stat.mode & 0o777) !== 0o600 ||
    !stat.size ||
    stat.size > 8 * 1024 * 1024
  )
    throw Error('Unsafe target history')
  const db = new DatabaseSync(file, {
    readOnly: action === 'status',
    timeout: 2000,
  })
  try {
    // SQLite removes IF NOT EXISTS from the original schema. Require the
    // existing primary key and its index before trusting duplicate detection.
    const schema = db
      .prepare('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL LIMIT 2')
      .all()
    if (
      schema.length !== 1 ||
      schema[0]!.sql !== runTable ||
      db.prepare('PRAGMA integrity_check(1)').get()?.integrity_check !== 'ok'
    )
      throw Error('Invalid target history')
    return { root, db }
  } catch (error) {
    db.close()
    throw error
  }
}

type Reply = Record<string, unknown>
function readReply(text: string): Reply {
  try {
    const value = JSON.parse(text)
    if (value && typeof value === 'object' && !Array.isArray(value))
      return value
  } catch {
    // Keep untrusted transport or database contents out of the terminal.
  }
  throw Error('Invalid target receipt. Check status.')
}

async function execute(request: Request): Promise<Reply> {
  if (request.action === 'probe')
    return { version: 1, guest: GUEST_BUILD, toolSha256: await fingerprint() }
  const { id } = request
  const bundle =
    request.action === 'run' ? await portable(request.bundle) : undefined
  if (
    request.action === 'run' &&
    (bundle?.id !== request.bundleId ||
      request.toolSha256 !== (await fingerprint()))
  )
    throw Error('Target or bundle changed. Inspect again.')
  const { db, root } = await ledger(request.action)
  try {
    if (request.action === 'status' || !bundle) {
      const row = db.prepare('SELECT result FROM runs WHERE id=?').get(id)
      if (typeof row?.result !== 'string')
        throw Error('No recorded attempt with that ID on this target')
      return readReply(row.result)
    }
    const { bundleId, toolSha256 } = request
    const receipt = { version: 1, id, bundleId, toolSha256 }
    // Reserve before launching, even if SSH vanishes. Never evict run IDs.
    const reserved = db
      .prepare(
        'INSERT OR IGNORE INTO runs SELECT ?,? WHERE (SELECT COUNT(*) FROM runs)<4096',
      )
      .run(id, JSON.stringify({ ...receipt, state: 'unknown' }))
    if (!reserved.changes)
      throw Error('Duplicate run ID or target history full. Check status.')
    const work = mkdtempSync(join(root, 'sort-'))
    try {
      const data = bundle.files[0]!.bytes
      const path = join(work, 'input.txt')
      writeFileSync(path, data, { flag: 'wx', mode: 0o600 })
      if (!readFileSync(path).equals(data)) throw Error('Staged input changed')
      const child = spawnSync(sort, ['input.txt'], {
        cwd: work,
        env: { LC_ALL: 'C', TMPDIR: work },
        timeout: 5000,
        killSignal: 'SIGKILL',
        maxBuffer: MAX_RECIPE_BYTES,
      })
      const exitCode = child.status
      const outputSha256 = await digest(child.stdout ?? new Uint8Array())
      const result =
        child.error || exitCode === null
          ? { ...receipt, state: 'failed' }
          : {
              ...receipt,
              state: 'finished',
              exitCode,
              outputSha256,
              matches:
                exitCode === bundle.exitCode &&
                outputSha256 === bundle.outputSha256,
            }
      db.prepare('UPDATE runs SET result=? WHERE id=?').run(
        JSON.stringify(result),
        id,
      )
      return result
    } finally {
      rmSync(work, { recursive: true, force: true })
    }
  } finally {
    db.close()
  }
}

async function contact(
  destination: string | undefined,
  request: Request,
): Promise<Reply> {
  if (destination === undefined) return execute(request)
  const reply = spawnSync(
    '/usr/bin/ssh',
    [
      '-F',
      '/dev/null',
      '-T',
      '-a',
      '-x',
      '-oBatchMode=yes',
      '-oStrictHostKeyChecking=yes',
      '-oClearAllForwardings=yes',
      '-oConnectTimeout=10',
      '--',
      destination,
      'potty target peer',
    ],
    {
      input: JSON.stringify(request),
      encoding: 'utf8',
      timeout: 20000,
      killSignal: 'SIGKILL',
      maxBuffer: 4096,
      env: { PATH: '/usr/bin:/bin', SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK },
    },
  )
  if (!reply.error && reply.status === 0) return readReply(reply.stdout)
  throw Error(
    request.action === 'run'
      ? 'No valid SSH reply. Check status on the same target before retrying.'
      : 'Target unavailable. Verify SSH access and the matching Potty installation.',
  )
}

export async function targetCommand(args: string[]): Promise<void> {
  if (args.length === 1 && args[0] === 'peer')
    return console.log(JSON.stringify(await execute(await peerRequest())))
  const { positionals, values, tokens } = parseArgs({
    args,
    allowPositionals: true,
    tokens: true,
    options: {
      help: { type: 'boolean' },
      local: { type: 'boolean' },
      ssh: { type: 'string' },
      'expect-ssh': { type: 'string' },
      id: { type: 'string' },
      approve: { type: 'string' },
    },
  })
  const { local, ssh, approve, id } = values
  if (values.help || !args.length) return console.log(help)
  const [action, value] = positionals
  const destination =
    /^(?:[a-zA-Z0-9_][a-zA-Z0-9_.-]*@)?[a-zA-Z0-9_][a-zA-Z0-9_.:-]*$/
  const expected = values['expect-ssh']
  if (
    action === 'compare' &&
    positionals.length === 4 &&
    positionals.every(Boolean) &&
    expected !== undefined &&
    destination.test(expected) &&
    tokens.filter((t) => t.kind === 'option').length === 1
  )
    return compare(value!, positionals[2]!, positionals[3]!, expected)
  if (
    !action ||
    expected !== undefined ||
    !value ||
    positionals.length !== 2 ||
    !['inspect', 'run', 'status'].includes(action) ||
    tokens.filter((t) => t.kind === 'option').length !==
      Object.keys(values).length ||
    (action !== 'run' && (approve !== undefined || id !== undefined)) ||
    (action === 'run' && !sha(approve))
  )
    throw Error('Invalid target command. Use potty target --help')
  if (
    !!local === (ssh !== undefined) ||
    (ssh !== undefined && !destination.test(ssh))
  )
    throw Error('Choose exactly one target with --local or --ssh [user@]host')
  if (id !== undefined) runId(id)
  const target = ssh === undefined ? 'local' : 'ssh:' + ssh
  const ask = (r: Request) => contact(ssh, r)
  let request: Status | Submit
  let original: Awaited<ReturnType<typeof portable>> | undefined
  if (action === 'status')
    request = { version: 1, action: 'status', id: runId(value) }
  else {
    const bundle = readDocument(value)
    original = await portable(bundle)
    const probe = await ask({ version: 1, action: 'probe' })
    if (probe?.version === 1 && probe.toolSha256 === null)
      throw Error('Target lacks executable ' + sort)
    if (
      probe?.version !== 1 ||
      probe.guest !== GUEST_BUILD ||
      !sha(probe.toolSha256)
    )
      throw Error('Incompatible target')
    const { toolSha256 } = probe
    const bundleId = original.id
    const approval = await digest(
      Buffer.from(JSON.stringify([1, target, toolSha256, bundleId])),
    )
    if (action === 'inspect') {
      const input = original.files[0]!.bytes
      const review = {
        target,
        bundleId,
        toolSha256,
        argv: [sort, 'input.txt'],
        locale: 'C',
        bytes: input.length,
        inputSha256: await digest(input),
        input: Buffer.from(input).toString(),
        expectedExitCode: original.exitCode,
        expectedOutputSha256: original.outputSha256,
        approval,
      }
      return console.log(JSON.stringify(review, null, 2))
    }
    if (approve !== approval)
      throw Error(
        'Approval does not match the target, tool or bundle. Inspect again.',
      )
    request = {
      version: 1,
      action: 'run',
      id: id ?? randomUUID(),
      toolSha256,
      bundleId,
      bundle,
    }
    console.error('Run ID ' + request.id + ' on ' + target)
  }
  return report(target, request, await ask(request), original)
}

function report(
  target: string,
  request: Status | Submit,
  reply: Reply,
  original?: Awaited<ReturnType<typeof portable>>,
) {
  if (
    reply?.version !== 1 ||
    reply.id !== request.id ||
    !sha(reply.toolSha256) ||
    !sha(reply.bundleId) ||
    (request.action === 'run' &&
      (reply.bundleId !== request.bundleId ||
        reply.toolSha256 !== request.toolSha256))
  )
    throw Error('Invalid target receipt. Check status.')
  const { bundleId, toolSha256, state } = reply
  const result = { target, id: request.id, bundleId, toolSha256, state }
  if (state === 'unknown' || state === 'failed') {
    process.exitCode = 1
    return console.log(JSON.stringify(result))
  }
  const outcome = finished(reply, original)
  if (!outcome.matches) process.exitCode = 1
  console.log(JSON.stringify({ ...result, ...outcome }))
}

function finished(
  reply: Reply,
  original?: Awaited<ReturnType<typeof portable>>,
) {
  const { state, outputSha256, exitCode, matches } = reply
  if (
    state !== 'finished' ||
    !sha(outputSha256) ||
    typeof exitCode !== 'number' ||
    !Number.isInteger(exitCode) ||
    exitCode < 0 ||
    exitCode > 255 ||
    typeof matches !== 'boolean' ||
    (original &&
      matches !==
        (exitCode === original.exitCode &&
          outputSha256 === original.outputSha256))
  )
    throw Error('Invalid target result. Check status.')
  return { outputSha256, exitCode, matches }
}

async function compare(
  file: string,
  localPath: string,
  peerPath: string,
  destination: string,
) {
  const bundle = await portable(readDocument(file))
  function read(path: string, target: string) {
    const text = readDocument(path, 4096).trim()
    const result = readReply(text)
    // Accept one unedited CLI record. Reject repeated JSON keys and extra fields.
    if (
      JSON.stringify(result) !== text ||
      Object.keys(result).length !== 8 ||
      result.target !== target ||
      result.bundleId !== bundle.id ||
      !sha(result.toolSha256)
    )
      throw Error(
        'Expected the matching target, bundle and original CLI receipt.',
      )
    return {
      id: runId(result.id),
      toolSha256: result.toolSha256,
      ...finished(result, bundle),
    }
  }
  const local = read(localPath, 'local'),
    peer = read(peerPath, 'ssh:' + destination)
  if (local.id === peer.id)
    throw Error('Use separate attempt IDs for the two targets')
  const input = bundle.files[0]!.bytes
  const matches = local.matches && peer.matches
  if (!matches) process.exitCode = 1
  console.log(
    JSON.stringify(
      {
        bundleId: bundle.id,
        guestBuild: GUEST_BUILD,
        bytes: input.length,
        inputSha256: await digest(input),
        browser: {
          exitCode: bundle.exitCode,
          outputSha256: bundle.outputSha256,
        },
        local,
        peer,
        matches,
      },
      null,
      2,
    ),
  )
}
