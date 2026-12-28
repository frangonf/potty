import { createElement, useEffect, useRef, useState } from 'react'
import core from '../../client-core/src/terminal.ts'
import type { HTMLAttributes, ReactElement } from 'react'
import type {
  Attachment,
  Event,
  Workspace,
  Listener,
  Overview,
  SessionInfo,
} from '@potty/session'
export interface PanelProps extends Omit<
  HTMLAttributes<HTMLDivElement>,
  'children' | 'dangerouslySetInnerHTML'
> {
  workspace: Workspace
  sessionId: string
  observe?: boolean
  onEvent?: Listener
  appearance?: {
    fontSize?: number
    fontFamily?: string
    cursor?: 'outline' | 'beam' | 'underline'
    palette?: 'midnight' | 'paper' | 'obsidian'
  }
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
  observe = false,
  onEvent,
  appearance,
  style,
  ...props
}: PanelProps): ReactElement {
  const ref = useRef(null as HTMLDivElement | null)
  const listener = useRef(onEvent)
  const view = useRef(null as ReturnType<typeof core.mountTerminal> | null)
  useEffect(() => {
    listener.current = onEvent
  }, [onEvent])
  useEffect(() => {
    let closed = false

    let channel: Attachment | undefined
    const screen = core.mountTerminal(
      ref.current as HTMLDivElement,
      (m) => channel?.send(m) ?? false,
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

    const releases: Map<string, Promise<void>> = closing.get(workspace) ??
    new Map()
    closing.set(workspace, releases)
    const opening = Promise.resolve(releases.get(sessionId))
      .then(async () => {
        if (closed) return
        channel = await workspace.open({ sessionId, observe }, receive)
        if (!closed) screen.resize()
      })
      .catch((error) => receive({ type: 'error', message: error.message }))
    return () => {
      closed = true
      screen.dispose()
      view.current = null
      const release = opening
        .then(() => channel?.detach())
        .catch((error) => console.error('Potty detach failed', error))
        .finally(() => {
          if (releases.get(sessionId) === release) releases.delete(sessionId)
        })
      releases.set(sessionId, release)
    }
  }, [workspace, sessionId, observe])
  useEffect(() => {
    view.current?.setFont(appearance?.fontFamily || '')
    view.current?.setAppearance(appearance || {})
  }, [workspace, sessionId, observe, appearance])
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
