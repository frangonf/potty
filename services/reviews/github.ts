// Runs only from a trusted checkout. No shell commands, ZIP extraction,
// evaluation, URLs or revision metadata from the PR build.
import { hash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { startupReport } from './probe-result.ts'
import {
  MAX_BYTES,
  prepareReview,
  publishReview,
  REPOSITORY,
  SHA,
  trustedOrigin,
} from './store.ts'

type Settings = {
  repository: string
  origin: string
  token: string
  lifetimeHours: number
  runtimes?: string
  publishKey?: string
  // Public static deployment has two steps. The operator uploads the staged
  // files before asking the action to verify them and add the comment.
  directory?: string
  confirm?: boolean
  expectedAttempt?: number
  stagedId?: string
  base?: string
  skipDelivered?: boolean
  probeReport?: string
  probeImage?: string
}
type Repository = {
  id: number
  full_name: string
  visibility?: string
  private?: boolean
}
type RunEvent = {
  action: string
  repository: Repository
  workflow_run: {
    id: number
    run_attempt: number
    repository: Repository
    path: string
    event: string
    status: string
    conclusion: string
    head_sha: string
    head_repository: { id: number }
    head_branch: string
    created_at: string
    pull_requests?: { number: number }[] | null
  }
}
type Pull = {
  state: string
  number: number
  base: { repo: { id: number } }
  head: { sha: string; repo: { id: number } | null; ref: string }
}
type Comment = {
  id: number
  body: string
  user: { login: string; type: string }
}
type Artifact = {
  id: number
  name: string
  digest: string
  size_in_bytes: number
  expired: boolean
}
type Send = (url: string, options: RequestInit) => Promise<Response>
type Result = {
  status: 'stale' | 'failed' | 'staged' | 'ready'
  attempt?: number
  id?: string
  url?: string
}
const positive = (n: number) => Number.isSafeInteger(n) && n > 0

// Only these constant phase names and validated numeric run IDs are safe
// for the job log. A fetch error can contain a signed URL or a credential.
type Phase =
  | 'artifact'
  | 'runtime'
  | 'probe'
  | 'cleanup'
  | 'download'
  | 'storage'
  | 'comment'
  | 'identity'
class PublicationFailure extends Error {
  readonly phase: Phase
  constructor(phase: Phase) {
    super('Review publication failed during ' + phase)
    this.phase = phase
  }
}
class RejectedRuns extends Error {
  constructor(summaries: string[]) {
    super('Rejected review build(s) — ' + summaries.join(', '))
  }
}
async function during<T>(phase: Phase, task: () => Promise<T>) {
  try {
    return await task()
  } catch (error) {
    if (error instanceof PublicationFailure) throw error
    throw new PublicationFailure(phase)
  }
}

async function verifiedBytes(
  response: Response,
  length: number,
  digest: string,
) {
  if (
    response.status !== 200 ||
    !response.body ||
    !positive(length) ||
    length > MAX_BYTES ||
    !/^[a-f0-9]{64}$/.test(digest)
  )
    throw Error('Invalid download')
  const bytes = Buffer.alloc(length)
  let offset = 0
  for await (const chunk of response.body) {
    if (chunk.length > length - offset) throw new PublicationFailure('artifact')
    bytes.set(chunk, offset)
    offset += chunk.length
  }
  if (offset !== length || hash('sha256', bytes) !== digest)
    throw new PublicationFailure('artifact')
  return bytes
}

function client({ repository, token }: Settings, send: Send) {
  async function github(route: string, method = 'GET', body?: string) {
    return send('https://api.github.com/repos/' + repository + route, {
      method,
      redirect: 'manual',
      signal: AbortSignal.timeout(30_000),
      headers: {
        authorization: 'Bearer ' + token,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
      },
      body: body ? JSON.stringify({ body }) : undefined,
    })
  }
  async function api<T>(
    route: string,
    method?: string,
    body?: string,
  ): Promise<T> {
    const response = await github(route, method, body)
    if (!response.ok)
      throw Error('GitHub API request failed (' + response.status + ')')
    return response.json() as Promise<T>
  }
  async function download(runId: number, attempt: number) {
    const name = 'review-' + attempt + '.potty'
    const list = await api<{ total_count: number; artifacts: Artifact[] }>(
      '/actions/runs/' + runId + '/artifacts?name=' + name,
    )
    const file = list.artifacts[0]
    if (
      list.total_count !== 1 ||
      list.artifacts.length !== 1 ||
      !file ||
      file.name !== name ||
      file.expired ||
      !positive(file.id) ||
      !positive(file.size_in_bytes) ||
      file.size_in_bytes > MAX_BYTES ||
      !/^sha256:[a-f0-9]{64}$/.test(file.digest)
    )
      throw new PublicationFailure('artifact')
    // GitHub names this route /zip even for a single archive:false upload.
    // Follow the signed download URL in a fresh request without the API token.
    const response = await github('/actions/artifacts/' + file.id + '/zip')
    const target = new URL(response.headers.get('location') ?? '')
    if (
      response.status !== 302 ||
      target.protocol !== 'https:' ||
      target.username ||
      target.password
    )
      throw Error('Expected GitHub artifact redirect')
    const blob = await send(target.href, {
      redirect: 'error',
      signal: AbortSignal.timeout(90_000),
    })
    return verifiedBytes(blob, file.size_in_bytes, file.digest.slice(7))
  }
  async function previous(pr: number) {
    for (let page = 1; page <= 10; page++) {
      const list = await api<Comment[]>(
        '/issues/' + pr + '/comments?per_page=100&page=' + page,
      )
      for (const comment of list) {
        const marker =
          /^<!-- potty-review:v1 (\d+)(?:\.(\d+))?(?: ([a-f0-9]{64})(?: ([a-f0-9]{64}))?| (retry))? -->/.exec(
            comment.body,
          )
        if (
          marker &&
          positive(comment.id) &&
          positive(Number(marker[1])) &&
          positive(Number(marker[2] ?? 1)) &&
          comment.user?.type === 'Bot' &&
          comment.user.login === 'github-actions[bot]'
        )
          return {
            id: comment.id,
            run: Number(marker[1]),
            attempt: Number(marker[2] ?? 1),
            review: marker[3],
            retained: marker[4],
            retry: marker[5] === 'retry',
          }
      }
      if (list.length < 100) return
    }
    throw Error('Too many PR comments to identify the previous preview')
  }
  return { api, download, previous }
}

async function identifyRun(
  event: RunEvent,
  settings: Settings,
  send: Send = fetch,
) {
  const {
    repository,
    origin,
    token,
    publishKey,
    lifetimeHours,
    directory,
    confirm,
    base,
  } = settings
  const run = event.workflow_run
  const runtimes = settings.runtimes ?? 'node'
  if (runtimes !== 'node' && runtimes !== 'node,fastapi')
    throw Error('Expected installed runtimes node or node,fastapi')
  trustedOrigin(origin)
  if (
    !token ||
    !REPOSITORY.test(repository) ||
    event.repository.full_name !== repository ||
    !positive(event.repository.id) ||
    run.repository.id !== event.repository.id ||
    event.action !== 'completed' ||
    run.status !== 'completed' ||
    run.event !== 'pull_request' ||
    run.path !== '.github/workflows/review-build.yml' ||
    !positive(run.id) ||
    !positive(run.head_repository?.id) ||
    !SHA.test(run.head_sha) ||
    !run.head_branch ||
    !positive(lifetimeHours) ||
    lifetimeHours > 168 ||
    (base && !/^[a-f0-9]{64}$/.test(base))
  )
    throw Error('Unexpected review workflow, identity or lifetime')
  const publicSite = !!directory || !!confirm
  if (publicSite) {
    if (
      publishKey ||
      (directory && confirm) ||
      event.repository.visibility !== 'public' ||
      event.repository.private !== false
    )
      throw Error('Only public repositories can use the static provider')
  } else if (!publishKey || !/^[a-f0-9]{64}$/.test(publishKey))
    throw Error('Expected a publishing credential')
  // GitHub reports a fork build awaiting approval as completed. Nothing ran.
  // Approval starts another attempt, so leave the PR and its review alone.
  if (run.conclusion === 'action_required') return

  const { api, download, previous } = client(settings, send)
  function matches(pull: Pull) {
    return (
      pull.state === 'open' &&
      pull.base.repo.id === event.repository.id &&
      pull.head.repo?.id === run.head_repository.id &&
      pull.head.ref === run.head_branch &&
      pull.head.sha === run.head_sha
    )
  }
  // GitHub can omit pull_requests for forks. Never infer a PR number from a branch name.
  let pulls = run.pull_requests ?? []
  if (!Array.isArray(pulls)) throw Error('Invalid associated pull requests')
  if (!pulls.length) {
    const candidates = await api<Pull[]>(
      '/commits/' + run.head_sha + '/pulls?per_page=100',
    )
    // A full page may hide another match. Never choose from a partial list.
    if (candidates.length >= 100) return
    pulls = candidates.filter(matches)
  }
  const pr = pulls[0]?.number
  if (pulls.length !== 1 || !pr || !positive(pr)) return
  async function sameHead() {
    const pull = await api<Pull>('/pulls/' + pr)
    return pull.number === pr && matches(pull)
  }
  if (!(await sameHead())) return
  const old = await previous(pr)
  const attempt = run.run_attempt
  if (!positive(attempt)) throw Error('Invalid run attempt')
  if (
    old &&
    (old.run > run.id ||
      (old.run === run.id &&
        (old.attempt > attempt ||
          (settings.skipDelivered && !old.retry && old.attempt === attempt))))
  )
    return

  // GitHub preserves the PR SHA and run ID on reruns. Read the *latest*
  // run again before each write. An attempt-specific endpoint would keep
  // returning the old success after a new attempt started.
  async function current() {
    const latest = await api<RunEvent['workflow_run']>(
      '/actions/runs/' + run.id,
    )
    return (
      latest.id === run.id &&
      latest.run_attempt === attempt &&
      latest.status === 'completed' &&
      latest.conclusion === run.conclusion &&
      latest.repository?.id === run.repository.id &&
      latest.event === run.event &&
      latest.path === run.path &&
      latest.head_repository?.id === run.head_repository.id &&
      latest.head_branch === run.head_branch &&
      latest.head_sha === run.head_sha &&
      latest.created_at === run.created_at &&
      (await sameHead())
    )
  }
  return {
    api,
    download,
    previous,
    pr,
    old,
    current,
    attempt,
    publicSite,
    runtimes,
  }
}

export async function handleRun(
  event: RunEvent,
  settings: Settings,
  send: Send = fetch,
): Promise<Result> {
  const { expectedAttempt, stagedId } = settings
  if (
    (expectedAttempt !== undefined && !positive(expectedAttempt)) ||
    (stagedId !== undefined &&
      (!settings.confirm || !/^[a-f0-9]{64}$/.test(stagedId))) ||
    (settings.confirm && expectedAttempt === undefined)
  )
    throw Error('Expected the trusted stage attempt and ID')
  const run = event.workflow_run
  if (
    expectedAttempt !== undefined &&
    (run.run_attempt !== expectedAttempt || run.status !== 'completed')
  )
    return { status: 'stale' }
  if (settings.confirm && (run.conclusion === 'success') !== !!stagedId)
    throw Error('Expected the ID from the same successful stage')
  const identity = await identifyRun(event, settings, send)
  if (!identity) return { status: 'stale' }
  const {
    api,
    download,
    previous,
    pr,
    old,
    current,
    attempt,
    publicSite,
    runtimes,
  } = identity
  const {
    repository,
    origin,
    publishKey,
    lifetimeHours,
    directory,
    confirm,
    base,
  } = settings
  async function revoke(id: string) {
    await during('cleanup', async () => {
      const response = await send(origin + '/reviews/' + id, {
        method: 'DELETE',
        redirect: 'error',
        signal: AbortSignal.timeout(30_000),
        headers: {
          authorization: 'Bearer ' + publishKey,
          'x-potty-pr': String(pr),
        },
      })
      if (response.status !== 204 && response.status !== 404)
        throw new PublicationFailure('cleanup')
    })
  }
  async function comment(body: string, id?: string, retry = false) {
    // Deletions are idempotent. Keep the existing marker as our durable
    // cleanup record until each obsolete private ID is unreachable.
    let retained: string | undefined
    if (!publicSite) {
      for (const owned of new Set([old?.review, old?.retained])) {
        if (!owned || owned === id) continue
        if (id && owned === base) {
          // Carry a previously published comparison through this revision.
          // An unrelated base ID can never become ours to delete.
          retained = owned
          continue
        }
        await revoke(owned)
        if (!(await current())) return false
      }
    }
    const marker =
      '<!-- potty-review:v1 ' +
      run.id +
      '.' +
      attempt +
      (id ? ' ' + id : retry ? ' retry' : '') +
      (retained ? ' ' + retained : '') +
      ' -->\n'
    await during('comment', async () => {
      if (old) await api('/issues/comments/' + old.id, 'PATCH', marker + body)
      else await api('/issues/' + pr + '/comments', 'POST', marker + body)
    })
    return true
  }
  const short = run.head_sha.slice(0, 7)
  const log =
    'https://github.com/' +
    repository +
    '/actions/runs/' +
    run.id +
    '/attempts/' +
    attempt
  const unavailable =
    'Potty preview unavailable for `' +
    short +
    '`. [Check the build](' +
    log +
    ').'
  if (run.conclusion !== 'success') {
    if (!(await current()) || (!directory && !(await comment(unavailable))))
      return { status: 'stale' }
    return directory ? { status: 'failed', attempt } : { status: 'failed' }
  }
  const revision = {
    repository,
    pr,
    sha: run.head_sha,
    expiresAt: Date.parse(run.created_at) + lifetimeHours * 3600_000,
    visibility: publicSite ? ('public' as const) : ('private' as const),
  }
  let bytes: Buffer<ArrayBuffer>
  let checked: string | undefined
  let review: ReturnType<typeof prepareReview>
  try {
    bytes = await during('download', () => download(run.id, attempt))
    try {
      review = prepareReview(bytes, revision)
    } catch {
      throw new PublicationFailure('artifact')
    }
    if (confirm && review.id !== stagedId) return { status: 'stale' }
    if (review.runtime === 'fastapi' && runtimes === 'node')
      throw new PublicationFailure('runtime')
    try {
      checked = startupReport(bytes, settings.probeReport, settings.probeImage)
    } catch {
      throw new PublicationFailure('probe')
    }
  } catch (error) {
    // A definitive rejection on a newer run must not leave the previous
    // link looking current. A transient transfer failure is retried intact.
    const newer = !old || old.run !== run.id || old.attempt !== attempt
    // Record a failed explicit check even on a PR's first delivery, or
    // after a retryable failure. A scheduled poll must never downgrade it.
    if (
      !directory &&
      error instanceof PublicationFailure &&
      (error.phase === 'probe'
        ? newer || old?.retry
        : newer &&
          old?.review &&
          (error.phase === 'artifact' || error.phase === 'runtime')) &&
      (await current())
    ) {
      const retry = error.phase !== 'probe'
      await comment(
        unavailable +
          (error.phase === 'runtime'
            ? ' The selected runtime is not enabled on this site.'
            : retry
              ? ' Package verification failed.'
              : ' The startup check could not be verified.'),
        undefined,
        retry,
      )
    }
    throw error
  }
  if (!(await current())) return { status: 'stale' }
  const { id, metadata, runtime, services } = review
  if (directory) {
    await during('storage', async () =>
      publishReview(directory, bytes, revision, id),
    )
    return { status: 'staged', id, attempt }
  }
  const dest = origin + '/reviews/' + id
  async function upload() {
    const response = await send(dest, {
      method: 'PUT',
      redirect: 'error',
      signal: AbortSignal.timeout(90_000),
      headers: {
        authorization: 'Bearer ' + publishKey,
        'content-type': 'application/octet-stream',
        'x-potty-pr': String(pr),
        'x-potty-sha': revision.sha,
        'x-potty-expires': String(revision.expiresAt),
      },
      body: bytes,
    })
    if (response.status !== 201) throw Error('Private publication failed')
  }
  if (confirm) {
    for (const [suffix, length, digest] of [
      ['.json', Buffer.byteLength(JSON.stringify(metadata)), id],
      ['.bin', metadata.bytes, metadata.digest],
    ] as const) {
      await during('storage', async () => {
        const response = await send(dest + suffix, {
          redirect: 'error',
          signal: AbortSignal.timeout(90_000),
          credentials: 'omit',
          cache: 'no-store',
        })
        const type =
          suffix === '.json' ? 'application/json' : 'application/octet-stream'
        if (
          response.redirected ||
          response.headers.get('content-type')?.split(';')[0] !== type ||
          response.headers.get('x-content-type-options') !== 'nosniff' ||
          !response.headers
            .get('cache-control')
            ?.split(',')
            .some((value) => value.trim().toLowerCase() === 'no-store') ||
          response.headers.has('set-cookie')
        ) {
          void response.body?.cancel().catch(() => {})
          throw new PublicationFailure('storage')
        }
        await verifiedBytes(response, length, digest)
      })
    }
  } else await during('storage', upload)
  async function stale(): Promise<Result> {
    // Upload is idempotent. This pair might already be serving a previous
    // attempt with identical bytes or a retained comparison. Never revoke
    // a pair that the original or the latest marker references.
    if (!publicSite && old?.review !== id && old?.retained !== id) {
      const active = await previous(pr)
      if (active?.review !== id && active?.retained !== id) await revoke(id)
    }
    return { status: 'stale' }
  }
  if (!(await current())) return stale()
  const url = origin + '/?review=' + id + (base ? '&base=' + base : '')
  const size =
    bytes.length < 1024
      ? bytes.length + ' bytes'
      : bytes.length < 1048576
        ? (bytes.length / 1024).toFixed(1) + ' KiB'
        : (bytes.length / 1048576).toFixed(1) + ' MiB'
  const links = [
    ['Open application', 'app'],
    ['Open workspace', 'split'],
    ['Terminal', 'terminal'],
  ]
    .map(
      ([label, layout]) => '[' + label + '](' + url + '&view=' + layout + ')',
    )
    .join(' · ')
  const announced = await comment(
    [
      '**Potty preview · `' + short + '`**',
      links,
      '[Build passed](' +
        log +
        ') · Browser Linux · ' +
        (runtime === 'node' ? 'Node.js' : 'Python') +
        ' · ' +
        services.length +
        (services.length === 1
          ? ' declared service · '
          : ' declared services · ') +
        size,
      'Validated package. ' +
        (checked ?? 'Browser startup untested.') +
        ' Choose **Start review** to run locally. Expires ' +
        new Date(revision.expiresAt).toISOString() +
        '.',
    ].join('\n\n'),
    id,
  )
  if (!announced) return stale()
  return { status: 'ready', id, url }
}

async function loadRuns(settings: Settings, selection: string, send: Send) {
  const recent = selection === 'recent'
  if (
    !settings.token ||
    !REPOSITORY.test(settings.repository) ||
    (!recent && (!/^[1-9]\d*$/.test(selection) || !positive(Number(selection))))
  )
    throw Error('Expected a repository and a run ID')
  const { api } = client(settings, send)
  const repository = await api<Repository>('')
  type Run = RunEvent['workflow_run']
  const runs = recent
    ? (
        await api<{ workflow_runs: Run[] }>(
          '/actions/workflows/review-build.yml/runs?event=pull_request&status=completed&per_page=20',
        )
      ).workflow_runs
    : [await api<Run>('/actions/runs/' + selection)]
  if (!Array.isArray(runs) || runs.length > 20) throw Error('Unexpected runs')
  if (!recent && runs[0]?.id !== Number(selection))
    throw Error('Mismatched run ID')
  return { repository, runs }
}

// Read-only discovery for a protected static publisher. Matrix inputs
// contain only decimal IDs and attempts. Publication rechecks both.
async function selectAttempts(
  settings: Settings,
  selection: string,
  send: Send = fetch,
) {
  if (
    settings.publishKey ||
    settings.directory ||
    settings.confirm ||
    settings.expectedAttempt !== undefined ||
    settings.stagedId !== undefined ||
    settings.probeImage ||
    settings.probeReport
  )
    throw Error('Expected read-only selection')
  const { repository, runs } = await loadRuns(settings, selection, send)
  if (repository.visibility !== 'public' || repository.private !== false)
    throw Error('Only public repositories can use static selection')
  const recent = selection === 'recent'
  const candidates = new Map<number, { id: string; attempt: string }>()
  const now = Date.now()
  const byRunId = runs
    .filter((run) => positive(run?.id))
    .sort((a, b) => b.id - a.id)
  for (const run of byRunId) {
    const created = Date.parse(run.created_at)
    if (
      !Number.isFinite(created) ||
      (recent && (created < now - 3600000 || created > now + 60000))
    )
      continue
    try {
      const match = await identifyRun(
        { repository, workflow_run: run, action: 'completed' },
        { ...settings, confirm: true, skipDelivered: recent },
        send,
      )
      if (!match || candidates.has(match.pr)) continue
      candidates.set(match.pr, {
        id: String(run.id),
        attempt: String(match.attempt),
      })
      if (candidates.size === 5) break
    } catch (error) {
      if (!recent) throw error
      // An incomplete run cannot authorize a matrix job. A later poll can retry it.
      console.warn('Skipped static candidate', run.id)
    }
  }
  return [...candidates.values()]
}

export async function selectPublicBuilds(
  settings: Settings,
  selection: string,
  send: Send = fetch,
): Promise<string[]> {
  return (await selectAttempts(settings, selection, send)).map(({ id }) => id)
}

// A protected default-branch workflow can publish one explicit run or poll the
// last hour. Read live API records in both cases, even on a workflow_run event.
export async function publishBuilds(
  settings: Settings,
  selection: string,
  send: Send = fetch,
) {
  const recent = selection === 'recent'
  if (
    recent &&
    (!settings.publishKey ||
      settings.directory ||
      settings.confirm ||
      settings.expectedAttempt !== undefined ||
      settings.stagedId !== undefined ||
      settings.probeImage ||
      settings.probeReport)
  )
    throw Error('Expected a trusted private poll or one build run ID')
  const { repository, runs } = await loadRuns(settings, selection, send)
  const results: Result[] = []
  const rejected: string[] = []
  for (const run of runs) {
    if (recent && Date.parse(run.created_at) < Date.now() - 3_600_000) continue
    try {
      results.push(
        await handleRun(
          { repository, workflow_run: run, action: 'completed' },
          { ...settings, skipDelivered: recent },
          send,
        ),
      )
    } catch (error) {
      // One malformed build must not starve other PRs in the same poll.
      const id = positive(run.id) ? String(run.id) : 'unknown'
      const phase =
        error instanceof PublicationFailure ? error.phase : 'identity'
      rejected.push('run ' + id + ' (' + phase + ')')
    }
  }
  if (rejected.length) throw new RejectedRuns(rejected)
  return results
}

if (import.meta.main) {
  const {
    GITHUB_EVENT_NAME,
    POTTY_RUN_ID,
    GITHUB_REPOSITORY,
    GITHUB_OUTPUT,
    POTTY_GITHUB_TOKEN,
    POTTY_ORIGIN,
    POTTY_PUBLISH_KEY,
    POTTY_HOURS,
    POTTY_RUNTIMES,
    POTTY_MODE,
    POTTY_DIRECTORY,
    POTTY_EXPECTED_ATTEMPT,
    POTTY_STAGED_ID,
    POTTY_BASE,
    POTTY_PROBE_IMAGE,
    POTTY_PROBE_REPORT,
  } = process.env
  if (
    !['workflow_run', 'schedule', 'workflow_dispatch'].includes(
      GITHUB_EVENT_NAME ?? '',
    ) ||
    !POTTY_RUN_ID ||
    !GITHUB_REPOSITORY ||
    !GITHUB_OUTPUT ||
    !POTTY_GITHUB_TOKEN ||
    !POTTY_ORIGIN ||
    (POTTY_EXPECTED_ATTEMPT && !/^[1-9]\d*$/.test(POTTY_EXPECTED_ATTEMPT)) ||
    !['publish', 'stage', 'confirm', 'select'].includes(POTTY_MODE ?? '') ||
    (POTTY_MODE === 'stage' && !POTTY_DIRECTORY)
  )
    throw Error('Expected a trusted run and publication settings')
  try {
    const settings = {
      repository: GITHUB_REPOSITORY,
      origin: POTTY_ORIGIN,
      token: POTTY_GITHUB_TOKEN,
      lifetimeHours: Number(POTTY_HOURS),
      runtimes: POTTY_RUNTIMES,
      publishKey: POTTY_PUBLISH_KEY,
      directory: POTTY_MODE === 'stage' ? POTTY_DIRECTORY : undefined,
      confirm: POTTY_MODE === 'confirm',
      expectedAttempt: POTTY_EXPECTED_ATTEMPT
        ? Number(POTTY_EXPECTED_ATTEMPT)
        : undefined,
      stagedId: POTTY_STAGED_ID || undefined,
      base: POTTY_BASE,
      probeImage: POTTY_PROBE_IMAGE,
      probeReport: POTTY_PROBE_REPORT,
    }
    if (POTTY_MODE === 'select') {
      const builds = await selectAttempts(settings, POTTY_RUN_ID)
      const runs = builds.map(({ id }) => id)
      appendFileSync(GITHUB_OUTPUT, 'runs=' + JSON.stringify(runs) + '\n')
      appendFileSync(GITHUB_OUTPUT, 'builds=' + JSON.stringify(builds) + '\n')
      console.log('Selected public runs', runs.length)
    } else {
      const results = await publishBuilds(settings, POTTY_RUN_ID)
      if (POTTY_RUN_ID !== 'recent' && results[0])
        for (const [name, value] of Object.entries(results[0]))
          appendFileSync(GITHUB_OUTPUT, name + '=' + value + '\n')
      console.log(
        'Review results',
        results.map((result) => result.status),
      )
    }
  } catch (error) {
    if (error instanceof RejectedRuns) throw error
    // Never echo a signed artifact URL, token or PR-supplied diagnostic to Actions.
    throw Error(
      'Review publication failed. Check workflow identity, artifact integrity and destination.',
    )
  }
}
