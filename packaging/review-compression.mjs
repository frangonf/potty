// Trusted host assets only. Keep the disk's byte ranges, review payloads
// and per-display bootstraps unencoded. Sidecars are never public paths.
export function precompressible(path) {
  return (
    !path.startsWith('/reviews/') &&
    (/\.(?:m?js|wasm|css)$/.test(path) || /^\/[a-f0-9]{64}\.pack$/.test(path))
  )
}

// Share the accepted subset of Accept-Encoding between Node and Nginx.
// Prefer identity if the client doesn't explicitly list a positive br
// weight, or if duplicate tokens include an explicit prohibition.
const member = String.raw`(?:^|,)[\t ]*br`
const parameter = String.raw`[\t ]*;[\t ]*q=`
const end = String.raw`[\t ]*(?:,|$)`
const positive =
  '(?:1(?:[.]0{0,3})?|0[.](?:[1-9][0-9]{0,2}|0[1-9][0-9]?|00[1-9]))'
export const refuse = new RegExp(
  member + parameter + '0(?:[.]0{0,3})?' + end,
  'i',
)
export const prefer = new RegExp(
  member + '(?:' + parameter + positive + ')?' + end,
  'i',
)
export function acceptsBrotli(header = '') {
  return !refuse.test(header) && prefer.test(header)
}
