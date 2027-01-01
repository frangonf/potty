import { useEffect, useMemo, useState } from 'react'
import {
  openTerminal,
  type TerminalHandle,
  type Attachment,
} from '@potty/session'
import { PottyPanel } from '@potty/react'
import { Editor, Changes } from './Editor.tsx'
import type { Target } from './Display.tsx'
import { Ports } from './Ports.tsx'
import { guestLinkSpans, linkButtons } from './tools.ts'
import { message, type Run } from './reviews.ts'
import { Tool, Problem } from './ui.tsx'

type Props = {
  run: Run
  temporary?: Target['temporary']
  open: (target: Target) => void
  restart: (service: string) => void
  notifyDirty: (dirty: boolean) => void
}

function Log({ run, service }: { run: Run; service: string }) {
  const [text, set] = useState('')
  const [error, fail] = useState('')
  useEffect(() => {
    let cancelled = false
    let current: Attachment | undefined
    function close(log: Attachment) {
      log.send({ type: 'kill' })
      void log.detach().catch(() => {})
    }
    void run.env
      .openLog(service, (event) => {
        if (cancelled) return
        if (event.type === 'error') fail(event.message)
        if (event.type === 'snapshot')
          set(
            event.snapshot.visibleLines
              .map((line) => line.text)
              .join('\n')
              .trimEnd(),
          )
      })
      .then(
        (log) => {
          if (cancelled) close(log)
          else current = log
        },
        (e) => {
          if (!cancelled) fail(message(e))
        },
      )
    return () => {
      cancelled = true
      if (current) close(current)
    }
  }, [service, run])
  return error ? (
    <Problem text={error} />
  ) : (
    <pre className="log" tabIndex={0} aria-label="Service output">
      {text || 'Waiting for service output…'}
    </pre>
  )
}

function Shell({ run, open }: { run: Run; open: Props['open'] }) {
  const [terminal, set] = useState<TerminalHandle>()
  const [ended, end] = useState(false)
  const [error, fail] = useState('')
  const [attempt, retry] = useState(0)
  const [links, update] = useState<ReturnType<typeof guestLinkSpans>>([])
  const services = useMemo(
    () =>
      Object.fromEntries(
        run.env
          .services()
          .map((name) => [name, run.env.manifest.services[name]!]),
      ),
    [run],
  )
  useEffect(() => {
    let cancelled = false
    set(undefined)
    update([])
    end(false)
    fail('')
    // The guest can fail before this effect. Report its getter's error here
    // instead of letting React unmount the workspace and any open draft.
    const handle = Promise.resolve().then(() =>
      openTerminal(run.env.workspace, {
        name: 'Shell',
        argv: ['/bin/sh', '-i'],
      }),
    )
    void handle.then(
      (view) => {
        if (!cancelled) set(view)
      },
      (e) => {
        if (!cancelled) fail(message(e))
      },
    )
    return () => {
      cancelled = true
      void handle.then((t) => t.detach()).catch(() => {})
    }
  }, [run, attempt])
  return (
    <div className="shell">
      {error && <Problem text={error} />}
      <div className="panel-shell">
        {terminal && (
          <PottyPanel
            terminal={terminal}
            allowTabExit
            terminalLinks={links.map(({ row, col, text, target }) => ({
              row,
              col,
              text,
              title:
                'Open guest ' +
                target.service +
                ' on :' +
                target.port +
                target.path,
              activate: () => open({ ...target, guest: true }),
            }))}
            onEvent={(event) => {
              if (event.type === 'error' || event.type === 'exit') end(true)
              if (event.type === 'snapshot') {
                const targets = guestLinkSpans(event.snapshot, services)
                update((before) =>
                  !before.length && !targets.length ? before : targets,
                )
              }
            }}
          />
        )}
      </div>
      {!!links.length && (
        <div className="shell-links">
          {linkButtons(links).map((target) => (
            <button
              type="button"
              key={target.port + target.path}
              onClick={() => open({ ...target, guest: true })}
            >
              :{target.port}
              {target.path}
            </button>
          ))}
        </div>
      )}
      {(ended || error) && run.env.state === 'ready' && (
        <Tool
          label="New shell"
          icon="shell"
          onClick={() => retry((n) => n + 1)}
        />
      )}
    </div>
  )
}

const tools = [
  ['Terminal', 'shell'],
  ['Files', 'files'],
  ['Changes', 'diff'],
  ['Logs', 'logs'],
  ['Ports', 'link'],
] as const
export function Workbench({
  run,
  open,
  restart,
  notifyDirty,
  temporary,
}: Props) {
  const firstFailure = run.env.unavailableServices()[0]
  const [tool, set] = useState<string>(firstFailure ? 'Ports' : 'Terminal')
  const [log, select] = useState(
    firstFailure ?? run.env.manifest.preview.service,
  )
  const services = run.env.services()
  return (
    <aside className="workbench">
      <nav className="panelbar tools" aria-label="Workbench tools">
        {tools.map(([name, icon]) => (
          <Tool
            key={name}
            label={name}
            icon={icon}
            aria-pressed={tool === name}
            onClick={() => set(name)}
          />
        ))}
      </nav>
      <div hidden={tool !== 'Terminal'} className="tool-content">
        <Shell run={run} open={open} />
      </div>
      <div hidden={tool !== 'Files'} className="tool-content">
        <Editor
          env={run.env}
          visible={tool === 'Files'}
          notifyDirty={notifyDirty}
        />
      </div>
      {tool === 'Changes' && <Changes env={run.env} source={run.source} />}
      {tool === 'Logs' && (
        <section className="pane-content">
          <div className="subbar">
            <select
              aria-label="Service logs"
              value={log}
              onChange={(event) => select(event.target.value)}
            >
              {services.map((name) => (
                <option key={name}>{name}</option>
              ))}
            </select>
            <span className="push">Live output</span>
          </div>
          <Log key={log} service={log} run={run} />
        </section>
      )}
      {tool === 'Ports' && (
        <Ports
          run={run}
          temporary={temporary}
          open={open}
          restart={restart}
          logs={(name) => {
            select(name)
            set('Logs')
          }}
        />
      )}
    </aside>
  )
}
