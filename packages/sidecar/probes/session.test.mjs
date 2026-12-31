import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createFixture } from '../../../testbench/fixture.mjs'

function launch(t, { forbidAccountLookup = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'potty-session-'))
  const fixture = createFixture(root)
  const preload = join(fixture.directory, 'forbid-account-lookup.mjs')
  if (forbidAccountLookup)
    writeFileSync(
      preload,
      `import os from 'node:os'; os.userInfo = () => { throw new Error('Clean worker must not inspect the account') }`,
    )
  const child = spawn(
    process.execPath,
    [
      ...(forbidAccountLookup ? ['--import', pathToFileURL(preload).href] : []),
      fileURLToPath(
        new URL(
          '../../../dist/runtime/packages/sidecar/session.mjs',
          import.meta.url,
        ),
      ),
    ],
    { stdio: ['pipe', 'pipe', 'pipe'] },
  )
  let pending = '',
    errors = '',
    ended = false
  const messages = []
  child.stderr.on('data', (data) => {
    errors += data
  })
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (data) => {
    pending += data
    let end
    while ((end = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, end)
      pending = pending.slice(end + 1)
      messages.push(JSON.parse(line))
      if (messages.length > 100) messages.shift()
      child.emit('message')
    }
  })
  const closed = once(child, 'close').then((args) => {
    ended = true
    child.emit('message')
    return args
  })
  t.after(async () => {
    child.stdout.resume()
    child.stdin.end()
    if (!ended) {
      child.kill('SIGTERM')
      await closed
    }
    rmSync(root, { recursive: true, force: true })
  })
  const send = (value) => child.stdin.write(JSON.stringify(value) + '\n')
  async function wait(predicate) {
    const deadline = Date.now() + 5000
    while (Date.now() < deadline) {
      const found = messages.find(predicate)
      if (found) return found
      if (ended) throw new Error('Sidecar exited: ' + errors)
      await new Promise((r) => setTimeout(r, 30))
    }
    throw new Error(
      'Timed out: ' + JSON.stringify(messages).slice(-1200) + errors,
    )
  }
  return { fixture, child, send, wait, closed, messages }
}

test('a same-grid host resize changes pixel reports through the real PTY', async (t) => {
  const s = launch(t)
  s.send({
    type: 'hello',
    version: 1,
    vault: s.fixture.vault,
    runId: s.fixture.runId,
    cols: 80,
    rows: 24,
  })
  await s.wait((m) => m.type === 'ready')
  for (const width of [9, 12]) {
    s.send({
      type: 'resize',
      cols: 80,
      rows: 24,
      cellWidth: width,
      cellHeight: 20,
    })
    const reply = '\x1b[4;480;' + 80 * width + 't\x1b[6;20;' + width + 't'
    s.send({
      type: 'input',
      text:
        "stty -echo; printf '\\033[14t\\033[16t'; IFS= read -rsn " +
        reply.length +
        " -t 3 response; if [[ $response = $'" +
        reply.replaceAll('\x1b', '\\033') +
        "' ]]; then printf '\\nSIZE-" +
        width +
        "\\n'; fi\r",
    })
    await s.wait(
      (m) =>
        m.type === 'snapshot' &&
        m.snapshot.visibleLines.some((line) => line.text === 'SIZE-' + width),
    )
  }
})

test('private session runs a real shell, returns Unicode snapshots, and reaps it on close', async (t) => {
  const s = launch(t)
  s.send({
    type: 'hello',
    version: 1,
    vault: s.fixture.vault,
    runId: s.fixture.runId,
    cols: 240,
    rows: 20,
  })
  const ready = await s.wait((m) => m.type === 'ready')
  s.send({ type: 'input', text: "printf '\\nRESULT:café 界\\n'; pwd\r" })
  const frame = await s.wait(
    (m) =>
      m.type === 'snapshot' &&
      m.snapshot.visibleLines.some(
        (l) => l.text.trimEnd() === 'RESULT:café 界',
      ) &&
      m.snapshot.visibleLines.some((l) => l.text.trimEnd() === s.fixture.vault),
  )
  assert.ok(
    frame.snapshot.visibleLines.some(
      (l) => l.text.trimEnd() === s.fixture.vault,
    ),
  )
  s.send({ type: 'close' })
  assert.equal((await s.closed)[0], 0)
  assert.throws(() => process.kill(ready.pid, 0), { code: 'ESRCH' })
})

test('the guarded worker uses clean mode, skips fixture startup files, and keeps the current UID', async (t) => {
  const s = launch(t, { forbidAccountLookup: true })
  for (const name of ['.bashrc', '.bash_profile', '.profile'])
    writeFileSync(
      join(s.fixture.directory, 'home', name),
      'export POTTY_RC=loaded; exit 77\n',
    )
  s.send({
    type: 'hello',
    version: 1,
    vault: s.fixture.vault,
    runId: s.fixture.runId,
    cols: 80,
    rows: 20,
  })
  await s.wait((m) => m.type === 'ready')
  s.send({
    type: 'input',
    text: 'printf \'\\nCLEAN_RC:%s\\nCLEAN_USER:%s\\n\' "${POTTY_RC-unset}" "$(id -u)"\r',
  })
  await s.wait(
    (m) =>
      m.type === 'snapshot' &&
      m.snapshot.visibleLines.some(
        (l) => l.text.trimEnd() === 'CLEAN_RC:unset',
      ) &&
      m.snapshot.visibleLines.some(
        (l) => l.text.trimEnd() === 'CLEAN_USER:' + process.getuid(),
      ),
  )
  s.send({ type: 'close' })
  assert.equal((await s.closed)[0], 0)
})

