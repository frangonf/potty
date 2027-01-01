// The operator owns the job that produced the report. Never infer a pass
// from PR status, a filename, an artifact label or unverified report text.
import { hash } from 'node:crypto'
import {
  parseReview,
  serviceOrder,
} from '../../packages/protocol/src/review.ts'

export function startupReport(
  bytes: Uint8Array,
  json?: string,
  image?: string,
) {
  if (!json && !image) return
  const invalid = () =>
    Error(
      'Expected a complete browser report for this review and installed runtime',
    )
  if (
    !json ||
    !image ||
    !/^[a-f0-9]{64}$/.test(image) ||
    Buffer.byteLength(json) > 2048
  )
    throw invalid()
  let input: unknown
  try {
    input = JSON.parse(json)
  } catch {
    throw invalid()
  }
  if (!input || typeof input !== 'object' || Array.isArray(input))
    throw invalid()
  const report = input as Record<string, unknown>
  const { manifest } = parseReview(bytes)
  const services = serviceOrder(manifest, false)
  const expected = {
    version: 1,
    sha256: hash('sha256', bytes),
    bytes: bytes.byteLength,
    protocol: manifest.version,
    runtime: manifest.runtime,
    imageSha256: image,
    services: services.length,
    checked: services.length,
    healthChecks: services.filter((name) => manifest.services[name]!.health)
      .length,
    developmentSkipped: !!manifest.development,
    phase: 'complete',
    status: 'passed',
    cleaned: true,
  }
  function ms(field: string) {
    const n = report[field]
    if (
      typeof n !== 'number' ||
      !Number.isSafeInteger(n) ||
      n < 0 ||
      n > 360000
    )
      throw invalid()
    return n
  }
  const startup = ms('startupMs')
  const duration = ms('durationMs')
  if (
    Object.keys(report).length !== Object.keys(expected).length + 4 ||
    Object.entries(expected).some(
      ([field, value]) => report[field] !== value,
    ) ||
    !startup ||
    startup + ms('readinessMs') + ms('documentMs') > duration
  )
    throw invalid()
  // Render only known text and bounded numbers. In particular, never
  // interpolate an exception or an application string into Markdown.
  return (
    'Chromium startup check passed · compiled app · guest ready in ' +
    (startup / 1000).toFixed(2) +
    ' s on the probe runner.'
  )
}
