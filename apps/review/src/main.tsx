import { useEffect, useRef, useState, type ReactNode } from 'react'
import type { ReviewStep } from '@potty/session/environment'
import { createRoot } from 'react-dom/client'
import {
  Brand,
  Icon,
  Modal,
  Problem,
  Tool,
  restoreReviewFocus,
  useModal,
} from './ui.tsx'
import { Standby, useStandby } from './Standby.tsx'
import { Launch } from './Launch.tsx'
import { Find } from './Find.tsx'
import { Connections } from './Connections.tsx'
import { JoinLive, Publish } from './Peer.tsx'
import type { Connection } from './links.ts'
import { Desk, LayoutControl, runName } from './Desk.tsx'
import {
  installation,
  layout,
  link,
  message,
  prepare,
  read,
  fingerprint,
  revision,
  runIdentity,
  selection,
  short,
  type Config,
  type Layout,
  type Mode,
  type Run,
  type Selection,
  type Source,
} from './reviews.ts'

type Frame = { run: Run; version: number; reset: number; refresh: number }
const pane = (run: Run): Frame => ({ run, version: 0, reset: 0, refresh: 0 })
const steps: Record<ReviewStep, string> = {
  assets: 'Checking runtime files',
  kernel: 'Booting the Linux kernel',
  preload: 'Loading the interpreter',
  install: 'Preparing the workspace',
  services: 'Starting guest services',
  snapshot: 'Saving a local reset point',
  restore: 'Restoring the reset point',
  attach: 'Connecting to the workspace',
}
type Operation = { label: string; stage?: ReviewStep; cancel?: () => void }
function Busy({ label, stage, cancel }: Operation) {
  const progress = useModal()
  const [elapsed, update] = useState(0)
  useEffect(() => {
    const start = performance.now()
    const timer = setInterval(
      () => update(Math.round((performance.now() - start) / 1000)),
      1000,
    )
    return () => clearInterval(timer)
  }, [])
  return (
    <dialog
      ref={progress}
      aria-label={label}
      className="progress"
      // Repeated Escape presses override a prevented cancel event. Keep an
      // operation that cannot stop visible until it settles.
      closedby={cancel ? 'closerequest' : 'none'}
      onCancel={(event) => {
        event.preventDefault()
        cancel?.()
      }}
    >
      <Brand />
      <h2 role="status">{stage ? steps[stage] : label}</h2>
      <div className="activity" />
      <p>
        {elapsed}s elapsed ·{' '}
        {elapsed >= 12
          ? 'First runs may need more time to load the runtime.'
          : 'Running on this device.'}
      </p>
      {cancel && (
        <button type="button" onClick={cancel}>
          Cancel
        </button>
      )}
    </dialog>
  )
}

