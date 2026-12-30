import { projectClient } from './client.ts'
import './element.ts'
import type {
  CommandStatus,
  Event,
  SessionInfo,
} from '../../../packages/session/src/index.ts'
import type { PottyTerminal } from './element.ts'

type Job = NonNullable<
  import('../../../packages/session/src/index.ts').Overview['history']
>[number]

/** The page's own elements. Only a few need more than a button's properties. */
type Lookup = {
  (id: 'dialog'): HTMLDialogElement
  (id: 'shell-reports'): HTMLDetailsElement
  (id: 'value'): HTMLInputElement
  (id: string): HTMLButtonElement
}

const $ = ((id) => document.getElementById(id)) as Lookup
const client = projectClient(location.hash.slice(1))
history.replaceState(null, '', '/')
let term = document.querySelector('potty-terminal') as PottyTerminal

$('shell-reports').open = window.matchMedia('(min-width: 721px)').matches
let lastJob: string | null | undefined
let lastList = ''

let current: Extract<Event, { type: 'ready' }> | null = null
let latestSessions: SessionInfo[] = []
let watcher: { session?: SessionInfo; reportedAttached?: boolean } = {}
let attachOnly = false,
  managerId: string | undefined,
  pinnedSession: string | undefined,
  screenReady = false
let full = false,
  loading = false,
  refreshing = false
const status = (text: string) => ($('message').textContent = text)
function controls() {
  for (const id of ['copy', 'find', 'detach'])
    $(id).disabled = !term.view || loading
  for (const id of ['rename', 'end'])
    $(id).disabled = !current || !screenReady || current.readOnly || loading
  $('new').hidden = attachOnly
  $('new').disabled = attachOnly || loading || full
  const watched = current?.readOnly && watcher.session
  $('control').hidden = !current?.readOnly
  $('control').disabled =
    loading || !screenReady || !watched || watched.attached
  $('release').hidden = !attachOnly || !current || current.readOnly
  $('release').disabled = loading || !screenReady
  $('session').textContent =
    current?.sessionId ?? pinnedSession ?? 'Select a session to watch'
  if (
    watched &&
    screenReady &&
    !loading &&
    watcher.reportedAttached !== watched.attached
  ) {
    watcher.reportedAttached = watched.attached
    status(
      watched.attached
        ? 'Watching · another client has control'
        : 'Watching · control available',
    )
  }
}

function report(error: Error) {
  status(error.message)
  controls()
}

function reportListFailure(error: Error) {
  watcher = {}
  // Don't offer stale choices. Preserve any warning about uncertain input.
  lastList = ''
  $('count').textContent = ''
  $('sessions').textContent = 'Session list unavailable. Retrying…'
  if (current?.readOnly) report(error)
}

function ask(
  title: string,
  detail: string,
  action: string,
  value?: string,
): Promise<string | null> {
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
    const pending = watcher
    const {
      project,
      mode,
      host,
      account,
      managerId: nextManagerId,
      pinnedSessionId,
      attachOnly: nextAttachOnly = false,
      sessions,
      history = [],
      sessionLimit = 4,
    } = await client.list()
    attachOnly = nextAttachOnly === true
    managerId = nextManagerId
    pinnedSession = pinnedSessionId
    latestSessions = sessions
    // A poll started before a channel change or rejected takeover is stale.
    if (pending === watcher && current?.readOnly)
      watcher.session = sessions.find((s) => s.id === current?.sessionId)
    const result = (job: Job) =>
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
      if (!attachOnly || current) status(text)
      if (document.hidden) document.title = text + ' · Potty'
    }
    lastJob = newest?.id || null
    $('project').textContent = project
    const peer = account && host ? account + '@' + host : host || account
    $('connection').hidden = !attachOnly
    if (attachOnly) {
      $('peer').textContent = peer || 'Unavailable'
      $('folder').textContent = project
      $('manager').textContent = managerId || 'Unavailable'
    }
    const identity = [peer, managerId ? 'manager ' + managerId.slice(0, 8) : '']
      .filter(Boolean)
      .join(' · ')
    $('identity').textContent = identity
    $('identity').hidden = !identity
    $('mode').textContent =
      (mode === 'clean' ? 'Clean environment' : 'User shell') +
      (attachOnly ? ' · attach-only' : '')
    full = sessions.length >= sessionLimit
    $('count').textContent = sessions.length + ' / ' + sessionLimit
    controls()
    // Preserve keyboard focus while polling an unchanged list.
    const list = JSON.stringify([current?.sessionId, sessions])
    if (list === lastList) return { sessions, mode, attachOnly }
    lastList = list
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
        item.onclick = () => (active ? term.view?.focus() : connect(s))
        return item
      }),
    )
    return { sessions, mode, attachOnly }
  } finally {
    refreshing = false
  }
}

async function connect(session?: SessionInfo, observe?: boolean) {
  if (loading || (!session && (full || attachOnly))) return
  loading = true
  controls()
  // Another client can take the last slot after refresh. Keep the current
  // terminal attached until the gateway accepts its replacement.
  const next = document.createElement('potty-terminal') as PottyTerminal
  next.hidden = true
  next.addEventListener('potty-message', onMessage)
  term.after(next)
  try {
    status('Connecting…')
    await next.connect(
      client,
      session
        ? {
            sessionId: session.id,
            observe: observe ?? (attachOnly || session.attached),
            ...(managerId ? { managerId } : {}),
          }
        : {},
    )
  } catch (error) {
    // Invalidate stale polls. Only a change of ownership should replace
    // the refusal when the follow-up list arrives.
    if (observe === false)
      watcher = { reportedAttached: watcher.reportedAttached }
    report(error)
    term.view?.focus()
  } finally {
    if (next !== term) next.remove()
    await refresh().catch(reportListFailure)
    loading = false
    controls()
  }
}

