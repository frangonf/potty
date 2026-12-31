import type { HeadlessTerminal, Screen } from '@gkoreli/ghostty-vt-js/headless'
import type { Graphics, ImagePlacement } from '@potty/protocol'
import {
  GridAnchors,
  ImageFrame,
  placeholders,
  clipVirtual,
  TILE_SIZE,
} from './image-frame.ts'
import { GraphicsStream } from './graphics-stream.ts'
import {
  KittyReceiver,
  GraphicsError,
  type Control,
  type ImageSource,
} from './kitty.ts'
import {
  decodePixels,
  composite,
  MAX_IMAGE_BYTES,
  type Pixels,
} from './pixels.ts'

const MAX_IMAGES = 64,
  MAX_PLACEMENTS = 512,
  MAX_FRAMES = 64
const HOLD_MS = 250
const missing = () => new GraphicsError('ENOENT')
const invalid = () => new GraphicsError('EINVAL')
const full = () => new GraphicsError('ENOSPC')

type Placement = { control: Control; ref: number }
type Image = {
  id: number
  number: number
  anonymous: boolean
  frames: ImageFrame[]
  placements: Placement[]
  current: number
  state: number
  deadline: number
  loops: number
  played: number
  used: number
}

function lookup(image: Image, index: number) {
  const frame = image.frames[index - 1]
  if (!frame) throw missing()
  return frame
}

function advance(image: Image, now: number) {
  if (
    image.state < 2 ||
    image.frames.length < 2 ||
    !image.frames.some((f) => f.gap > 0)
  )
    return
  // Fall behind by at most one full cycle. Never spin on a gapless frame.
  for (let i = 0; i < image.frames.length && image.deadline <= now; i++) {
    let next = image.current + 1
    if (next === image.frames.length) {
      if (image.state === 2) return
      if (image.loops > 1 && ++image.played >= image.loops - 1) {
        image.state = 1
        return
      }
      next = 0
    }
    image.current = next
    image.deadline += image.frames[next]!.gap
  }
  if (image.deadline <= now)
    image.deadline = now + image.frames[image.current]!.gap
}

function animation(image: Image, p: Control, now: number) {
  if (p.s > 3) throw invalid()
  if (p.c) lookup(image, p.c)
  if (p.r) {
    const frame = lookup(image, p.r)
    if (p.z) frame.gap = Math.max(p.z, 0)
  }
  if (p.c) image.current = p.c - 1
  if (p.v) image.loops = p.v
  if (p.s === 1) image.played = 0
  if (p.s) image.state = p.s
  image.deadline = now + image.frames[image.current]!.gap
}

function compose(image: Image, p: Control) {
  const src = lookup(image, p.r || 1).pixels
  const dest = lookup(image, p.c || 1)
  const w = p.w || src.width,
    h = p.h || src.height
  if (src === dest.pixels && Math.abs(p.x - p.X) < w && Math.abs(p.y - p.Y) < h)
    throw invalid()
  composite(dest.pixels, src, p.X, p.Y, w, h, p.x, p.y, p.C === 1)
  dest.damage(p.x, p.y, w, h)
}

function crop(p: Control, pixels: Pixels) {
  const sx = p.x,
    sy = p.y
  const sw = Math.min(p.w || pixels.width, pixels.width - sx)
  const sh = Math.min(p.h || pixels.height, pixels.height - sy)
  if (sw <= 0 || sh <= 0 || p.c > 4096 || p.r > 4096) throw invalid()
  if (p.P || p.Q || p.H || p.V) throw new GraphicsError('ENOTSUP')
  return { sx, sy, sw, sh }
}

type Point = { x: number; y: number }

function layout(
  image: Image,
  p: Control,
  start: Point,
  cw: number,
  ch: number,
) {
  const source = crop(p, image.frames[0]!.pixels)
  const { sw, sh } = source
  // Defaults preserve the source pixels. One forced dimension scales the
  // other, two fit the source inside the selected grid without distortion.
  const availableW = p.c * cw - p.X,
    availableH = p.r * ch - p.Y
  const scale =
    p.c && p.r
      ? Math.min(availableW / sw, availableH / sh)
      : p.c
        ? availableW / sw
        : p.r
          ? availableH / sh
          : 1
  if (scale <= 0) return
  const w = sw * scale,
    h = sh * scale
  const width = w / cw,
    height = h / ch
  if (width > 65536 || height > 65536) return
  const cols = p.c || Math.ceil((p.X + w) / cw),
    rows = p.r || Math.ceil((p.Y + h) / ch)
  const rect = {
    ...source,
    id: image.id,
    z: p.z,
    width,
    height,
    x: start.x + (p.X + (p.c ? (availableW - w) / 2 : 0)) / cw,
    y: start.y + (p.Y + (p.r ? (availableH - h) / 2 : 0)) / ch,
  }
  return { rect, cols, rows }
}

