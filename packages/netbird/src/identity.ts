import { NetbirdError } from './errors.ts'
import type { EnrollmentConfig } from './peer.ts'

type StoredPeer = {
  salt: Uint8Array<ArrayBuffer>
  iv: Uint8Array<ArrayBuffer>
  box: ArrayBuffer
}

type Vault = {
  privateKey?: string
  save?: (value: string) => Promise<void>
  release(): Promise<void>
}

const utf8 = new TextEncoder()
const fail = () => new NetbirdError('IDENTITY')

export function scope(origin: string, name: string) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(name))
    throw fail()
  return 'netbird:v1:' + new URL(origin).origin + ':' + name
}

async function store<T>(
  key: string,
  action: (peers: IDBObjectStore, key: string) => IDBRequest<T>,
): Promise<T> {
  const db: IDBDatabase = await new Promise((resolve, reject) => {
    const req = indexedDB.open('potty-netbird', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('peers')
    req.onerror = () => reject(fail())
    req.onsuccess = () => resolve(req.result)
  })
  try {
    return await new Promise((resolve, reject) => {
      const tx = db.transaction('peers', 'readwrite')
      const req = action(tx.objectStore('peers'), key)
      tx.oncomplete = () => resolve(req.result)
      tx.onabort = () => reject(fail())
    })
  } finally {
    db.close()
  }
}

export async function forgetIdentity({
  managementURL = 'https://api.netbird.io',
  name,
}: {
  managementURL?: string
  name: string
}): Promise<void> {
  try {
    const key = scope(managementURL, name)
    await navigator.locks.request(key, { ifAvailable: true }, (lock) => {
      if (!lock) throw fail()
      return store(key, (db, k) => db.delete(k))
    })
  } catch {
    throw fail()
  }
}

// Hold the lease through peer shutdown. A second tab using the same key
// would displace a live peer. Worker exit still releases it on hard stops.

export async function unlock({
  identity,
  managementURL,
  setupKey,
  deviceLogin,
}: EnrollmentConfig & { identity: object }): Promise<Vault> {
  const ready: PromiseWithResolvers<Vault> = Promise.withResolvers()
  try {
    const id = scope(managementURL, identity.name)
    const additionalData = utf8.encode(id)
    const stopped = Promise.withResolvers<void>()
    function release() {
      stopped.resolve()
      // Wait until the browser has actually released the Web Lock.
      return lease
    }
    const lease: Promise<void> = navigator.locks.request(
      id,
      { ifAvailable: true },
      async (lock) => {
        if (!lock) throw fail()

        const record: StoredPeer | undefined = await store(id, (db, k) =>
          db.get(k),
        )
        if (Boolean(record) === Boolean(setupKey || deviceLogin)) throw fail()
        const salt = record?.salt ?? crypto.getRandomValues(new Uint8Array(16))
        const base = await crypto.subtle.importKey(
          'raw',
          utf8.encode(identity.passphrase),
          'PBKDF2',
          false,
          ['deriveKey'],
        )
        const key = await crypto.subtle.deriveKey(
          { name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        )
        const iv = record?.iv ?? crypto.getRandomValues(new Uint8Array(12))
        const params = { name: 'AES-GCM', iv, additionalData }
        if (record) {
          const bytes = await crypto.subtle.decrypt(params, key, record.box)
          ready.resolve({
            privateKey: new TextDecoder().decode(bytes),
            release,
          })
        } else {
          ready.resolve({
            release,
            async save(value) {
              try {
                if (!value) throw fail()
                const box = await crypto.subtle.encrypt(
                  params,
                  key,
                  utf8.encode(value),
                )
                await store(id, (db, k) => db.add({ salt, iv, box }, k))
              } catch {
                throw fail()
              }
            },
          })
        }
        await stopped.promise
      },
    )
    lease.catch(() => ready.reject(fail()))
  } catch {
    throw fail()
  }
  return ready.promise
}