function Workspace({
  config,
  selected,
  choose,
}: {
  config: Config
  selected: Selection
  choose: (source: Source | null) => void
}) {
  const { source, base } = selected
  const [joining, join] = useState(false)
  const [frames, show] = useState<Frame[]>([])
  const [position, focus] = useState(0)
  const [compare, pair] = useState(false)
  const [mode, layoutMode] = useState<Layout>(() => layout(source))
  const [error, notify] = useState('')
  const [confirm, ask] = useState<
    | 'reset'
    | 'recover'
    | 'stop'
    | 'close'
    | 'other'
    | 'share'
    | 'connect'
    | 'peer'
  >()
  const standby = useStandby(config, notify)
  const [busy, working] = useState<Operation>()
  function onProgress(stage: ReviewStep) {
    working((current) => current && { ...current, stage })
  }
  const [links, track] = useState<Connection[]>([])
  const internetOn = links.some((item) => item.requestedHosts !== undefined)
  const [copied, mark] = useState(false)
  const operation = useRef<AbortController | undefined>(undefined)
  const owners = useRef(new Set<Run['env']>())
  const dirty = useRef(new Set<string>())
  const active = frames[position]
  const current = active?.run
  const multiple = frames.length === 2
  useEffect(() => {
    if (multiple && !compare) restoreReviewFocus()
  }, [multiple, compare])
  useEffect(() => {
    const stop = () => {
      operation.current?.abort()
      for (const env of owners.current) void env.dispose()
      owners.current.clear()
    }
    const resume = (event: PageTransitionEvent) => {
      if (event.persisted) location.reload()
    }
    window.addEventListener('pagehide', stop)
    window.addEventListener('pageshow', resume)
    return () => {
      stop()
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('pageshow', resume)
    }
  }, [])
  useEffect(() => {
    const media = matchMedia('(max-width:760px)')
    const collapse = () => {
      if (media.matches) layoutMode((was) => (was === 'split' ? 'app' : was))
    }
    media.addEventListener('change', collapse)
    return () => media.removeEventListener('change', collapse)
  }, [])
  async function task(
    label: string,
    action: (signal: AbortSignal) => Promise<void>,
    cancel = false,
  ) {
    if (operation.current) return
    const stop = new AbortController()
    operation.current = stop
    ask(undefined)
    notify('')
    working({ label, cancel: cancel ? () => stop.abort() : undefined })
    try {
      await action(stop.signal)
    } catch (e) {
      if (!stop.signal.aborted) notify(message(e))
    } finally {
      operation.current = undefined
      working(undefined)
    }
  }
  function watch(env: Run['env']) {
    env.onState((state) => {
      if (state === 'failed' && owners.current.has(env)) {
        standby.clear()
        show((list) => [...list])
      }
    })
  }
  async function recover(run: Run) {
    if (run.env.state !== 'failed') return
    await task(
      'Starting fresh Linux',
      async (signal) => {
        const env = prepare(
          config,
          run.source,
          run.env.mode,
          signal,
          false,
          onProgress,
        )
        owners.current.add(env)
        try {
          await env.start()
          signal.throwIfAborted()
          watch(env)
        } catch (error) {
          owners.current.delete(env)
          await env.dispose()
          throw error
        }
        // The replacement holds the original files, not the fork's edits.
        const kind = run.kind === 'fork' ? 'linked' : run.kind
        const next = pane({ ...run, key: crypto.randomUUID(), kind, env })
        if (env.unavailableServices().length) layoutMode('terminal')
        owners.current.delete(run.env)
        dirty.current.delete(run.key)
        show((list) => list.map((item) => (item.run === run ? next : item)))
        await run.env.dispose()
      },
      true,
    )
  }
  async function launch(
    kind: Run['kind'],
    mode: Mode = 'review',
    other?: Source,
    egress = false,
  ) {
    if (kind !== 'primary' && (!current || multiple)) return
    const label =
      kind === 'fork'
        ? 'Forking selected files'
        : kind === 'base'
          ? 'Starting base revision'
          : mode === 'review'
            ? 'Starting browser Linux'
            : 'Starting Linux and Vite'
    await task(
      label,
      async (signal) => {
        const input =
          other ??
          (kind === 'base'
            ? await read(config, base!.id, signal)
            : kind === 'fork'
              ? current!.source
              : source)
        if (
          kind === 'base' &&
          (source.metadata.visibility === 'local' ||
            input.metadata.visibility === 'local' ||
            input.metadata.repository !== source.metadata.repository)
        )
          throw Error('Base repository changed.')
        const prepared = await standby.take(
          input,
          egress ? undefined : kind === 'fork' ? current!.env.mode : mode,
          signal,
        )
        try {
          const env =
            kind === 'fork'
              ? await current!.env.fork({ signal, onProgress, prepared })
              : prepare(
                  config,
                  input,
                  mode,
                  signal,
                  kind === 'primary' && egress,
                  onProgress,
                  prepared,
                )
          owners.current.add(env)
          try {
            await env.start()
            signal.throwIfAborted()
            watch(env)
            const next = pane({
              key: crypto.randomUUID(),
              source: input,
              kind,
              env,
            })
            const needsRepair = env.unavailableServices().length > 0
            if (kind === 'primary') {
              show([next])
              focus(0)
              pair(false)
              layoutMode(needsRepair ? 'terminal' : layout(input))
            } else {
              show((list) => [...list, next])
              pair(!needsRepair)
              if (needsRepair) {
                focus(1)
                layoutMode('terminal')
              }
            }
          } catch (e) {
            owners.current.delete(env)
            await env.dispose()
            throw e
          }
        } finally {
          prepared?.dispose()
        }
      },
      true,
    )
  }
  async function stop(one: boolean) {
    standby.clear()
    await task(one ? 'Closing comparison' : 'Stopping review', async () => {
      await Promise.all(
        (one ? frames.slice(1) : frames).map(async (frame) => {
          dirty.current.delete(frame.run.key)
          owners.current.delete(frame.run.env)
          await frame.run.env.dispose()
        }),
      )
      show(one ? frames.slice(0, 1) : [])
      pair(false)
      focus(0)
    })
  }
  async function replace(run: Run, name?: string) {
    standby.clear()
    await task(
      name ? 'Restarting ' + name : 'Restoring initial state',
      async () => {
        if (name) {
          // A failed readiness check leaves Linux ready for repairs.
          // The old displays and grants are gone in either case.
          try {
            await run.env.restart(name)
          } catch (error) {
            if (run.env.state !== 'ready') throw error
            notify(message(error))
          }
        } else {
          await run.env.reset()
          if (run.env.unavailableServices().length) layoutMode('terminal')
          dirty.current.delete(run.key)
        }
        show((list) =>
          list.map((frame) =>
            frame.run !== run
              ? frame
              : {
                  ...frame,
                  version: frame.version + 1,
                  reset: frame.reset + Number(!name),
                },
          ),
        )
      },
    )
  }
  function approve(entry: Connection) {
    entry.signal.throwIfAborted()
    const { run, direction } = entry
    const generation = run.env.signal
    const refresh = () => {
      if (direction === 'replace' && !generation.aborted)
        show((list) =>
          list.map((frame) =>
            frame.run === run
              ? { ...frame, refresh: frame.refresh + 1 }
              : frame,
          ),
        )
    }
    entry.signal.addEventListener(
      'abort',
      () => {
        track((list) => list.filter((link) => link !== entry))
        refresh()
      },
      { once: true },
    )
    track((list) => [...list, entry])
    refresh()
    ask(undefined)
  }
  function select(index: number) {
    focus(index)
    pair(false)
    if (mode === 'split' && matchMedia('(max-width:760px)').matches)
      layoutMode('app')
  }
  function close() {
    ask(undefined)
  }
  const dialog = (title: string, body: ReactNode) => (
    <Modal title={title} close={close}>
      {body}
    </Modal>
  )
  const warning = error && <Problem text={error} onClose={() => notify('')} />
  const waiting = busy && <Busy {...busy} />
  if (!current && joining)
    return <JoinLive config={config} leave={() => join(false)} />
  if (!current)
    return (
      <>
        <Launch
          config={config}
          selection={selected}
          choose={choose}
          standby={standby}
          join={() => join(true)}
          start={(mode, egress) =>
            void launch('primary', mode, undefined, egress)
          }
        />
        {warning && <div className="toast">{warning}</div>}
        {waiting}
      </>
    )
  const meta = current.source.metadata
  const unavailable = current.env.unavailableServices()
  const url = current.source.id
    ? link(current.source.id, current.kind === 'primary' ? base?.id : undefined)
    : undefined
  return (
    <div className="workspace">
      <header className="top">
        <Brand />
        <span className="separator" />
        <span className="identity" title={revision(meta)}>
          {meta.visibility === 'local' ? (
            <>
              <span>{meta.filename}</span>
              <b>Local</b>
            </>
          ) : (
            <>
              <span>
                <span className="owner">{meta.repository.split('/')[0]}/</span>
                {meta.repository.split('/')[1]}
              </span>{' '}
              <b>#{meta.pr}</b>
            </>
          )}
        </span>
        <code className="revision">{fingerprint(meta)}</code>
        <div className="controls push top-actions">
          <Tool
            label="Reset"
            icon="reset"
            disabled={compare || current.env.state !== 'ready'}
            onClick={() => ask('reset')}
          />
          {!multiple && (
            <Tool
              label="Fork"
              icon="fork"
              disabled={current.env.state !== 'ready'}
              onClick={() =>
                dirty.current.has(current.key)
                  ? notify('Save your draft in Files before forking.')
                  : void launch('fork')
              }
            />
          )}
          {!multiple && base && (
            <Tool
              label="Compare base"
              icon="compare"
              title={'Compare with ' + short(base.metadata.sha)}
              onClick={() => void launch('base')}
            />
          )}
          {!multiple && (
            <Tool
              label="Open another review"
              compact
              icon="plus"
              onClick={() => ask('other')}
            />
          )}
          {multiple && (
            <Tool
              label="Close comparison"
              icon="close"
              onClick={() => ask('close')}
            />
          )}
          <Tool
            label="Connect"
            icon="link"
            disabled={
              (current.env.state !== 'ready' ||
                current.env.unavailableServices().length > 0) &&
              !links.length
            }
            className={links.length ? 'linked' : ''}
            onClick={() => ask('connect')}
          />
          {url && (
            <Tool
              label="Share"
              icon="share"
              onClick={() => {
                mark(false)
                ask('share')
              }}
            />
          )}
          <Tool
            className="stop"
            label="Stop"
            icon="stop"
            onClick={() => ask('stop')}
          />
        </div>
      </header>
      {warning}
      <div className="viewbar">
        {multiple ? (
          <nav className="tabs" aria-label="Review sessions">
            {frames.map(({ run }, i) => (
              <button
                type="button"
                key={run.key}
                aria-label={runIdentity(run)}
                title={runIdentity(run)}
                aria-pressed={!compare && i === position}
                onClick={() => select(i)}
              >
                {runName(run)}
              </button>
            ))}
            <Tool
              label="Compare"
              icon="compare"
              aria-pressed={compare}
              onClick={() => pair(true)}
            />
          </nav>
        ) : (
          <span className="location">
            <i className={unavailable.length ? 'dot disconnected' : 'dot'} />
            Browser Linux{' '}
            <small>
              {' '}
              ·{' '}
              {links.some((item) => item.run === current)
                ? 'Service connected'
                : current.env.mode === 'development'
                  ? 'Vite'
                  : 'Offline guest'}
            </small>
          </span>
        )}
        {!compare && <LayoutControl mode={mode} change={layoutMode} />}
      </div>
      <main className={compare ? 'decks comparison' : 'decks'}>
        {frames.map(({ run, version, reset, refresh }, i) => (
          <Desk
            key={run.key}
            config={config}
            run={run}
            active={i === position}
            compare={compare}
            mode={mode}
            version={version}
            resetNumber={reset}
            refreshNumber={refresh}
            focus={() => select(i)}
            layout={layoutMode}
            restart={(name) => void replace(run, name)}
            recover={() => {
              focus(i)
              ask('recover')
            }}
            notify={notify}
            dirty={(value) => {
              if (value) dirty.current.add(run.key)
              else dirty.current.delete(run.key)
            }}
          />
        ))}
      </main>
      <footer className="statusbar">
        {links.length ? (
          <button
            type="button"
            className={internetOn ? 'active-links internet' : 'active-links'}
            onClick={() => ask('connect')}
          >
            <i className="dot" />
            {internetOn
              ? 'Public HTTPS on'
              : links.length +
                ' active connection' +
                (links.length === 1 ? '' : 's')}
          </button>
        ) : (
          <span>
            <Icon name="lock" size={14} /> Guest network off
          </span>
        )}
        <span>
          {current.env.manifest.memoryMiB} MiB · {current.env.services().length}{' '}
          {current.env.services().length === 1 ? 'service' : 'services'}
        </span>
        {!multiple && current.env.state === 'ready' && !current.env.egress && (
          <Standby
            next
            source={current.source}
            mode={current.env.mode}
            control={standby}
          />
        )}
        <span className="push">
          {current.source.example ? 'Synthetic review' : 'Disposable review'} ·{' '}
          {unavailable.length && current.env.state === 'ready'
            ? 'service unavailable'
            : current.env.state}
        </span>
      </footer>
      {confirm === 'recover' &&
        dialog(
          'Start a fresh copy?',
          <>
            <p>
              {dirty.current.has(current.key) && (
                <strong>You still have an unsaved draft. </strong>
              )}
              Start {revision(current.source.metadata)} offline from the
              original files and seed database. Local changes, forked edits and
              connections will be lost.
            </p>
            <div className="actions">
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => void recover(current)}
              >
                Start original review
              </button>
            </div>
          </>,
        )}
      {confirm === 'reset' &&
        dialog(
          'Reset ' + runName(current) + '?',
          <>
            <p>
              {dirty.current.has(current.key) && (
                <strong>There is an unsaved draft. </strong>
              )}
              Restore the{' '}
              {current.kind === 'fork'
                ? 'fork’s starting files'
                : 'original review'}{' '}
              and seed database. This closes terminals, displays and temporary
              grants.
            </p>
            <div className="actions">
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="primary"
                onClick={() => void replace(current)}
              >
                Reset environment
              </button>
            </div>
          </>,
        )}
      {confirm === 'stop' &&
        dialog(
          'Stop this review?',
          <>
            <p>
              {!!dirty.current.size && (
                <strong>There are unsaved drafts. </strong>
              )}
              Close {multiple ? 'both environments' : 'the environment'} and
              discard local edits, new data and temporary grants. Export any
              changes you want to keep first.
            </p>
            <div className="actions">
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => void stop(false)}
              >
                Stop review
              </button>
            </div>
          </>,
        )}
      {confirm === 'close' &&
        dialog(
          'Close ' + runName(frames[1]!.run) + '?',
          <>
            <p>
              {dirty.current.has(frames[1]!.run.key) && (
                <strong>The second review has an unsaved draft. </strong>
              )}
              Discard the second environment and its changes. The first review
              will stay open.
            </p>
            <div className="actions">
              <button type="button" onClick={close}>
                Cancel
              </button>
              <button
                type="button"
                className="danger"
                onClick={() => void stop(true)}
              >
                Close second review
              </button>
            </div>
          </>,
        )}
      {confirm === 'other' &&
        dialog(
          'Open another review',
          <>
            <p>
              {config.fileOnly
                ? 'Inspect a second .potty file.'
                : 'Inspect a second review or file.'}{' '}
              It will run in an independent offline guest.
            </p>
            <Find
              secondary
              config={config}
              choose={(other) => void launch('linked', 'review', other)}
            />
          </>,
        )}
      {confirm === 'connect' &&
        dialog(
          'Connections',
          <Connections
            config={config}
            run={current}
            other={frames[1 - position]?.run}
            links={links}
            accept={approve}
            warn={notify}
          />,
        )}
      {confirm === 'peer' &&
        dialog(
          'Share live application',
          <Publish
            config={config}
            run={current}
            accept={approve}
            warn={notify}
          />,
        )}
      {url &&
        confirm === 'share' &&
        dialog(
          'Share original review',
          <>
            <p>
              Recipients get a new environment at {fingerprint(meta)}. Your
              edits, live data and connections stay here. Private reviews still
              require access.
            </p>
            <input
              aria-label="Original review link"
              value={url}
              readOnly
              onFocus={(e) => e.currentTarget.select()}
            />
            <div className="actions">
              <button
                className="primary"
                type="button"
                onClick={() =>
                  void navigator.clipboard.writeText(url).then(
                    () => mark(true),
                    () => notify('Select and copy the link manually.'),
                  )
                }
              >
                {copied ? 'Copied' : 'Copy link'}
              </button>
            </div>
            {config.relay && (
              <div className="peer-option">
                <p>
                  To let someone interact with your running app, pair with one
                  reviewer instead. The guest stays on this device.
                </p>
                <Tool
                  icon="share"
                  label="Share live application"
                  disabled={
                    links.some(
                      (item) =>
                        item.run === current && item.direction === 'publish',
                    ) ||
                    current.env.state !== 'ready' ||
                    current.env.unavailableServices().length > 0
                  }
                  onClick={() => ask('peer')}
                />
              </div>
            )}
          </>,
        )}
      {waiting}
    </div>
  )
}

