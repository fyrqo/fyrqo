/**
 * The build's stylesheets: one for the app, or with `css.split` a shared one and one per route (RFC 0009). Each is
 * bundled as written (`bundleCss`) or lowered by Bun (`css.transpile`), its large assets moved out, then inlined
 * when small or written under a hash of its contents.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import type { Css, RouteCss } from '#spec'
import type { ResolvedConfig } from './config.ts'
import { extractDataUrls, latinFonts } from './css-assets.ts'
import { bundleCss, type CssBundle, transpileCss } from './css-bundle.ts'
import { type CssPlan, cssConflicts, selectors } from './css-split.ts'

/** What the styles step needs from the build. */
export interface StylesInput {
  /** Optional route report. Use the budget's measurements for inline and linked sheets alike. */
  brotli?: { shared: number; routes: Record<string, number> }
  measure?: (text: string) => number | Promise<number>
  config: Pick<
    ResolvedConfig,
    'css' | 'inlineCssLimit' | 'cssAssetInlineLimit' | 'fontPreloads' | 'root' | 'workDir'
  >
  /** Keep the style policy bounded instead of authorizing one inline sheet per route. */
  linkRoutes?: boolean
  dev: boolean
  /** The browser build's folder, and the assets folder in it. */
  clientDir: string
  assetDir: string
  assetsPrefix: string
  /** Every CSS file, in the one stylesheet's order (`app.css` first, then as components import them). */
  files: string[]
  /** With `css.split`: which files are shared and which are each route's. */
  plan?: CssPlan
}

/** The stylesheets of a build, for the manifest, the budget, the secret scan and the dev server. */
export interface Styles {
  /** The sheet every page links (the shared one with `css.split`). */
  css?: Css
  /** With `css.split`: each route's own sheet. */
  routeCss: Record<string, RouteCss>
  /** Fonts to preload with `css`. */
  fonts: string[]
  /** Brotli bytes of the CSS one page loads at most: the budget's measure. */
  bytes: number
  /** Every file read. */
  inputs: string[]
  /** Generated sheets and extracted assets relative to the client directory. */
  outputs: string[]
  /** The text of every sheet written, by its path in the browser build. */
  written: { file: string; text: string }[]
}

/** A sheet as the build writes it: inlined or linked, its fonts and its brotli size. */
interface Sheet {
  css: Css
  text: string
  bytes: number
}

const brotli = (text: string): number => brotliCompressSync(text).byteLength

/** Writes the build's stylesheets. */
export async function buildStyles(input: StylesInput): Promise<Styles> {
  const { config, plan } = input
  const out: Styles = { routeCss: {}, fonts: [], bytes: 0, inputs: [], written: [], outputs: [] }
  if (input.files.length === 0) return out
  const dir = join(input.clientDir, input.assetDir)
  mkdirSync(dir, { recursive: true })
  const emitted = new Set<string>()
  const minify = config.css.minify && !input.dev
  const bundle = (files: string[], already: Iterable<string>): Promise<CssBundle> | CssBundle =>
    config.css.transpile
      ? transpileCss(files, dir, join(config.workDir, 'cache', 'css'), minify)
      : bundleCss(files, minify, already)
  /** Bundles `files` and writes the sheet (`null` when there is no CSS in them). */
  const sheet = async (
    files: string[],
    already: Iterable<string>,
    link = false,
  ): Promise<Sheet | null> => {
    const bundled = await bundle(files, already)
    out.inputs.push(...bundled.inputs)
    const text = extractDataUrls(
      bundled.css,
      dir,
      input.assetsPrefix,
      config.cssAssetInlineLimit,
      emitted,
    )
    if (!text.trim()) return null
    const file = join(dir, `styles-${Bun.hash(text).toString(36).slice(0, 8)}.css`)
    // Scanned for secrets either way; written only when it is linked.
    out.written.push({ file: relative(input.clientDir, file), text })
    const small = !link && text.length <= config.inlineCssLimit && !text.includes('url(')
    if (!small && !emitted.has(file)) {
      writeFileSync(file, text)
      emitted.add(file)
    }
    const css: Css = small
      ? { inline: text }
      : { href: `/${relative(input.clientDir, file).split('\\').join('/')}` }
    return { css, text, bytes: input.dev ? 0 : await (input.measure ?? brotli)(text) }
  }
  const shared = await sheet(plan?.shared ?? input.files, [])
  const sharedInputs = plan ? [...out.inputs] : []
  if (shared) {
    if (input.brotli) input.brotli.shared = shared.bytes
    out.css = shared.css
    out.fonts = latinFonts(shared.text, config.fontPreloads)
  }
  // Routes with the same files share one sheet, built once.
  const built = new Map<string, Sheet | null>()
  let largest = 0
  for (const [pattern, files] of plan?.routes ?? []) {
    const key = files.join('\n')
    if (!built.has(key)) built.set(key, await sheet(files, sharedInputs, input.linkRoutes))
    const own = built.get(key)
    if (!own) continue
    if (input.brotli) input.brotli.routes[pattern] = own.bytes
    largest = Math.max(largest, own.bytes)
    const room = Math.max(0, config.fontPreloads - out.fonts.length)
    const fonts = latinFonts(own.text, config.fontPreloads)
      .filter((f) => !out.fonts.includes(f))
      .slice(0, room)
    out.routeCss[pattern] = { css: own.css, fonts }
  }
  out.outputs = [...emitted].map((file) => relative(input.clientDir, file))
  out.bytes = (shared?.bytes ?? 0) + largest
  if (plan && config.css.warnConflicts) warnConflicts(plan, config.root)
  return out
}

/** The build warning for files that reach a page in another order than one stylesheet had them (`css.split`). */
function warnConflicts(plan: CssPlan, root: string): void {
  const known = new Map<string, Set<string>>()
  const of = (file: string): Set<string> => {
    let found = known.get(file)
    if (!found) {
      found = selectors(bundleCss([file], true).css)
      known.set(file, found)
    }
    return found
  }
  const name = (file: string): string => relative(root, file).split('\\').join('/')
  for (const c of cssConflicts(plan, of)) {
    const first = name(c.files[0])
    const second = name(c.files[1])
    console.warn(
      `  [fyrqo] css.split: ${first} and ${second} both style \`${c.selector}\`. One stylesheet had ${second} after ${first}; on ${c.routes.join(', ')} it comes first, so ${first} wins there. Import both from one shared component, or \`@scope\` them (\`css.warnConflicts: false\` silences this).`,
    )
  }
}
