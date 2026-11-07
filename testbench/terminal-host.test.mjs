import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, mkdirSync, cpSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { createFixture } from './fixture.mjs'
const require = createRequire(import.meta.url)
const { startSession } = require('../apps/obsidian/terminal-host.cjs')
test('host transport sends handshake and input, reports replies, and closes its child', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'potty-host-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const fixture = createFixture(root)
  const plugin = join(fixture.vault, '.obsidian/plugins/potty-diagnostic')
  mkdirSync(join(plugin, 'bundle/runtime'), { recursive: true })
  cpSync(process.execPath, join(plugin, 'bundle/runtime/node'))
  cpSync(
    new URL('./obsidian/diagnostic.cjs', import.meta.url),
    join(plugin, 'diagnostic.cjs'),
  )
  writeFileSync(
    join(plugin, 'bundle/session.mjs'),
    `
    import readline from 'node:readline'
    for await (const line of readline.createInterface({input:process.stdin})) {
      const m=JSON.parse(line)
      if(m.type==='hello')console.log(JSON.stringify({type:'ready',version:m.version,pid:process.pid}))
      if(m.type==='input')console.log(JSON.stringify({type:'snapshot',snapshot:{cols:2,rows:2,visibleLines:[{row:0,text:m.text}],cells:[],cursorRow:0,cursorCol:0}}))
      if(m.type==='close')process.exit(0)
    }
  `,
  )
  const messages = []
  const host = startSession({ ...fixture, plugin }, fixture.vault, (m) =>
    messages.push(m),
  )
  t.after(() => host.close())
  for (let i = 0; i < 100 && !messages.some((m) => m.type === 'ready'); i++)
    await new Promise((r) => setTimeout(r, 20))
  assert.equal(messages[0].version, 1)
  const pid = messages[0].pid
  host.send({ type: 'input', text: 'real pipe token' })
  for (let i = 0; i < 100 && !messages.some((m) => m.type === 'snapshot'); i++)
    await new Promise((r) => setTimeout(r, 20))
  assert.equal(
    messages.find((m) => m.type === 'snapshot').snapshot.visibleLines[0].text,
    'real pipe token',
  )
  await host.close()
  assert.throws(() => process.kill(pid, 0), { code: 'ESRCH' })
  assert.throws(
    () => startSession({ ...fixture, plugin }, root, () => {}),
    /vault/,
  )
})
