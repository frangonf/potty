import { createElement, useEffect, useRef, useState } from 'react'
import core from '../client-core/terminal.cjs'
/** @import { Attachment, Event, Workspace } from '@potty/session' */
/** @import { PanelProps } from './index.mjs' */
/** @typedef {ReturnType<typeof import('./index.mjs').useSessions>} Sessions */

// Serialize cleanup across unmount/remount, including an in-flight initial open.
/** @type {WeakMap<Workspace, Map<string, Promise<void>>>} */
const closing = new WeakMap()
/** @param {PanelProps} props */
export function PottyPanel({
  workspace,
  sessionId,
  observe = false,
  onEvent,
  appearance,
  style,
  ...props
}) {
  const ref = useRef(/** @type {HTMLDivElement | null} */ (null))
  const listener = useRef(onEvent)
  const view = useRef(
    /** @type {ReturnType<typeof core.mountTerminal> | null} */ (null),
  )
  useEffect(() => {
    listener.current = onEvent
  }, [onEvent])
  useEffect(() => {
    let closed = false
    /** @type {Attachment | undefined} */
    let channel
    const screen = core.mountTerminal(
      /** @type {HTMLDivElement} */ (ref.current),
      (m) => channel?.send(m) ?? false,
    )
    view.current = screen
    const receive = (/** @type {Event} */ m) => {
      if (closed) return
      if (m.type === 'snapshot') screen.render(m.snapshot)
      if (m.type === 'ready')
        screen.status(m.name + (m.readOnly ? ' · watching' : ' · connected'))
      if (m.type === 'notice' || m.type === 'error') screen.status(m.message)
      if (m.type === 'exit') screen.status('Exited · ' + m.exitCode)
      listener.current?.(m)
    }
    /** @type {Map<string, Promise<void>>} */
    const releases = closing.get(workspace) ?? new Map()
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

/**
 * @param {Workspace} workspace
 * @param {number} [interval]
 * @returns {Sessions}
 */
export function useSessions(workspace, interval = 2000) {
  const [state, set] = useState(
    /** @type {Sessions} */ ({ sessions: [], loading: true }),
  )
  useEffect(() => {
    let done = false
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer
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
