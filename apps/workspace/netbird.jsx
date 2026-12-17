import React, { useEffect, useRef, useState } from 'react'
import { createGuest, forgetIdentity } from '@potty/session/guest'
import { alpine } from './alpine.mjs'
/** @import { DeviceChallenge, GuestOptions, NetbirdStatus as Status } from '@potty/session/guest' */
/** @import { Active, AnyWorkspace, DashboardProps, PeerStatus } from './types.ts' */

/** @param {Status} status */
function guidance({ management, signal, synced, peers, ping, exitNode }) {
  if (!management)
    return 'Management is disconnected. The displayed map may be stale.'
  if (!synced)
    return 'Waiting for the first network map. Check peer approval if this persists.'
  if (!signal)
    return 'The signal service is disconnected. Check the NetBird connection.'
  if (exitNode && !exitNode.ip)
    return 'No active exit route. Choose an offered exit or check group access, Auto Apply and ICMP permissions. Public traffic stays blocked.'
  if (ping?.result === 'reply') return 'The destination answered the last ping.'
  if (ping?.state === 'Routed')
    return ping.result === 'waiting'
      ? 'Waiting for an echo reply…'
      : 'The route is active. The destination or network may block ICMP. Try an HTTPS request.'
  if (ping?.state === 'Absent')
    return 'This address is not in the peer map. For a NetBird peer, check the account, approval, groups and access policy. For a LAN address, check the route.'
  if (!peers)
    return 'Check the account, approval and the setup key’s group. A policy must link this peer to the destination.'
  if (!ping && exitNode)
    return `Try ping -c 3 ${exitNode.dns} to check internet access, then ping -c 3 github.com to check DNS.`
  if (!ping)
    return 'Ping a peer from the shell to see its connection state here.'
  if (ping.result === 'failed')
    return 'The browser could not send or complete this ping.'
  if (ping.result === 'waiting') return 'Waiting for an echo reply…'
  if (ping.state === 'Connected')
    return 'The peer is connected. Check ICMP permission and the destination firewall. TCP may still work.'
  return 'The peer is visible. Check that it is online and both peers can reach a relay.'
}

/** @param {AnyWorkspace | null | undefined} workspace */
function usePeerStatus(workspace) {
  const [status, setStatus] = useState(/** @type {PeerStatus} */ (undefined))
  useEffect(() => {
    setStatus(undefined)
    if (!workspace) return
    const { onNetbirdStatus } = workspace
    /** @type {(() => void) | undefined} */
    let unsubscribe
    function update() {
      unsubscribe?.()
      if (!document.hidden) unsubscribe = onNetbirdStatus?.(setStatus)
    }
    document.addEventListener('visibilitychange', update)
    update()
    return () => {
      document.removeEventListener('visibilitychange', update)
      unsubscribe?.()
    }
  }, [workspace])
  return status
}

/** @param {PeerStatus} status */
export function networkLabel(status) {
  if (status === undefined) return 'NetBird · Checking…'
  if (!status) return 'NetBird · Status unavailable'
  if (!status.management || !status.signal) return 'NetBird · Disconnected'
  if (!status.ip || !status.synced) return 'NetBird · Waiting for map'
  return 'NetBird · ' + status.ip
}

