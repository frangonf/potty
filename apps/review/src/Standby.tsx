import { useEffect, useRef, useState } from 'react'
import {
  prepareRuntime,
  runtimeTarget,
  type PreparedRuntime,
  type RuntimeTarget,
} from '@potty/session/environment'
import { Icon } from './ui.tsx'
import { reviewDisk, type Config, type Mode, type Source } from './reviews.ts'

type Pending = {
  owner: AbortController
  target: RuntimeTarget
  ready: Promise<PreparedRuntime>
  timer?: ReturnType<typeof setTimeout>
}

export function useStandby(config: Config, warn: (message: string) => void) {
  const guest = useRef<Pending | undefined>(undefined)
  const [label, update] = useState('')
  function clear() {
    const job = guest.current
    if (!job) return
    guest.current = undefined
    clearTimeout(job.timer)
    job.owner.abort()
    update('')
  }
  useEffect(() => {
    window.addEventListener('pagehide', clear)
    return () => {
      window.removeEventListener('pagehide', clear)
      clear()
    }
  }, [])
  function begin(target: RuntimeTarget) {
    if (guest.current) return
    const owner = new AbortController()
    update('Preparing Linux')
    const job: Pending = {
      owner,
      target,
      ready: prepareRuntime({
        target,
        disk: reviewDisk(config, target.runtime, target.memoryMiB)!,
        signal: owner.signal,
        onProgress: (step) => {
          if (guest.current?.owner === owner && step === 'preload')
            update(
              target.runtime === 'vite'
                ? 'Loading Node.js and Vite'
                : target.runtime === 'node'
                  ? 'Loading Node.js'
                  : 'Loading FastAPI',
            )
        },
      }),
    }
    guest.current = job
    void job.ready.then(
      (runtime) => {
        if (guest.current !== job) return
        update('Linux ready')
        job.timer = setTimeout(
          () => {
            if (guest.current === job) clear()
          },
          Math.max(0, runtime.expiresAt - Date.now()),
        )
      },
      () => {
        if (guest.current !== job) return
        clear()
        warn('Could not prepare Linux. You can still start a review normally.')
      },
    )
  }
  async function take(
    input: Source,
    mode: Mode | undefined,
    signal: AbortSignal,
  ) {
    const job = guest.current
    if (!job) return
    if (
      !mode ||
      JSON.stringify(runtimeTarget(input.manifest, mode)) !==
        JSON.stringify(job.target)
    ) {
      clear()
      return
    }
    guest.current = undefined
    clearTimeout(job.timer)
    update('')
    const stop = () => job.owner.abort()
    signal.addEventListener('abort', stop, { once: true })
    try {
      const runtime = await job.ready.catch(() => undefined)
      signal.throwIfAborted()
      if (runtime?.available) return runtime
    } finally {
      signal.removeEventListener('abort', stop)
    }
  }
  return { label, begin, clear, take }
}
export type StandbyControl = ReturnType<typeof useStandby>

export function Standby({
  source,
  control,
  mode,
  next = false,
}: {
  source: Source
  control: StandbyControl
  mode: Mode
  next?: boolean
}) {
  const target = runtimeTarget(source.manifest, mode)
  if (!target) return null
  const label = control.label
  const ready = label === 'Linux ready'
  return (
    <div className={next ? 'standby next' : 'standby'}>
      {label ? (
        <span role="status">
          <i className={ready ? 'dot' : 'dot opening'} />
          {label}
        </span>
      ) : !next ? (
        <small>
          {target.runtime === 'vite'
            ? 'Load Linux, Node.js and Vite without running project code.'
            : 'Load Linux first without running project code.'}
        </small>
      ) : null}
      <button
        type="button"
        onClick={() => (label ? control.clear() : control.begin(target))}
        title={
          label
            ? 'Free this guest'
            : next && target.runtime === 'vite'
              ? 'Prepare a second guest for a live editing fork. Releases after two idle minutes.'
              : next
                ? 'Prepare a second ' +
                  target.memoryMiB +
                  ' MiB guest for a matching comparison or fork. Releases after two idle minutes.'
                : 'Prepare the interpreter for up to two idle minutes.'
        }
      >
        <Icon name={label ? 'close' : 'bolt'} size={14} />
        {label
          ? ready
            ? 'Release'
            : 'Cancel preparation'
          : next
            ? 'Prepare next'
            : 'Prepare Linux'}
      </button>
    </div>
  )
}
