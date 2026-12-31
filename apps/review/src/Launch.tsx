import { Standby, type StandbyControl } from './Standby.tsx'
import { useState } from 'react'
import {
  reviewCapabilities,
  type ReviewRequirement,
} from '@potty/session/capabilities'
import {
  fingerprint,
  reviewDisk,
  type Source,
  link,
  short,
  size,
  type Config,
  type Mode,
  type Selection,
} from './reviews.ts'
import { Find } from './Find.tsx'
import { downloadReview } from './tools.ts'
import { Brand, Icon, Tool, Modal } from './ui.tsx'

function guidance(missing: readonly ReviewRequirement[]) {
  if (missing.includes('secure-context'))
    return 'Open the trusted review site over HTTPS or loopback.'
  if (missing.includes('worker'))
    return 'Allow dedicated workers for this site to run Linux.'
  if (missing.includes('jspi'))
    return 'Use a browser with WebAssembly JSPI to run Linux.'
  if (missing.includes('service-worker'))
    return 'Allow service workers on the review and display sites to open the application.'
  return 'This browser lacks features needed for a review. Open the link in a current browser window.'
}
export function Launch({
  config,
  selection,
  join,
  standby,
  start,
  choose: open,
}: {
  config: Config
  choose: (source: Source | null) => void
  selection: Selection
  join: () => void
  standby: StandbyControl
  start: (mode: Mode, egress: boolean) => void
}) {
  const { source, base } = selection
  const { metadata, manifest } = source
  const [mode, choose] = useState<Mode>('review')
  const [egress, prepare] = useState(false)
  const local = metadata.visibility === 'local'
  const [owner, name] = local
    ? ['', metadata.filename]
    : metadata.repository.split('/')
  const [finding, find] = useState(false)
  const capability = reviewCapabilities()
  const available = capability.execution && capability.display
  const development = mode === 'development'
  function changeMode(value: Mode) {
    if (mode === value) return
    standby.clear()
    choose(value)
  }
  const entries = Object.entries(manifest.services).filter(
    ([id]) => development || manifest.development !== id,
  )
  const disk = reviewDisk(
    config,
    development ? 'vite' : manifest.runtime,
    manifest.memoryMiB,
  )!
  const files = manifest.editable
  return (
    <div className="landing">
      <header className="mast">
        <Brand />
        <span className="separator" />
        <span>{local ? 'Local file' : 'Pull requests'}</span>
        <div className="mast-actions push">
          {source.example && config.examples && config.examples.length > 1 && (
            <select
              className="sample-picker"
              aria-label="Example"
              value={source.example.id}
              onChange={(event) => {
                const item = config.examples!.find(
                  (e) => e.id === event.target.value,
                )!
                location.assign(link(item.id, item.base))
              }}
            >
              {config.examples.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          )}
          {local && (
            <Tool icon="close" label="Close file" onClick={() => open(null)} />
          )}
          <Tool icon="files" label="Open review" onClick={() => find(true)} />
        </div>
      </header>
      {finding && (
        <Modal title="Open a review" close={() => find(false)}>
          <Find
            config={config}
            choose={(next) => {
              find(false)
              standby.clear()
              open(next)
            }}
          />
        </Modal>
      )}
      <main className="front">
        <div className="front-title">
          <p className="eyebrow">
            <Icon name="branch" />
            {local ? (
              'Local review file'
            ) : (
              <>
                {source.example ? 'Synthetic pull request' : 'Pull request'}{' '}
                <span>/</span> {owner}
              </>
            )}
          </p>
          <h1>
            <bdi>{name}</bdi> {!local && <span>#{metadata.pr}</span>}
          </h1>
          <div className="byline">
            <code>{fingerprint(metadata)}</code>
            <span>·</span>
            <span>
              {local
                ? 'Unpublished file'
                : metadata.visibility === 'private'
                  ? 'Private artifact'
                  : 'Public artifact'}
            </span>
            <span>·</span>
            <span>{size(metadata.bytes)}</span>
          </div>
        </div>
        <section className="launch-card">
          <div className="launch-main">
            <div className="title-row">
              <h2>Run in this browser</h2>
              <span className="tag">
                <i className="dot" />
                {egress ? 'No active grants' : 'Offline guest'}
              </span>
            </div>
            <p>Try the app and shell in Linux. Export changes to keep them.</p>
            {config.vite &&
              manifest.development &&
              manifest.runtime === 'node' && (
                <div className="modes" role="group" aria-label="Run mode">
                  <Tool
                    label="Preview"
                    icon="app"
                    aria-pressed={!development}
                    onClick={() => changeMode('review')}
                  />
                  <Tool
                    label="Live edits"
                    icon="bolt"
                    aria-pressed={development}
                    onClick={() => changeMode('development')}
                  />
                </div>
              )}
            <div className="facts">
              <div>
                <small>Runtime</small>
                <strong>
                  {manifest.runtime === 'node' ? 'Node.js' : 'Python'}
                  {development ? ' + Vite' : ''}
                </strong>
              </div>
              <div>
                <small>Guest memory</small>
                <strong>{manifest.memoryMiB} MiB</strong>
              </div>
              <div>
                <small>Editable files</small>
                <strong>{files.length}</strong>
              </div>
            </div>
            {!local && config.gateway && (
              <div className="network-option">
                <label>
                  <input
                    type="checkbox"
                    checked={egress}
                    onChange={(e) => {
                      standby.clear()
                      prepare(e.currentTarget.checked)
                    }}
                  />
                  Prepare restricted guest networking
                </label>
                {egress && (
                  <small>
                    Access stays off until you approve a destination in Connect.
                    Reset will boot a fresh guest.
                  </small>
                )}
              </div>
            )}
            <p className="notice" id="review-notice">
              <Icon name="lock" />
              {local
                ? 'This file has no verified publisher. Treat its code as untrusted.'
                : 'This runs untrusted PR code.'}{' '}
              Use test data and keep secrets out.
              {capability.uploads === 'bounded-fetch' &&
                ' This browser supports Fetch writes up to 8 MiB. Form and XHR writes are unavailable.'}
            </p>
            {available ? (
              <button
                type="button"
                className="primary start"
                aria-describedby="review-notice"
                onClick={() => start(mode, egress)}
              >
                Start review
                <Icon name="arrow" size={20} />
              </button>
            ) : (
              <p role="alert" className="problem">
                {guidance(capability.missing)}
              </p>
            )}
          </div>
          <aside className="blueprint">
            <div className="label">
              <Icon name="chip" />
              <span>Browser Linux</span>
              <span>ARM64</span>
            </div>
            <div className="tree">
              <div className="tree-item">
                <span className="terminal-tile">
                  <Icon name="shell" size={22} />
                </span>
                <div>
                  <strong>Workspace</strong>
                  <small>Shell · Files · Logs</small>
                </div>
              </div>
              {entries.map(([key, service]) => (
                <div className="tree-item child" key={key}>
                  <span className="node-mark" />
                  <div>
                    <strong>{key}</strong>
                    <small>{service.paths.join(' · ')}</small>
                  </div>
                  <code>:{service.port}</code>
                </div>
              ))}
            </div>
            {available && !egress && (
              <Standby source={source} mode={mode} control={standby} />
            )}
            <footer>
              <span>
                <Icon name="check" />
                {local ? 'File inspected' : 'Artifact verified'}
              </span>
              <span>{short(metadata.digest)}</span>
            </footer>
          </aside>
        </section>
        {(selection.baseError || selection.checkingBase) && (
          <p role="status" className="comparison-state">
            {selection.baseError ?? 'Checking the base review…'}
          </p>
        )}
        {source.example && (
          <aside className="challenge">
            <strong>
              {source.example.guide?.title ??
                (development
                  ? 'Try hot reload'
                  : base
                    ? 'Find the regression'
                    : 'Try the API')}
            </strong>
            <span>
              {source.example.guide?.text ??
                (development ? (
                  <>
                    Edit <code>Card.jsx</code> while a note is in progress. The
                    heading can change without losing your draft.
                  </>
                ) : base ? (
                  <>
                    Try saving a 200-character note. Compare with the base, then
                    edit <code>limit.mjs</code> and restart the API.
                  </>
                ) : (
                  <>
                    Add a note and inspect <code>/api/notes</code> from the
                    Ports tab.
                  </>
                ))}
            </span>
          </aside>
        )}
        {config.relay && (
          <div className="join">
            <Tool
              label="Join live preview"
              icon="link"
              onClick={() => {
                standby.clear()
                join()
              }}
            />
          </div>
        )}
        <details className="manifest">
          <summary>Build details and guest commands</summary>
          <p>
            {local ? (
              'The digest identifies these bytes. Check it with the sender.'
            ) : (
              <>
                Review expires {new Date(metadata.expiresAt).toLocaleString()}.
              </>
            )}{' '}
            The browser reads the {size(disk.bytes)} runtime image in verified
            ranges as needed.
          </p>
          <dl>
            {!local && (
              <>
                <dt>Commit</dt>
                <dd>{metadata.sha}</dd>
              </>
            )}
            <dt>SHA-256</dt>
            <dd>{metadata.digest}</dd>
            {base && (
              <>
                <dt>Base</dt>
                <dd>{base.metadata.sha}</dd>
              </>
            )}
            <dt>Files</dt>
            <dd>{files.join(', ') || 'No editable files selected'}</dd>
            {entries.map(([key, service]) => (
              <div className="dl-row" key={key}>
                <dt>{key}</dt>
                <dd>{service.argv.join(' ')}</dd>
              </div>
            ))}
          </dl>
          {metadata.visibility === 'public' && (
            <Tool
              icon="down"
              label="Download original file"
              onClick={() => downloadReview(source.artifact)}
            />
          )}
        </details>
      </main>
    </div>
  )
}
