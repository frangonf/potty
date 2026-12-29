import { runGuestRecipe } from '../../packages/session/dist/guest.mjs'
import { createBundle } from '../../packages/protocol/src/bundle.ts'
import {
  parseExample,
  readExample,
  matchingOutput,
  type Example,
} from './document.ts'

// Bundled literal data, with the same checks as a selected document.
declare const SAMPLE_DOCUMENT: string

const element = (id: string) => document.getElementById(id)!
const picker = document.querySelector<HTMLInputElement>('#file')!
const run = document.querySelector<HTMLButtonElement>('#run')!
const cancel = element('cancel')
const status = element('status')
const download = document.querySelector<HTMLAnchorElement>('#download')!
const manual = document.querySelector<HTMLDetailsElement>('#manual')!
let current: Example | undefined
let generation = 0
let active: AbortController | undefined

function message(text: string, kind = '') {
  status.textContent = text
  status.className = kind
}

function clearResult() {
  active?.abort()
  active = undefined
  run.disabled = !current
  cancel.hidden = true
  element('result').hidden = true
  element('output').textContent = ''
  if (download.hasAttribute('href')) URL.revokeObjectURL(download.href)
  download.removeAttribute('href')
  download.hidden = true
}

function discard() {
  generation++
  current = undefined
  clearResult()
  element('preview').hidden = manual.hidden = true
  manual.open = false
  for (const name of [
    'title',
    'description',
    'input',
    'expected',
    'bytes',
    'commands',
  ])
    element(name).textContent = ''
}

function preview(example: Example) {
  current = example
  element('title').textContent = example.title
  element('description').textContent = example.body
  element('input').textContent = example.input
  element('expected').textContent = example.expected
  const lines = example.input.slice(0, -1).split('\n')
  element('bytes').textContent =
    lines.length +
    ' rows · ' +
    example.input.length +
    ' input bytes · Each line ends with LF'
  // Only the validated, single-quoted labels enter this optional display.
  // The SDK executes a fixed argument array, never a shell or this text.
  element('commands').textContent =
    "printf '%s\\n' " +
    lines.map((label) => "'" + label + "'").join(' ') +
    ' > /work/input.txt\nLC_ALL=C /bin/busybox sort /work/input.txt'
  element('preview').hidden = manual.hidden = false
  run.disabled = false
  message('Ready for review. Nothing has run.')
}

function reset() {
  discard()
  preview(parseExample(SAMPLE_DOCUMENT))
}

picker.onchange = async () => {
  const file = picker.files?.[0]
  picker.value = ''
  if (!file) return
  discard()
  const pending = generation
  message('Reading Markdown…')
  try {
    const example = await readExample(file)
    if (pending === generation) preview(example)
  } catch {
    if (pending === generation)
      message(
        'Unsupported example. Use the queue.md format, matching output and at most 8 KiB.',
        'warn',
      )
  }
}

run.onclick = async () => {
  if (!current || active) return
  const example = current
  clearResult()
  const control = new AbortController()
  active = control
  const signal = control.signal
  run.disabled = true
  cancel.hidden = false
  message('Running in a fresh guest…')
  const started = performance.now()
  try {
    const files = [
      { path: 'input.txt', bytes: new TextEncoder().encode(example.input) },
    ]
    const observed = await runGuestRecipe('sort', files, { signal })
    signal.throwIfAborted()
    if (!matchingOutput(example, observed)) {
      message(
        'Check failed · Exit ' + observed.exitCode + ' · No bundle available.',
        'warn',
      )
      return
    }
    const bundle = await createBundle('sort', files, observed)
    signal.throwIfAborted()
    download.href = URL.createObjectURL(
      new Blob([bundle], { type: 'application/json' }),
    )
    download.hidden = false
    element('output').textContent = new TextDecoder().decode(observed.stdout)
    element('result').hidden = false
    message(
      'Verified · Exit 0 · ' + Math.round(performance.now() - started) + ' ms',
      'ok',
    )
  } catch {
    if (!signal.aborted)
      message(
        'Outcome unknown. Check the local SDK build and browser support.',
        'warn',
      )
  } finally {
    if (active === control) {
      active = undefined
      run.disabled = false
      cancel.hidden = true
    }
  }
}

cancel.onclick = () => {
  clearResult()
  message('Cancelled. Outcome unknown.', 'warn')
}
element('reset').onclick = reset
window.addEventListener('pagehide', discard)
window.addEventListener('pageshow', (event) => {
  if (event.persisted) reset()
})
reset()
