import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright-core'
import type { ReviewDisk } from '../packages/session/src/review-disk-plan.ts'

export function installedPacks(site: string): string[] {
  const { node }: { node: ReviewDisk } = JSON.parse(
    readFileSync(join(site, 'host/config.json'), 'utf8'),
  )
  if (node.segments) {
    assert(!node.template && node.segments.parts.length > 1)
    return node.segments.parts.map(({ url }) => url)
  }
  return node.template ? [node.template.url] : []
}

export function observePacks(page: Page, site: string) {
  const expected = installedPacks(site)
  const seen: string[][] = []
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (url.pathname.endsWith('.pack')) {
      const headers = response.headers()
      seen.push([
        url.pathname,
        String(headers['content-encoding']),
        String(headers.vary),
      ])
    }
  })
  return {
    before() {
      assert.deepEqual(seen, [])
    },
    after() {
      assert.deepEqual(
        seen,
        expected.map((path) => [path, 'br', 'Accept-Encoding']),
      )
    },
  }
}
