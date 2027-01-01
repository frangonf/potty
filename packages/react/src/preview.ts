import {
  createElement,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type HTMLAttributes,
  type ReactElement,
} from 'react'
import {
  mountPreview,
  type Preview,
  type PreviewOptions,
} from '@potty/session/preview'

export type PreviewStatus =
  { state: 'loading' | 'ready' | 'closed' } | { state: 'error'; error: Error }

export interface PottyPreviewProps
  extends
    Omit<PreviewOptions, 'origin'>,
    Pick<
      HTMLAttributes<HTMLDivElement>,
      'id' | 'className' | 'style' | 'aria-busy'
    > {
  /** Allocate a new disposable origin on a separate cookie site on every call. */
  createOrigin(): string
  /** Change to reload this display, or retry a failed display on a fresh origin. */
  refreshKey?: number | string
  onStatus?(status: PreviewStatus): void
}

const useCommit = typeof window === 'undefined' ? useEffect : useLayoutEffect

/** Own a single embedded display. The caller retains its environment. */
export function PottyPreview({
  environment,
  service,
  path,
  title,
  signal,
  createOrigin,
  onStatus,
  refreshKey,
  id,
  className,
  style,
  'aria-busy': busy,
}: PottyPreviewProps): ReactElement {
  const box = useRef<HTMLDivElement>(null)
  const last = useRef<string | null>(null)
  const generation = environment.signal
  // StrictMode can replay a synchronous failure after its status callback
  // has caused a render. Only an explicit retry or a new target is another
  // attempt, even if it fails with the same message.
  const attempt = useMemo(
    () => Symbol(),
    [environment, generation, service, path, title, signal, refreshKey],
  )
  const reported = useRef<PreviewStatus['state'] | symbol | null>(null)
  const latest = useRef({ createOrigin, onStatus, refreshKey, attempt })
  const reload = useRef<(() => void) | null>(null)
  useCommit(() => {
    latest.current = { createOrigin, onStatus, refreshKey, attempt }
  })
  useCommit(() => {
    let current: Preview | undefined
    let token = 0
    let key = latest.current.refreshKey
    const lifetime = signal ? AbortSignal.any([generation, signal]) : generation

    // A replayed StrictMode mount, superseded load or unmount must not
    // publish a late status to the next owner.
    function report(status: PreviewStatus) {
      const issued = token
      queueMicrotask(() => {
        if (issued !== token || (status.state !== 'closed' && lifetime.aborted))
          return
        const notice =
          status.state === 'error' ? latest.current.attempt : status.state
        if (reported.current === notice) return
        reported.current = notice
        latest.current.onStatus?.(status)
      })
    }
    function dispose() {
      token++
      const old = current
      current = undefined
      old?.dispose()
    }
    function closed() {
      dispose()
      report({ state: 'closed' })
    }
    function failed(reason: unknown) {
      if (lifetime.aborted) return closed()
      dispose()
      report({
        state: 'error',
        error: reason instanceof Error ? reason : Error('Preview failed'),
      })
    }
    function mount() {
      const origin = latest.current.createOrigin()
      if (origin === last.current)
        throw Error('Allocate a fresh preview origin.')
      last.current = origin
      const view = mountPreview(box.current!, {
        origin,
        environment,
        service,
        path,
        title,
        signal,
      })
      void view.closed.then(() => {
        if (view === current) closed()
      })
      return view
    }
    function load() {
      if (lifetime.aborted) return closed()
      token++
      if (current) {
        try {
          current.refresh()
        } catch {
          // A shell still handshaking or from an older deployment
          // cannot acknowledge a replacement frame.
          dispose()
        }
      }
      if (lifetime.aborted) return closed()
      try {
        current ??= mount()
        const pending = current.ready
        report({ state: 'loading' })
        void pending.then(
          () => {
            if (current?.ready === pending) report({ state: 'ready' })
          },
          (error) => {
            if (current?.ready === pending) failed(error)
          },
        )
      } catch (error) {
        failed(error)
      }
    }
    reload.current = () => {
      if (Object.is(key, latest.current.refreshKey)) return
      key = latest.current.refreshKey
      load()
    }
    // The owner outlives a failed mount. Keep observing it while no view
    // exists, including when createOrigin throws before the first frame.
    if (!lifetime.aborted)
      lifetime.addEventListener('abort', closed, { once: true })
    load()
    return () => {
      lifetime.removeEventListener('abort', closed)
      reload.current = null
      dispose()
    }
  }, [environment, generation, service, path, title, signal])
  useCommit(() => reload.current?.(), [refreshKey])

  return createElement('div', {
    ref: box,
    id,
    className,
    style,
    'aria-busy': busy,
  })
}
