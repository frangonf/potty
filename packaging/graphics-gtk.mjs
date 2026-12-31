// Keep the guest closure and provenance records private. The loopback server
// serves only byte ranges of the verified image, never this inventory.
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { readFileSync, readdirSync, writeFileSync, rmSync } from 'node:fs'

export function installPalette(out, enabled, plan) {
  const notices = join(out, 'notices')
  const disk = join(out, 'gtk.erofs')
  const closure = join(notices, 'gtk-closure.txt')
  const inventory = join(notices, 'gtk-inventory.json')
  const licenses = join(notices, 'gtk-notices.txt')
  if (!enabled) {
    for (const file of [disk, closure, inventory, licenses])
      rmSync(file, { force: true })
    return null
  }
  const guest =
    process.env.POTTY_GRAPHICS_GTK ||
    execFileSync(
      'nix-build',
      ['--no-out-link', 'nix/graphics.nix', '--arg', 'gtk', 'true'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] },
    ).trim()
  const image = readFileSync(join(guest, 'gtk.erofs'))
  const diskPlan = plan(image, '/gtk.erofs')
  const { nixpkgs, base, packages } = JSON.parse(
    readFileSync(join(guest, 'gtk-inputs.json'), 'utf8'),
  )
  const paths = readFileSync(join(guest, 'gtk-closure.txt'), 'utf8')
  const outputs = paths
    .trim()
    .split('\n')
    .map((path) => {
      const matches = packages.filter((item) => item.outputs.includes(path))
      if (
        matches.length !== 1 ||
        !matches[0].licenses.length ||
        !matches[0].sources.length
      )
        throw Error('Review GTK dependency ' + path)
      const { name, licenses, derivation, sources } = matches[0]
      return { path, name, licenses, derivation, sources }
    })
  const directory = join(guest, 'notices')
  const texts = readdirSync(directory).sort()
  const report = {
    status:
      'Private lab. Further distribution requires review of all dependencies and corresponding source obligations.',
    image: { sha256: diskPlan.sha256, bytes: diskPlan.bytes },
    nixpkgs,
    base,
    outputs,
    notices: texts,
  }
  writeFileSync(
    licenses,
    Buffer.concat(
      texts.flatMap((name) => [
        Buffer.from('\n----- ' + name + ' -----\n'),
        readFileSync(join(directory, name)),
      ]),
    ),
  )
  writeFileSync(inventory, JSON.stringify(report, null, 2) + '\n')
  writeFileSync(closure, paths)
  writeFileSync(disk, image)
  return diskPlan
}
