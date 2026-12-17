// Installed-font discovery for the settings dropdown. Obsidian's renderer supports
// the Local Font Access API; when it is missing or denied, callers fall back to text.
import type { Font } from './types.ts'

type FontWindow = Window & { queryLocalFonts?(): Promise<{ family: string }[]> }

const NERD = /Nerd Font|\bNFM?\b/i

function isMonospace(context: CanvasRenderingContext2D, family: string) {
  context.font = `16px "${family}"`
  const narrow = context.measureText('iiiiiiiiii').width
  const wide = context.measureText('MMMMMMMMMM').width
  return Math.abs(narrow - wide) < 0.5
}

async function listMonospaceFonts(
  win: FontWindow | undefined,
): Promise<Font[] | null> {
  if (typeof win?.queryLocalFonts !== 'function') return null
  let entries
  try {
    entries = await win.queryLocalFonts()
  } catch {
    return null
  }
  const context = win.document
    .createElement('canvas')
    .getContext('2d') as CanvasRenderingContext2D
  const families = [...new Set(entries.map((entry) => entry.family))]
  const rank = (family: string) =>
    NERD.test(family) ? (/Mono$/i.test(family) ? 0 : 1) : 2
  return families
    .filter((family) => isMonospace(context, family))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((family) => ({ family, nerd: NERD.test(family) }))
}

// Terminals need fixed-width icons, so prefer a Nerd Font "Mono" family.

function automaticFont(fonts: Font[] | null | undefined) {
  return fonts?.find((font) => font.nerd)?.family ?? ''
}

export default { listMonospaceFonts, automaticFont }
