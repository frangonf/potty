import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import * as fc from 'fast-check'
import { chromium, type Browser, type Page } from 'playwright-core'
import type { Revision } from '../apps/workspace/src/saves.ts'
import { generation } from './generation.ts'

type Saves = typeof import('../apps/workspace/src/saves.ts')
type Entry = { source: Revision; bytes: number[] }
const entry = '/apps/workspace/saves.mjs'
const changed = /Workspace changed or deleted/

function save(
  page: Page,
  name: string,
  bytes: number[],
  base?: Revision,
  action?: 'edit' | 'abort' | Revision,
) {
  return page.evaluate(
    async ({ entry, name, bytes, base, action }) => {
      const { saveProject }: Saves = await import(entry)
      const file = { path: 'input', bytes: Uint8Array.from(bytes) }
      const original = IDBObjectStore.prototype.put
      if (action === 'abort') {
        IDBObjectStore.prototype.put = function (...args) {
          const request = original.apply(this, args)
          request.addEventListener('success', () => this.transaction.abort())
          return request
        }
      }
      try {
        const pending = saveProject(name, [file], base)
        if (action === 'edit') {
          file.path = 'edited'
          file.bytes.fill(0)
        } else if (base && typeof action === 'object')
          Object.assign(base, action)
        return await pending
      } finally {
        IDBObjectStore.prototype.put = original
      }
    },
    { entry, name, bytes, base, action },
  )
}

function remove(page: Page, source: Revision, replacement?: Revision) {
  return page.evaluate(
    async ({ entry, source, replacement }) => {
      const { deleteProject }: Saves = await import(entry)
      const pending = deleteProject(source)
      if (replacement) Object.assign(source, replacement)
      await pending
    },
    { entry, source, replacement },
  )
}

async function verify(
  page: Page,
  name: string,
  history: (Entry | { source: Revision; error: string })[],
) {
  const actual = await page.evaluate(
    async ({ entry, name }) => {
      const { loadHistory }: Saves = await import(entry)
      return (await loadHistory(name)).map(({ source, files, error }) => {
        if (error && !files) return { source, error }
        if (error || files?.length !== 1 || files[0]!.path !== 'input')
          throw Error(error ?? 'Wrong saved files')
        return { source, bytes: Array.from(files[0]!.bytes) }
      })
    },
    { entry, name },
  )
  assert.deepEqual(actual, history)
}

// Inject persisted formats directly into the disposable origin. The application
// must inspect and migrate them using its own transaction and validation code.
type Snapshot = {
  revision: number
  manifest: string
  files: { path: string; bytes: Uint8Array }[]
}
type Stored = Snapshot & {
  version: number
  build: string
  id: string
  history?: Snapshot[]
}

function stored(page: Page, name: string, change?: Stored) {
  return page.evaluate(
    ({ name, change }) =>
      new Promise<Stored>((resolve, reject) => {
        const open = indexedDB.open('potty-workspaces', 1)
        open.onerror = () => reject(open.error)
        open.onsuccess = () => {
          const db = open.result
          const tx = db.transaction(
            'projects',
            change ? 'readwrite' : 'readonly',
          )
          const store = tx.objectStore('projects')
          if (change) store.put(change, name)
          const read = store.get(name)
          tx.oncomplete = () => resolve(read.result)
          tx.onabort = () => reject(tx.error)
          db.close()
        }
      }),
    { name, change },
  )
}

