import { useState } from 'react'
import type { EgressOffer } from '@potty/session/egress'

/** Confirmation belongs to this particular monitored offer. Returning to the
 * list, changing an option or unmounting always discards it. */
export function Outbound({
  offers,
  busy,
  approve,
}: {
  offers: EgressOffer[]
  busy: boolean
  approve: (target: EgressOffer, internet: boolean) => void
}) {
  const [selected, choose] = useState<EgressOffer>()
  const [confirmed, confirm] = useState<EgressOffer>()
  if (!offers.length)
    return <p>No guest destinations are approved for this review.</p>
  const item = selected && offers.includes(selected) ? selected : undefined
  return (
    <>
      <label>
        Approved guest destination
        <select
          value={item?.id ?? ''}
          disabled={busy}
          onChange={(event) => {
            confirm(undefined)
            choose(
              offers.find((option) => option.id === event.currentTarget.value),
            )
          }}
        >
          <option value="">Select a destination</option>
          {offers.map((option) => (
            <option key={option.id} value={option.id}>
              {option.internet ? 'Public HTTPS · ' + option.host : option.host}
            </option>
          ))}
        </select>
      </label>
      {item && (
        <>
          <p>
            {item.internet
              ? 'Every Linux process can choose up to eight public sites. '
              : 'Every Linux process can read this path and its subpaths. '}
            The gateway allows GET and HEAD for up to{' '}
            {Math.min(600, item.ttlSeconds)} seconds.
          </p>
          <code className="guest-route">
            {'http://' +
              item.host +
              item.path +
              (item.internet ? '/<hostname>/<path>' : '')}
          </code>
          {item.internet ? (
            <>
              <p className="notice internet-warning">
                Code can send files and other data to sites you do not control
                using hostnames and URLs. Only allow this for code and data you
                trust to go online.
              </p>
              <label className="permission">
                <input
                  type="checkbox"
                  checked={confirmed === item}
                  disabled={busy}
                  onChange={(event) =>
                    confirm(event.currentTarget.checked ? item : undefined)
                  }
                />
                Let this guest choose public HTTPS destinations
              </label>
            </>
          ) : (
            <p className="notice">
              The gateway forwards these requests over HTTPS. Pull request code
              can send data in URLs and read replies. Only approve a destination
              you trust with this code and its data.
            </p>
          )}
          <div className="actions">
            <button
              type="button"
              className="primary"
              disabled={busy || (item.internet && confirmed !== item)}
              onClick={() => approve(item, item === confirmed)}
            >
              {item.internet ? 'Allow public HTTPS' : 'Allow guest access'}
            </button>
          </div>
        </>
      )}
    </>
  )
}