/** @param {{ route: NonNullable<Status['exitNode']>, workspace: AnyWorkspace }} props */
function ExitPicker({ route, workspace }) {
  const [busy, working] = useState(false)
  const [error, report] = useState('')
  /** @param {string} value */
  async function change(value) {
    working(true)
    report('')
    try {
      await workspace.selectNetbirdExit?.(value || null)
    } catch {
      report('Exit unavailable. Check the network map and try again.')
    } finally {
      working(false)
    }
  }
  if (!route.available?.length) return null
  return (
    <>
      <label>
        Exit route
        <select
          disabled={busy}
          value={route.active || route.choice || ''}
          onChange={(event) => void change(event.target.value)}
        >
          <option value="">Off</option>
          {route.available.map((id) => (
            <option key={id} value={id}>
              {id}
            </option>
          ))}
        </select>
      </label>
      {error && <small role="alert">{error}</small>}
    </>
  )
}
/** @param {{ status: PeerStatus, workspace: AnyWorkspace }} props */
export function NetbirdStatus({ status, workspace }) {
  const ping = status?.ping
  return (
    <div role="region" aria-label="NetBird status" className="peer-card">
      <details open={window.innerWidth > 720}>
        <summary>
          NetBird ·{' '}
          {status?.ip || (status === null ? 'Unavailable' : 'Checking…')}
        </summary>
        {status ? (
          <>
            <strong>{status.name || 'Waiting for peer name'}</strong>
            <div>Management {status.management ? 'online' : 'offline'}</div>
            <div>Signal {status.signal ? 'online' : 'offline'}</div>
            <div>{status.synced ? 'Map synced' : 'Map pending'}</div>
            <div>
              {status.peers} {status.peers === 1 ? 'peer' : 'peers'} visible ·{' '}
              {status.connected} connected
            </div>
            {status.listening && (
              <strong>
                Published TCP · {status.listening.join(', ') || 'Stopped'}
              </strong>
            )}
            {status.exitNode && (
              <div className="ping-result">
                <strong>
                  {status.exitNode.ip
                    ? 'Exit via ' + status.exitNode.ip
                    : 'Waiting for exit node'}
                </strong>
                <ExitPicker route={status.exitNode} workspace={workspace} />
                <div>DNS · {status.exitNode.dns}</div>
              </div>
            )}
            {!!status.subnets?.length && (
              <small>Routed subnets · {status.subnets.join(', ')}</small>
            )}
            {ping && (
              <div className="ping-result">
                <strong>{ping.ip}</strong>
                <div>
                  {ping.state === 'Absent' ? 'No direct peer' : ping.state}
                </div>
                <div>
                  {
                    {
                      reply: 'Echo reply',
                      unanswered: 'No echo reply',
                      waiting: 'Ping pending',
                      failed: 'Ping failed',
                    }[ping.result]
                  }
                </div>
              </div>
            )}
            <p>{guidance(status)}</p>
            {status.exitNode?.ip && (
              <details>
                <summary>Check public IP</summary>
                <p>Run this in Alpine to ask ipify for the exit’s public IP.</p>
                <code>
                  ip=$(busybox wget -T 12 -O - https://api.ipify.org) &amp;&amp;
                  echo "$ip"
                </code>
              </details>
            )}
            {status.wasmBytes && (
              <small
                data-wasm-bytes={status.wasmBytes}
                title="NetBird worker linear memory only"
              >
                Peer WASM · {(status.wasmBytes / 1048576).toFixed(1)} MiB
              </small>
            )}
            <small>
              Linux uses a separate virtual Ethernet address. In NetBird’s Peers
              list, look under temporary peers.
            </small>
          </>
        ) : (
          <p>
            {status === null
              ? 'Cannot read the browser peer status.'
              : 'Reading the NetBird client…'}
          </p>
        )}
      </details>
    </div>
  )
}

/** @param {{ Dashboard: React.ComponentType<DashboardProps> }} props */
export function NetbirdWorkspace({ Dashboard }) {
  const [active, setActive] = useState(/** @type {Active | null} */ (null))
  const status = usePeerStatus(active?.privateNetwork ? active.workspace : null)
  const [loading, setLoading] = useState('')
  const [error, report] = useState('')
  /** @typedef {{ controller: AbortController, workspace?: AnyWorkspace }} Attempt */
  const current = useRef(/** @type {Attempt | null} */ (null))
  const secret = useRef(/** @type {HTMLInputElement | null} */ (null))
  const passphrase = useRef(/** @type {HTMLInputElement | null} */ (null))
  const [auth, setAuth] = useState(/** @type {DeviceChallenge | null} */ (null))
  const [device, setDevice] = useState(false)
  const [mode, setMode] = useState('temporary')
  /** @param {React.RefObject<HTMLInputElement | null>} field */
  const text = (field) => field.current?.value.trim() ?? ''
  async function forget() {
    if (
      !window.confirm(
        'Delete the encrypted browser identity for this management server? The server peer will remain until removed in NetBird.',
      )
    )
      return
    try {
      await forgetIdentity({
        managementURL: text(server),
        name: 'workspace',
      })
      setMode('temporary')
      report('Local identity cleared.')
    } catch {
      report(
        'Cannot clear identity. Close any other tabs using this peer and check the management URL.',
      )
    }
  }
  const server = useRef(/** @type {HTMLInputElement | null} */ (null))
  const [useExit, setUseExit] = useState(false)
  const publish = useRef(/** @type {HTMLInputElement | null} */ (null))
  const resolver = useRef(/** @type {HTMLInputElement | null} */ (null))
  const zone = useRef(/** @type {HTMLInputElement | null} */ (null))
  const privateResolver = useRef(/** @type {HTMLInputElement | null} */ (null))
  const secure =
    isSecureContext &&
    window.top === window.self &&
    (location.protocol === 'https:' ||
      (location.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)))
  function close() {
    const guest = current.current
    current.current = null
    if (secret.current) secret.current.value = ''
    if (passphrase.current) passphrase.current.value = ''
    setMode('temporary')
    guest?.controller.abort()
    if (guest?.workspace) {
      setLoading('Disconnecting…')
      void guest.workspace.dispose().finally(() => {
        if (!current.current) setLoading('')
      })
    }
    setActive(null)
    setAuth(null)
    setDevice(false)
    setUseExit(false)
    if (!guest?.workspace) setLoading('')
    report('')
  }
  useEffect(() => {
    window.addEventListener('pagehide', close)
    return () => window.removeEventListener('pagehide', close)
  }, [])
  /** @param {GuestOptions['netbird']} [netbird] */
  async function boot(netbird) {
    if (current.current) return
    /** @type {Attempt} */
    const attempt = { controller: new AbortController() }
    current.current = attempt
    setLoading(
      netbird
        ? 'Joining NetBird and starting Linux…'
        : 'Starting Linux offline…',
    )
    report('')
    try {
      const assets = new URL('./potty/', import.meta.url).href
      const workspace = await createGuest({
        assets,
        distro: netbird?.exitNode
          ? { url: new URL(alpine.file, assets).href, sha256: alpine.sha256 }
          : undefined,
        netbird,
        signal: attempt.controller.signal,
        onNetbirdAuth: (request) => {
          if (current.current === attempt) setAuth(request)
        },
      })
      if (current.current !== attempt) return void workspace.dispose()
      setAuth(null)
      attempt.workspace = workspace
      const id = await workspace.start()
      if (current.current === attempt)
        setActive({
          workspace,
          initial: { id, observe: false },
          privateNetwork: !!netbird,
        })
    } catch (e) {
      if (current.current !== attempt) return
      close()
      report(e.message)
    }
  }
  /** @param {React.FormEvent<HTMLFormElement>} event */
  function submit(event) {
    event.preventDefault()
    if (!secure || current.current) return
    const setupKey = secret.current?.value.trim()
    const identity = passphrase.current
      ? { name: 'workspace', passphrase: passphrase.current.value }
      : undefined
    if (secret.current) secret.current.value = ''
    if (passphrase.current) passphrase.current.value = ''
    void boot({
      setupKey,
      deviceLogin: device && mode !== 'restore' ? true : undefined,
      identity,
      managementURL: text(server),
      publish: publish.current?.value
        ? [
            {
              port: publish.current.valueAsNumber,
              guestPort: publish.current.valueAsNumber,
            },
          ]
        : undefined,
      privateDNS:
        text(zone) || text(privateResolver)
          ? [
              {
                suffix: text(zone),
                dns: text(privateResolver),
              },
            ]
          : undefined,
      exitNode: useExit ? { dns: text(resolver) } : undefined,
    })
  }
  if (active)
    return (
      <Dashboard
        {...active}
        netbirdStatus={status}
        leave={() => {
          if (
            window.confirm(
              'Stop this Linux guest and discard all sessions and files?',
            )
          )
            close()
        }}
      />
    )
  return (
    <div className="placeholder enrollment">
      <div>
        <div className="brand">
          <span className="mark">&gt;_</span> Potty <span>/</span> NetBird
        </div>
        <h1>Linux in this tab</h1>
        <p>
          Join your private network. All shells in this tab share the same
          NetBird peer.
        </p>
        {secure ? (
          <form autoComplete="off" onSubmit={submit}>
            <label>
              Management URL
              <input
                ref={server}
                type="url"
                required
                disabled={!!loading}
                spellCheck={false}
                defaultValue="https://api.netbird.io"
              />
            </label>
            <label>
              Peer identity
              <select
                value={mode}
                disabled={!!loading}
                onChange={(e) => setMode(e.target.value)}
              >
                <option value="temporary">Temporary</option>
                <option value="save">Save on this browser</option>
                <option value="restore">Unlock saved peer</option>
              </select>
            </label>
            {mode !== 'restore' && (
              <label className="exit-choice">
                <input
                  type="checkbox"
                  checked={device}
                  disabled={!!loading}
                  onChange={(e) => setDevice(e.target.checked)}
                />
                Sign in with device code
              </label>
            )}
            {mode !== 'restore' && !device && (
              <label>
                One-off setup key
                <input
                  ref={secret}
                  type="password"
                  autoComplete="off"
                  required
                  disabled={!!loading}
                  maxLength={64}
                  placeholder={
                    mode === 'save'
                      ? 'Paste a non-ephemeral key'
                      : 'Paste an ephemeral peer key'
                  }
                />
              </label>
            )}
            {mode !== 'temporary' && (
              <>
                <label>
                  Peer passphrase
                  <input
                    ref={passphrase}
                    type="password"
                    autoComplete="off"
                    disabled={!!loading}
                    required
                    minLength={12}
                    maxLength={1024}
                  />
                </label>
                <small>
                  Use a long unique passphrase. Only the encrypted peer key is
                  saved, one per management server. A temporary peer can expire.
                </small>
                {mode === 'restore' && !loading && (
                  <button type="button" onClick={forget}>
                    Forget saved peer
                  </button>
                )}
              </>
            )}
            <small>
              Verify the server above before joining. Use a restricted group.
              The setup key stays out of the shell and browser storage.
            </small>
            <label className="exit-choice">
              <input
                type="checkbox"
                checked={useExit}
                onChange={(e) => setUseExit(e.target.checked)}
                disabled={!!loading}
              />
              Use NetBird exit node
            </label>
            {useExit && (
              <>
                <small>
                  Start Alpine Linux with curl (4 MB). Select an offered exit
                  after joining or use Auto Apply. Public DNS queries go through
                  NetBird to this resolver.
                </small>
                <label>
                  Public DNS resolver (IPv4)
                  <input
                    ref={resolver}
                    required
                    disabled={!!loading}
                    spellCheck={false}
                    defaultValue="1.1.1.1"
                  />
                </label>
              </>
            )}
            <details>
              <summary>Private DNS</summary>
              <label>
                Domain suffix
                <input
                  ref={zone}
                  spellCheck={false}
                  disabled={!!loading}
                  placeholder="corp.example"
                />
              </label>
              <label>
                Private resolver (IPv4)
                <input
                  ref={privateResolver}
                  disabled={!!loading}
                  placeholder="10.1.0.53"
                />
              </label>
              <small>
                Only matching names go to this resolver via NetBird. No public
                retry.
              </small>
            </details>
            <details>
              <summary>Publish a guest service</summary>
              <label>
                Guest TCP port
                <input
                  ref={publish}
                  type="number"
                  min={1}
                  max={65535}
                  disabled={!!loading}
                  placeholder="Off"
                />
              </label>
              <small>
                Allows authorized NetBird peers to connect to this port on Linux
                loopback for this guest’s lifetime. Set a narrow inbound policy
                first.
              </small>
            </details>
            {!loading && (
              <button type="submit" className="primary">
                Join network
              </button>
            )}
          </form>
        ) : (
          <p role="alert">
            Open this page directly over HTTPS or localhost to join NetBird.
          </p>
        )}
        {auth && (
          <p>
            Check that you trust{' '}
            <a href={auth.url} target="_blank" rel="noopener noreferrer">
              {new URL(auth.url).origin}
            </a>{' '}
            before entering <strong>{auth.code}</strong> there. Only approve the
            sign-in you started.
          </p>
        )}
        {loading ? (
          <button onClick={close}>Cancel</button>
        ) : (
          <button type="button" onClick={() => boot()}>
            Start offline
          </button>
        )}
        <p role="status">{error || loading}</p>
        <small>Reloading ends the guest and discards its files.</small>
      </div>
    </div>
  )
}