async function checkHistory(a: Page, b: Page) {
  const name = 'upgrade'
  const bytes = [0, 255]
  const source = { ...(await save(a, name, bytes)), revision: 7 }
  const { history, ...record } = await stored(b, name)
  assert.deepEqual(history, [])
  // The old format counted saves but retained only the latest files.
  const legacy = { ...record, version: 1, revision: 7 }
  await stored(b, name, legacy)
  await assert.rejects(
    save(a, name, [1], source, 'abort'),
    /Storage update interrupted/,
  )
  assert.deepEqual(await stored(b, name), legacy)
  await verify(b, name, [{ source, bytes }])
  const next = await save(a, name, [1], source)
  assert.deepEqual(next, { ...source, revision: 8 })
  await b.reload()
  const upgraded = await stored(b, name)
  assert.equal(upgraded.version, 2)
  await verify(b, name, [
    { source: next, bytes: [1] },
    { source, bytes },
  ])

  // A damaged version tag must never make the next save drop retained files.
  const { history: earlier, ...latest } = upgraded
  assert.ok(earlier?.length === 1)
  for (const damaged of [
    { ...upgraded, version: 1 },
    latest, // Missing history on a version 2 record.
    { ...upgraded, history: [{ ...earlier[0]!, revision: next.revision }] },
    {
      ...upgraded,
      history: Array.from({ length: 5 }, (_, i) => ({
        ...earlier[0]!,
        revision: 7 - i,
      })),
    },
  ]) {
    await stored(a, name, damaged)
    await assert.rejects(save(b, name, [2], next), /history is damaged/)
    assert.deepEqual(await stored(a, name), damaged)
    await verify(a, name, [
      {
        source: { ...next, paths: [] },
        error: 'This saved history is damaged.',
      },
    ])
  }

  await stored(b, name, upgraded)
  const head = await save(a, name, [2], next)
  const changed = await stored(b, name)
  assert.ok(changed.history?.length === 2)
  changed.history[0]!.files[0]!.bytes[0] = 9
  await stored(b, name, changed)
  await verify(a, name, [
    { source: head, bytes: [2] },
    {
      source: { ...next, paths: [] },
      error: 'This saved workspace is damaged.',
    },
    { source, bytes },
  ])
  const other = { ...changed, build: 'different' }
  await stored(b, name, other)
  await verify(a, name, [
    {
      source: { ...head, paths: [] },
      error: 'This workspace requires a different guest build.',
    },
  ])
  await assert.rejects(save(a, name, [3], head), /different guest build/)
  assert.deepEqual(await stored(b, name), other)
  await remove(a, head)
  await assert.rejects(verify(b, name, []), /Workspace missing/)
}

async function checkIdentity(a: Page, b: Page) {
  const names = () =>
    b.evaluate(async (entry) => {
      const { savedNames }: Saves = await import(entry)
      return savedNames()
    }, entry)
  const name = 'Identity'
  await assert.rejects(save(a, 'bad/name', [0]), /Use up to 48/)
  await assert.rejects(
    a.evaluate(async (entry) => {
      const { saveProject }: Saves = await import(entry)
      return saveProject('Empty', [])
    }, entry),
    /Select at least one file/,
  )
  assert.deepEqual(await names(), [])
  const first = await save(a, name, [0])
  await assert.rejects(save(b, name, [1]), /ConstraintError|Key already exists/)
  await verify(a, name, [{ source: first, bytes: [0] }])

  const record = await stored(a, name)
  await stored(a, name, { ...record, id: '' })
  await assert.rejects(verify(b, name, []), /workspace is damaged/)
  const revision = Number.MAX_SAFE_INTEGER
  const last = { ...first, revision }
  await stored(a, name, { ...record, revision })
  await assert.rejects(save(b, name, [1], last), /Save under a new name/)
  await verify(a, name, [{ source: last, bytes: [0] }])
  assert.deepEqual(await names(), [name])
  await remove(a, last)
  assert.deepEqual(await names(), [])
}

const operations = [
  'save',
  'edit',
  'race',
  'delete race',
  'abort',
  'fork',
  'recreate',
  'reload',
] as const
type Operation = (typeof operations)[number]