function Root() {
  const [joining, join] = useState(false)
  const [config, install] = useState<Config>()
  const [current, ready] = useState<Selection | null>()
  const [error, fail] = useState('')
  const selectionOwner = useRef<AbortController | undefined>(undefined)
  function show(selected: Selection | null) {
    const meta = selected?.source.metadata
    document.title =
      meta && meta.visibility !== 'local'
        ? revision(meta) + ' · Potty'
        : 'Potty · Review'
    fail('')
    ready(selected)
  }
  function choose(source: Source | null) {
    selectionOwner.current?.abort()
    // A selected local file has no URL identity. Never display it under
    // someone else's PR link or write its name or digest to browser history.
    history.replaceState(null, '', '/')
    show(source ? { source } : null)
  }
  useEffect(() => {
    const controller = new AbortController()
    selectionOwner.current = controller
    void installation(controller.signal)
      .then(async (config) => {
        install(config)
        await selection(config, controller.signal, show)
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(message(e))
      })
    return () => controller.abort()
  }, [])
  if (config && joining)
    return <JoinLive config={config} leave={() => join(false)} />
  if (error || current === null)
    return (
      <div className="landing">
        <header className="mast">
          <Brand />
        </header>
        <main className="small-form">
          <h1>Open a review</h1>
          {error && <Problem text={error} />}
          {config && <Find config={config} choose={choose} />}
          {config?.relay && (
            <Tool
              icon="link"
              label="Join live preview"
              onClick={() => join(true)}
            />
          )}
        </main>
      </div>
    )
  if (!config || !current) return <p className="boot">Verifying the review…</p>
  return (
    <Workspace
      key={current.source.id ?? current.source.metadata.digest}
      config={config}
      selected={current}
      choose={choose}
    />
  )
}
createRoot(document.getElementById('root')!).render(<Root />)
