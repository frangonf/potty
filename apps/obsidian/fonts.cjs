// Installed-font discovery for the settings dropdown. Obsidian's renderer supports
// the Local Font Access API; when it is missing or denied, callers fall back to text.
/** @import { Font } from './src/types.ts' */
/** @typedef {Window & { queryLocalFonts?(): Promise<{ family: string }[]> }} FontWindow */
const NERD = /Nerd Font|\bNFM?\b/i

/**
 * @param {CanvasRenderingContext2D} context
 * @param {string} family
 */
function isMonospace(context, family) {
  context.font = `16px "${family}"`
  const narrow = context.measureText('iiiiiiiiii').width
  const wide = context.measureText('MMMMMMMMMM').width
  return Math.abs(narrow - wide) < 0.5
}

/**
 * @param {FontWindow | undefined} win
 * @returns {Promise<Font[] | null>}
 */
async function listMonospaceFonts(win) {
  if (typeof win?.queryLocalFonts !== 'function') return null
  let entries
  try {
    entries = await win.queryLocalFonts()
  } catch {
    return null
  }
  const context = /** @type {CanvasRenderingContext2D} */ (
    win.document.createElement('canvas').getContext('2d')
  )
  const families = [...new Set(entries.map((entry) => entry.family))]
  const rank = (/** @type {string} */ family) =>
    NERD.test(family) ? (/Mono$/i.test(family) ? 0 : 1) : 2
  return families
    .filter((family) => isMonospace(context, family))
    .sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
    .map((family) => ({ family, nerd: NERD.test(family) }))
}

// Terminals need fixed-width icons, so prefer a Nerd Font "Mono" family.
/** @param {Font[] | null | undefined} fonts */
function automaticFont(fonts) {
  return fonts?.find((font) => font.nerd)?.family ?? ''
}

module.exports = { listMonospaceFonts, automaticFont }
