import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import type { TestContext } from 'node:test'
import type {
  GuestPty,
  ProviderOptions,
} from '../packages/session/src/types.ts'
import type { CreateTerminal, Terminal } from '../packages/sidecar/src/types.ts'
import { ptyProvider as runtime } from '../dist/runtime/packages/session/pty.mjs'
import { makeAdapter } from '../dist/runtime/packages/sidecar/engine.mjs'
import { verifyModule } from '../dist/runtime/packages/sidecar/vt.mjs'

const ptyProvider =
  runtime as typeof import('../packages/session/src/pty.ts').ptyProvider
// Match the browser worker's Uint8Array encoding. Node's Buffer would mask
// an accidental string conversion when measuring a binary keystroke.
const sidecar = createRequire(
  import.meta.resolve('../dist/runtime/packages/sidecar/vt.mjs'),
)
const wasm = readFileSync(sidecar.resolve('@gkoreli/ghostty-vt-js/wasm'))
verifyModule(wasm)
const createTerminal = makeAdapter(
  await WebAssembly.compile(wasm),
) as CreateTerminal

// Only the byte transport is synthetic. The provider and terminal engine run
// in process, with no child process, kernel, browser or network.
export class FakePty implements GuestPty {
  pid = 123
  closed = 0
  writes: string[] = []
  resizes: [number, number][] = []
  gate?: Promise<void>
  private stream!: ReadableStreamDefaultController<Uint8Array>
  output = new ReadableStream<Uint8Array>({
    start: (c) => {
      this.stream = c
    },
  })
  end = Promise.withResolvers<Awaited<GuestPty['ended']>>()
  ended = this.end.promise
  async write(data: Uint8Array | string) {
    this.writes.push(
      typeof data === 'string' ? data : new TextDecoder().decode(data),
    )
    await this.gate
  }
  resize(cols: number, rows: number) {
    this.resizes.push([cols, rows])
  }
  emit(text: string) {
    this.stream.enqueue(new TextEncoder().encode(text))
  }
  finish(code?: number) {
    this.end.resolve(
      code === undefined ? { type: 'closed' } : { type: 'exit', code },
    )
    this.stream.close()
  }
  async close() {
    if (++this.closed === 1) this.finish()
  }
}

export function ptyFixture(
  t: TestContext,
  options: Partial<ProviderOptions> = {},
) {
  const terminals: Terminal[] = []
  const ptys: FakePty[] = []
  const provider = ptyProvider({
    project: 'fixture',
    createTerminal(size) {
      const vt = createTerminal(size)
      terminals.push(vt)
      return vt
    },
    async spawn() {
      const pty = new FakePty()
      ptys.push(pty)
      return pty
    },
    ...options,
  })
  t.after(() => provider.dispose())
  return { provider, ptys, terminals }
}
