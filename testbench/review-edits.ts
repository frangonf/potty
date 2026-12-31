// Real React controls and downloads with a synthetic in-memory guest.
import assert from 'node:assert/strict'
import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { buildSync } from 'esbuild'
import { chromium, type Browser } from 'playwright-core'
import { filePatch } from '../packages/session/src/review-files.ts'

const client = buildSync({
  stdin: {
    contents: `
      import {createRoot} from 'react-dom/client'
      import {useState} from 'react'
      import {Editor, Changes} from './apps/review/src/Editor.tsx'
      const file=(path,text)=>({path,bytes:new TextEncoder().encode(text)})
      const base=[file('note.txt','first\\r\\n'),file('blank.txt',''),file('asset.dat','old')]
      const current=[structuredClone(base[0]),file('blank.txt','\\n'.repeat(500000)),file('asset.dat','\\0x')]
      const env={
        manifest:{editable:base.map(f=>f.path)},sha256:'aa'.repeat(32),
        original:()=>structuredClone(base),
        async files(){
          if(globalThis.holdRead)await globalThis.holdRead.promise
          return structuredClone(current)
        },
        async write(path,bytes){current.find(file=>file.path===path).bytes=bytes}
      }
      function Demo(){
        const [visible,show]=useState(true)
        return <>
          <button onClick={()=>show(!visible)}>{visible?'Changes':'Files'}</button>
          <div hidden={!visible} style={{display:'flex',flex:1,minHeight:0}}><Editor visible={visible} env={env} notifyDirty={()=>{}} /></div>
          {!visible && <Changes env={env}/>}
        </>
      }
      createRoot(document.querySelector('main')).render(<Demo />)
    `,
    resolveDir: process.cwd(),
    loader: 'tsx',
  },
  jsx: 'automatic',
  bundle: true,
  format: 'esm',
  define: { 'process.env.NODE_ENV': '"production"' },
  write: false,
}).outputFiles[0]!.text

mkdirSync('.potty-dev', { recursive: true })
assert.ok(lstatSync('.potty-dev').isDirectory())
const root = mkdtempSync(resolve('.potty-dev', 'review-edits-'))
let browser: Browser | undefined
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROME,
    env: { HOME: root, TMPDIR: root, PATH: process.env.PATH, LANG: 'C.UTF-8' },
    args: ['--no-proxy-server', '--host-resolver-rules=MAP * ~NOTFOUND'],
  })
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  page.setDefaultTimeout(5000)
  await page.setContent(
    '<!doctype html><main style="display:flex;flex-direction:column;height:90vh"></main>',
  )
  await page.addStyleTag({ path: 'apps/review/review.css' })
  await page.addScriptTag({ type: 'module', content: client })
  const button = (name: string) =>
    page.getByRole('button', { name, exact: true })
  const editor = page.getByLabel('File contents')
  const read = async (label: string) => {
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      button(label).click(),
    ])
    return readFileSync(await download.path())
  }
  await editor.fill('second\n')
  for (const replace of ['Use original file', 'Reload file']) {
    await button(replace).click()
    await button('Restore draft').click()
    assert.equal(await editor.inputValue(), 'second\n')
  }
  await page.getByLabel('Upload a replacement draft').setInputFiles({
    name: 'next.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('third\n'),
  })
  await button('Restore draft').click()
  assert.equal(await editor.inputValue(), 'second\n')
  await button('Save file').click()
  await page.getByText('Saved note.txt').waitFor()
  assert.deepEqual(await read('Download file'), Buffer.from('second\r\n'))
  await page.getByLabel('Selected file').selectOption('asset.dat')
  assert.equal(await editor.count(), 0)
  assert.deepEqual(await read('Download file'), Buffer.of(0, 120))
  await page.getByLabel('Selected file').selectOption('blank.txt')
  assert.equal(await editor.count(), 0)
  await button('Changes').click()
  const preview = page.getByLabel('Patch', { exact: true })
  await preview.waitFor()
  assert.ok((await preview.locator('span').count()) <= 321)
  const first = (await preview.innerText()).slice(0, 200)
  assert.match(first, /\+second/)
  assert.ok(
    first.startsWith('diff --git a/note.txt b/note.txt\n--- a/note.txt\n'),
    first,
  )
  await button('Next page').click()
  assert.doesNotMatch(await preview.innerText(), /\+second/)
  await page.setViewportSize({ width: 390, height: 844 })
  await button('Previous page').click()
  assert.match(await preview.innerText(), /\+second/)
  assert.ok(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  )
  assert.deepEqual(await read('Download binary'), Buffer.of(0, 120))
  const patch =
    filePatch('note.txt', Buffer.from('first\r\n'), Buffer.from('second\r\n')) +
    filePatch('blank.txt', Buffer.alloc(0), Buffer.alloc(500000, 10))
  assert.deepEqual(await read('Export patch'), Buffer.from(patch))
  await button('Files').click()
  await page.getByLabel('Selected file').selectOption('note.txt')
  await button('Changes').click()
  await preview.waitFor()
  await page.evaluate(() => {
    Object.assign(globalThis, { holdRead: Promise.withResolvers<void>() })
  })
  await button('Files').click()
  await editor.waitFor()
  assert.equal(await editor.isDisabled(), true)
  const typed = editor.fill('recover me\n')
  await page.evaluate(() => {
    const gate = globalThis as unknown as {
      holdRead: PromiseWithResolvers<void>
    }
    gate.holdRead.resolve()
  })
  await typed
  await page.getByText('Unsaved draft').waitFor()
  await button('Changes').click()
  await button('Files').click()
  assert.equal(await editor.inputValue(), 'recover me\n')
  assert.deepEqual(errors, [])
  console.log(
    'Draft recovery, bounded pages, complete text patch and binary download verified',
  )
} finally {
  await browser?.close()
  rmSync(root, { recursive: true, force: true })
}
