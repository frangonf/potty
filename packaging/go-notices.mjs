// License texts for the Go modules linked into netbird.wasm.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

// MPL-2.0 covers these files only. Recipients must be told where the source is.
const mpl = new Set([
  'github.com/hashicorp/errwrap',
  'github.com/hashicorp/go-multierror',
  'github.com/hashicorp/go-version',
])
const notice = /^(licen[cs]e|copying|notice|patents)/i

export function classify(text) {
  // The MPL text names the GNU licenses, so it has to be matched first.
  if (/Mozilla Public License/i.test(text)) return 'MPL-2.0'
  if (/GNU (AFFERO |LESSER )?GENERAL PUBLIC/i.test(text)) return 'GNU'
  if (/Apache License/i.test(text)) return 'Apache-2.0'
  if (/Redistribution and use in source and binary forms/i.test(text))
    return 'BSD'
  if (/Permission is hereby granted, free of charge/i.test(text)) return 'MIT'
  if (/Permission to use, copy, modify, and\/?(or)? ?distribute/i.test(text))
    return 'ISC'
  return null
}

// NetBird licenses these directories under AGPL-3.0, unlike the rest.
export function rejectCopyleftImports(imports) {
  const found = imports.filter((path) =>
    /^github\.com\/netbirdio\/netbird\/(management|signal|relay|combined|proxy)(\/|$)/.test(
      path,
    ),
  )
  if (found.length) throw Error('AGPL NetBird packages: ' + found.join(', '))
}

export function goNotices(modules) {
  const sections = modules.map(({ path, version, dir }) => {
    const files = readdirSync(dir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && notice.test(entry.name))
      .map((entry) => entry.name)
      .sort()
    const texts = files.map((name) => readFileSync(join(dir, name), 'utf8'))
    const license = texts
      .filter((_, i) => /^(licen[cs]e|copying)/i.test(files[i]))
      .map(classify)
      .find(Boolean)
    if (
      !license ||
      license === 'GNU' ||
      (license === 'MPL-2.0') !== mpl.has(path)
    )
      throw Error(`Review the license of ${path} (${license ?? 'not found'})`)
    const source =
      license === 'MPL-2.0'
        ? `Source: https://proxy.golang.org/${path}/@v/${version}.zip\n`
        : ''
    return (
      `${'='.repeat(72)}\n${path} ${version}\nLicense: ${license}\n${source}\n` +
      texts.map((text) => text.trim()).join('\n\n')
    )
  })
  return (
    'Go modules linked into netbird.wasm. NetBird and Go have separate files.\n\n' +
    sections.join('\n\n') +
    '\n'
  )
}
