import { readFileSync } from 'node:fs'

type Report = Record<string, { mutants: { status: string }[] }>

// Stryker counts timeouts as detections. Check the actual kills per file as
// well, so hangs or strong results in a sibling module cannot cover a gap.
export function summarize(files: Report, paths: string[], minimum: number) {
  const lines = [
    '| File | Stryker score | Kill rate | Killed | Survived | Timeouts | No coverage | Excluded |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
  ]
  const failed: string[] = []
  for (const path of paths) {
    const mutants = files[path]?.mutants ?? []
    const counts = Object.groupBy(mutants, (mutant) => mutant.status)
    const killed = counts.Killed?.length ?? 0
    const survived = counts.Survived?.length ?? 0
    const timeouts = counts.Timeout?.length ?? 0
    const uncovered = counts.NoCoverage?.length ?? 0
    const total = killed + survived + timeouts + uncovered
    const rate = (n: number) =>
      total ? ((100 * n) / total).toFixed(2) + '%' : 'n/a'
    if (!killed || 100 * killed < minimum * total) failed.push(path)
    lines.push(
      '| ' +
        [
          path,
          rate(killed + timeouts),
          rate(killed),
          killed,
          survived,
          timeouts,
          uncovered,
          mutants.length - total,
        ].join(' | ') +
        ' |',
    )
  }
  lines.push(
    '',
    'Every file needs a kill rate of at least ' +
      minimum +
      '%. See the mutation log for survivors.',
  )
  return { failed, markdown: lines.join('\n') }
}

if (import.meta.main) {
  const { default: config } = await import('../stryker.config.mjs')
  const report = JSON.parse(readFileSync(config.jsonReporter.fileName, 'utf8'))
  const { failed, markdown } = summarize(
    report.files,
    config.mutate,
    config.thresholds.break,
  )
  console.log(markdown)
  if (failed.length)
    throw Error('Insufficient mutation kills in ' + failed.join(', '))
}
