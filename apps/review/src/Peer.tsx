import { useEffect, useMemo, useRef, useState } from 'react'
import { PottyPreview } from '@potty/react/preview'
import type { ServicePeer } from '@potty/session/peer'
import {
  displayOrigin,
  expiry,
  message,
  runIdentity,
  type Config,
  type Run,
} from './reviews.ts'
import { Brand, Modal, Problem, Tool } from './ui.tsx'
import { connection, type Connection } from './links.ts'

function Identity({
  peer,
  label,
  busy,
  approve,
}: {
  peer: ServicePeer
  label: string
  busy: boolean
  approve: (id: string) => void
}) {
  const [id, edit] = useState('')
  const valid = /^[a-f0-9]{64}$/.test(id) && id !== peer.id
  return (
    <>
      <p>
        Exchange the two public IDs through a trusted channel. Check the full ID
        with the person you intend to pair with.
      </p>
      <label>
        My peer ID
        <input
          readOnly
          value={peer.id}
          onFocus={(e) => e.currentTarget.select()}
        />
      </label>
      <label>
        Verified peer ID
        <input
          autoComplete="off"
          disabled={busy}
          value={id}
          onChange={(e) => edit(e.target.value.trim())}
          spellCheck={false}
          placeholder="64 hexadecimal characters"
        />
      </label>
      <div className="actions">
        <button
          type="button"
          className="primary"
          disabled={!valid || busy}
          onClick={() => approve(id)}
        >
          {label}
        </button>
      </div>
    </>
  )
}

export function Publish({
  config,
  run,
  accept,
  warn,
}: {
  config: Config
  run: Run
  accept: (link: Connection) => void
  warn: (text: string) => void
}) {
  const [service, pick] = useState(run.env.manifest.preview.service)
  const [allowWrites, permit] = useState(false)
  const [error, fail] = useState('')
  const [busy, work] = useState(false)
  const [peer, set] = useState<ServicePeer>()
  const pending = useRef<Connection | undefined>(undefined)
  useEffect(() => () => pending.current?.close(), [])
  async function begin() {
    work(true)
    fail('')
    try {
      const app = run.env.application(service)
      const link = connection(
        run,
        {
          service,
          allowWrites,
          label: 'Live application · Iroh',
          direction: 'publish',
          expiresAt: expiry(run.source),
        },
        warn,
      )
      pending.current = link
      const { openServicePeer } = await import('@potty/session/peer')
      const peer = await openServicePeer({
        role: 'publish',
        assets: '/potty/',
        relay: config.relay!,
        signal: link.signal,
        access: allowWrites ? 'interactive' : 'observe',
        serve: link.count(app.fetch),
        expiresAt: link.expiresAt,
      })
      link.bind(peer)
      set(peer)
    } catch (e) {
      pending.current?.close()
      fail(message(e))
    } finally {
      work(false)
    }
  }
  async function pair(id: string) {
    work(true)
    try {
      const link = pending.current!
      link.signal.throwIfAborted()
      await peer!.pair(id)
      link.signal.throwIfAborted()
      link.label = 'Iroh peer · ' + id.slice(0, 8) + '…' + id.slice(-8)
      accept(link)
      pending.current = undefined
    } catch (e) {
      pending.current?.close()
      set(undefined)
      fail(message(e))
    } finally {
      work(false)
    }
  }
  return (
    <section>
      <div className="grant-summary">
        <small>Sharing from this guest</small>
        <strong>{runIdentity(run)}</strong>
      </div>
      <p>
        Let one reviewer use the compiled frontend and the selected guest API
        for up to 10 minutes. They can choose <strong>Join live preview</strong>{' '}
        on this Potty host. Keep this tab open.
      </p>
      <label>
        Published backend
        <select
          disabled={!!peer || busy}
          value={service}
          onChange={(e) => {
            pick(e.target.value)
            permit(false)
          }}
        >
          {run.env
            .services()
            .filter((name) => name !== run.env.manifest.development)
            .map((name) => (
              <option key={name}>{name}</option>
            ))}
        </select>
      </label>
      <label className="permission">
        <input
          type="checkbox"
          disabled={!!peer || busy}
          checked={allowWrites}
          onChange={(e) => permit(e.target.checked)}
        />
        Allow POST, PUT, PATCH and DELETE
      </label>
      <p className="notice">
        GET and HEAD are always allowed. Even a read can disclose data or change
        state. Only share a service you trust. Relay host{' '}
        {new URL(config.relay!).host}.
      </p>
      {error && <Problem text={error} />}
      {!peer ? (
        <div className="actions">
          <button
            className="primary"
            type="button"
            disabled={busy}
            onClick={() => void begin()}
          >
            Create my ID
          </button>
        </div>
      ) : (
        <Identity
          peer={peer}
          label="Allow peer"
          busy={busy}
          approve={(id) => void pair(id)}
        />
      )}
    </section>
  )
}

