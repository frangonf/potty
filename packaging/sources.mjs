// Collect the corresponding source for the GPL software in browser guest
// builds. Publish the output beside any build you distribute.
// Usage: node packaging/sources.mjs ABSOLUTE_NEW_DIRECTORY
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  createWriteStream,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { pathToFileURL } from 'node:url'
import { checksums } from './portable.mjs'
import { readInventory } from './alpine-inventory.mjs'

// These pins match the unkernel version in package.json. Its kernel/build.sh
// names the Linux release and guest/base/pins.sh names the BusyBox package.
export const pins = {
  unkernel: {
    version: '0.3.0-261211-8c60aa6',
    url: 'https://github.com/pithings/unkernel.git',
    commit: '8c60aa603a3e57e385b2abc7217702faf9a6cf81',
  },
  linux: {
    file: 'linux-7.3.8.tar.xz',
    url: 'https://cdn.kernel.org/pub/linux/kernel/v7.x/linux-7.3.8.tar.xz',
    sha256: '92e118f37ec9971bb20f91144cc5907fac4af7899f60109681ce2462e0e22eec',
  },
  // busybox-static 1.37.0-r32, inside unkernel.wasm. The Alpine image has
  // its own BusyBox build from a different recipe commit.
  busybox: {
    origin: 'busybox',
    commit: 'b52cea3aa8201f39769a614bd1a3d422eafc8a1c',
  },
  aports: 'https://gitlab.alpinelinux.org/alpine/aports.git',
  distfiles: 'https://distfiles.alpinelinux.org/distfiles/v3.24/',
}

export function recipes(packages) {
  const unique = new Map()
  for (const { origin, commit } of [pins.busybox, ...packages]) {
    if (
      !/^[a-z0-9][a-z0-9+._-]*$/.test(origin) ||
      !/^[0-9a-f]{40}$/.test(commit)
    )
      throw Error('Invalid package origin')
    unique.set(origin + '@' + commit, { origin, commit })
  }
  return [...unique.values()]
}

// The recipe lists a SHA-512 for every input, local patches included.
export function recipeInputs(apkbuild) {
  const block = /^sha512sums="([^"]*)"/m.exec(apkbuild)?.[1]
  if (block === undefined) return []
  return block
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => {
      const match = /^([0-9a-f]{128})\s+([A-Za-z0-9_][A-Za-z0-9@+._-]*)$/.exec(
        line,
      )
      if (!match) throw Error('Unexpected recipe checksum')
      return { sha512: match[1], file: match[2] }
    })
}

async function download(url, path, algorithm, expected) {
  const response = await fetch(url, { signal: AbortSignal.timeout(900000) })
  if (!response.ok) throw Error(`${response.status} for ${url}`)
  const hash = createHash(algorithm)
  await pipeline(
    Readable.fromWeb(response.body),
    new Transform({
      transform(chunk, _, done) {
        hash.update(chunk)
        done(null, chunk)
      },
    }),
    createWriteStream(path, { flags: 'wx' }),
  )
  if (hash.digest('hex') !== expected) throw Error('Checksum mismatch: ' + url)
}

// Git verifies every object against the pinned commit ID.
function checkout(root, name, url, commit) {
  const cwd = join(root, name)
  const git = (...args) =>
    execFileSync('git', args, {
      cwd,
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0' },
      maxBuffer: 64 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'inherit'],
    })
  mkdirSync(cwd, { recursive: true })
  if (!readdirSync(cwd).length) {
    git('init', '-q')
    git('remote', 'add', 'origin', url)
  }
  git('fetch', '-q', '--depth=1', '--filter=blob:none', 'origin', commit)
  return git
}

export async function collectSources(target) {
  if (!isAbsolute(target)) throw Error('Source output must be absolute')
  const { packages } = readInventory()
  mkdirSync(target)
  const work = mkdtempSync(join(tmpdir(), 'potty-sources-'))
  try {
    const { unkernel, linux } = pins
    checkout(work, 'unkernel', unkernel.url, unkernel.commit)(
      'archive',
      '--prefix=unkernel/',
      '-o',
      join(target, `unkernel-${unkernel.version}.tar.gz`),
      unkernel.commit,
    )
    await download(linux.url, join(target, linux.file), 'sha256', linux.sha256)
    for (const { origin, commit } of recipes(packages)) {
      const name = `${origin}-${commit.slice(0, 12)}`
      const dir = join(target, 'alpine', name)
      mkdirSync(dir, { recursive: true })
      const git = checkout(work, 'aports', pins.aports, commit)
      const path = 'main/' + origin
      git('archive', '-o', join(dir, 'recipe.tar.gz'), commit, path)
      const local = new Set(
        git('ls-tree', '--name-only', commit + ':' + path)
          .toString()
          .trim()
          .split('\n'),
      )
      const recipe = git('show', `${commit}:${path}/APKBUILD`).toString()
      for (const { file, sha512 } of recipeInputs(recipe))
        if (!local.has(file))
          await download(
            pins.distfiles + file,
            join(dir, file),
            'sha512',
            sha512,
          )
    }
    writeFileSync(join(target, 'README.txt'), sourceNotice())
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  return checksums(target)
}

export function sourceNotice() {
  return `Corresponding source for the Potty browser guest

unkernel.wasm contains Linux and BusyBox under GPL-2.0. alpine.erofs, where
present, contains the packages listed in alpine-PACKAGES.txt.

Potty's "pnpm package:sources" collects the source for both:
  Unkernel  ${pins.unkernel.url}
            commit ${pins.unkernel.commit}
            (build scripts, guest tools and the Linux patches)
  Linux     ${pins.linux.url}
            SHA-256 ${pins.linux.sha256}
  BusyBox   ${pins.aports}
            main/busybox at ${pins.busybox.commit}
  Alpine    the recipe and inputs of every package in the image

Whoever distributes these binaries must offer that source from the same
place. These upstream links are for reference and do not replace it.
`
}

if (
  process.argv[1] &&
  pathToFileURL(process.argv[1]).href === import.meta.url
) {
  if (process.argv.length !== 3)
    throw Error('Usage: package:sources ABSOLUTE_NEW_DIRECTORY')
  console.log(JSON.stringify(await collectSources(process.argv[2])))
}
