import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CSS_ASSET_INLINE_LIMIT, FONT_PRELOADS } from '#config/defaults'

const DATA_URL_EXT: Record<string, string> = {
  'font/woff2': 'woff2',
  'font/woff': 'woff',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
  'application/font-woff2': 'woff2',
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/avif': 'avif',
}

/**
 * Bun inlines every `url()` asset of a CSS bundle as base64. Fonts and images above `minBytes`
 * are moved back out to hashed, immutable files (`/_fyrqo/a-<hash>.<ext>`), so the stylesheet stays
 * small and the browser downloads only the font subsets a page actually uses.
 */
export function extractDataUrls(
  css: string,
  assetDir: string,
  publicPrefix: string,
  minBytes: number = CSS_ASSET_INLINE_LIMIT,
  emitted?: Set<string>,
): string {
  return css.replace(
    /url\(\s*(["']?)data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)\1\s*\)/g,
    (match, _q, mime: string, b64: string) => {
      const ext = DATA_URL_EXT[mime]
      if (!ext || (b64.length * 3) / 4 < minBytes) return match
      const bytes = Buffer.from(b64, 'base64')
      const name = `a-${Bun.hash(bytes).toString(36).slice(0, 10)}.${ext}`
      const file = join(assetDir, name)
      if (!emitted?.has(file)) writeFileSync(file, bytes)
      emitted?.add(file)
      return `url(${publicPrefix}${name})`
    },
  )
}

/**
 * The fonts worth preloading: upright, basic-Latin (`U+0000-00FF`) woff2 subsets declared in the CSS.
 * They are what almost every page renders first, so fetching them alongside the stylesheet avoids
 * late font swaps (layout shift). At most `max`, in declaration order.
 */
export function latinFonts(css: string, max: number = FONT_PRELOADS): string[] {
  const out: string[] = []
  for (const face of css.match(/@font-face\s*\{[^}]*\}/g) ?? []) {
    // Before adding one: `0` preloads none.
    if (out.length >= max) break
    // Minifiers may rewrite `U+0000-00FF` as `U+??`.
    if (
      /font-style:\s*italic/.test(face) ||
      !/unicode-range:[^;}]*U\+(0000-00FF|\?\?)(?![\w?])/i.test(face)
    )
      continue
    const url = /url\(\s*["']?([^"')]+\.woff2)["']?\s*\)/.exec(face)?.[1]
    if (url && !out.includes(url)) out.push(url)
  }
  return out
}
