// The build supplies the matching Go runtime and pins this exact peer binary.
import './wasm_exec.mjs'
export async function join(url, key) {
  const res = await fetch(new URL('./netbird.wasm', import.meta.url), {
    mode: 'same-origin',
    credentials: 'omit',
    redirect: 'error',
    integrity: 'sha256-NETBIRD_DIGEST',
  })
  if (!res.ok) throw Error('Missing NetBird peer')
  const go = new globalThis.Go()
  const { instance } = await WebAssembly.instantiate(
    await res.arrayBuffer(),
    go.importObject,
  )
  const exit = go.run(instance).then(() => {
    throw Error('NetBird exited')
  })
  return Promise.race([globalThis.pottyNetbirdJoin(url, key), exit])
}
