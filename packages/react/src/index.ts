import {
  createElement,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import core from '../../client-core/src/terminal.ts'
import type { HTMLAttributes, ReactElement } from 'react'
import type {
  Attachment,
  Event,
  Workspace,
  Listener,
  Overview,
  SessionInfo,
  TerminalView,
} from '@potty/session'

/** Zero-based terminal coordinates and an exact visible ASCII token.
 * The application owns the action. The renderer never follows a URL. */
export interface TerminalLink {
  row: number
  col: number
  text: string
  title: string
  activate(): void
}
interface PanelOptions extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children' | 'dangerouslySetInnerHTML'
> {
  onEvent?: Listener
  /** Optional actions on visible cells. Also offer a keyboard control. */
  terminalLinks?: readonly TerminalLink[]
  /** Let Ctrl+Shift+F2 release the next Tab or Shift+Tab to the browser. */
  allowTabExit?: boolean
  appearance?: {
    fontSize?: number
    fontFamily?: string
    cursor?: 'outline' | 'beam' | 'underline'
    palette?: 'midnight' | 'paper' | 'obsidian'
  }
}

export interface PanelProps extends PanelOptions {
  workspace: Workspace
  sessionId: string
  observe?: boolean
  terminal?: never
}

export interface BorrowedPanelProps extends PanelOptions {
  terminal: TerminalView
  workspace?: never
  sessionId?: never
  observe?: never
}

type Sessions = {
  sessions: SessionInfo[]
  sessionLimit?: number
  history?: Overview['history']
  loading: boolean
  error?: unknown
  project?: string
  mode?: string
}

// Serialize cleanup across unmount/remount, including an in-flight initial open.

const closing: WeakMap<Workspace, Map<string, Promise<void>>> = new WeakMap()

export function PottyPanel({
  workspace,
  sessionId,
  observe,
  terminal,
  onEvent,
  terminalLinks,
  allowTabExit,
  appearance,
  style,
  ...props
}: PanelProps | BorrowedPanelProps): ReactElement {
  if (
    terminal !== undefined &&
    (workspace !== undefined ||
      sessionId !== undefined ||
      observe !== undefined)
  )
    throw Error('A borrowed terminal cannot also select a session')
  const watching = observe === undefined ? false : observe
  const ref = useRef(null as HTMLDivElement | null)
  const listener = useRef(onEvent)
  const view = useRef(null as ReturnType<typeof core.mountTerminal> | null)
  useLayoutEffect(() => {
    listener.current = onEvent
  }, [onEvent])
  useLayoutEffect(() => {
    let closed = false

    let channel: Attachment | undefined
    const screen = core.mountTerminal(
      ref.current as HTMLDivElement,
      (m) => {
        if (closed) return false
        if (terminal) return !terminal.readOnly && terminal.send(m)
        return channel?.send(m) ?? false
      },
      { commandId: () => terminal?.commandId },
    )
    view.current = screen
    const receive = (m: Event) => {
      if (closed) return
      if (m.type === 'snapshot') screen.render(m.snapshot)
      if (m.type === 'ready')
        screen.status(m.name + (m.readOnly ? ' · watching' : ' · connected'))
      if (m.type === 'notice' || m.type === 'error') screen.status(m.message)
      if (m.type === 'exit')
        screen.status(
          m.signal ? 'Signal ' + m.signal : 'Exited · ' + m.exitCode,
        )
      listener.current?.(m)
    }
    const close = () => {
      closed = true
      screen.dispose()
      view.current = null
    }

    // The host owns the attachment. A view swap only releases this renderer.
    if (terminal) {
      let unsubscribe: (() => void) | undefined
      try {
        unsubscribe = terminal.subscribe(receive)
        screen.resize()
      } catch (error) {
        close()
        unsubscribe?.()
        throw error
      }
      return () => {
        close()
        unsubscribe()
      }
    }

    const releases: Map<string, Promise<void>> = closing.get(workspace) ??
    new Map()
    closing.set(workspace, releases)
    const opening = Promise.resolve(releases.get(sessionId))
      .then(async () => {
        if (closed) return
        channel = await workspace.open(
          { sessionId, observe: watching },
          receive,
        )
        if (!closed) screen.resize()
      })
      .catch((error) => receive({ type: 'error', message: error.message }))
    return () => {
      close()
      const release = opening
        .then(() => channel?.detach())
        .catch((error) => console.error('Potty detach failed', error))
        .finally(() => {
          if (releases.get(sessionId) === release) releases.delete(sessionId)
        })
      releases.set(sessionId, release)
    }
  }, [workspace, sessionId, watching, terminal])
  useLayoutEffect(() => {
    view.current?.setFont(appearance?.fontFamily || '')
    view.current?.setAppearance(appearance || {})
  }, [workspace, sessionId, watching, terminal, appearance])
  useLayoutEffect(() => {
    view.current?.setLinks(terminalLinks ?? [])
  }, [workspace, sessionId, watching, terminal, terminalLinks])
  useLayoutEffect(() => {
    view.current?.setTabExit(allowTabExit === true)
  }, [workspace, sessionId, watching, terminal, allowTabExit])
  return createElement('div', {
    ...props,
    ref,
    style: { height: '100%', minHeight: 140, ...style },
  })
}

export function useSessions(
  workspace: Workspace,
  interval: number = 2000,
): Sessions {
  const [state, set] = useState<Sessions>({ sessions: [], loading: true })
  useEffect(() => {
    let done = false

    let timer: ReturnType<typeof setTimeout> | undefined
    set({ sessions: [], loading: true })
    async function refresh() {
      try {
        const result = await workspace.list()
        if (!done) set({ ...result, loading: false })
      } catch (error) {
        if (!done) set({ sessions: [], loading: false, error })
      }
      if (!done) timer = setTimeout(refresh, Math.max(250, interval))
    }
    void refresh()
    return () => {
      done = true
      clearTimeout(timer)
    }
  }, [workspace, interval])
  return state
}
