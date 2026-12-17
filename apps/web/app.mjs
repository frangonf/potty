import { projectClient } from './client.mjs'
import './element.mjs'

const $ = (id) => document.getElementById(id)
const client = projectClient(location.hash.slice(1))
history.replaceState(null, '', '/')
let term = document.querySelector('potty-terminal')
let lastJob,
  current,
  full = false,
  loading = false,
  refreshing = false
const status = (text) => ($('message').textContent = text)
function controls() {
  for (const id of ['copy', 'find', 'detach'])
    $(id).disabled = !term.view || loading
  for (const id of ['rename', 'end'])
    $(id).disabled = !current || current.readOnly || loading
  $('new').disabled = loading || full
}
function report(error) {
  status(error.message)
  controls()
}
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
      history,
      sessionLimit = 4,
    } = await client.list()
    const result = (job) =>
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
    if (lastJob !== undefined && history.length && lastJob !== history[0].id) {
      const text = history[0].name + ' · ' + result(history[0])
      status(text)
      if (document.hidden) document.title = text + ' · Potty'
    }
    lastJob = history[0]?.id || null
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
            ? term.view.focus()
            : connect(s)
        return item
      }),
    )
    return { sessions, mode }
  } finally {
    refreshing = false
  }
}
async function connect(session) {
  if (loading || (!session && full)) return
  loading = true
  controls()
  // Another client can take the last slot after refresh. Keep the current
  // terminal attached until the gateway accepts its replacement.
  const next = document.createElement('potty-terminal')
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
function onMessage({ currentTarget, detail: m }) {
  if (m.type === 'ready') {
    term.remove()
    term = currentTarget
    term.hidden = false
    $('empty').hidden = true
    current = m
    document.title = m.name + ' · Potty'
    $('name').textContent = m.name
    status(
      m.readOnly
        ? 'Watching · input disabled'
        : 'Connected · ' + m.shell.executable,
    )
    controls()
  }
  if (m.type === 'snapshot')
    $('grid').textContent = m.snapshot.cols + ' × ' + m.snapshot.rows
  if (m.type === 'notice') status(m.message)
  if (m.type === 'error' || m.type === 'exit') {
    current = null
    status(m.message || 'Shell exited · ' + m.exitCode)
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
$('find').onclick = () => term.view.find()
$('copy').onclick = () => term.view.copy()
$('rename').onclick = async () => {
  const active = current
  const name = await ask(
    'Rename session',
    'Choose a name for this session.',
    'Rename',
    active.name,
  )
  if (name && current === active && !/[\x00-\x1f\x7f]/.test(name)) {
    term.channel.send({ type: 'rename', name })
    current.name = name
    $('name').textContent = name
    term.view.status(name + ' · connected')
    document.title = name + ' · Potty'
  }
}
$('end').onclick = async () => {
  const active = current
  if (
    (await ask(
      'End ' + active.name + '?',
      'Unsaved work in this shell may be lost.',
      'End session',
    )) !== null &&
    current === active
  )
    term.channel.send({ type: 'kill' })
}
controls()
$('new').disabled = true
try {
  const { sessions, mode } = await refresh()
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
