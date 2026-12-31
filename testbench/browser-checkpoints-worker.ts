import { checkSupport } from 'unkernel/web'
import { makeAdapter } from '../dist/runtime/packages/sidecar/engine.mjs'
import { digest } from '../dist/runtime/packages/protocol/files.mjs'
import type { CreateTerminal } from '../packages/sidecar/src/types.ts'
import { createProbe } from './checkpoint-session.ts'

declare const VT_HASH: string

// Request an external RSS measurement while the history is still live.
// Only the test page can reply. No machine, PTY bytes or files cross this port.
function observe(): Promise<object> {
  return new Promise((resolve) => {
    self.onmessage = ({ data }) => resolve(data)
    postMessage('measure')
  })
}

async function probe() {
  if (!(await checkSupport()).ok) throw Error('Unsupported browser')
  async function asset(path: string) {
    const response = await fetch(path, {
      mode: 'same-origin',
      credentials: 'omit',
      redirect: 'error',
    })
    if (!response.ok) throw Error('Missing fixture')
    return new Uint8Array(await response.arrayBuffer())
  }
  const wasm = await asset('/ghostty.wasm')
  if ((await digest(wasm)) !== VT_HASH) throw Error('Unexpected terminal image')
  const create = makeAdapter(await WebAssembly.compile(wasm)) as CreateTerminal
  const { sequence, writer } = createProbe(
    await asset('/unkernel.wasm'),
    create,
    { observe },
  )
  const { report } = await sequence()
  const background = await writer()
  self.onmessage = null
  postMessage({ ...report, background })
}

await probe()
