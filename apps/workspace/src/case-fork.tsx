import React, { useState } from 'react'
import {
  runtimeFiles,
  validateRecipe,
} from '../../../packages/protocol/src/files.ts'
import type { parseBundle } from '../../../packages/protocol/src/bundle.ts'
import { saveProject } from './saves.ts'
import type { AnyWorkspace } from './types.ts'

export function CaseFork({
  base,
  workspace,
  discard,
}: {
  base: Awaited<ReturnType<typeof parseBundle>>
  workspace: AnyWorkspace
  discard(): void
}) {
  const original = new TextDecoder().decode(base.files[0]!.bytes)
  const [script, edit] = useState(original)
  const [name, rename] = useState('')
  const [busy, working] = useState(false)
  const [message, report] = useState('')
  function update(value: string) {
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
    const files = [
      { path: 'filter.sh', bytes: new TextEncoder().encode(script) },
      ...base.files.slice(1),
    ]
    validateRecipe('filter', files)
    const saved = await saveProject(name.trim(), runtimeFiles('filter', files))
    report('Saved ' + saved.name + ' · revision ' + saved.revision)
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
