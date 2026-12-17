import { projectClient } from './client.mjs'
import './element.mjs'
/** @import { Event, SessionInfo } from '../../packages/session/index.mjs' */
/** @import { PottyTerminal } from './element.mjs' */
/** @typedef {NonNullable<import('../../packages/session/index.mjs').Overview['history']>[number]} Job */
/**
 * The page's own elements. Only a few need more than a button's properties.
 * @typedef {{ (id: 'dialog'): HTMLDialogElement, (id: 'value'): HTMLInputElement, (id: string): HTMLButtonElement }} Lookup
 */

const $ = /** @type {Lookup} */ ((id) => document.getElementById(id))
const client = projectClient(location.hash.slice(1))
history.replaceState(null, '', '/')
let term = /** @type {PottyTerminal} */ (
  document.querySelector('potty-terminal')
)
/** @type {string | null | undefined} */
let lastJob
/** @type {Extract<Event, { type: 'ready' }> | null} */
let current = null
let full = false,
  loading = false,
  refreshing = false
const status = (/** @type {string} */ text) => ($('message').textContent = text)
function controls() {
  for (const id of ['copy', 'find', 'detach'])
    $(id).disabled = !term.view || loading
  for (const id of ['rename', 'end'])
    $(id).disabled = !current || current.readOnly || loading
  $('new').disabled = loading || full
}
/** @param {Error} error */
function report(error) {
  status(error.message)
  controls()
}
/**
 * @param {string} title
 * @param {string} detail
 * @param {string} action
 * @param {string} [value]
 * @returns {Promise<string | null>}
 */
