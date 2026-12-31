import type { Snapshot } from '@potty/session'
import type { Artifact, Environment } from '@potty/session/environment'
import type { PreviewOptions } from '@potty/session/preview'

type Services = Record<string, { port: number }>
type GuestTarget = { service: string; port: number; path: string }
type Span = { row: number; col: number; text: string; target: GuestTarget }

function* addresses(text: string, services: Services) {
  const pattern =
    /(?:^|[\s"'(<])(https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):([0-9]{1,5})(\/[A-Za-z0-9./_?&=~+-]{0,1023})?)(?=\s|$|["')>])/g
  for (const match of text.matchAll(pattern)) {
    const port = Number(match[2])
    if (port < 1024 || port > 65535 || String(port) !== match[2]) continue
    const service = Object.keys(services).find(
      (id) => services[id]!.port === port,
    )
    const path = match[3] || '/'
    if (!service || path.includes('//')) continue
    const url = new URL('http://localhost' + path)
    if (
      url.pathname + url.search !== path ||
      url.pathname === '/potty-sw.js' ||
      url.pathname === '/__potty' ||
      url.pathname.startsWith('/__potty/')
    )
      continue
    yield {
      col: match.index + match[0].length - match[1]!.length,
      text: match[1]!,
      target: { service, port, path },
    }
  }
}

export function linkButtons(spans: Iterable<{ target: GuestTarget }>) {
  const values: GuestTarget[] = []
  for (const { target } of spans) {
    if (
      !values.some(
        (entry) => entry.port === target.port && entry.path === target.path,
      )
    )
      values.push(target)
    if (values.length === 8) break
  }
  return values
}

export function guestLinks(text: string, services: Services) {
  return linkButtons(addresses(text, services))
}

// The raw visibleLines may contain concealed glyphs. Preserve one slot per
// terminal column, with a non-delimiter for hidden or non-ASCII cells.
export function guestLinkSpans(snapshot: Snapshot, services: Services) {
  const spans: Span[] = []
  if (
    snapshot.isAltScreen ||
    snapshot.mouseTracking ||
    !snapshot.visibleLines.some((line) => line.text.includes('http'))
  )
    return spans
  const lines = new Map<number, string[]>()
  for (const cell of snapshot.cells) {
    if (!cell.width) continue
    let line = lines.get(cell.row)
    if (!line) {
      line = Array<string>(snapshot.cols).fill(' ')
      lines.set(cell.row, line)
    }
    line[cell.col] =
      !cell.invisible && cell.width === 1 && /^[ -~]$/.test(cell.text)
        ? cell.text
        : '\ufffd'
    if (cell.width === 2) line[cell.col + 1] = '\ufffd'
  }
  for (const [row, line] of lines) {
    for (const span of addresses(line.join(''), services)) {
      // The next row could continue this token. Never activate a prefix.
      if (span.col + span.text.length >= snapshot.cols) continue
      spans.push({ row, ...span })
      if (spans.length === 64) return spans
    }
  }
  return spans
}

// A URL printed inside Linux always addresses Linux. An application
// connection to a replacement provider must not receive this traffic.
export function guestDisplay(
  env: Pick<Environment, 'signal' | 'fetchGuest' | 'webSocket'>,
  service: string,
): PreviewOptions['environment'] {
  return {
    signal: env.signal,
    fetch: (request) => env.fetchGuest(request, service),
    webSocket: (path, protocols, channel, options) =>
      env.webSocket(path, protocols, channel, {
        service,
        signal: options?.signal,
      }),
  }
}

export function readText(bytes: Uint8Array) {
  if (bytes.length > 1048576 || bytes.includes(0))
    throw Error('Expected a UTF-8 file up to 1 MiB.')
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
    .decode(bytes)
    .replaceAll('\r\n', '\n')
}

export function writeText(text: string, source: Uint8Array) {
  const original = new TextDecoder().decode(source)
  if (original.includes('\r\n') && !/(?<!\r)\n/.test(original))
    text = text.replace(/\r?\n/g, '\r\n')
  const bytes = new TextEncoder().encode(text)
  if (bytes.length > 1048576 || bytes.includes(0))
    throw Error('Expected a UTF-8 file up to 1 MiB.')
  return bytes
}

export function downloadReview(artifact: Artifact) {
  download('review-' + artifact.sha256.slice(0, 12) + '.potty', artifact.bytes)
}

export function download(name: string, bytes: Uint8Array | string) {
  const url = URL.createObjectURL(
    new Blob([typeof bytes === 'string' ? bytes : new Uint8Array(bytes)], {
      type: 'application/octet-stream',
    }),
  )
  const link = document.createElement('a')
  link.download = name
  link.href = url
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 5000)
}