async function trace(
  a: Page,
  b: Page,
  name: string,
  steps: Operation[],
  bytes: number[],
) {
  const forks = new Map<string, Entry>()
  const first = await save(a, name, bytes)
  assert.deepEqual(first, { name, id: first.id, paths: ['input'], revision: 1 })
  let history = [{ source: first, bytes }]
  for (const [i, op] of steps.entries()) {
    const base = history[0]!.source
    const next = [i, ...bytes]
    if (op === 'reload') {
      await b.reload()
    } else if (op === 'abort') {
      await assert.rejects(
        save(b, name, next, base, 'abort'),
        /Storage update interrupted/,
      )
    } else if (op === 'fork') {
      const old = history.at(-1)!
      const fork = name + '-fork-' + i
      const source = await save(b, fork, old.bytes, old.source)
      assert.notEqual(source.id, base.id)
      assert.deepEqual(source, {
        name: fork,
        id: source.id,
        paths: ['input'],
        revision: 1,
      })
      forks.set(fork, { source, bytes: old.bytes })
    } else if (op === 'recreate' || op === 'delete race') {
      // Both tabs saw the same revision. Either commit can win, never both.
      if (op === 'delete race') {
        const [write, deletion] = await Promise.allSettled([
          save(a, name, next, base),
          remove(b, base),
        ])
        if (write.status === 'fulfilled') {
          assert.equal(deletion.status, 'rejected')
          assert.match(String(deletion.reason), changed)
          assert.deepEqual(write.value, {
            ...base,
            revision: base.revision + 1,
          })
          history = [{ source: write.value, bytes: next }, ...history].slice(
            0,
            5,
          )
          await verify(b, name, history)
          continue
        }
        assert.match(String(write.reason), changed)
        assert.equal(deletion.status, 'fulfilled')
      } else await remove(a, base)
      await assert.rejects(verify(a, name, []), /Workspace missing/)
      const source = await save(b, name, next)
      assert.notEqual(source.id, base.id)
      assert.equal(source.revision, 1)
      history = [{ source, bytes: next }]
      await assert.rejects(save(a, name, next, base, source), changed)
      await assert.rejects(remove(a, base, source), changed)
    } else {
      let winner: Entry
      if (op === 'race') {
        const rival = [255, ...next]
        const [left, right] = await Promise.allSettled([
          save(a, name, next, base),
          save(b, name, rival, base),
        ])
        if (left.status === 'fulfilled') {
          assert.equal(right.status, 'rejected')
          assert.match(String(right.reason), changed)
          winner = { source: left.value, bytes: next }
        } else {
          assert.match(String(left.reason), changed)
          assert.equal(right.status, 'fulfilled')
          winner = { source: right.value, bytes: rival }
        }
      } else {
        const source = await save(
          a,
          name,
          next,
          base,
          op === 'edit' ? op : undefined,
        )
        winner = { source, bytes: next }
      }
      assert.deepEqual(winner.source, { ...base, revision: base.revision + 1 })
      history = [winner, ...history].slice(0, 5)
      await assert.rejects(remove(b, base), changed)
    }
    await verify(b, name, history)
  }
  for (const [fork, saved] of forks) await verify(a, fork, [saved])
}

// Run the emitted modules in a clean, shared IndexedDB origin. Route every
// request locally so generated bytes never reach a guest, shell or service.
export async function testSaveProperties(browser: Browser) {
  const context = await browser.newContext({ serviceWorkers: 'block' })
  try {
    const modules = new Map(
      [entry, '/packages/protocol/files.mjs'].map((path) => [
        path,
        readFileSync(new URL('../dist/runtime' + path, import.meta.url)),
      ]),
    )
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url())
      if (url.origin !== 'https://workspace.test') return route.abort()
      if (url.pathname === '/')
        return route.fulfill({
          contentType: 'text/html',
          body: '<!doctype html>',
        })
      const body = modules.get(url.pathname)
      return body
        ? route.fulfill({ contentType: 'text/javascript', body })
        : route.abort()
    })
    const a = await context.newPage()
    const b = await context.newPage()
    await Promise.all([
      a.goto('https://workspace.test'),
      b.goto('https://workspace.test'),
    ])
    await checkHistory(a, b)
    await checkIdentity(a, b)
    let serial = 0
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.constantFrom(...operations), {
          minLength: 1,
          maxLength: 14,
        }),
        fc.uint8Array({ maxLength: 64 }),
        (steps, bytes) =>
          trace(a, b, 'case-' + serial++, steps, Array.from(bytes)),
      ),
      {
        ...generation(0x73617665, 8),
        examples: [
          [['edit'], Uint8Array.of(0, 255)],
          [
            ['fork', 'delete race', 'reload', 'delete race', 'save'],
            Uint8Array.of(0, 255),
          ],
          [
            [
              'recreate',
              'save',
              'fork',
              'save',
              'race',
              'save',
              'save',
              'abort',
              'reload',
              'recreate',
            ],
            Uint8Array.of(7),
          ],
        ],
      },
    )
    return serial
  } finally {
    await context.close()
  }
}

if (import.meta.main) {
  const home = mkdtempSync(join(tmpdir(), 'potty-saves-'))
  let browser: Browser | undefined
  try {
    browser = await chromium.launch({
      executablePath: process.env.CHROME,
      env: { HOME: home, TMPDIR: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8' },
      args: [
        '--disable-background-networking',
        '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND',
      ],
    })
    const runs = await testSaveProperties(browser)
    console.log(
      'Verified',
      runs,
      'two-tab IndexedDB traces in Chromium',
      browser.version(),
    )
  } finally {
    await browser?.close()
    rmSync(home, { recursive: true, force: true })
  }
}
