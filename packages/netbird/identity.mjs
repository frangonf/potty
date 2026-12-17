import { NetbirdError } from './errors.mjs'
/** @import { EnrollmentConfig } from './peer.ts' */
/** @typedef {{ salt: Uint8Array<ArrayBuffer>, iv: Uint8Array<ArrayBuffer>, box: ArrayBuffer }} StoredPeer */
/** @typedef {{ privateKey?: string, save?: (value: string) => Promise<void> }} Vault */
const utf8 = new TextEncoder()
const fail = () => new NetbirdError('IDENTITY')
/**
 * @param {string} origin
 * @param {string} name
 */
function scope(origin, name) {
  if (typeof name !== 'string' || !/^[a-zA-Z0-9_-]{1,64}$/.test(name))
    throw fail()
  return 'netbird:v1:' + new URL(origin).origin + ':' + name
}
/**
 * @template T
 * @param {string} key
 * @param {(peers: IDBObjectStore, key: string) => IDBRequest<T>} action
 * @returns {Promise<T>}
 */
async function store(key, action) {
  /** @type {IDBDatabase} */
  const db = await new Promise((resolve, reject) => {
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
/**
 * @param {{ managementURL?: string, name: string }} options
 * @returns {Promise<void>}
 */
export async function forgetIdentity({
  managementURL = 'https://api.netbird.io',
  name,
}) {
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

// Keep the lease until this dedicated worker exits. A second tab using the
// same WireGuard key would displace the first one on the overlay.
/**
 * @param {EnrollmentConfig & { identity: object }} config
 * @returns {Promise<Vault>}
 */
export async function unlock({
  identity,
  managementURL,
  setupKey,
  deviceLogin,
}) {
  /** @type {PromiseWithResolvers<Vault>} */
  const ready = Promise.withResolvers()
  try {
    const id = scope(managementURL, identity.name)
    const additionalData = utf8.encode(id)
    navigator.locks
      .request(id, { ifAvailable: true }, async (lock) => {
        if (!lock) throw fail()
        /** @type {StoredPeer | undefined} */
        const record = await store(id, (db, k) => db.get(k))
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
          ready.resolve({ privateKey: new TextDecoder().decode(bytes) })
        } else {
          ready.resolve({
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
        await new Promise(() => {})
      })
      .catch(() => ready.reject(fail()))
  } catch {
    throw fail()
  }
  return ready.promise
}
