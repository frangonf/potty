import { createGuest } from '@potty/session/guest'
import type { Attachment } from '@potty/session'
import { mountTerminal } from '../../../packages/client-core/src/index.ts'

// BusyBox in the built-in image includes nc and wget. Serve one fixed file
// regardless of path. No part of a request becomes a command or filename.
const publish = String.raw`
set -e
busybox head -c 262144 /dev/urandom > /tmp/file
cat > /tmp/serve <<'EOF'
#!/bin/sh
echo open >> /tmp/requests
IFS= read -r -t 5 request || exit 1
case "$request" in 'GET /file HTTP/'*) echo GET >> /tmp/requests ;; *) exit 1 ;; esac
cr=$(printf '\r')
while :; do
  IFS= read -r -t 5 header || exit 1
  [ "$header" = "$cr" ] && break
done
printf 'HTTP/1.0 200 OK\r\nContent-Length: 262144\r\n\r\n'
cat /tmp/file
EOF
chmod 700 /tmp/serve
busybox nc -lk -s 127.0.0.1 -p 8080 -e /tmp/serve &
busybox sha256sum /tmp/file
exec /bin/sh -i`
const receive = `
set -e
cat > /tmp/get <<'EOF'
#!/bin/sh
busybox wget -T 12 -q -O /tmp/received http://peer.potty.test:8080/file &&
  test "$(busybox wc -c < /tmp/received)" = 262144 &&
  busybox sha256sum /tmp/received
EOF
chmod 700 /tmp/get
export PATH="$PATH:/tmp"
exec /bin/sh -i`

const start = document.querySelector<HTMLButtonElement>('#start')!
const stop = document.querySelector<HTMLButtonElement>('#stop')!
const copy = document.querySelector<HTMLButtonElement>('#copy')!
const pair = document.querySelector<HTMLButtonElement>('#pair')!
const role = document.querySelector<HTMLSelectElement>('#role')!
const relay = document.querySelector<HTMLInputElement>('#relay')!
const local = document.querySelector<HTMLInputElement>('#local')!
const remote = document.querySelector<HTMLInputElement>('#peer')!
const status = document.querySelector<HTMLOutputElement>('#status')!
const pane = document.querySelector<HTMLElement>('.view')!

let current: AbortController | undefined
function finish(message: string) {
  current?.abort()
  current = undefined
  start.disabled = role.disabled = relay.disabled = false
  stop.disabled = pair.disabled = copy.disabled = remote.disabled = true
  pair.onclick = null
  copy.textContent = 'Copy ID'
  local.value = remote.value = ''
  status.textContent = message
  pane.textContent = 'Guest stopped'
}

async function launch() {
  current = new AbortController()
  const { signal } = current
  start.disabled = role.disabled = relay.disabled = true
  stop.disabled = false
  status.textContent = 'Starting…'
  const mode = role.value === 'publish' ? 'publish' : 'dial'
  let attachment: Attachment | undefined
  try {
    let initialSize: { cols: number; rows: number } | undefined
    const view = mountTerminal(
      pane,
      (event) => {
        if (event.type === 'resize')
          initialSize = { cols: event.cols, rows: event.rows }
        return attachment?.send(event) ?? false
      },
      { fontSize: 14 },
    )
    signal.addEventListener('abort', () => view.dispose(), { once: true })
    view.resize()
    const guest = await createGuest({
      signal,
      initialSize,
      memoryMiB: 256,
      iroh: { mode, relay: relay.value.trim(), port: 8080 },
    })
    if (signal.aborted) return guest.dispose()
    signal.addEventListener(
      'abort',
      () => {
        void guest.dispose()
      },
      { once: true },
    )
    const link = guest.iroh!
    attachment = await guest.create(
      (event) => {
        if (signal.aborted) return
        if (event.type === 'snapshot') view.render(event.snapshot)
        if (event.type === 'error') finish(event.message)
        if (event.type === 'exit') finish('Guest exited')
      },
      { argv: ['/bin/sh', '-c', mode === 'publish' ? publish : receive] },
    )
    signal.throwIfAborted()
    view.resize()
    view.status('Browser Linux')
    local.value = link.id
    status.textContent = 'Waiting for a peer ID'
    copy.disabled = pair.disabled = remote.disabled = false
    pair.onclick = async () => {
      remote.disabled = pair.disabled = true
      try {
        await link.pair(remote.value.trim())
        if (signal.aborted) return
        status.textContent =
          mode === 'publish'
            ? 'Peer allowed on port 8080'
            : 'Peer selected · Type get to fetch'
        view.focus()
      } catch (error) {
        if (signal.aborted) return
        status.textContent = error.message
        remote.disabled = pair.disabled = false
      }
    }
  } catch (error) {
    if (!signal.aborted) finish(error.message)
  }
}
start.onclick = launch
stop.onclick = () => finish('Stopped')
copy.onclick = async () => {
  local.select()
  const id = local.value
  try {
    await navigator.clipboard.writeText(id)
    if (local.value === id) copy.textContent = 'Copied'
  } catch {
    if (local.value === id) status.textContent = 'Copy the selected ID manually'
  }
}
window.addEventListener('pagehide', () => finish('Stopped'))
