// Optional development workload. All servers execute inside the offline guest.
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Frame, Page } from 'playwright-core'
import { writeVite } from '../packaging/review-vite.mjs'
import { packReview } from '../packaging/review.mjs'
import { publishReview } from '../services/reviews/store.ts'

// The guest sends the second event only after the browser reports the
// first. A transport buffering the entire response cannot pass this test.
export async function liveReview(site: string, input: string) {
  await writeVite(input)
  const manifest = join(input, 'app.json')
  const app = JSON.parse(readFileSync(manifest, 'utf8'))
  app.services.events = {
    argv: ['/usr/local/bin/node', 'events.mjs'],
    port: 7210,
    paths: ['/events'],
    health: '/events/count',
  }
  writeFileSync(manifest, JSON.stringify(app))
  writeFileSync(
    join(input, 'server/events.mjs'),
    String.raw`
    import {createServer} from 'node:http'
    const clients=new Set()
    createServer((request,response)=>{
      if(request.url==='/events/count')return response.end(String(clients.size))
      if(request.url==='/events/next'&&request.method==='POST'){
        for(const client of clients)client.write('data: second\n\n')
        return response.end('ok')
      }
      if(request.url!=='/events')return response.writeHead(404).end()
      response.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-store'})
      clients.add(response)
      const timer=setTimeout(()=>response.end(),30000)
      response.on('close',()=>{clearTimeout(timer);clients.delete(response)})
      response.write('data: first\n\n')
    }).listen(Number(process.env.PORT),'127.0.0.1')
  `,
  )
  const { id } = publishReview(join(site, 'host/reviews'), packReview(input), {
    repository: 'test/field-notes',
    pr: 99,
    sha: 'a'.repeat(40),
    expiresAt: Date.now() + 3600_000,
    visibility: 'public',
  })
  const file = join(site, 'host/config.json')
  const config = JSON.parse(readFileSync(file, 'utf8'))
  config.review = id
  delete config.base
  config.examples = [{ id, name: 'Field notes · Live edits' }]
  writeFileSync(file, JSON.stringify(config))
}

async function events(frame: Frame) {
  const messages = await frame.evaluate(
    () =>
      new Promise<string[]>((resolve, reject) => {
        const source = new EventSource('/events')
        const seen: string[] = []
        function close() {
          clearTimeout(timer)
          source.close()
        }
        function failed() {
          close()
          reject(
            Error(
              'Incremental EventSource delivery failed after ' +
                seen.length +
                ' events',
            ),
          )
        }
        const timer = setTimeout(failed, 12000)
        source.onerror = failed
        source.onmessage = ({ data }) => {
          seen.push(data)
          if (seen.length === 1) {
            fetch('/events/next', { method: 'POST' })
              .then(async (response) => {
                if (!response.ok || (await response.text()) !== 'ok') failed()
              })
              .catch(failed)
          } else {
            close()
            resolve(seen)
          }
        }
      }),
  )
  assert.deepEqual(messages, ['first', 'second'])
  await frame.waitForFunction(
    async () => (await (await fetch('/events/count')).text()) === '0',
    undefined,
    { timeout: 6000, polling: 150 },
  )
}

async function socket(frame: Frame) {
  const result = await frame.evaluate(async () => {
    const source = await (await fetch('/@vite/client')).text()
    const token = source.match(/const wsToken = ["']([^"']+)["']/)?.[1]
    if (!token) throw Error('Missing Vite client')
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(
        '/__vite_hmr?token=' + encodeURIComponent(token),
        'vite-hmr',
      )
      const timer = setTimeout(
        () => reject(Error('Vite socket timeout')),
        15000,
      )
      let connected = false
      socket.onmessage = ({ data }) => {
        connected = JSON.parse(data).type === 'connected'
        socket.send(JSON.stringify({ type: 'ping' }))
        socket.close()
      }
      socket.onclose = ({ code, wasClean }) => {
        clearTimeout(timer)
        resolve({ code, wasClean, connected, protocol: socket.protocol })
      }
    })
  })
  assert.deepEqual(result, {
    code: 1000,
    wasClean: true,
    connected: true,
    protocol: 'vite-hmr',
  })
}

export async function hotReload(
  page: Page,
  initial: Frame,
  independent: boolean,
) {
  await events(initial)
  await socket(initial)
  const click = (name: string) =>
    page.getByRole('button', { name, exact: true }).click()
  const [popup] = await Promise.all([
    page.waitForEvent('popup'),
    click(independent ? 'Open tab' : 'Open in new tab'),
  ])
  const separate = popup.frameLocator('iframe')
  await separate.getByText('Call Ana').waitFor()
  assert.equal(popup.workers().length, 0)
  const origin = new URL(popup.url()).origin
  assert.notEqual(origin, new URL(initial.url()).origin)
  assert.equal(await popup.evaluate(() => window.opener === null), true)
  const panel = initial.getByLabel('Note')
  const tab = separate.getByLabel('Note')
  await panel.fill('Embedded draft')
  await tab.fill('Separate draft')
  if (independent) {
    await click('Edit title')
    await initial.getByRole('heading', { name: 'In place' }).waitFor()
    await separate.getByRole('heading', { name: 'In place' }).waitFor()
    await click('Shell edit')
  } else {
    await page.locator('.shell textarea').focus()
    await page.keyboard.insertText(
      "sed -i 's/Field notes/From shell/' Card.jsx",
    )
    await page.keyboard.press('Enter')
  }
  await initial
    .getByRole('heading', { name: 'From shell' })
    .waitFor({ timeout: 20000 })
  await separate.getByRole('heading', { name: 'From shell' }).waitFor()
  assert.equal(await panel.inputValue(), 'Embedded draft')
  assert.equal(await tab.inputValue(), 'Separate draft')
  await popup.close()
  assert.equal(page.workers().length, 1)
  // Probe this origin as a top-level site, in the same partition as the
  // closed popup. The opener does not send any new display capability.
  const [probe] = await Promise.all([
    page.waitForEvent('popup'),
    page.evaluate((url) => {
      window.open(url, '_blank')
    }, origin + '/__potty/index.html'),
  ])
  await probe.waitForURL(origin + '/__potty/index.html')
  await probe.waitForFunction(
    async () =>
      !(await navigator.serviceWorker.getRegistrations()).length &&
      !navigator.serviceWorker.controller,
    undefined,
    { timeout: 5000 },
  )
  await probe.close()
  console.log(
    'Incremental SSE, Vite socket and terminal HMR in both displays passed',
  )
}