export function JoinLive({
  config,
  leave,
}: {
  config: Config
  leave: () => void
}) {
  const [peer, set] = useState<ServicePeer>()
  const [busy, work] = useState(false)
  const [error, fail] = useState('')
  const [connected, show] = useState(false)
  const [allowWrites, permit] = useState(false)
  const [attempt, retry] = useState(0)
  const [loading, pending] = useState(true)
  const [life] = useState(() => new AbortController())
  useEffect(() => {
    const cleanup = () => life.abort()
    // A page restored by Back has already ended this lifetime.
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload()
    }
    window.addEventListener('pagehide', cleanup)
    window.addEventListener('pageshow', resume)
    return () => {
      cleanup()
      window.removeEventListener('pagehide', cleanup)
      window.removeEventListener('pageshow', resume)
    }
  }, [life])
  async function begin() {
    work(true)
    fail('')
    try {
      const { openServicePeer } = await import('@potty/session/peer')
      const link = await openServicePeer({
        role: 'receive',
        access: allowWrites ? 'interactive' : 'observe',
        assets: '/potty/',
        relay: config.relay!,
        expiresAt: Date.now() + 600000,
        signal: life.signal,
      })
      set(link)
      const closed = () => {
        if (!life.signal.aborted) {
          show(false)
          set(undefined)
          permit(false)
          pending(true)
          fail('Peer session ended. Create a new ID to reconnect.')
        }
      }
      if (link.signal.aborted) closed()
      else link.signal.addEventListener('abort', closed, { once: true })
      void link.closed.catch(() => {})
    } catch (error) {
      fail(message(error))
    } finally {
      work(false)
    }
  }
  async function pair(id: string) {
    work(true)
    fail('')
    try {
      await peer!.pair(id)
      life.signal.throwIfAborted()
      peer!.signal.throwIfAborted()
      show(true)
    } catch (e) {
      if (!peer?.signal.aborted) fail(message(e))
    } finally {
      work(false)
    }
  }
  const environment = useMemo(() => {
    if (!connected || !peer?.fetch) return
    const target = peer.fetch
    return {
      signal: peer.signal,
      async fetch(request: Request) {
        try {
          return await target(request)
        } catch (error) {
          if (!request.signal.aborted && !life.signal.aborted)
            fail(
              'The sender declined this request or the live connection ended.',
            )
          throw error
        }
      },
    }
  }, [connected, life, peer])
  if (!environment)
    return (
      <Modal title="Join live preview" close={leave}>
        <p>
          The app runs in the sender’s browser. Both people approve pairing for
          up to 10 minutes. Reads can reveal data or change state on some
          services.
        </p>
        <label className="permission">
          <input
            type="checkbox"
            disabled={!!peer || busy}
            checked={allowWrites}
            onChange={(e) => permit(e.target.checked)}
          />
          Allow this app to send changes
        </label>
        <p>
          POST, PUT, PATCH and DELETE require both people to opt in. Changes
          affect the sender’s session.
        </p>
        <p className="notice">
          Use only test data. This uses the relay at{' '}
          {new URL(config.relay!).host}. The sender must select Allow peer
          first.
        </p>
        {error && <Problem text={error} />}
        {peer ? (
          <Identity
            peer={peer}
            label="Pair and open"
            busy={busy}
            approve={(id) => void pair(id)}
          />
        ) : (
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={busy}
              onClick={() => void begin()}
            >
              Create my ID
            </button>
          </div>
        )}
      </Modal>
    )
  return (
    <section className="remote">
      <header className="top">
        <Brand />
        <span className="live-source">Live · Sender’s browser</span>
        <strong className="live-access">
          {peer?.access === 'interactive' ? 'Writes allowed' : 'Reads only'}
        </strong>
        <div className="controls push">
          <Tool
            compact
            icon="refresh"
            label="Refresh preview"
            disabled={loading}
            onClick={() => {
              fail('')
              pending(true)
              retry((n) => n + 1)
            }}
          />
          <button type="button" className="stop" onClick={leave}>
            Leave preview
          </button>
        </div>
      </header>
      {error && <Problem text={error} onClose={() => fail('')} />}
      {loading && <div role="status">Opening the live application…</div>}
      <PottyPreview
        className="remote-view"
        aria-busy={loading}
        createOrigin={() => displayOrigin(config)}
        environment={environment}
        refreshKey={attempt}
        onStatus={(status) => {
          pending(status.state === 'loading')
          if (status.state === 'error') fail(message(status.error))
          if (status.state === 'closed' && !life.signal.aborted)
            fail(
              (previous) => previous || 'Display closed. Refresh to reconnect.',
            )
        }}
      />
    </section>
  )
}
