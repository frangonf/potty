import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from 'react'
import { Display, endpoint, type Target } from './Display.tsx'
import { Workbench } from './Workbench.tsx'
import { Tool } from './ui.tsx'
import {
  roleName,
  runIdentity,
  type Config,
  type Layout,
  type Run,
} from './reviews.ts'

export function runName(run: Run) {
  const { metadata } = run.source
  if (metadata.visibility === 'local') return roleName(run)
  return (run.kind === 'primary' ? 'PR' : roleName(run)) + ' #' + metadata.pr
}

export function Desk({
  config,
  run,
  mode,
  compare,
  active,
  version,
  resetNumber,
  refreshNumber,
  focus,
  layout,
  restart,
  recover,
  notify,
  dirty,
}: {
  config: Config
  run: Run
  mode: Layout
  compare: boolean
  active: boolean
  version: number
  resetNumber: number
  refreshNumber: number
  focus: () => void
  layout: (mode: Layout) => void
  restart: (name: string) => void
  recover: () => void
  notify: (text: string) => void
  dirty: (changed: boolean) => void
}) {
  const [target, select] = useState<Target>({})
  const [extra, second] = useState<Target>()
  const temporary = target.temporary
  useEffect(() => {
    if (!temporary) return
    const revoke = () =>
      select((previous) => (previous.temporary === temporary ? {} : previous))
    if (temporary.signal.aborted) revoke()
    else temporary.signal.addEventListener('abort', revoke, { once: true })
    return () => {
      temporary.signal.removeEventListener('abort', revoke)
      temporary.close()
    }
  }, [temporary])
  const [ratio, resize] = useState(44)
  const [dragging, drag] = useState(false)
  const area = useRef<HTMLDivElement>(null)
  const actual = compare ? 'app' : mode
  const started = useRef(actual !== 'terminal')
  function open(next: Target) {
    select(next)
    if (mode === 'terminal')
      layout(matchMedia('(max-width:760px)').matches ? 'app' : 'split')
  }
  function change(n: number) {
    resize(Math.min(72, Math.max(28, Math.round(n))))
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
    const box = area.current!.getBoundingClientRect()
    change((100 * (e.clientX - box.left)) / box.width)
  }
  const visible = actual !== 'terminal'
  const display = run.env.state === 'ready' && (started.current || visible)
  return (
    <section
      className={'desk ' + (dragging ? 'dragging' : '')}
      hidden={!active && !compare}
      data-testid={run.kind === 'primary' ? 'primary' : 'secondary'}
      aria-label={runIdentity(run)}
    >
      {run.env.state === 'failed' && (
        <div className="problem" role="alert">
          <span>
            Linux stopped unexpectedly. The guest and its connections have
            closed. Download any open draft before starting over.
          </span>
          <Tool label="Start fresh" icon="reset" onClick={recover} />
        </div>
      )}
      {compare && (
        <div className="pair-heading">
          <strong title={runIdentity(run)}>{runIdentity(run)}</strong>
          <button type="button" className="push" onClick={focus}>
            Focus
          </button>
        </div>
      )}
      <div
        ref={area}
        className={'desk-content ' + actual}
        style={{ '--ratio': ratio + '%' } as CSSProperties}
      >
        <div className="side" hidden={actual === 'app'}>
          <Workbench
            key={resetNumber}
            temporary={temporary}
            run={run}
            open={open}
            restart={restart}
            notifyDirty={dirty}
          />
        </div>
        {actual === 'split' && (
          <div
            role="separator"
            aria-label="Resize workbench"
            aria-orientation="vertical"
            aria-valuenow={ratio}
            aria-valuemin={28}
            aria-valuemax={72}
            tabIndex={0}
            className="divide"
            onPointerDown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId)
              drag(true)
            }}
            onLostPointerCapture={() => drag(false)}
            onPointerMove={move}
            onDoubleClick={() => resize(44)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowRight') change(ratio + 3)
              if (event.key === 'ArrowLeft') change(ratio - 3)
            }}
          />
        )}
        <div
          className="displays"
          hidden={!visible}
          ref={(node) => {
            if (node && visible) started.current = true
          }}
        >
          {display && (
            <Display
              key={'a' + version + '.' + refreshNumber}
              config={config}
              run={run}
              target={target}
              select={select}
              notify={notify}
              duplicate={
                !extra && !compare
                  ? () =>
                      second(endpoint(run, run.env.manifest.preview.service))
                  : undefined
              }
            />
          )}
          {display && extra && (
            <Display
              key={'b' + version + '.' + refreshNumber}
              hidden={compare}
              config={config}
              run={run}
              target={extra}
              select={second}
              notify={notify}
              close={() => second(undefined)}
            />
          )}
        </div>
      </div>
    </section>
  )
}

export function LayoutControl({
  mode,
  change,
}: {
  mode: Layout
  change: (mode: Layout) => void
}) {
  return (
    <nav aria-label="View" className="layouts">
      <Tool
        label="Workbench"
        icon="shell"
        aria-pressed={mode === 'terminal'}
        onClick={() => change('terminal')}
      />
      <Tool
        label="Split"
        icon="compare"
        aria-pressed={mode === 'split'}
        onClick={() => change('split')}
      />
      <Tool
        label="Application"
        icon="app"
        aria-pressed={mode === 'app'}
        onClick={() => change('app')}
      />
    </nav>
  )
}
