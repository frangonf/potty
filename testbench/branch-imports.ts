// Separate guest boot and imports from the browser, transfer and server.
// No app archive, host mount, network backend or listening socket.
import assert from 'node:assert/strict'
import { hash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { BaseDisk, createKernel } from 'unkernel/web'

// Time the fixture's imports in order. Include one route and load Uvicorn's
// configuration without running the service. Count bytecode files last.
const script = `
import time
marks = [time.perf_counter_ns()]
import asyncio, os, sqlite3, sys
marks.append(time.perf_counter_ns())
import fastapi
from fastapi import Request, Response
from fastapi.responses import PlainTextResponse, RedirectResponse, StreamingResponse
marks.append(time.perf_counter_ns())
import uvicorn
marks.append(time.perf_counter_ns())
app = fastapi.FastAPI(openapi_url=None, docs_url=None, redoc_url=None)
db = sqlite3.connect(':memory:')
@app.get("/")
async def values():
    return dict(value=db.execute("SELECT 1").fetchone()[0])
config = uvicorn.Config(app, host="127.0.0.1", loop="asyncio",
                        http="h11", ws="none", lifespan="off")
config.load()
marks.append(time.perf_counter_ns())
cached = [m.__cached__ for m in sys.modules.values() if getattr(m, "__cached__", None)]
print(*(round((b-a)/1e6) for a,b in zip(marks,marks[1:])),
      sum(os.path.isfile(path) for path in cached), len(cached))
`

export function importSamples(stdout: string) {
  const fields = stdout.trim().split(' ')
  const values = fields.map(Number)
  const [stdlibMs, fastapiMs, uvicornMs, setupMs, cached, modules] = values
  assert(
    values.length === 6 &&
      fields.every((s) => /^\d+$/.test(s)) &&
      values.every(Number.isSafeInteger) &&
      modules &&
      cached !== undefined &&
      cached <= modules,
    'Invalid guest import measurements',
  )
  return { stdlibMs, fastapiMs, uvicornMs, setupMs, cached, modules }
}

export async function measureImports(image: Uint8Array) {
  const profile = JSON.parse(
    readFileSync(
      new URL('../packaging/branch-fastapi-profile.json', import.meta.url),
      'utf8',
    ),
  )
  const sha256 = hash('sha256', image)
  assert(
    profile.sha256 === sha256 && profile.bytes === image.length,
    'Expected the pinned Python image',
  )
  const distro = new BaseDisk({
    identity: sha256,
    size: image.length,
    read(offset, length) {
      return image.subarray(offset, offset + length)
    },
  })
  const kernel = readFileSync(
    new URL(import.meta.resolve('unkernel/unkernel.wasm')),
  )
  const boot = performance.now()
  const vm = await createKernel({
    kernel,
    distro,
    worker: false,
    cpus: 1,
    memoryMiB: 384,
  })
  const start = performance.now()
  try {
    assert.equal(vm.stats().net, undefined)
    const result = await vm.exec('/usr/local/bin/python3', ['-c', script])
    const end = performance.now()
    assert.equal(result.exitCode, 0, 'Python import probe failed')
    return {
      sha256,
      kernelMs: Math.round(start - boot),
      pythonMs: Math.round(end - start),
      ...importSamples(result.stdout),
    }
  } finally {
    await vm.stop()
  }
}

if (import.meta.main) {
  const root = process.env.POTTY_FASTAPI_BASE
  assert(root, 'Set POTTY_FASTAPI_BASE to the pinned Nix image')
  console.log(
    JSON.stringify(
      await measureImports(readFileSync(join(root, 'base.erofs'))),
    ),
  )
}
