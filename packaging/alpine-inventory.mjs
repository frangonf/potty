// Boot the pinned Alpine image offline and record what apk installed in it.
// Usage: node packaging/alpine-inventory.mjs ALPINE_EROFS
// Run this after changing the image pin, then review the license changes.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { alpine } from '../dist/runtime/apps/workspace/alpine.mjs'
import { repo } from './portable.mjs'

const fields = { P: 'name', V: 'version', L: 'license', o: 'origin' }
export function parseInstalled(text) {
  return text
    .split(/\n\n+/)
    .filter((record) => /^P:/m.test(record))
    .map((record) => {
      const entry = {}
      for (const line of record.split('\n')) {
        const key = line[0]
        // Uppercase F, R and Z lines describe files, not the package.
        if (line[1] !== ':') continue
        if (Object.hasOwn(fields, key)) entry[fields[key]] = line.slice(2)
        else if (key === 'c') entry.commit = line.slice(2)
      }
      for (const name of [...Object.values(fields), 'commit'])
        if (!entry[name]) throw Error('Incomplete package record: ' + name)
      if (!/^[0-9a-f]{40}$/.test(entry.commit)) throw Error('Invalid commit')
      return entry
    })
    .sort((a, b) => (a.name < b.name ? -1 : 1))
}

export function readInventory() {
  const inventory = JSON.parse(
    readFileSync(join(repo, 'packaging/alpine-packages.json'), 'utf8'),
  )
  if (inventory.sha256 !== alpine.sha256)
    throw Error('Regenerate alpine-packages.json for the pinned image')
  return inventory
}

export function renderInventory({ sha256, packages }) {
  return (
    [
      'Alpine Linux packages in alpine.erofs',
      'Image SHA-256 ' + sha256,
      '',
      'Each package keeps its own license. Its build recipe is in',
      'https://gitlab.alpinelinux.org/alpine/aports at main/<origin> and the',
      'commit listed here. See SOURCES.txt for the matching source archives.',
      '',
      ...packages.map(
        (p) =>
          `${p.name} ${p.version}\n  License: ${p.license}\n  Origin: ${p.origin} @ ${p.commit}`,
      ),
    ].join('\n') + '\n'
  )
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  if (process.argv.length !== 3) throw Error('Supply ALPINE_EROFS')
  const image = resolve(process.argv[2])
  const sha256 = createHash('sha256').update(readFileSync(image)).digest('hex')
  if (sha256 !== alpine.sha256) throw Error('Unexpected Alpine image')
  const { createKernel } = await import('unkernel')
  const vm = await createKernel({
    worker: false,
    memoryMiB: 512,
    distro: image,
  })
  const { stdout } = await vm.exec('cat', ['/lib/apk/db/installed'], {
    timeout: 60000,
  })
  const text =
    typeof stdout === 'string' ? stdout : new TextDecoder().decode(stdout)
  const packages = parseInstalled(text + '\n')
  if (!packages.length) throw Error('No packages found')
  writeFileSync(
    join(repo, 'packaging/alpine-packages.json'),
    JSON.stringify({ sha256, packages }, null, 2) + '\n',
  )
  console.log(`Recorded ${packages.length} Alpine packages`)
  process.exit(0)
}