test('resize reaches the PTY and Ctrl+C interrupts the foreground job without ending the shell', async (t) => {
  const s = launch(t)
  s.send({
    type: 'hello',
    version: 1,
    vault: s.fixture.vault,
    runId: s.fixture.runId,
    cols: 80,
    rows: 20,
  })
  await s.wait((m) => m.type === 'ready')
  s.send({ type: 'resize', cols: 92, rows: 24 })
  s.send({ type: 'input', text: 'stty size\r' })
  const frame = await s.wait(
    (m) =>
      m.type === 'snapshot' &&
      m.snapshot.visibleLines.some((l) => l.text.trim() === '24 92'),
  )
  assert.equal(frame.snapshot.cols, 92)
  s.send({ type: 'input', text: "printf '\\nJOB_STARTED\\n'; sleep 30\r" })
  await s.wait(
    (m) =>
      m.type === 'snapshot' &&
      m.snapshot.visibleLines.some((l) => l.text.trimEnd() === 'JOB_STARTED'),
  )
  s.send({ type: 'input', text: '\x03' })
  s.send({ type: 'input', text: "printf '\\nAFTER_INTERRUPT\\n'\r" })
  await s.wait(
    (m) =>
      m.type === 'snapshot' &&
      m.snapshot.visibleLines.some(
        (l) => l.text.trimEnd() === 'AFTER_INTERRUPT',
      ),
  )
  s.send({ type: 'close' })
  assert.equal((await s.closed)[0], 0)
})

test('backpressure delivers pending output without repeating idle snapshots', async (t) => {
  const s = launch(t)
  s.send({
    type: 'hello',
    version: 1,
    vault: s.fixture.vault,
    runId: s.fixture.runId,
    cols: 240,
    rows: 100,
  })
  await s.wait((m) => m.type === 'ready')
  // Stop reading so a full-cell snapshot fills the private pipe.
  s.child.stdout.pause()
  s.send({
    type: 'input',
    text: "stty -echo; printf '%20000s' '' | tr ' ' x; printf '\\nFIRST_FRAME\\n'\r",
  })
  await new Promise((r) => setTimeout(r, 200))
  // PTY output arriving while blocked must still reach the next snapshot.
  s.send({ type: 'input', text: "printf '\\nPENDING_FRAME\\n'\r" })
  await new Promise((r) => setTimeout(r, 200))
  s.child.stdout.resume()
  await s.wait(
    (m) =>
      m.type === 'snapshot' &&
      m.snapshot.visibleLines.some((l) => l.text.trimEnd() === 'PENDING_FRAME'),
  )
  // Allow queued frames to drain, then an idle shell must stay idle.
  await new Promise((r) => setTimeout(r, 200))
  const frames = s.messages.filter((m) => m.type === 'snapshot').length
  await new Promise((r) => setTimeout(r, 250))
  assert.equal(
    s.messages.filter((m) => m.type === 'snapshot').length,
    frames,
    'draining a snapshot must not manufacture another terminal update',
  )
  s.send({ type: 'close' })
  assert.equal((await s.closed)[0], 0)
})

test('rejects a mismatched fixture before starting a shell', async (t) => {
  const s = launch(t)
  s.send({
    type: 'hello',
    version: 1,
    vault: s.fixture.vault,
    runId: 'wrong',
    cols: 80,
    rows: 20,
  })
  assert.notEqual((await s.closed)[0], 0)
  assert.equal(
    s.messages.some((m) => m.type === 'ready'),
    false,
  )
})

test('closing the pipe ends the shell and its cooperative running job', async (t) => {
  const s = launch(t)
  s.send({
    type: 'hello',
    version: 1,
    vault: s.fixture.vault,
    runId: s.fixture.runId,
    cols: 80,
    rows: 20,
  })
  const ready = await s.wait((m) => m.type === 'ready')
  s.send({
    type: 'input',
    text: 'sleep 30 & job=$!; printf \'\\nJOB_PID:%s\\n\' "$job"; wait\r',
  })
  const frame = await s.wait(
    (m) =>
      m.type === 'snapshot' &&
      m.snapshot.visibleLines.some((l) => /^JOB_PID:\d+\s*$/.test(l.text)),
  )
  const pid = Number(
    frame.snapshot.visibleLines
      .find((l) => /^JOB_PID:\d+\s*$/.test(l.text))
      .text.trim()
      .split(':')[1],
  )
  s.child.stdin.end()
  await s.closed
  assert.throws(() => process.kill(ready.pid, 0), { code: 'ESRCH' })
  await new Promise((r) => setTimeout(r, 100))
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
})

test('worker drains the last dirty screen before exit under backpressure', async (t) => {
  const s = launch(t)
  s.send({
    type: 'hello',
    version: 1,
    vault: s.fixture.vault,
    runId: s.fixture.runId,
    cols: 240,
    rows: 100,
  })
  await s.wait((m) => m.type === 'ready')
  s.child.stdout.pause()
  s.send({
    type: 'input',
    text: "stty -echo; printf '%20000s' '' | tr ' ' x; printf '\\nFIRST_FRAME\\n'\r",
  })
  await new Promise((r) => setTimeout(r, 300))
  s.send({ type: 'input', text: "printf '\\nLAST_FRAME\\n'; exit 7\r" })
  await new Promise((r) => setTimeout(r, 300))
  s.child.stdout.resume()
  await s.closed
  assert.equal(s.messages.at(-1).exitCode, 7)
  assert.ok(
    s.messages
      .at(-2)
      .snapshot.visibleLines.some((l) => l.text.trim() === 'LAST_FRAME'),
  )
})
