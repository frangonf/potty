import { dimensions, MAX_TRANSFER_BYTES } from './pixels.ts'

// Fixed replies only. Never echo a path, arbitrary header, payload or decoder
// exception into a shell that may already be reading the next command.
export class GraphicsError extends Error {
  constructor(
    code: 'EINVAL' | 'ENOENT' | 'EACCES' | 'ENOSPC' | 'ENOTSUP' | 'E2BIG',
  ) {
    super(code)
  }
}

const numeric = {
  i: 0,
  I: 0,
  p: 0,
  q: 0,
  m: 0,
  f: 32,
  s: 0,
  v: 0,
  x: 0,
  y: 0,
  w: 0,
  h: 0,
  X: 0,
  Y: 0,
  c: 0,
  r: 0,
  z: 0,
  C: 0,
  U: 0,
  N: 0,
  S: 0,
  O: 0,
  P: 0,
  Q: 0,
  H: 0,
  V: 0,
}
const flags = { a: 't', t: 'd', d: 'a', o: '', e: '' }
const defaults = { ...numeric, ...flags }
export type Control = typeof numeric & typeof flags
export type ImageSource = (
  medium: string,
  name: Uint8Array,
  offset: number,
  size: number,
) => Uint8Array
type Execute = (
  p: Control,
  data: Uint8Array,
) => { id: number; frame?: number } | undefined
const encoder = new TextEncoder()
const invalid = () => new GraphicsError('EINVAL')

function header(text: string, p: Control) {
  const keys = new Set<string>()
  if (text.length > 512) throw invalid()
  if (!text) return keys
  for (const entry of text.split(',')) {
    const k = entry[0]!,
      value = entry.slice(2)
    if (entry[1] !== '=' || keys.has(k)) throw invalid()
    keys.add(k)
    if (Object.hasOwn(flags, k)) {
      if (!/^[a-zA-Z]$/.test(value)) throw invalid()
      p[k as keyof typeof flags] = value
    } else if (Object.hasOwn(numeric, k)) {
      if (!/^-?\d{1,10}$/.test(value)) throw invalid()
      const n = Number(value)
      if (
        k === 'z' || k === 'H' || k === 'V'
          ? n < -2147483648 || n > 2147483647
          : n < 0 || n > 0xffffffff
      )
        throw invalid()
      p[k as keyof typeof numeric] = n
    } else throw invalid()
  }
  if (p.m > 1 || p.q > 2 || (p.i && p.I)) throw invalid()
  if (!(p.a === 'q' && p.e) && (p.C > 1 || p.U > 1)) throw invalid()
  return keys
}

function part(text: string, more: boolean) {
  if (text.length > 4096) throw new GraphicsError('E2BIG')
  if (
    !/^[A-Za-z0-9+/]*={0,2}$/.test(text) ||
    (more && (!text.length || text.length % 4 || text.endsWith('=')))
  )
    throw invalid()
  const data = atob(text)
  const result = new Uint8Array(data.length)
  for (let i = 0; i < result.length; i++) result[i] = data.charCodeAt(i)
  return result
}

class Transfer {
  control: Control
  #bytes = new Uint8Array(4096)
  #used = 0
  #chunks = 0

  constructor(control: Control) {
    this.control = control
  }

