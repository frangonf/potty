import {
  GUEST_BUILD,
  fileManifest,
  type WorkFile,
} from '../../../packages/protocol/src/files.ts'

// Keep file contents out of the active guest's revision marker.
export type Revision = {
  name: string
  id: string
  revision: number
  paths: string[]
}

type Stored = {
  version: 1
  build: string
  id: string
  revision: number
  manifest: string
  files: WorkFile[]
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

export async function loadProject(name: string): Promise<SavedProject> {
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
  const { id, revision, files } = data
  const source: Revision = { name, id, revision, paths: [] }
  // Keep the revision available for explicit deletion even when this build
  // cannot safely restore or fork the contents.
  if (data.version !== 1 || data.build !== GUEST_BUILD)
    return { source, error: 'This workspace requires a different guest build.' }
  try {
    if (data.manifest !== (await manifest(files)))
      throw Error('This saved workspace is damaged.')
    source.paths = files.map((f) => f.path)
    return { source, files }
  } catch (e) {
    return { source, error: e.message }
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
}

export function deleteProject(source: Revision): Promise<void> {
  return transaction('readwrite', async (store) => {
    await checkRevision(store, source)
    await request(store.delete(source.name))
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
  const base = previous?.name === name ? previous : undefined
  const id = base?.id ?? crypto.randomUUID()
  const revision = (base?.revision ?? 0) + 1
  const data: Stored = {
    version: 1,
    build: GUEST_BUILD,
    id,
    revision,
    manifest: await manifest(files),
    files,
  }
  await transaction('readwrite', async (store) => {
    if (base) {
      await checkRevision(store, base)
      await request(store.put(data, name))
    } else await request(store.add(data, name))
  })
  return { name, id, revision, paths: files.map((f) => f.path) }
}
