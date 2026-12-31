import {
  createElement,
  useEffect,
  useLayoutEffect,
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
  const loading = useRef(false)
  const latest = useRef({ createOrigin, onStatus, refreshKey })
  const reload = useRef<(() => void) | null>(null)
  const generation = environment.signal
  useCommit(() => {
    latest.current = { createOrigin, onStatus, refreshKey }
  })
  useCommit(() => {
    let current: Preview | undefined
    let token = 0
    let key = latest.current.refreshKey
    const aborted = () => generation.aborted || signal?.aborted

    // A replayed StrictMode mount, superseded load or unmount must not
    // publish a late status to the next owner.
    function report(status: PreviewStatus) {
      const issued = token
      queueMicrotask(() => {
        if (issued !== token || (status.state !== 'closed' && aborted())) return
        if (loading.current && status.state === 'loading') return
        loading.current = status.state === 'loading'
        latest.current.onStatus?.(status)
      })
    }
    function dispose() {
      token++
      const old = current
      current = undefined
      old?.dispose()
    }
    function failed(reason: unknown) {
      dispose()
      report(
        aborted()
          ? { state: 'closed' }
          : {
              state: 'error',
              error: reason instanceof Error ? reason : Error('Preview failed'),
            },
      )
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
        if (view !== current) return
        dispose()
        report({ state: 'closed' })
      })
      return view
    }
    function load() {
      if (aborted()) {
        dispose()
        report({ state: 'closed' })
        return
      }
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
    load()
    return () => {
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
