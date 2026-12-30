import {
  StrictMode,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent,
} from 'react'
import { createRoot } from 'react-dom/client'
import { PottyPanel } from '@potty/react'
import {
  keyEvent,
  type Snapshot,
  type TerminalInput,
  type TerminalView,
} from '@potty/session'
import {
  createCommandShell,
  type CommandShell,
  type CommandEvent,
  type CommandResult,
} from '@potty/session/guest'

// Each snapshot replaces the whole visible grid, including alternate screens.
function paint(grid: HTMLElement, frame: Snapshot) {
  const rows = Array.from({ length: frame.rows }, () => {
    const row = document.createElement('div')
    row.role = 'row'
    return row
  })
  const next = new Uint16Array(frame.rows)
  for (const cell of frame.cells.toSorted(
    (a, b) => a.row - b.row || a.col - b.col,
  )) {
    if (!cell.width) continue
    const row = rows[cell.row]!
    const gap = cell.col - next[cell.row]!
    if (gap > 0) row.append(' '.repeat(gap))
    next[cell.row] = cell.col + cell.width
    const span = document.createElement('span')
    span.role = 'gridcell'
    span.ariaColIndex = String(cell.col + 1)
    span.ariaColSpan = String(cell.width)
    span.textContent = cell.invisible ? ' '.repeat(cell.width) : cell.text
    const fg = cell.foreground ?? 'var(--ink)'
    const bg = cell.background ?? 'var(--night)'
    const style = span.style
    style.width = cell.width + 'ch'
    style.color = cell.inverse ? bg : fg
    style.backgroundColor = cell.inverse ? fg : bg
    if (cell.bold) style.fontWeight = 'bold'
    if (cell.italic) style.fontStyle = 'italic'
    if (cell.faint) style.opacity = '0.65'
    if (cell.underline) style.textDecoration = 'underline'
    if (cell.strikethrough) style.textDecoration += ' line-through'
    row.append(span)
  }
  grid.ariaColCount = String(frame.cols)
  grid.ariaRowCount = String(frame.rows)
  grid.dataset.screen = frame.isAltScreen ? 'alternate' : 'primary'
  grid.replaceChildren(...rows)
  if (frame.cursorVisible) {
    const cursor = document.createElement('i')
    cursor.style.left = frame.cursorCol + 'ch'
    cursor.style.top = frame.cursorRow + 'lh'
    grid.append(cursor)
  }
}

