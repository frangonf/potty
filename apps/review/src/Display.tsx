import { useMemo, useRef, useState } from 'react'
import { PottyPreview, type PreviewStatus } from '@potty/react/preview'
import { openPreviewTab } from '@potty/session/preview'
import type { TemporaryPort } from '@potty/session/environment'
import { guestDisplay } from './tools.ts'
import { displayOrigin, message, type Config, type Run } from './reviews.ts'
import { Icon, Problem, Tool } from './ui.tsx'

export type Target =
  | { service?: string; path?: string; guest?: never; temporary?: never }
  | { service: string; path: string; guest: true; temporary?: never }
  | { service?: never; path?: never; guest?: never; temporary: TemporaryPort }
export function endpoint(run: Run, service: string): Target {
  const details = run.env.manifest.services[service]!
  return { service, path: details.health ?? details.paths[0] ?? '/' }
}

export function Display({
  config,
  run,
  target,
  select,
  notify,
  close,
  duplicate,
  hidden,
}: {
  config: Config
  run: Run
  target: Target
  select: (target: Target) => void
  notify: (text: string) => void
  close?: () => void
  duplicate?: () => void
  hidden?: boolean
}) {
  const root = useRef<HTMLElement>(null)
  const { env } = run
  const [load, report] = useState<PreviewStatus>({ state: 'loading' })
  const status =
    load.state === 'ready'
      ? 'connected'
      : load.state === 'loading'
        ? 'opening'
        : 'disconnected'
  const error =
    load.state === 'error'
      ? message(load.error)
      : load.state === 'closed'
        ? 'This display disconnected. Refresh to reconnect.'
        : ''
  const [attempt, setAttempt] = useState(0)
  const { service, path, guest, temporary } = target
  const environment = useMemo(
    () => temporary ?? (guest ? guestDisplay(env, service) : env),
    [env, guest, service, temporary],
  )
  function refresh() {
    if (status !== 'opening') setAttempt((n) => n + 1)
  }
  function tab() {
    try {
      const opened = openPreviewTab({
        environment,
        origin: displayOrigin(config),
        service,
        path,
      })
      void opened.ready.catch((error) => {
        if (env.state === 'ready') notify(message(error))
      })
    } catch (error) {
      notify(message(error))
    }
  }
  function fullscreen() {
    if (!document.fullscreenEnabled) {
      notify(
        'Fullscreen is unavailable in this browser. Use the application view.',
      )
      return
    }
    void (
      document.fullscreenElement
        ? document.exitFullscreen()
        : root.current!.requestFullscreen()
    ).catch((error) => notify(message(error)))
  }
  const manifest = env.manifest
  const unavailable = env.unavailableServices()
  const missing = service
    ? unavailable.filter((id) => id === service)
    : temporary
      ? []
      : unavailable
  return (
    <section className="display" ref={root} hidden={hidden}>
      <div className="panelbar">
        <span
          className={'dot ' + status}
          role="status"
          title={status}
          aria-label={status}
        />
        <select
          aria-label="Preview service"
          value={
            temporary ? 'temporary-port:' + temporary.port : (service ?? '')
          }
          onChange={(event) =>
            select(event.target.value ? endpoint(run, event.target.value) : {})
          }
        >
          <option value="">Application</option>
          {temporary && (
            <option disabled value={'temporary-port:' + temporary.port}>
              :{temporary.port} · Temporary
            </option>
          )}
          {env.services().map((name) => (
            <option
              key={name}
              value={name}
              disabled={unavailable.includes(name)}
            >
              {name} · :{manifest.services[name]!.port}
            </option>
          ))}
        </select>
        <span className="path" title={path ?? '/'}>
          {path ?? '/'}
        </span>
        <div className="push controls">
          <Tool
            label="Refresh preview"
            icon="refresh"
            compact
            disabled={status === 'opening'}
            onClick={refresh}
          />
          {duplicate && !temporary && (
            <Tool label="Add preview" icon="plus" compact onClick={duplicate} />
          )}
          <Tool
            label="Open in new tab"
            icon="external"
            compact
            onClick={tab}
            disabled={missing.length > 0}
          />
          <Tool label="Fullscreen" icon="expand" compact onClick={fullscreen} />
          {close && (
            <Tool label="Close preview" icon="close" compact onClick={close} />
          )}
        </div>
      </div>
      {missing.length > 0 && (
        <p className="service-warning" role="status">
          Unavailable · {missing.join(', ')}. Open Ports to check logs and
          retry.
        </p>
      )}
      {temporary && (
        <div className="temporary-note">
          GET and HEAD · until{' '}
          {new Date(temporary.expiresAt).toLocaleTimeString()}
          <button type="button" onClick={() => temporary.close()}>
            Revoke :{temporary.port}
          </button>
        </div>
      )}
      <div className="screen" aria-busy={status === 'opening'}>
        {env.state === 'ready' && (
          <PottyPreview
            className="canvas"
            createOrigin={() => displayOrigin(config)}
            environment={environment}
            service={service}
            path={path}
            refreshKey={attempt}
            onStatus={report}
          />
        )}
        {status === 'opening' && (
          <div className="loading" role="status">
            <Icon name="app" />
            Opening app…
          </div>
        )}
        {error && (
          <div className="cover">
            <Problem text={error} />
            <Tool icon="refresh" label="Try again" onClick={refresh} />
          </div>
        )}
      </div>
    </section>
  )
}
