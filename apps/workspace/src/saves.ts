import {
  GUEST_BUILD,
  fileManifest,
  validateFiles,
  type WorkFile,
} from '../../../packages/protocol/src/files.ts'

// Keep file contents out of the active guest's revision marker.
export type Revision = {
  name: string
  id: string
  revision: number
  paths: string[]
}

export const REVISION_LIMIT = 5

type Snapshot = {
  revision: number
  manifest: string
  files: WorkFile[]
}

type Stored = Snapshot & {
  version: 1 | 2
  build: string
  id: string
  history?: Snapshot[]
}

export type SavedProject = {
  source: Revision
  files?: WorkFile[]
  error?: string
}

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

// Only await IDB requests within a transaction. Wait for the commit before
// reporting success since quota exhaustion can abort a successful put.
async function transaction<T>(
  mode: IDBTransactionMode,
  run: (store: IDBObjectStore) => Promise<T>,
): Promise<T> {
  const open = indexedDB.open('potty-workspaces', 1)
  open.onupgradeneeded = () => open.result.createObjectStore('projects')
  const db = await request(open)
  try {
    const tx = db.transaction('projects', mode)
    const done = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve()
      tx.onabort = () =>
        reject(tx.error ?? Error('Storage update interrupted.'))
    })
    const [result] = await Promise.all([run(tx.objectStore('projects')), done])
    return result
  } finally {
    db.close()
  }
}

function validName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9 ._-]{0,47}$/.test(name) &&
    name === name.trim()
  )
}

export async function savedNames(): Promise<string[]> {
  const keys = await transaction('readonly', (store) =>
    request(store.getAllKeys()),
  )
  return keys.filter(validName)
}

async function manifest(files: WorkFile[]) {
  const entries = await fileManifest(files)
  if (!entries.length) throw Error('Select at least one file.')
  return JSON.stringify(entries)
}

// Keep each project in one record. Version 1 has just a head revision.
// Never embed the previous record itself or its history would nest on every save.
function snapshots(data: Stored): Snapshot[] {
  if ((data.version !== 1 && data.version !== 2) || data.build !== GUEST_BUILD)
    throw Error('This workspace requires a different guest build.')
  // Version 1 never wrote a history field. Treat a conflicting tag as
  // damage so that the next save cannot silently drop earlier revisions.
  if (data.version === 1 && Object.hasOwn(data, 'history'))
    throw Error('This saved history is damaged.')
  const earlier = data.version === 1 ? [] : data.history
  if (!Array.isArray(earlier) || earlier.length >= REVISION_LIMIT)
    throw Error('This saved history is damaged.')
  let last = Infinity
  return [data, ...earlier].map(({ revision, manifest, files }) => {
    if (!Number.isSafeInteger(revision) || revision < 1 || revision >= last)
      throw Error('This saved history is damaged.')
    last = revision
    return { revision, manifest, files }
  })
}

async function verifySnapshot(
  name: string,
  id: string,
  { revision, files, manifest: expected }: Snapshot,
): Promise<SavedProject> {
  const source: Revision = { name, id, revision, paths: [] }
  try {
    if (expected !== (await manifest(files)))
      throw Error('This saved workspace is damaged.')
    source.paths = files.map((f) => f.path)
    return { source, files }
  } catch (e) {
    return { source, error: e.message }
  }
}

export async function loadHistory(name: string): Promise<SavedProject[]> {
  const data: Stored | undefined = await transaction('readonly', (store) =>
    request(store.get(name)),
  )
  if (!data) throw Error('Workspace missing. Storage may have been cleared.')
  if (
    !validName(name) ||
    typeof data.id !== 'string' ||
    data.id.length !== 36 ||
    !Number.isSafeInteger(data.revision) ||
    data.revision < 1
  )
    throw Error('This saved workspace is damaged.')
  const { id } = data
  // Check snapshots independently so a damaged save cannot hide healthy ones.
  try {
    return Promise.all(
      snapshots(data).map((snapshot) => verifySnapshot(name, id, snapshot)),
    )
  } catch (e) {
    // Keep incompatible records available for explicit deletion.
    return [
      {
        source: { name, id, revision: data.revision, paths: [] },
        error: e.message,
      },
    ]
  }
}

// Check and replace in a single transaction across tabs. A recreated
// workspace with the same name and revision has a different ID.
async function checkRevision(store: IDBObjectStore, expected: Revision) {
  const current: Stored | undefined = await request(store.get(expected.name))
  if (current?.id !== expected.id || current.revision !== expected.revision)
    throw Error(
      'Workspace changed or deleted. Restore it or save under a new name.',
    )
  return current
}

export function deleteProject(source: Revision): Promise<void> {
  const target = { ...source }
  return transaction('readwrite', async (store) => {
    await checkRevision(store, target)
    await request(store.delete(target.name))
  })
}

export async function saveProject(
  name: string,
  files: WorkFile[],
  previous?: Revision,
): Promise<Revision> {
  if (!validName(name))
    throw Error(
      'Use up to 48 letters, digits, spaces, dots, underscores or dashes. Start with a letter or digit.',
    )
  // Capture the revision and the bounded file contents before the first await.
  // An edit during hashing must never change the bytes committed to IndexedDB.
  const base = previous?.name === name ? { ...previous } : undefined
  validateFiles(files)
  const snapshot = files.map(({ path, bytes }) => ({
    path,
    bytes: new Uint8Array(bytes),
  }))
  const id = base?.id ?? crypto.randomUUID()
  const revision = (base?.revision ?? 0) + 1
  if (!Number.isSafeInteger(revision)) throw Error('Save under a new name.')
  const data: Stored = {
    version: 2,
    history: [],
    build: GUEST_BUILD,
    id,
    revision,
    manifest: await manifest(snapshot),
    files: snapshot,
  }
  await transaction('readwrite', async (store) => {
    if (base) {
      const prior = await checkRevision(store, base)
      data.history = snapshots(prior).slice(0, REVISION_LIMIT - 1)
      await request(store.put(data, name))
    } else await request(store.add(data, name))
  })
  return { name, id, revision, paths: snapshot.map((f) => f.path) }
}