function Grid({
  terminal,
  commandId,
}: {
  terminal: TerminalView
  commandId?: string
}) {
  const grid = useRef<HTMLDivElement>(null)
  const screen = useRef<Snapshot | undefined>(undefined)
  const drag = useRef<string | undefined>(undefined)
  const measure = useRef<HTMLSpanElement>(null)
  const pressed = useRef(
    new Map<string, NonNullable<ReturnType<typeof keyEvent>>>(),
  )
  // The keyed input retires any IME draft along with its held keys.
  useLayoutEffect(() => pressed.current.clear(), [commandId])
  useLayoutEffect(() => {
    const el = grid.current!
    const unsubscribe = terminal.subscribe((event) => {
      if (event.type === 'snapshot') {
        screen.current = event.snapshot
        paint(el, event.snapshot)
      }
    })
    const observer = new ResizeObserver(() => {
      const { width, height } = measure.current!.getBoundingClientRect()
      if (!width || !height || !el.clientHeight || !el.clientWidth) return
      terminal.send({
        type: 'resize',
        cols: Math.max(2, Math.min(240, Math.floor(el.clientWidth / width))),
        rows: Math.max(2, Math.min(100, Math.floor(el.clientHeight / height))),
      })
    })
    observer.observe(el)
    observer.observe(measure.current!)
    return () => {
      observer.disconnect()
      unsubscribe()
    }
  }, [terminal])

  // React may still be retiring the previous input when the next command starts.
  function send(input: TerminalInput) {
    return (
      !!commandId && terminal.commandId === commandId && terminal.send(input)
    )
  }

  function pointer(
    e: PointerEvent<HTMLDivElement>,
    action: 'press' | 'release',
  ) {
    const frame = screen.current
    if (!frame?.mouseTracking || !commandId || e.button !== 0 || e.shiftKey)
      return
    if (action === 'release' && drag.current !== commandId) return
    e.preventDefault()
    const area = e.currentTarget.getBoundingClientRect()
    const cell = measure.current!.getBoundingClientRect()
    if (!cell.width || !cell.height) return
    const accepted = send({
      type: 'mouse',
      action,
      button: 'left',
      x: Math.min(
        frame.cols - 1,
        Math.max(0, Math.floor((e.clientX - area.left) / cell.width)),
      ),
      y: Math.min(
        frame.rows - 1,
        Math.max(0, Math.floor((e.clientY - area.top) / cell.height)),
      ),
      mods: (e.ctrlKey ? 2 : 0) | (e.altKey ? 4 : 0),
    })
    drag.current = undefined
    if (action === 'press' && accepted) {
      drag.current = commandId
      e.currentTarget.setPointerCapture(e.pointerId)
    }
  }

  function commit(input: HTMLTextAreaElement) {
    if (input.value) send({ type: 'input', text: input.value })
    input.value = ''
  }
  return (
    <div className="custom">
      <span ref={measure} aria-hidden="true" className="measure">
        0
      </span>
      <div
        role="grid"
        ref={grid}
        aria-label="Shell screen"
        onPointerDown={(e) => pointer(e, 'press')}
        onPointerUp={(e) => pointer(e, 'release')}
        onPointerCancel={() => {
          drag.current = undefined
        }}
      />
      <textarea
        key={commandId ?? 'idle'}
        aria-label="Program input"
        rows={1}
        spellCheck={false}
        disabled={!commandId}
        placeholder={commandId ? 'Type here to interact' : 'Program input'}
        onKeyDown={(e) => {
          const key = keyEvent(e.nativeEvent)
          if (!key) return
          e.preventDefault()
          if (e.repeat && !pressed.current.has(key.code)) return
          if (send(key)) pressed.current.set(key.code, key)
        }}
        onKeyUp={(e) => {
          const code = e.code || e.key
          const key = pressed.current.get(code)
          if (key) send({ ...key, action: 'release' })
          pressed.current.delete(code)
        }}
        onFocus={() => {
          send({ type: 'focus', focused: true })
        }}
        onBlur={() => {
          pressed.current.clear()
          send({ type: 'focus', focused: false })
        }}
        onPaste={(e) => {
          e.preventDefault()
          const text = e.clipboardData.getData('text/plain')
          if (text) send({ type: 'paste', text })
        }}
        onInput={(e) => {
          if (!(e.nativeEvent as InputEvent).isComposing)
            commit(e.currentTarget)
        }}
        onCompositionEnd={(e) => commit(e.currentTarget)}
      />
    </div>
  )
}

