import wire from '../protocol/wire.cjs'
import { projectClient } from '../../apps/web/client.mjs'
export { projectClient }
/** @import { Attachment, Listener, OpenOptions } from './index.mjs' */

// The gateway stays on loopback. A remote host must be forwarded to the same port.
/** @type {typeof import('./index.mjs').hostWorkspace} */
export function hostWorkspace(link, request = fetch) {
  if (
    typeof link !== 'string' ||
    !/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}\/#[-_a-zA-Z0-9]{43}$/.test(link)
  )
    throw Error('Expected a private Potty loopback link')
  const { origin, hash } = new URL(link)
  return sessions(
    projectClient(hash.slice(1), (path, options) =>
      request(origin + path, options),
    ),
  )
}

const actions = new Set([
  'input',
  'paste',
  'key',
  'mouse',
  'focus',
  'scroll',
  'resize',
  'rename',
  'kill',
])

// A channel is one disposable attachment. Only a session ID can be reattached.
/** @type {typeof import('./index.mjs').sessions} */
export function sessions(provider) {
  /** @type {Set<Attachment>} */
  const active = new Set()
  /** @type {Set<Promise<unknown>>} */
  const pending = new Set()
  /** @type {Map<string, Promise<void>>} */
  const releasing = new Map()
  /** @type {Promise<void> | undefined} */
  let closing
  function check() {
    if (closing) throw Error('Workspace closed')
  }
  /**
   * @param {OpenOptions} options
   * @param {Listener} receive
   * @returns {Promise<Attachment>}
   */
  async function connect(options, receive) {
    check()
    const { sessionId: target, observe = false } = options
    if (typeof receive !== 'function') throw Error('Missing listener')
    if (options.argv !== undefined) wire.validateArgv(options.argv)
    if (
      options.capture !== undefined &&
      (options.capture !== true ||
        !options.argv ||
        typeof provider.transcript !== 'function')
    )
      throw Error('Capture requires a supported task')
    if (options.name !== undefined)
      wire.validateRequest({ type: 'rename', name: options.name })
    if (
      target !== undefined &&
      (options.argv !== undefined || options.name !== undefined)
    )
      throw Error('Cannot launch while attaching')
    if (target !== undefined || observe)
      wire.validateRequest({ type: 'attach', sessionId: target })
    if (target && releasing.has(target)) {
      await releasing.get(target)
      check()
    }
    // The provider calls the listener before open resolves.
    let id = /** @type {string | undefined} */ (undefined)
    /** @type {Attachment | undefined} */
    let lease
    let ended = false,
      readOnly = observe,
      sequence = 0
    const channel = await provider.open(options, (m) => {
      if (closing || ended) return
      if (m.type === 'ready') {
        if (id || (target && m.sessionId !== target))
          throw Error('Unexpected session')
        wire.validateRequest({ type: 'attach', sessionId: m.sessionId })
        id = m.sessionId
        readOnly = observe || m.readOnly === true
      } else if (m.type === 'snapshot') {
        if (
          !id ||
          m.sessionId !== id ||
          !Number.isSafeInteger(m.sequence) ||
          m.sequence <= sequence
        )
          throw Error('Invalid snapshot sequence')
        wire.validateSnapshot(m.snapshot)
        sequence = m.sequence
      }
      if (m.type === 'error' || m.type === 'exit') {
        ended = true
        if (lease) active.delete(lease)
      }
      receive(m)
    })
    if (closing || !id) {
      await channel.detach()
      throw Error('Session unavailable')
    }
    const sessionId = id
    /** @type {Promise<void> | undefined} */
    let release
    /** @type {Attachment} */
    const attachment = {
      sessionId,
      id: channel.id,
      readOnly,
      send(event) {
        if (ended || closing || readOnly) return false
        wire.validateRequest(event)
        if (!actions.has(event.type)) throw Error('Invalid session action')
        return channel.send(event)
      },
      detach() {
        if (release) return release
        if (ended) return Promise.resolve()
        ended = true
        active.delete(attachment)
        release = Promise.resolve()
          .then(() => channel.detach())
          .finally(() => {
            if (releasing.get(sessionId) === release)
              releasing.delete(sessionId)
          })
        if (!readOnly) releasing.set(sessionId, release)
        track(release)
        return release
      },
    }
    lease = attachment
    if (!ended) active.add(attachment)
    return attachment
  }
  /**
   * @template T
   * @param {Promise<T>} promise
   */
  function track(promise) {
    pending.add(promise)
    const done = () => pending.delete(promise)
    promise.then(done, done)
    return promise
  }
  /**
   * @param {OpenOptions} options
   * @param {Listener} receive
   */
  function open(options, receive) {
    return track(connect(options, receive))
  }
  return {
    async list() {
      check()
      return provider.list()
    },
    async transcript(sessionId) {
      check()
      wire.validateRequest({ type: 'transcript', sessionId })
      if (typeof provider.transcript !== 'function')
        throw Error('Transcripts unavailable')
      const result = await provider.transcript(sessionId)
      check()
      wire.validateTranscript(result)
      return result
    },
    open,
    create: (receive, options = {}) => open(options, receive),
    async start(options = {}) {
      const lease = await open(options, () => {})
      await lease.detach()
      return lease.sessionId
    },
    attach: (sessionId, receive) => open({ sessionId }, receive),
    watch: (sessionId, receive) => open({ sessionId, observe: true }, receive),
    dispose() {
      return (closing ??= Promise.resolve().then(async () => {
        await Promise.allSettled([
          ...pending,
          ...[...active].map((lease) => lease.detach()),
        ])
        await provider.dispose?.()
      }))
    },
  }
}
