import { useState } from 'react'
import {
  PottyPreview,
  type PottyPreviewProps,
  type PreviewStatus,
} from '@potty/react/preview'

// The parent owns a stable environment and chooses the display site.
// Remounting or refreshing this view never starts another guest.
export function ApplicationPreview({
  onStatus,
  ...target
}: Pick<
  PottyPreviewProps,
  | 'environment'
  | 'signal'
  | 'createOrigin'
  | 'path'
  | 'service'
  | 'title'
  | 'onStatus'
>) {
  const [revision, update] = useState(0)
  const [status, report] = useState<PreviewStatus>({ state: 'loading' })
  return (
    <section>
      <button
        type="button"
        disabled={target.signal?.aborted || target.environment.signal.aborted}
        onClick={() => update((n) => n + 1)}
      >
        {status.state === 'error' ? 'Retry' : 'Refresh'}
      </button>
      <output>
        {status.state === 'error' ? status.error.message : status.state}
      </output>
      <PottyPreview
        {...target}
        className="preview"
        aria-busy={status.state === 'loading'}
        refreshKey={revision}
        onStatus={(next) => {
          report(next)
          onStatus?.(next)
        }}
      />
    </section>
  )
}
