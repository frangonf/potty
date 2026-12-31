import { useEffect, useRef, useState } from 'react'
import {
  inspectPairing,
  pairService,
  type PairingInfo,
} from '@potty/network/connect'
import {
  listGatewayServices,
  openGatewayService,
  type GatewayOffer,
} from '@potty/network/review-gateway'
import {
  listReviewEgress,
  openReviewEgress,
  type EgressOffer,
} from '@potty/session/egress'
import { createComposition } from '@potty/session/composition'
import {
  deadline,
  hostedId,
  expiry,
  message,
  runIdentity,
  type Config,
  type Run,
} from './reviews.ts'
import { connection, attach, type Connection } from './links.ts'
import { Problem, Tool } from './ui.tsx'
import { Outbound } from './Outbound.tsx'

function choices(run: Run) {
  return run.env
    .services()
    .filter((name) => name !== run.env.manifest.development)
}
function GrantRow({ entry }: { entry: Connection }) {
  const [calls, report] = useState(entry.calls)
  useEffect(() => {
    const interval = setInterval(() => report(entry.calls), 1000)
    return () => clearInterval(interval)
  }, [entry])
  const hosts = entry.requestedHosts
  const subject = runIdentity(entry.run) + ' · ' + entry.service
  return (
    <article>
      <strong>{entry.label}</strong>
      <span>
        {subject} · {entry.allowWrites ? 'Writes allowed' : 'GET and HEAD'}
      </span>
      <span>
        Until {new Date(entry.expiresAt).toLocaleTimeString()} · {calls}{' '}
        {calls === 1 ? 'request' : 'requests'}
      </span>
      {hosts && hosts.length > 0 && (
        <div className="requested-hosts">
          <small>First requested names, including denied requests</small>
          {hosts.map((host) => (
            <code key={host}>{host}</code>
          ))}
        </div>
      )}
      <button
        type="button"
        className="stop"
        aria-label={'Revoke ' + subject + ' · ' + entry.label}
        onClick={() => entry.close()}
      >
        Revoke
      </button>
    </article>
  )
}

type Grantee = {
  run: Run
  config: Config
  other?: Run
  links: Connection[]
  accept: (link: Connection) => void
  warn: (error: string) => void
}