function ask(title, detail, action, value) {
  const dialog = $('dialog')
  $('question').textContent = title
  $('detail').textContent = detail
  $('value').hidden = value === undefined
  $('value').value = value || ''
  $('ok').textContent = action
  dialog.returnValue = 'cancel'
  return new Promise((resolve) => {
    dialog.onclose = () =>
      resolve(dialog.returnValue === 'ok' ? $('value').value.trim() : null)
    $('cancel').onclick = () => dialog.close('cancel')
    dialog.showModal()
    if (value !== undefined) $('value').focus()
  })
}
async function refresh() {
  if (refreshing) return
  refreshing = true
  try {
    const {
      project,
      mode,
      sessions,
      history = [],
      sessionLimit = 4,
    } = await client.list()
    const result = (/** @type {Job} */ job) =>
      job.signal
        ? 'Signal ' + job.signal
        : job.exitCode
          ? 'Exit ' + job.exitCode
          : 'Done'
    $('recent').hidden = !history.length
    $('jobs').replaceChildren(
      ...history.slice(0, 5).map((job) => {
        const row = document.createElement('div')
        row.textContent = job.name
        const info = document.createElement('small')
        info.textContent =
          result(job) +
          ' · ' +
          ((job.ended - job.started) / 1000).toFixed(1) +
          's'
        row.append(info)
        return row
      }),
    )
    const [newest] = history
    if (lastJob !== undefined && newest && lastJob !== newest.id) {
      const text = newest.name + ' · ' + result(newest)
      status(text)
      if (document.hidden) document.title = text + ' · Potty'
    }
    lastJob = newest?.id || null
    $('project').textContent = project
    $('mode').textContent =
      mode === 'clean' ? 'Clean environment' : 'User shell'
    full = sessions.length >= sessionLimit
    $('count').textContent = sessions.length + ' / ' + sessionLimit
    controls()
    $('sessions').replaceChildren(
      ...sessions.map((s) => {
        const active = s.id === current?.sessionId
        const item = document.createElement('button')
        item.setAttribute('aria-current', String(active))
        item.textContent = (s.attached ? '●  ' : '○  ') + s.name
        const info = document.createElement('small')
        info.textContent =
          (s.task ? 'Job' : s.attached ? 'Active' : 'Detached') +
          ' · ' +
          s.pid +
          (s.observers ? ' · ' + s.observers + ' watching' : '')
        item.append(info)
        item.onclick = () =>
          active && (!current?.readOnly || s.attached)
            ? term.view?.focus()
            : connect(s)
        return item
      }),
    )
    return { sessions, mode }
  } finally {
    refreshing = false
  }
}
/** @param {SessionInfo} [session] */
async function connect(session) {
  if (loading || (!session && full)) return
  loading = true
  controls()
  // Another client can take the last slot after refresh. Keep the current
  // terminal attached until the gateway accepts its replacement.
  const next = /** @type {PottyTerminal} */ (
    document.createElement('potty-terminal')
  )
  next.hidden = true
  next.addEventListener('potty-message', onMessage)
  term.after(next)
  try {
    status('Connecting…')
    await next.connect(
      client,
      session ? { sessionId: session.id, observe: session.attached } : {},
    )
  } catch (error) {
    report(error)
    term.view?.focus()
  } finally {
    if (next !== term) next.remove()
    await refresh().catch(report)
    loading = false
    controls()
  }
}
/** @param {globalThis.Event} event */
function onMessage(event) {
  const { currentTarget, detail } = /** @type {CustomEvent<Event>} */ (event)
  const m = detail
  if (m.type === 'ready') {
    term.remove()
    term = /** @type {PottyTerminal} */ (currentTarget)
    term.hidden = false
    $('empty').hidden = true
    current = m
    document.title = m.name + ' · Potty'
    $('name').textContent = m.name
    status(
      m.readOnly
        ? 'Watching · input disabled'
        : 'Connected · ' + m.shell?.executable,
    )
    controls()
  }
  if (m.type === 'snapshot')
    $('grid').textContent = m.snapshot.cols + ' × ' + m.snapshot.rows
  if (m.type === 'notice') status(m.message)
  if (m.type === 'error' || m.type === 'exit') {
    current = null
    status(
      m.type === 'exit'
        ? m.message || 'Shell exited · ' + m.exitCode
        : m.message,
    )
    controls()
    void refresh().catch(report)
  }
}
$('new').onclick = () => connect()
$('detach').onclick = async () => {
  try {
    await term.disconnect()
    current = null
    document.title = 'Potty'
    $('name').textContent = 'Workspace'
    $('grid').textContent = ''
    term.hidden = true
    $('empty').hidden = false
    $('intro').textContent = 'Choose a session to resume or start a new shell.'
    status('Detached')
    controls()
    await refresh()
  } catch (error) {
    report(error)
  }
}
$('find').onclick = () => term.view?.find()
$('copy').onclick = () => term.view?.copy()
$('rename').onclick = async () => {
  const active = current
  if (!active) return
  const name = await ask(
    'Rename session',
    'Choose a name for this session.',
    'Rename',
    active.name,
  )
  if (name && current === active && !/[\x00-\x1f\x7f]/.test(name)) {
    term.channel?.send({ type: 'rename', name })
    active.name = name
    $('name').textContent = name
    term.view?.status(name + ' · connected')
    document.title = name + ' · Potty'
  }
}
$('end').onclick = async () => {
  const active = current
  if (!active) return
  if (
    (await ask(
      'End ' + active.name + '?',
      'Unsaved work in this shell may be lost.',
      'End session',
    )) !== null &&
    current === active
  )
    term.channel?.send({ type: 'kill' })
}
controls()
$('new').disabled = true
try {
  const { sessions, mode } =
    /** @type {NonNullable<Awaited<ReturnType<typeof refresh>>>} */ (
      await refresh()
    )
  controls()
  if (sessions.length || mode === 'clean')
    await connect(sessions.find((s) => !s.attached) || sessions[0])
  else {
    $('intro').textContent =
      'New shell loads your account shell and startup files.'
    status('Ready')
  }
  setInterval(() => {
    if (!loading) void refresh().catch(report)
  }, 3000)
} catch {
  $('intro').textContent = 'Use the private link from potty web to reconnect.'
  status('Disconnected')
}
