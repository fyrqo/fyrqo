import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { CSS_ASSET_INLINE_LIMIT, FONT_PRELOADS } from '#config/defaults'

import type { CssOptions } from './config.ts'
import { CSS_URL, cssText } from './css-tokens.ts'

/** Local fallback faces are shared by every route, and never require a network request. */
export function fontFallbacks(faces: CssOptions['fontFallbacks']): string {
  if (!faces) return ''
  let text = ''
  for (const [family, face] of Object.entries(faces)) {
    for (const name of [family, face.local]) {
      if (typeof name !== 'string' || !name.trim() || /[<>"\\\p{Cc}]/u.test(name))
        throw new Error('[fyrqo] css.fontFallbacks needs valid family and local font names.')
    }
    text += `@font-face{font-family:"${family}";src:local("${face.local}")`
    for (const key of [
      'sizeAdjust',
      'ascentOverride',
      'descentOverride',
      'lineGapOverride',
    ] as const) {
      const value = face[key]
      if (value === undefined) continue
      if (!Number.isFinite(value) || value < 0)
        throw new Error(
          `[fyrqo] css.fontFallbacks.${family}.${key} needs a nonnegative percentage.`,
        )
      text += `;${key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}:${value}%`
    }
    text += '}'
  }
  return text
}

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
  'image/svg+xml': 'svg',
  'image/x-icon': 'ico',
  'image/bmp': 'bmp',
  'image/apng': 'apng',
  'application/vnd.ms-fontobject': 'eot',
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
    /url\(\s*(["']?)data:([\w/+.-]+);base64,([A-Za-z0-9+/=]+)(#[^'")\s]*)?(\1\s*\))?/g,
    (match, quote: string, mime: string, b64: string, fragment = '', end = '') => {
      const ext = DATA_URL_EXT[mime]
      if (!ext || (b64.length * 3) / 4 < minBytes) return match
      const bytes = Buffer.from(b64, 'base64')
      const name = `a-${Bun.hash(bytes).toString(36).slice(0, 10)}.${ext}`
      const file = join(assetDir, name)
      if (!emitted?.has(file)) writeFileSync(file, bytes)
      emitted?.add(file)
      const url = `${publicPrefix}${name}${fragment}`
      // Quotes stay where more follows: request modifiers, or a fragment with parentheses.
      return end ? `url(${url})` : `url(${quote}${url}`
    },
  )
}

const URLS = new RegExp(CSS_URL, 'g')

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
    const urls = Array.from(face.matchAll(URLS), ([, quoted, bare]) => cssText(quoted, bare))
    const url = urls.find((ref) => ref?.endsWith('.woff2'))
    if (url && !out.includes(url)) out.push(url)
  }
  return out
}