export function Connections({
  run,
  config,
  other,
  links,
  accept,
  warn,
}: Grantee) {
  const [service, pick] = useState(run.env.manifest.preview.service)
  const ready =
    run.env.state === 'ready' && !run.env.unavailableServices().length
  const [target, select] = useState(other?.env.manifest.preview.service ?? '')
  const [mode, show] = useState<'local' | 'review' | 'gateway' | 'outbound'>()
  const [socketApproved, approveSocket] = useState(false)
  const [info, inspect] = useState<PairingInfo>()
  const code = useRef('')
  const [offers, list] = useState<GatewayOffer[]>()
  const [destinations, setDestinations] = useState<EgressOffer[]>()
  const [offer, choose] = useState<GatewayOffer>()
  const [writes, allow] = useState(false)
  const [error, fail] = useState('')
  const [busy, work] = useState(false)
  const draft = useRef<Connection | undefined>(undefined)
  const [query] = useState(() => new AbortController())
  useEffect(
    () => () => {
      query.abort()
      draft.current?.close()
      code.current = ''
    },
    [query],
  )

  function build(
    label: string,
    direction: Connection['direction'],
    allowWrites: boolean,
    expiresAt: number,
  ) {
    const value = connection(
      run,
      {
        label,
        direction,
        service: direction === 'guest' ? 'Guest outbound' : service,
        allowWrites,
        expiresAt,
      },
      warn,
    )
    draft.current = value
    return value
  }
  async function connect(action: () => Promise<Connection>) {
    if (busy) return
    work(true)
    fail('')
    try {
      const link = await action()
      query.signal.throwIfAborted()
      link.signal.throwIfAborted()
      accept(link)
      draft.current = undefined
    } catch (error) {
      draft.current?.close()
      fail(message(error))
    } finally {
      work(false)
    }
  }
  function check(input: HTMLInputElement) {
    fail('')
    approveSocket(false)
    try {
      const secret = input.value.trim()
      const details = inspectPairing(secret)
      if (details.origin !== location.origin) throw Error()
      input.value = ''
      code.current = secret
      inspect(details)
    } catch {
      input.value = ''
      fail('Use a current pairing code for this exact Potty origin.')
    }
  }
  async function local() {
    const invitation = info!
    const publish = invitation.mode === 'connect'
    const { wsPath } = invitation
    if (
      !choices(run).includes(service) ||
      (wsPath && (!publish || !socketApproved))
    )
      throw Error('Approve the service and its WebSocket path first.')
    const link = build(
      publish
        ? 'To local frontend ' +
            invitation.clientOrigin +
            ' via :' +
            invitation.port +
            (wsPath ? ' · WebSocket ' + wsPath : '')
        : 'From 127.0.0.1:' + invitation.port,
      publish ? 'publish' : 'replace',
      publish || invitation.allowWrites,
      Math.min(invitation.expiresAt, deadline(run.source)),
    )
    const secret = code.current
    code.current = ''
    inspect(undefined)
    approveSocket(false)
    const native = await pairService(secret, {
      signal: link.signal,
      serve: publish
        ? link.count((request) => run.env.fetchGuest(request, service))
        : undefined,
      webSocket: wsPath
        ? {
            path: wsPath,
            async open(channel, signal) {
              link.recordRequest()
              await run.env.webSocket(wsPath, [], channel, { service, signal })
            },
          }
        : undefined,
    })
    link.bind(native)
    if (native.fetch) attach(link, native.fetch)
    return link
  }
  async function combine() {
    if (!other) throw Error('Open a second review first.')
    const link = build(
      'From ' + runIdentity(other) + ' / ' + target,
      'replace',
      writes,
      expiry(run.source, other),
    )
    const group = createComposition(
      {
        version: 1,
        reviews: {
          here: { sha256: run.env.sha256 },
          there: { sha256: other.env.sha256 },
        },
        links: {
          backend: {
            from: { review: 'here', service },
            to: { review: 'there', service: target },
          },
        },
      },
      { reviews: { here: run.env, there: other.env }, signal: link.signal },
    )
    link.bind({ close: () => group.dispose() })
    await group.start()
    link.bind(
      await group.connect('backend', {
        methods: writes
          ? ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE']
          : ['GET', 'HEAD'],
        expiresAt: link.expiresAt,
        signal: link.signal,
      }),
    )
    return link
  }
  async function load(outbound = false) {
    show(outbound ? 'outbound' : 'gateway')
    list(undefined)
    setDestinations(undefined)
    work(true)
    fail('')
    try {
      if (outbound) {
        setDestinations(
          await listReviewEgress(hostedId(run.source), {
            signal: query.signal,
          }),
        )
        return
      }
      const choices = await listGatewayServices(hostedId(run.source), {
        signal: query.signal,
      })
      list(
        choices.filter(
          (value) =>
            value.service !== 'egress' &&
            value.service !== run.env.manifest.development &&
            run.env.services().includes(value.service),
        ),
      )
    } catch (e) {
      fail(message(e))
    } finally {
      work(false)
    }
  }
  async function gateway() {
    const item = offer!
    const link = build(
      item.kind + ' · ' + item.id + ' ' + item.path,
      'replace',
      writes,
      Math.min(expiry(run.source), Date.now() + item.ttlSeconds * 1000),
    )
    const provider = await openGatewayService(hostedId(run.source), item, {
      monitor: true,
      signal: link.signal,
      allowWrites: writes,
    })
    link.bind(provider)
    attach(link, provider.fetch)
    return link
  }
  async function outbound(item: EgressOffer, confirmed: boolean) {
    if (item.internet && !confirmed)
      throw Error('Confirm public HTTPS access first.')
    const link = build(
      (item.internet ? 'Public HTTPS · ' : '') +
        'http://' +
        item.host +
        item.path,
      'guest',
      false,
      Math.min(expiry(run.source), Date.now() + item.ttlSeconds * 1000),
    )
    const grant = await openReviewEgress(hostedId(run.source), item, {
      allowInternet: confirmed,
      monitor: true,
      signal: link.signal,
    })
    link.bind(grant)
    await run.env.attachEgress(grant)
    return link
  }
  const input = useRef<HTMLInputElement>(null)
  const picker = (
    <label>
      Guest service
      <select
        value={service}
        disabled={busy}
        onChange={(event) => {
          pick(event.target.value)
          approveSocket(false)
          allow(false)
        }}
      >
        {choices(run).map((key) => (
          <option key={key} value={key}>
            {key} · :{run.env.manifest.services[key]!.port}
          </option>
        ))}
      </select>
    </label>
  )
  const permissions = (
    <label className="permission">
      <input
        type="checkbox"
        checked={writes}
        disabled={busy}
        onChange={(e) => allow(e.currentTarget.checked)}
      />
      Also allow POST, PUT, PATCH and DELETE
    </label>
  )
  const warning = (
    <p className="notice">
      All app displays can use the selected route. GET and HEAD may disclose
      data or change state. Connect only a trusted test service with synthetic
      data.
    </p>
  )
  return (
    <section className="connections">
      {links.length > 0 && (
        <div className="grants">
          <h3>Active connections</h3>
          {links.map((entry) => (
            <GrantRow key={entry.identity} entry={entry} />
          ))}
        </div>
      )}
      {!ready && (
        <p>
          Restart the unavailable services or reset this review before creating
          a new connection.
        </p>
      )}
      {!mode && ready && (
        <>
          <p>
            Connect one service in <strong>{runIdentity(run)}</strong>. Each
            grant ends on expiry, reset, restart or when you close the review.
          </p>
          <div className="connection-options">
            {config.local && (
              <Tool
                icon="link"
                label="Local computer"
                onClick={() => show('local')}
              />
            )}
            {other &&
              other.env.state === 'ready' &&
              !other.env.unavailableServices().length && (
                <Tool
                  icon="compare"
                  label="Another review"
                  onClick={() => show('review')}
                />
              )}
            {run.source.id && config.gateway && (
              <Tool
                icon="lock"
                label="Approved services"
                onClick={() => void load()}
              />
            )}
            {run.source.id && config.gateway && run.env.egress && (
              <Tool
                icon="link"
                label="Guest outbound"
                disabled={links.some(
                  (item) => item.run === run && item.direction === 'guest',
                )}
                onClick={() => void load(true)}
              />
            )}
          </div>
          {!other && (
            <p className="notice">
              Open another review or compare a base to connect two guest
              services.
            </p>
          )}
        </>
      )}
      {mode && (
        <>
          <button
            type="button"
            className="back"
            disabled={busy}
            onClick={() => {
              code.current = ''
              inspect(undefined)
              approveSocket(false)
              fail('')
              choose(undefined)
              allow(false)
              show(undefined)
            }}
          >
            ← All connections
          </button>
          <div className="grant-summary">
            <small>
              {mode === 'outbound'
                ? 'Guest making requests'
                : mode === 'local' && info?.mode === 'connect'
                  ? 'Guest serving the local frontend'
                  : 'Guest whose displays will use the route'}
            </small>
            <strong>{runIdentity(run)}</strong>
            {mode === 'review' && other && (
              <>
                <small>Guest serving the requests</small>
                <strong>{runIdentity(other)}</strong>
              </>
            )}
          </div>
          {mode === 'local' && (
            <>
              {!info ? (
                <>
                  <p>
                    Run a foreground helper on this computer. Use your actual
                    ports and the exact origin of your local frontend.
                  </p>
                  <details>
                    <summary>Show CLI commands</summary>
                    <p>Local frontend to guest</p>
                    <code>
                      potty connect --origin {location.origin} --port 8000
                      --client-origin http://127.0.0.1:5173
                    </code>
                    <p>Preview to a local backend</p>
                    <code>
                      potty share --origin {location.origin} --port 8000
                    </code>
                  </details>
                  <label>
                    Pairing code
                    <input
                      type="password"
                      ref={input}
                      disabled={busy}
                      autoComplete="new-password"
                      spellCheck={false}
                      placeholder="potty1.…"
                    />
                  </label>
                  <p className="notice">
                    Only use a code from your own CLI. Keep the frontend key out
                    of this page.
                  </p>
                  <div className="actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => check(input.current!)}
                    >
                      Check pairing
                    </button>
                  </div>
                </>
              ) : (
                <>
                  {picker}
                  <p>
                    {info.mode === 'connect' ? (
                      <>
                        Let <strong>{info.clientOrigin}</strong> read and write
                        this guest service through local port {info.port}.
                      </>
                    ) : (
                      <>
                        Route requests for <strong>{service}</strong> to{' '}
                        <strong>127.0.0.1:{info.port}</strong> instead of the
                        guest.{' '}
                        {info.allowWrites
                          ? 'Writes allowed.'
                          : 'GET and HEAD only.'}
                      </>
                    )}{' '}
                    All paths. Expires by{' '}
                    {new Date(
                      Math.min(info.expiresAt, deadline(run.source)),
                    ).toLocaleTimeString()}
                    .
                  </p>
                  {info.wsPath && (
                    <label className="permission">
                      <input
                        type="checkbox"
                        checked={socketApproved}
                        disabled={busy}
                        onChange={(event) =>
                          approveSocket(event.currentTarget.checked)
                        }
                      />
                      <span>
                        Allow WebSocket writes on <strong>{info.wsPath}</strong>
                      </span>
                    </label>
                  )}
                  {info.mode === 'connect' ? (
                    <p className="notice">
                      Use a trusted frontend. It can read data from this service
                      and change its state. Keep the frontend key private.
                    </p>
                  ) : (
                    warning
                  )}
                  <div className="actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy || Boolean(info.wsPath && !socketApproved)}
                      onClick={() => void connect(local)}
                    >
                      Allow connection
                    </button>
                  </div>
                </>
              )}
            </>
          )}
          {mode === 'review' && other && (
            <>
              {picker}
              <p>
                Route requests for <strong>{service}</strong> to{' '}
                <strong>{target}</strong> on the other guest for up to 10
                minutes.
              </p>
              <label>
                Other backend
                <select
                  value={target}
                  disabled={busy}
                  onChange={(e) => {
                    select(e.target.value)
                    allow(false)
                  }}
                >
                  {choices(other).map((name) => (
                    <option key={name} value={name}>
                      {name} · :{other.env.manifest.services[name]!.port}
                    </option>
                  ))}
                </select>
              </label>
              {permissions}
              {warning}
              <div className="actions">
                <button
                  className="primary"
                  type="button"
                  disabled={busy}
                  onClick={() => void connect(combine)}
                >
                  Connect reviews
                </button>
              </div>
            </>
          )}
          {mode === 'outbound' && destinations && (
            <Outbound
              offers={destinations}
              busy={busy}
              approve={(target, confirmed) =>
                void connect(() => outbound(target, confirmed))
              }
            />
          )}
          {mode === 'gateway' && (
            <>
              {!!offers && !offers.length && (
                <p>No services are approved for this review.</p>
              )}
              {!!offers?.length && (
                <label>
                  Approved service
                  <select
                    value={offer?.id ?? ''}
                    disabled={busy}
                    onChange={(e) => {
                      const next = offers.find(
                        (item) => item.id === e.target.value,
                      )
                      choose(next)
                      allow(false)
                      if (next) pick(next.service)
                    }}
                  >
                    <option value="">Select a destination</option>
                    {offers.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.kind} · {item.id}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {offer && (
                <>
                  <p>
                    Route <strong>{offer.service}</strong> through {offer.id} on{' '}
                    {offer.path} for up to {Math.min(600, offer.ttlSeconds)}{' '}
                    seconds.
                  </p>
                  {offer.allowWrites && permissions}
                  {warning}
                  <div className="actions">
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => void connect(gateway)}
                    >
                      Allow service
                    </button>
                  </div>
                </>
              )}
            </>
          )}
        </>
      )}
      {busy && <p role="status">Connecting…</p>}
      {error && <Problem text={error} />}
    </section>
  )
}
