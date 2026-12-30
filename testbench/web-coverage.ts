import assert from 'node:assert/strict'
import type { Page } from 'playwright-core'

type Range = { startOffset: number; endOffset: number; count: number }
type Script = { source?: string; functions: { ranges: Range[] }[] }

// V8 reports nested ranges within each script. Narrower blocks, including
// uncalled function bodies, override the surrounding block on that page.
// Union the resulting sets across pages. Offsets index UTF-16 code units.
export function coveredSource(scripts: Script[]) {
  const source = scripts[0]?.source
  assert(source && /\S/.test(source), 'Missing browser source')
  const seen = new Uint8Array(source.length)
  for (const script of scripts) {
    assert(script.source === source, 'Browser source changed between pages')
    const page = new Uint8Array(source.length)
    const ranges = script.functions.flatMap((f) => f.ranges)
    assert(ranges.length, 'Missing browser ranges')
    const length = (r: Range) => r.endOffset - r.startOffset
    ranges.sort((a, b) => length(b) - length(a))
    for (const { startOffset: start, endOffset: end, count } of ranges) {
      assert(
        [start, end, count].every(Number.isSafeInteger) &&
          count >= 0 &&
          start >= 0 &&
          start < end &&
          end <= source.length,
        'Invalid browser coverage range',
      )
      page.fill(count > 0 ? 1 : 0, start, end)
    }
    for (let i = 0; i < page.length; i++) if (page[i]) seen[i] = 1
  }
  let covered = 0,
    total = 0
  for (let i = 0; i < source.length; i++) {
    if (/\s/.test(source[i]!)) continue
    total++
    if (seen[i]) covered++
  }
  return { covered, total }
}

// Only count the actual scripts served by the disposable web terminal.
// Discard source, identifiers and origin URLs before printing the report.
export class WebCoverage {
  private pages: { page: Page; origin: string }[] = []
  async start(page: Page, origin: string) {
    await page.coverage.startJSCoverage()
    this.pages.push({ page, origin })
  }

  async report() {
    const pages = await Promise.all(
      this.pages.map(async ({ page, origin }) => ({
        origin,
        scripts: await page.coverage.stopJSCoverage(),
      })),
    )
    const rows = ['app', 'client', 'core', 'element', 'frames'].map((name) => {
      const file = name + '.mjs'
      const scripts = pages.map(({ origin, scripts }) => {
        const matches = scripts.filter((s) => s.url === origin + '/' + file)
        assert.equal(
          matches.length,
          1,
          'Expected one copy of ' + file + ' per page',
        )
        return matches[0]!
      })
      const { covered, total } = coveredSource(scripts)
      assert(covered > 0, 'No executed code in ' + file)
      return {
        file,
        covered,
        total,
        percent: +((100 * covered) / total).toFixed(2),
      }
    })
    console.log(JSON.stringify({ webCoverage: rows }))
  }
}