  add(bytes: Uint8Array) {
    const size = this.#used + bytes.length
    if (size > MAX_TRANSFER_BYTES || ++this.#chunks > 8192)
      throw new GraphicsError('E2BIG')
    if (size > this.#bytes.length) {
      const next = new Uint8Array(
        Math.min(MAX_TRANSFER_BYTES, this.#bytes.length * 2),
      )
      next.set(this.#bytes)
      this.#bytes = next
    }
    this.#bytes.set(bytes, this.#used)
    this.#used = size
    return this.#bytes.subarray(0, size)
  }
}

const supported: Record<string, string> = {
  t: 'ftosvN',
  T: 'ftosvNpxywhXYcrCzU',
  p: 'pxywhXYcrCzU',
  f: 'ftosvNxyXYcrz',
  c: 'xywhXYcrC',
  a: 'svcrz',
  d: 'dpxyrz',
}

function features(p: Control, keys: Set<string>, local: boolean) {
  if (!p.i) throw invalid()
  if (!Object.hasOwn(supported, p.e)) return ''
  let result = ',e=' + p.e
  for (const k of keys) {
    if (!supported[p.e]!.includes(k) || k === 'q') continue
    const value = p[k as keyof Control]
    if (
      value === defaults[k as keyof Control] ||
      (k === 't' && (!local || !['s', 't', 'f'].includes(p.t))) ||
      (k === 'o' && value !== 'z') ||
      (k === 'f' && ![24, 100].includes(p.f)) ||
      (k === 'd' && !'ainrcpqxyzf'.includes(p.d.toLowerCase())) ||
      ('NCU'.includes(k) && value !== 1) ||
      (p.e === 'f' && k === 'X' && p.X !== 1) ||
      (p.e === 'a' && k === 's' && p.s > 3) ||
      ('fTt'.includes(p.e) &&
        (k === 's' || k === 'v') &&
        Number(value) > 4096) ||
      ((p.e === 'p' || p.e === 'T') &&
        (k === 'c' || k === 'r') &&
        Number(value) > 4096)
    )
      continue
    result += ',' + k + '=' + value
  }
  return result
}

export class KittyReceiver {
  #pending?: Transfer
  #execute: Execute
  #reply: (bytes: Uint8Array) => void
  #source?: ImageSource

  constructor(
    execute: Execute,
    reply: (bytes: Uint8Array) => void,
    source?: ImageSource,
  ) {
    this.#execute = execute
    this.#reply = reply
    this.#source = source
  }

  cancel() {
    this.#pending = undefined
  }

  command(text: string, overflow: boolean) {
    const next = { ...defaults }
    const transfer = this.#pending
    this.#pending = undefined
    let p = transfer?.control ?? next
    let suffix = '',
      status = 'OK',
      id = 0
    try {
      const separator = text.indexOf(';')
      const keys = header(separator < 0 ? text : text.slice(0, separator), next)
      const payload = separator < 0 ? '' : text.slice(separator + 1)
      if (overflow) throw new GraphicsError('E2BIG')
      if (next.a === 'q' && next.e) {
        // Feature queries are out of band. Even m=1 and an ignored payload
        // must not read a file, append a chunk, or cancel the current upload.
        this.#pending = transfer
        p = next
        suffix = features(p, keys, !!this.#source)
        id = p.i
      } else {
        const continuation =
          transfer &&
          next.a !== 'd' &&
          !next.i &&
          !next.I &&
          !next.s &&
          !next.v &&
          !keys.has('f')
        if (continuation) {
          if (
            [...keys].some((k) => !['a', 'q', 'm'].includes(k)) ||
            (keys.has('a') && next.a !== p.a)
          )
            throw invalid()
          if (keys.has('q')) p.q = next.q
        } else p = next
        if (p.e || (!Object.hasOwn(supported, p.a) && p.a !== 'q'))
          throw new GraphicsError('ENOTSUP')
        const upload = ['T', 't', 'f', 'q'].includes(p.a)
        if (
          (!upload && (payload || p.m || p.t !== 'd')) ||
          (p.a === 'q' && !p.i)
        )
          throw invalid()
        let bytes: Uint8Array = part(payload, !!next.m)
        if (p.t !== 'd') {
          if (!['s', 't', 'f'].includes(p.t) || !this.#source)
            throw new GraphicsError('EACCES')
          if (next.m || continuation || bytes.length > 4096) throw invalid()
          // A pooled POSIX object can exceed the current surface. Infer only
          // an uncompressed raw image whose payload length is unambiguous.
          const size =
            p.t === 's' && !keys.has('S') && !p.o && (p.f === 24 || p.f === 32)
              ? dimensions(p.s, p.v) * (p.f / 8)
              : p.S
          bytes = this.#source(p.t, bytes, p.O, size)
        } else if (continuation || next.m) {
          const upload = transfer ?? new Transfer(p)
          bytes = upload.add(bytes)
          if (next.m) {
            this.#pending = upload
            return
          }
        }
        const result = this.#execute(p, bytes)
        if (!result) return
        id = result.id
        if (result.frame) suffix = ',r=' + result.frame
        else if (p.p) suffix = ',p=' + p.p
      }
    } catch (error) {
      status = error instanceof GraphicsError ? error.message : 'EINVAL'
      id = p.i
      if (p.p) suffix = ',p=' + p.p
    }
    if (p.q === 2 || (p.q === 1 && status === 'OK') || (!p.i && !p.I)) return
    const identity =
      (id ? 'i=' + id : '') + (p.I ? (id ? ',' : '') + 'I=' + p.I : '')
    this.#reply(
      encoder.encode('\x1b_G' + identity + suffix + ';' + status + '\x1b\\'),
    )
  }
}