let lastReport = ''
function shellReports(commands: CommandStatus[] = []) {
  const recent = commands.slice(-5).reverse()
  const key = JSON.stringify(recent)
  if (key === lastReport) return
  lastReport = key
  $('shell-reports').hidden = !recent.length
  $('commands').replaceChildren(
    ...recent.map((command) => {
      const row = document.createElement('div')
      row.textContent = 'Command ' + command.ordinal
      const info = document.createElement('small')
      info.textContent =
        command.exitCode !== null
          ? 'Exit ' + command.exitCode
          : command.outcome === 'running'
            ? 'Running'
            : command.outcome === 'interrupted'
              ? 'Interrupted'
              : 'Status unknown'
      row.append(info)
      return row
    }),
  )
}

function onMessage(event: globalThis.Event) {
  const { currentTarget, detail } = event as CustomEvent<Event>
  const m = detail
  if (m.type === 'ready') {
    term.remove()
    term = currentTarget as PottyTerminal
    term.hidden = false
    $('empty').hidden = true
    current = m
    watcher = {}
    screenReady = false
    shellReports()
    document.title = m.name + ' · Potty'
    $('name').textContent = m.name
    status(
      m.readOnly
        ? 'Watching · input disabled'
        : 'Connected · waiting for screen',
    )
    controls()
  }
  if (m.type === 'snapshot') {
    if (!screenReady && current) {
      screenReady = true
      if (!current.readOnly) status('Connected · ' + current.shell?.executable)
      controls()
    }
    shellReports(m.snapshot.commands)
    $('grid').textContent = m.snapshot.cols + ' × ' + m.snapshot.rows
  }
  if (m.type === 'notice') status(m.message)
  if (m.type === 'error' || m.type === 'exit') {
    const uncertain =
      m.type === 'error' && !!current && !current.readOnly && term.sentInput
    current = null
    if (m.type === 'error') {
      term.hidden = true
      $('empty').hidden = false
      $('intro').textContent = uncertain
        ? 'Connection lost. Queued input was discarded and will not replay automatically. Recheck identity and shell state before retyping.'
        : 'Disconnected. Recheck identity and session state to reconnect.'
    }
    status(
      m.type === 'exit'
        ? m.message ||
            (m.signal ? 'Signal ' + m.signal : 'Shell exited · ' + m.exitCode)
        : uncertain
          ? m.message + ' · Last input may already have reached the shell.'
          : m.message,
    )
    controls()
    void refresh().catch(reportListFailure)
  }
}
$('new').onclick = () => connect()
$('control').onclick = () => {
  const watched = current?.readOnly && watcher.session
  if (screenReady && watched && !watched.attached) void connect(watched, false)
}
$('detach').onclick = () => disconnect(false)
$('release').onclick = () => disconnect(true)
async function disconnect(watch: boolean) {
  if (loading) return
  const resume = watch
    ? latestSessions.find((s) => s.id === current?.sessionId)
    : undefined
  if (watch && (!attachOnly || !resume || current?.readOnly)) return
  const sentInput = term.sentInput
  loading = true
  controls()
  try {
    const disconnected = term.disconnect()
    current = null
    document.title = 'Potty'
    $('name').textContent = 'Workspace'
    $('grid').textContent = ''
    shellReports()
    term.hidden = true
    $('empty').hidden = false
    $('intro').textContent = attachOnly
      ? 'Select an existing session to watch.'
      : 'Choose a session to resume or start a new shell.'
    status('Detaching…')
    // Do not open a watcher until input is drained and release is confirmed.
    await disconnected
    status('Detached')
    await refresh().catch(reportListFailure)
  } catch (error) {
    if (sentInput)
      $('intro').textContent =
        'Last input may already have reached the shell. Check its state before retyping.'
    report(error)
    return
  } finally {
    loading = false
    controls()
  }
  if (resume) await connect(resume, true)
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
  const {
    sessions,
    mode,
    attachOnly: recovery,
  } = (await refresh()) as NonNullable<Awaited<ReturnType<typeof refresh>>>
  controls()
  if (recovery) {
    $('intro').textContent = sessions.length
      ? 'Verify the connection and select a session to watch. Choose Take control when you are ready to type.'
      : 'No running session found. Recovery never starts a replacement shell.'
    status('Ready · attach-only')
  } else if (sessions.length || mode === 'clean')
    await connect(sessions.find((s) => !s.attached) || sessions[0])
  else {
    $('intro').textContent =
      'New shell loads your account shell and startup files.'
    status('Ready')
  }
  // Only an active attach-only watcher needs a fast controller update.
  let tick = 0
  setInterval(() => {
    const watching = attachOnly && current?.readOnly && !document.hidden
    if (++tick % 3 && !watching) return
    if (!loading) void refresh().catch(reportListFailure)
  }, 1000)
} catch {
  $('intro').textContent = 'Use the private link from potty web to reconnect.'
  status('Disconnected')
}