export class TerminalGraphics {
  #term: HeadlessTerminal
  #anchors: GridAnchors
  #stream: GraphicsStream
  #receiver: KittyReceiver
  #primary = new Map<number, Image>()
  #alternate = new Map<number, Image>()
  #used = 0
  #tileKey = 0
  #nextId = 1
  #hold?: number
  #now: () => number

  constructor(
    term: HeadlessTerminal,
    reply: (bytes: Uint8Array) => void,
    source?: ImageSource,
    clock = () => performance.now(),
  ) {
    this.#term = term
    this.#now = clock
    this.#anchors = new GridAnchors(term)
    this.#receiver = new KittyReceiver(
      (p, bytes) => this.#command(p, bytes),
      reply,
      source,
    )
    this.#stream = new GraphicsStream({
      write: (bytes) => term.write(bytes),
      command: (data, overflow) => this.#receiver.command(data, overflow),
      cancel: () => this.#receiver.cancel(),
      plain: () => this.#receiver.cancel(),
      control: (cmd) => this.#control(cmd),
    })
  }
  get #images() {
    return this.#term.vt.isAlternateScreen() ? this.#alternate : this.#primary
  }

  get #cell() {
    const { width, height } = this.#term.cellPixels
    return { cw: width || 8, ch: height || 16 }
  }

  feed(bytes: Uint8Array) {
    this.#stream.push(bytes)
  }

  // A forgotten DEC 2026 end marker cannot permanently freeze an attachment.
  held() {
    if (!this.#term.vt.getMode(2026, false)) {
      this.#hold = undefined
      return false
    }
    const now = this.#now()
    this.#hold ??= now
    if (now - this.#hold < HOLD_MS) return true
    this.#term.vt.setMode(2026, false)
    this.#hold = undefined
    return false
  }

  #control(cmd: string) {
    if (cmd === 'reset') {
      this.#reset()
      return
    }
    if (cmd.startsWith('?')) {
      const modes = cmd.slice(1, -1).split(';')
      if (modes.includes('2026')) this.held()
      if (modes.some((mode) => ['47', '1047', '1049'].includes(mode))) {
        this.#receiver.cancel()
        if (!this.#term.vt.isAlternateScreen() && !modes.includes('47'))
          for (const image of this.#alternate.values()) this.#remove(image)
      }
    } else if (cmd === '2J') this.#deleteVisible(false)
  }

  #reset() {
    this.#receiver.cancel()
    this.#hold = undefined
    for (const bank of [this.#primary, this.#alternate])
      for (const image of bank.values()) this.#remove(image)
  }
  dispose() {
    this.#reset()
    this.#anchors.dispose()
  }

  #drop(image: Image, remove: (item: Placement) => boolean) {
    image.placements = image.placements.filter((item) => {
      if (!remove(item)) return true
      this.#anchors.drop(item.ref)
      return false
    })
  }
  #remove(image: Image) {
    this.#drop(image, () => true)
    const bank =
      this.#primary.get(image.id) === image ? this.#primary : this.#alternate
    bank.delete(image.id)
  }

  #reserve(bytes: number, keep?: Image) {
    const images = [...this.#primary.values(), ...this.#alternate.values()]
    let total = bytes
    for (const image of images)
      for (const frame of image.frames) total += frame.pixels.data.length
    if (
      keep &&
      bytes + keep.frames.length * keep.frames[0]!.pixels.data.length >
        MAX_IMAGE_BYTES
    )
      throw full()
    let count = images.length + (keep ? 0 : 1)
    // Prefer unplaced images, then the least recently used. Eviction always
    // releases the corresponding tracked references on the owning screen.
    if (total > MAX_IMAGE_BYTES || count > MAX_IMAGES) {
      images.sort(
        (a, b) =>
          Number(!!a.placements.length) - Number(!!b.placements.length) ||
          a.used - b.used,
      )
      for (const image of images) {
        if (image === keep) continue
        this.#remove(image)
        total -= image.frames.length * image.frames[0]!.pixels.data.length
        count--
        if (total <= MAX_IMAGE_BYTES && count <= MAX_IMAGES) break
      }
    }
  }

  #place(image: Image, p: Control) {
    const { cw, ch } = this.#cell
    if (p.X >= cw || p.Y >= ch) throw invalid()
    const size = layout(image, p, { x: 0, y: 0 }, cw, ch)
    if (!size) throw invalid()
    const replace = ({ control }: Placement) => !!p.p && control.p === p.p
    let count = 0
    for (const item of this.#images.values()) {
      if (!item.anonymous && item.id === image.id && item !== image) continue
      count += item.placements.length
    }
    if (count >= MAX_PLACEMENTS && !image.placements.some(replace)) throw full()
    const ref = p.U ? 0 : this.#anchors.pin()
    this.#drop(image, replace)
    image.placements.push({ ref, control: p })
    if (!p.U && !p.C) {
      // Index through the bottom margin so Ghostty scrolls the tracked point.
      const down = Math.min(size.rows - 1, this.#term.rows)
      this.#term.write(
        '\x1bD'.repeat(down) +
          '\x1b[' +
          Math.min(size.cols, this.#term.columns) +
          'C',
      )
    }
  }

  #edit(image: Image, p: Control, pixels: Pixels) {
    const base = image.frames[0]!.pixels
    if (
      p.X > 1 ||
      p.x + pixels.width > base.width ||
      p.y + pixels.height > base.height
    )
      throw invalid()
    let frame: ImageFrame
    // Naming an unallocated frame appends exactly one. Do not leave holes
    // or echo an ordinal that cannot subsequently be selected.
    const ordinal =
      p.r && p.r <= image.frames.length ? p.r : image.frames.length + 1
    if (ordinal <= image.frames.length) frame = lookup(image, ordinal)
    else {
      if (image.frames.length >= MAX_FRAMES) throw full()
      const source = p.c ? lookup(image, p.c).pixels : undefined
      this.#reserve(base.data.length, image)
      const data = source
        ? new Uint8Array(source.data)
        : new Uint8Array(base.data.length)
      if (!source && p.Y) {
        const view = new DataView(data.buffer)
        for (let i = 0; i < data.length; i += 4) view.setUint32(i, p.Y)
      }
      frame = new ImageFrame({ ...base, data })
      frame.gap = 40
      image.frames.push(frame)
    }
    composite(
      frame.pixels,
      pixels,
      0,
      0,
      pixels.width,
      pixels.height,
      p.x,
      p.y,
      p.X === 1,
    )
    frame.damage(p.x, p.y, pixels.width, pixels.height)
    if (p.z) frame.gap = Math.max(0, p.z)
    return ordinal
  }

  #allocateId() {
    // At most MAX_IMAGES are live, so a free nonzero u32 always exists.
    for (;;) {
      const id = this.#nextId
      this.#nextId = id === 0xffffffff ? 1 : id + 1
      if (!this.#images.has(id)) return id
    }
  }

  #byNumber(number: number) {
    if (!number) return
    let result: Image | undefined
    for (const image of this.#images.values())
      if (image.number === number) result = image
    return result
  }

  #deleteVisible(free: boolean) {
    const top = this.#term.vt.scrollbackRows()
    const { cw, ch } = this.#cell
    for (const image of this.#images.values()) {
      this.#drop(image, ({ control, ref }) => {
        if (!ref) return false
        const start = this.#anchors.point(ref, top)
        if (!start) return true
        const placement = layout(image, control, start, cw, ch)
        return !!placement && start.y + placement.rows > 0
      })
      if ((free || image.anonymous) && !image.placements.length)
        this.#remove(image)
    }
  }

  #delete(p: Control) {
    const target = p.d.toLowerCase(),
      free = p.d !== target
    if (target === 'a') return this.#deleteVisible(free)
    if (!'inrcpqxyzf'.includes(target)) throw invalid()
    const numbered = target === 'n' ? this.#byNumber(p.I) : undefined
    const top = this.#term.vt.scrollbackRows(),
      cursor = this.#anchors.cursor()
    const { cw, ch } = this.#cell
    for (const image of this.#images.values()) {
      if (
        (image.anonymous && 'irf'.includes(target)) ||
        (target === 'i' && image.id !== p.i) ||
        (target === 'n' && image !== numbered) ||
        (target === 'r' && (image.id < p.x || image.id > p.y))
      )
        continue
      if (target === 'f') {
        if (image.id !== p.i) continue
        const index = p.r ? p.r - 1 : image.current
        if (!image.frames[index]) continue
        if (image.frames.length === 1) {
          if (free) this.#remove(image)
        } else {
          image.frames.splice(index, 1)
          if (image.current > index || image.current === image.frames.length)
            image.current--
        }
        continue
      }
      const before = image.placements.length
      this.#drop(image, ({ control, ref }) => {
        if (target === 'i' || target === 'n') return !p.p || control.p === p.p
        if (target === 'r') return true
        if (target === 'z') return control.z === p.z
        if (!ref) return false
        const start = this.#anchors.point(ref, top)
        if (!start) return true
        const dimensions = layout(image, control, start, cw, ch)
        if (!dimensions) return false
        const { x, y } = target === 'c' ? cursor : { x: p.x - 1, y: p.y - 1 }
        return (
          (target === 'y' || (x >= start.x && x < start.x + dimensions.cols)) &&
          (target === 'x' || (y >= start.y && y < start.y + dimensions.rows)) &&
          (target !== 'q' || control.z === p.z)
        )
      })
      if (
        (free || image.anonymous) &&
        !image.placements.length &&
        (before > 0 || 'inr'.includes(target))
      )
        this.#remove(image)
    }
  }

  #command(p: Control, data: Uint8Array) {
    if (p.a === 'd') {
      this.#delete(p)
      return
    }
    const bank = this.#images
    if (p.a === 'q' || p.a === 't' || p.a === 'T') {
      if (p.o && p.o !== 'z') throw invalid()
      const pixels = decodePixels(data, p.f, p.s, p.v, p.o === 'z')
      if (p.a === 'q') return { id: p.i }
      const anonymous = !p.i && !p.I
      if (anonymous && (p.a === 't' || p.U)) return
      const id = p.i || this.#allocateId()
      const old = bank.get(id)
      const image: Image = {
        id,
        number: p.I,
        anonymous,
        placements: [],
        frames: [new ImageFrame(pixels)],
        state: 1,
        current: 0,
        loops: 1,
        played: 0,
        deadline: 0,
        used: ++this.#used,
      }
      if (p.a === 'T') this.#place(image, p)
      // An unnamed placement has an internal render ID only. Move it out
      // of the way if an application later claims that ID on the wire.
      if (old?.anonymous) {
        old.id = this.#allocateId()
        bank.delete(id)
        bank.set(old.id, old)
      } else if (old) this.#remove(old)
      this.#reserve(pixels.data.length)
      bank.set(id, image)
      return { id }
    }
    const image = p.I ? this.#byNumber(p.I) : bank.get(p.i)
    if (!image || image.anonymous) throw missing()
    image.used = ++this.#used
    switch (p.a) {
      case 'p':
        this.#place(image, p)
        break
      case 'f': {
        if (p.o && p.o !== 'z') throw invalid()
        const frame = this.#edit(
          image,
          p,
          decodePixels(data, p.f, p.s, p.v, p.o === 'z'),
        )
        return { id: image.id, frame }
      }
      case 'c':
        compose(image, p)
        break
      case 'a':
        animation(image, p, this.#now())
        return
      default:
        throw invalid()
    }
    return { id: image.id }
  }

  // Only the active screen needs timers. An off-screen placement or a
  // loading animation waiting for a frame cannot keep a worker busy.
  #next?: number
  get active() {
    return this.#images.size > 0
  }
  get next() {
    return this.#next
  }

  graphics(screen: Screen): Graphics | undefined {
    this.#next = undefined
    const bank = this.#images
    if (!bank.size) return
    const { cw, ch } = this.#cell
    const placements: ImagePlacement[] = []
    const virtual = new Map<string, ReturnType<typeof layout>>()
    const add = (rect: ImagePlacement) => {
      if (
        placements.length < 2048 &&
        rect.x < screen.columns &&
        rect.x + rect.width > 0 &&
        rect.y < screen.rows &&
        rect.y + rect.height > 0
      )
        placements.push(rect)
    }
    for (const image of bank.values()) {
      this.#drop(image, ({ control, ref }) => {
        const start = ref
          ? this.#anchors.point(ref, screen.top)
          : { x: 0, y: 0 }
        if (!start) return true
        const pos = layout(image, control, start, cw, ch)
        if (!pos) return false
        if (ref) add(pos.rect)
        else {
          virtual.set(image.id + '/' + control.p, pos)
          if (!virtual.has(image.id + '/0')) virtual.set(image.id + '/0', pos)
        }
        return false
      })
      if (image.anonymous && !image.placements.length) this.#remove(image)
    }
    if (virtual.size)
      placeholders(screen, (run) => {
        const layout = virtual.get(run.id + '/' + run.placement)
        if (!layout) return
        const rect = clipVirtual(layout.rect, run, layout.cols, layout.rows)
        if (rect) add(rect)
      })
    if (!placements.length) return
    placements.sort((a, b) => a.z - b.z || a.id - b.id)
    const now = this.#now()
    const images = Array.from(new Set(placements.map((p) => p.id)), (id) => {
      const image = bank.get(id)!
      advance(image, now)
      if (
        image.state > 1 &&
        image.frames.length > 1 &&
        image.frames.some((f) => f.gap > 0) &&
        !(image.state === 2 && image.current === image.frames.length - 1)
      )
        this.#next = Math.min(
          this.#next ?? Infinity,
          Math.max(16, image.deadline - now),
        )
      return image.frames[image.current]!.asset(id, () => ++this.#tileKey)
    })
    return { tileSize: TILE_SIZE, images, placements }
  }
}