function Session({ shell }: { shell: CommandShell }) {
  const [custom, setCustom] = useState(true)
  const [pending, setPending] = useState(false)
  const [started, setStarted] = useState<string>()
  const [completed, setCompleted] = useState<string>()
  const [result, setResult] = useState<CommandResult>()
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [closed, setClosed] = useState(false)
  const ended = closed || result?.outcome === 'unknown'
  const active = !ended && pending && !!started && !completed
  // Both renderers borrow the same view. Report refusals without replaying
  // keystrokes that could otherwise reach a later command.
  const terminal = useMemo<TerminalView>(
    () => ({
      sessionId: shell.terminal.sessionId,
      readOnly: shell.terminal.readOnly,
      get commandId() {
        return shell.terminal.commandId
      },
      subscribe(listener) {
        return shell.terminal.subscribe((event) => {
          if (event.type === 'exit' || event.type === 'error') setClosed(true)
          if (event.type === 'notice' || event.type === 'error')
            setNotice(event.message)
          listener(event)
        })
      },
      send(input) {
        if (
          input.type === 'paste' &&
          new TextEncoder().encode(input.text).length > 16384
        ) {
          setNotice('Paste too large. Send at most 16 KiB.')
          return false
        }
        try {
          if (shell.terminal.send(input)) return true
          if (input.type !== 'focus' && input.type !== 'resize')
            setNotice('Input refused. No input was retried.')
        } catch (error) {
          setNotice('Input refused. ' + String(error))
        }
        return false
      },
    }),
    [shell],
  )
  useLayoutEffect(
    () =>
      shell.onCommand((event: CommandEvent) => {
        if (event.type === 'started') setStarted(event.id)
        else setCompleted(event.id)
      }),
    [shell],
  )
  async function run(form: FormData) {
    const script = String(form.get('command'))
    setPending(true)
    setError('')
    setNotice('')
    setResult(undefined)
    setStarted(undefined)
    setCompleted(undefined)
    try {
      setResult(
        await shell.run(
          script,
          form.has('capture') ? { capture: true } : undefined,
        ),
      )
    } catch (err) {
      setError(String(err))
    } finally {
      setPending(false)
    }
  }
  return (
    <>
      <form
        onSubmit={(e) => {
          e.preventDefault()
          void run(new FormData(e.currentTarget))
        }}
      >
        <textarea
          rows={2}
          name="command"
          aria-label="Command"
          required
          defaultValue="pwd"
          disabled={pending || ended}
          spellCheck={false}
        />
        <button disabled={pending || ended} className="primary">
          Run
        </button>
        <button
          type="button"
          disabled={!active}
          onClick={() => {
            if (!shell.interrupt()) setNotice('Ctrl+C was refused.')
          }}
        >
          Ctrl+C
        </button>
        <label>
          <input type="checkbox" name="capture" disabled={pending || ended} />{' '}
          Capture PTY text
          <span> · May include typed input and background output</span>
        </label>
      </form>
      <nav aria-label="Renderer">
        <button aria-pressed={custom} onClick={() => setCustom(true)}>
          Custom grid
        </button>
        <button aria-pressed={!custom} onClick={() => setCustom(false)}>
          Potty panel
        </button>
        <small role="status">
          {ended
            ? 'Ended'
            : active
              ? 'Running'
              : pending
                ? 'Starting…'
                : 'Idle'}
        </small>
      </nav>
      <div id="terminal" data-session={terminal.sessionId}>
        {custom ? (
          <Grid terminal={terminal} commandId={active ? started : undefined} />
        ) : (
          <PottyPanel terminal={terminal} />
        )}
      </div>
      {notice && (
        <p id="notice" role="status">
          {notice}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {result && (
        <section
          id="result"
          data-id={result.id}
          data-started={started}
          data-completed={completed}
          data-outcome={result.outcome}
          data-exit={result.exitCode ?? ''}
          data-duration={result.durationMs}
          data-cwd={result.cwd}
          data-kind={result.output.kind}
          data-reason={
            result.output.kind === 'unavailable' && result.output.reason
          }
          data-scope={result.output.kind === 'text' && result.output.scope}
          data-truncated={
            result.output.kind === 'text' && result.output.truncated
          }
        >
          <strong>
            {result.outcome === 'unknown'
              ? 'Outcome unknown'
              : 'Shell status · ' + result.outcome}
          </strong>
          {result.exitCode !== null && ' · exit ' + result.exitCode}
          {' · ' + Math.round(result.durationMs) + ' ms'}
          {result.cwd && ' · ' + result.cwd}
          {result.output.kind === 'text' ? (
            <>
              <h2>
                {result.output.truncated
                  ? 'PTY output · tail only'
                  : 'PTY output'}
              </h2>
              <pre id="output">{result.output.text}</pre>
            </>
          ) : (
            <p>Capture unavailable · {result.output.reason}</p>
          )}
        </section>
      )}
    </>
  )
}

function App() {
  const [shell, setShell] = useState<CommandShell>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function toggle() {
    setBusy(true)
    setError('')
    try {
      if (shell) {
        await shell.dispose()
        setShell(undefined)
      } else {
        setShell(
          await createCommandShell({
            assets: '/potty/',
            initialSize: { cols: 80, rows: 18 },
          }),
        )
      }
    } catch (err) {
      setError(String(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <header>
        <div>
          <small>POTTY / BROWSER SDK</small>
          <h1>Offline shell</h1>
        </div>
        <button disabled={busy} onClick={toggle}>
          {shell ? 'Stop shell' : 'Start shell'}
        </button>
      </header>
      {error && <p role="alert">{error}</p>}
      {shell ? (
        <Session shell={shell} />
      ) : (
        <p>
          Start a temporary shell in this tab. Try <code>top</code>, switch
          views and press <code>q</code> to quit. Stopping the shell discards
          its files.
        </p>
      )}
    </>
  )
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
)
