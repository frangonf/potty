// Run after build:sdk. Only serve explicit static assets on a random loopback port.
import { chromium } from 'playwright-core'
import { build } from 'esbuild'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { repo } from '../packaging/portable.mjs'
import { exerciseTerminalGraphics } from './terminal-graphics-smoke.ts'
import { exerciseTerminalInput } from './terminal-input-smoke.ts'
import assert from 'node:assert/strict'
const profile = mkdtempSync('/tmp/potty-client-')
const files = new Map([
  [
    '/',
    [
      'text/html',
      '<!doctype html><div id="root"></div><script type=module src="/demo.mjs"></script>',
    ],
  ],
])
for (const name of ['worker.mjs', 'unkernel.wasm', 'ghostty.wasm'])
  files.set('/potty/' + name, [
    name.endsWith('.mjs') ? 'text/javascript' : 'application/wasm',
    readFileSync(join(repo, 'packages/session/dist/guest', name)),
  ])
const bundle = await build({
  stdin: {
    resolveDir: repo,
    contents: `
import {createGuest} from './packages/session/dist/guest.mjs'
import {contract} from './testbench/session-contract.mjs'
import {PottyPanel} from './packages/react/dist/index.mjs'
import {createElement,StrictMode} from 'react'
import {createRoot} from 'react-dom/client'
const root=createRoot(document.querySelector('#root'))
window.directCheck=async()=>{
 const guest=await createGuest({network:{kind:'direct',endpoint:'https://model.invalid/v1/responses'}})
 try{
 const end=Promise.withResolvers()
 await guest.create(e=>{
 if(e.type==='exit')end.resolve(e.exitCode)
 if(e.type==='error')end.reject(Error(e.message))
 },{argv:['/bin/sh','-c','reply=$(busybox wget -q -T 8 --post-data={} -O - http://127.0.0.1:8123/v1/responses) && test "$reply" = 123']})
 return await Promise.race([end.promise,new Promise((_,reject)=>setTimeout(()=>reject(Error("Direct request timed out")),15000))])
 }finally{await guest.dispose()}
}
const workspace=await createGuest({sessionLimit:1})
const sessionId=await workspace.start()
window.mount=()=>root.render(createElement(StrictMode,null,createElement(PottyPanel,{workspace,sessionId,style:{height:510}})))
window.unmount=()=>root.render(null)
window.verify=async()=>{
 if((await workspace.list()).sessionLimit!==1)throw Error('Missing guest startup limit')
 await workspace.start().then(()=>{throw Error('Guest exceeded limit')},error=>{if(!error.message.includes('Session limit'))throw error})
 if(await workspace.setSessionLimit(4)!==4)throw Error('Guest limit update failed')
 const task=await workspace.create(event=>{if(event.type==='exit')window.code=event.exitCode},{name:'agent',argv:['/bin/sh','-c','exit 9']})
 for(let i=0;i<100&&!window.code;i++)await new Promise(r=>setTimeout(r,25))
 const [job]=(await workspace.list()).history
 if(job?.id!==task.sessionId||job.exitCode!==9)throw Error('Missing guest task result')
 await contract(workspace)
}
window.mount()
`,
  },
  write: false,
  format: 'esm',
  bundle: true,
})
files.set('/demo.mjs', ['text/javascript', bundle.outputFiles[0].contents])
const server = createServer((req, res) => {
  const file = files.get(req.url)
  if (req.method !== 'GET' || !file) return res.writeHead(404).end()
  res.writeHead(200, { 'Content-Type': file[0] })
  res.end(file[1])
})
let browser
try {
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: {
      HOME: profile,
      TMPDIR: profile,
      PATH: '/usr/bin:/bin',
      LANG: 'C.UTF-8',
    },
    args: ['--no-proxy-server'],
  })
  const page = await browser.newPage({ deviceScaleFactor: 2 })
  page.setDefaultTimeout(16000)
  const errors = []
  page.on('pageerror', (e) => {
    errors.push(e.message)
    console.error(e.message)
  })
  page.on('console', (m) => {
    if (m.type() === 'error') console.error(m.text().slice(0, 200))
  })
  const origin = 'http://127.0.0.1:' + server.address().port
  const calls = []
  await page.context().route('**/*', (r) => {
    const request = r.request()
    if (new URL(request.url()).origin === origin) return r.continue()
    if (request.url() === 'https://model.invalid/v1/responses') {
      const headers = request.headers()
      calls.push([
        request.method(),
        request.postData(),
        headers.authorization,
        headers.cookie,
      ])
      return r.fulfill({
        status: 200,
        headers: {
          'Access-Control-Allow-Origin': origin,
          'Content-Type': 'application/json',
        },
        body: '123',
      })
    }
    return r.abort()
  })
  await page.goto(origin)
  const check = async (text) =>
    page.locator('pre').filter({ hasText: text }).waitFor({ state: 'attached' })
  await check('potty$')
  assert.ok(page.workers().length)
  assert.equal(await page.evaluate(() => window.directCheck()), 0)
  assert.deepEqual(calls, [['POST', '{}', undefined, undefined]])
  server.close()
  server.closeAllConnections()
  await page.context().setOffline(true)
  async function send(command) {
    await page.locator('textarea').focus()
    await page.keyboard.type(command, { delay: 8 })
    await page.keyboard.press('Enter')
  }
  await send('uname -sm')
  await check('Linux aarch64')
  await exerciseTerminalInput(page)
  await exerciseTerminalGraphics(page)
  await send('echo FIRST-$$')
  await check(/FIRST-\d+/)
  const pid = (await page.locator('pre').textContent()).match(/FIRST-(\d+)/)[1]
  for (let i = 0; i < 6; i++) {
    await page.evaluate(async () => {
      const root = document.querySelector('#root')
      root.hidden = true
      await new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      )
      root.hidden = false
      window.unmount()
    })
    await page.locator('textarea').waitFor({ state: 'detached' })
    await page.evaluate(() => window.mount())
    await check('FIRST-' + pid).catch(async (e) => {
      console.error((await page.locator('body').textContent()).slice(0, 600))
      throw e
    })
  }
  await send('echo SECOND-$$')
  await check('SECOND-' + pid)
  await page.evaluate(() => window.verify())
  assert.equal(await page.evaluate(() => window.code), 9)
  assert.deepEqual(errors, [])
  console.log(
    'Chromium direct POST fixture, offline PTY, six hidden remounts, job and observer handoff passed',
    browser.version(),
    pid,
  )
} finally {
  if (server.listening) server.close()
  await browser?.close()
  rmSync(profile, { recursive: true, force: true })
}
