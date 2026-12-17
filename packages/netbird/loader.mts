// The build supplies the matching Go runtime and pins this exact peer binary.
import './wasm_exec.mjs'
import type { Join } from './peer.ts'

/** Globals that the Go runtime and the peer binary install. */
type GoGlobals = {
  Go: new () => {
    importObject: WebAssembly.Imports
    run(instance: WebAssembly.Instance): Promise<void>
  }
  pottyNetbirdJoin: Join
}

export const join: Join = async function (...args) {
  const res = await fetch(new URL('./netbird.wasm', import.meta.url), {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    integrity: 'sha256-NETBIRD_DIGEST',
  })
  if (!res.ok) throw Error('Missing NetBird peer')
  const host = globalThis as unknown as GoGlobals
  const go = new host.Go()
  const { instance } = await WebAssembly.instantiate(
    await res.arrayBuffer(),
    go.importObject,
  )
  const exit = go.run(instance).then(() => {
    throw Error('NetBird exited')
  })
  const peer = await Promise.race([host.pottyNetbirdJoin(...args), exit])
  const status = peer.status
  peer.status = async (target) => ({
    ...(await status(target)),
    wasmBytes: (instance.exports.mem as WebAssembly.Memory).buffer.byteLength,
  })
  return peer
}
