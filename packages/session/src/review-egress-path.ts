// The trusted gateway rechecks the approved prefix and method. These
// client checks reject ambiguous paths before URL normalization.
export function prefix(path: string) {
  return (
    typeof path === 'string' &&
    path.length <= 2048 &&
    (path === '/' || /^(?:\/[a-zA-Z0-9_~-][a-zA-Z0-9_.~-]*)+$/.test(path))
  )
}
export function allowed(path: string, root: string) {
  if (typeof path !== 'string' || path.length > 2048) return false
  const [base, query, ...rest] = path.split('?')
  return (
    !!base &&
    prefix(base) &&
    !rest.length &&
    (query === undefined || /^[a-zA-Z0-9_+=.~&-]+$/.test(query)) &&
    (root === '/' || base === root || base.startsWith(root + '/'))
  )
}
