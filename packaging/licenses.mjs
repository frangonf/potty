// Fail when an installed npm dependency carries a license nobody reviewed.
// THIRD_PARTY.md explains the obligations behind these decisions.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { repo } from './portable.mjs'

const allowed = new Set([
  '0BSD',
  'Apache-2.0',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'ISC',
  'MIT',
])
// These decisions apply only to the named packages. See THIRD_PARTY.md.
const reviewed = {
  unkernel: 'MIT AND GPL-2.0-only',
  'caniuse-lite': 'CC-BY-4.0',
  minimatch: 'BlueOak-1.0.0',
  '@isaacs/nonrecursive-glob-match': 'BlueOak-1.0.0',
}

export function unreviewed(report) {
  return Object.entries(report).flatMap(([license, packages]) =>
    packages
      .filter(
        ({ name }) =>
          !allowed.has(license) &&
          !(Object.hasOwn(reviewed, name) && reviewed[name] === license),
      )
      .map(({ name, versions }) => `${name}@${versions.join(',')}: ${license}`),
  )
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  const report = JSON.parse(
    execFileSync('pnpm', ['-r', 'licenses', 'list', '--json'], {
      cwd: repo,
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
    }),
  )
  const count = Object.values(report).flat().length
  if (!count) throw Error('No installed dependencies to check')
  const failures = unreviewed(report)
  if (failures.length)
    throw Error('Unreviewed licenses\n' + failures.join('\n'))
  console.log(`Reviewed licenses for ${count} installed packages`)
}
