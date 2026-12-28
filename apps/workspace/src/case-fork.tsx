import React, { useState } from 'react'
import {
  runtimeFiles,
  validateRecipe,
} from '../../../packages/protocol/src/files.ts'
import type { parseBundle } from '../../../packages/protocol/src/bundle.ts'
import {
  createPatch,
  parsePatch,
  withScript,
  MAX_PATCH_BYTES,
} from '../../../packages/protocol/src/patch.ts'
import { Verification } from './verification.tsx'
import { download } from './download.ts'
import { saveProject } from './saves.ts'
import type { AnyWorkspace } from './types.ts'

export function CaseFork({
  base,
  assets,
  workspace,
  discard,
}: {
  base: Awaited<ReturnType<typeof parseBundle>>
  assets?: string
  workspace: AnyWorkspace
  discard(): void
}) {
  const original = new TextDecoder().decode(base.files[0]!.bytes)
  const [script, edit] = useState(original)
  const [patch, review] = useState<string>()
  const [name, rename] = useState('')
  const [busy, working] = useState(false)
  const [message, report] = useState('')
  function update(value: string) {
    review(undefined)
    edit(value)
    report('')
  }
  async function perform(task: () => Promise<void>) {
    working(true)
    report('')
    try {
      await task()
    } catch (e) {
      report(
        e.name === 'ConstraintError'
          ? 'Name already in use. Choose a new name.'
          : e.message,
      )
    } finally {
      working(false)
    }
  }
  async function save() {
    const files = withScript(base, script)
    const saved = await saveProject(name.trim(), runtimeFiles('filter', files))
    report('Saved ' + saved.name + ' · revision ' + saved.revision)
  }
  async function propose(file: File) {
    review(undefined)
    if (file.size > MAX_PATCH_BYTES) throw Error('Patch too large.')
    const text = new TextDecoder('utf-8', {
      fatal: true,
      ignoreBOM: true,
    }).decode(await file.arrayBuffer())
    update(parsePatch(base, text))
    review(text)
  }
  async function readGuest() {
    const files = await workspace.readWorkFiles!(['filter.sh'])
    validateRecipe('filter', [files[0]!, ...base.files.slice(1)])
    update(new TextDecoder().decode(files[0]!.bytes))
  }
  return (
    <div className="case-fork">
      <strong>Fix a failing check</strong>
      <p>
        Draft for {base.id.slice(0, 12)} · Only filter.sh can change. Closing
        discards unsaved edits.
      </p>
      <fieldset disabled={busy}>
        <label>
          Edit filter.sh
          <textarea
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            rows={6}
            value={script}
            onChange={(e) => update(e.target.value)}
          />
        </label>
        <button
          onClick={() => perform(async () => review(createPatch(base, script)))}
        >
          Review changes
        </button>
        <label>
          Import proposed patch
          <input
            type="file"
            accept=".json,application/json"
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              if (file) void perform(() => propose(file))
            }}
          />
        </label>
        {patch && (
          <section className="case-details">
            <strong>Review filter.sh</strong>
            <p>
              Original<code>{JSON.stringify(original)}</code>
            </p>
            <p>
              Proposed<code>{JSON.stringify(script)}</code>
            </p>
            <button onClick={() => download(patch, 'potty-patch.json')}>
              Download patch
            </button>
            <Verification
              key={patch}
              base={base}
              patch={patch}
              assets={assets}
            />
          </section>
        )}
        <details>
          <summary>Work in a separate terminal</summary>
          <p>
            Save the script and input as a new browser workspace. Restore it
            from Workspaces… to edit in a separate guest. Reopen the original
            bundle to compare your changes.
          </p>
          <label>
            New workspace name
            <input value={name} onChange={(e) => rename(e.target.value)} />
          </label>
          <button onClick={() => perform(save)}>Save as workspace</button>
          <button onClick={() => perform(readGuest)}>
            Replace draft from /work/filter.sh
          </button>
        </details>
        <p role="status">{message}</p>
        <button onClick={discard}>Discard draft</button>
      </fieldset>
    </div>
  )
}
