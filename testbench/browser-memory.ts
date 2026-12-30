import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import type { CDPSession } from 'playwright-core'

// Request only the numeric fields of the test processes. ps reports RSS in KiB
// on Linux and macOS. Never include a process ID or command in the report.
export function memory(ids: number[]) {
  const output = execFileSync(
    'ps',
    ['-p', ids.join(','), '-o', 'pid=,ppid=,rss='],
    {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' },
    },
  )
  const rows = new Map<number, { parent: number; rss: number }>()
  for (const row of output.trim().split('\n')) {
    const [pid, parent, rss] = row.trim().split(/\s+/).map(Number)
    assert(pid && parent && rss)
    rows.set(pid, { parent, rss })
  }
  return ids.map((id) => {
    const row = rows.get(id)
    assert(row, 'Test process exited')
    return row
  })
}

// Keep the total comparable across versions that use different labels for
// utility processes. Never retain the ID, parent or raw process type.
export function aggregateBrowser(
  processes: { type: string }[],
  rows: { rss: number }[],
) {
  assert(processes.length && processes.length === rows.length)
  const totals = { main: 0, renderer: 0, gpu: 0, other: 0 }
  for (const [i, { type }] of processes.entries()) {
    const { rss } = rows[i]!
    assert(Number.isSafeInteger(rss) && rss > 0)
    switch (type.toLowerCase()) {
      case 'browser':
        totals.main += rss
        break
      case 'renderer':
        totals.renderer += rss
        break
      case 'gpu':
        totals.gpu += rss
        break
      default:
        totals.other += rss
    }
  }
  return totals
}

export async function browserMemory(cdp: CDPSession) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo')
  return aggregateBrowser(processInfo, memory(processInfo.map((p) => p.id)))
}

// Profiling deliberately triggers collection. Keep it out of the timed soak.
export async function profileBrowser(browser: CDPSession, page: CDPSession) {
  async function measure() {
    const chromiumKiB = await browserMemory(browser)
    const { usedSize, totalSize, embedderHeapUsedSize, backingStorageSize } =
      await page.send('Runtime.getHeapUsage')
    const { documents, nodes, jsEventListeners } = await page.send(
      'Memory.getDOMCounters',
    )
    return {
      chromiumKiB,
      heapBytes: {
        usedSize,
        totalSize,
        embedderHeapUsedSize,
        backingStorageSize,
      },
      dom: { documents, nodes, jsEventListeners },
    }
  }
  const before = await measure()
  await page.send('HeapProfiler.collectGarbage')
  return { before, after: await measure() }
}
