// Run after the locked Dispatch build, using the same Rust toolchain.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'

const out = process.argv[2]
if (!out) throw Error('Usage: node packaging/ratatui-notices.mjs DIRECTORY')
const target = 'aarch64-unknown-linux-musl'
const { packages, resolve } = JSON.parse(
  execFileSync(
    'cargo',
    [
      'metadata',
      '--locked',
      '--format-version',
      '1',
      '--manifest-path',
      'examples/ratatui/Cargo.toml',
      '--filter-platform',
      target,
    ],
    { encoding: 'utf8' },
  ),
)
const sysroot = execFileSync('rustc', ['--print', 'sysroot'], {
  encoding: 'utf8',
}).trim()
const rust = join(sysroot, 'share/doc/rust')

// musl-1.2.5/COPYRIGHT, verbatim from https://musl.libc.org/releases/musl-1.2.5.tar.gz
// Archive SHA-256 a9a118bbe84d8764da0ea0d28b3ab3fae8477fc7e4085d90102b8596fc7c75e4
// Recheck the bundled libc when updating the pinned Rust distribution.
const libc = join(sysroot, 'lib/rustlib', target, 'lib/self-contained/libc.a')
if (
  createHash('sha256').update(readFileSync(libc)).digest('hex') !==
  'de9524828066f315bfa9d27b399e1df5383326f5bdc1e30403bccbe10547bdd0'
)
  throw Error('Review musl notices for the new Rust target runtime')

const sections = [
  'Potty Dispatch (' + target + ')',
  readFileSync('LICENSE', 'utf8'),
  'musl 1.2.5',
  readFileSync('packaging/musl-1.2.5-COPYRIGHT', 'utf8'),
  'Rust standard library. See also COPYRIGHT-library.html.',
]
for (const name of [
  'MIT',
  'Apache-2.0',
  'LLVM-exception',
  'Unicode-3.0',
  'BSD-2-Clause',
])
  sections.push(readFileSync(join(rust, 'licenses', name + '.txt'), 'utf8'))

// Include the full target metadata, even build and optional dependencies.
for (const pkg of packages) {
  if (pkg.id === resolve.root) continue
  const dir = dirname(pkg.manifest_path)
  const files = readdirSync(dir)
    .filter((name) =>
      /^(licen[cs]e|copying|copyright|notice|attribution|patents)/i.test(name),
    )
    .sort()
  if (
    !pkg.license ||
    !files.some((name) => /^(licen[cs]e|copying)/i.test(name))
  )
    throw Error('Review the license of ' + pkg.name)
  sections.push(
    `${pkg.name} ${pkg.version} (${pkg.license})`,
    ...pkg.authors,
    ...files.map((name) => readFileSync(join(dir, name), 'utf8')),
  )
}

mkdirSync(out, { recursive: true })
writeFileSync(
  join(out, 'COPYRIGHT-library.html'),
  readFileSync(join(rust, 'COPYRIGHT-library.html')),
)
writeFileSync(join(out, 'THIRD_PARTY.txt'), sections.join('\n\n') + '\n')
