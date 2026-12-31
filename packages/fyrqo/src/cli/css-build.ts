/**
 * The build's stylesheets: one for the app, or with `css.split` a shared sheet followed by a route's sheets (RFCs 0009 and 0033). Each is
 * bundled as written (`bundleCss`) or lowered by Bun (`css.transpile`), its large assets moved out, then inlined
 * when small or written under a hash of its contents.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { brotliCompressSync } from 'node:zlib'
import type { ClientManifest } from '#server'
import type { Css, RouteCss } from '#spec'
import type { ResolvedConfig } from './config.ts'
import { extractDataUrls, fontFallbacks, latinFonts } from './css-assets.ts'
import { bundleCss, type CssBundle, transpileCss } from './css-bundle.ts'
import { type CssPlan, cssConflicts, selectors } from './css-split.ts'
import type { CssOutput, LoadingReport } from './loading-report.ts'

/** What the styles step needs from the build. */
export interface StylesInput {
  /** Optional route report. Use the budget's measurements for inline and linked sheets alike. */
  report?: LoadingReport['css']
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
  /** With `css.split`: each route's own sheets. */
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
  id: string
  detail?: CssOutput
  fonts: string[]
  bytes: number
}

const brotli = (text: string): number => brotliCompressSync(text).byteLength

type Bundle = (files: string[], already: Iterable<string>) => Promise<CssBundle> | CssBundle
type Emit = (bundle: CssBundle, link?: boolean) => Promise<Sheet | null>

/** A part can be reused only with the same earlier inputs. A preceding @import can own one of its files. */
interface Part {
  pending?: CssBundle
  inputs: string[]
  localScope: boolean
  sheet?: Sheet | null
}

function routeSheets(bundle: Bundle, emit: Emit, shared: string[], link: boolean | undefined) {
  const parts = new Map<string, Part>()
  const part = async (
    files: string[],
    start: number,
    end: number,
    seen: Iterable<string>,
  ): Promise<Part> => {
    const key = JSON.stringify([start, files.slice(0, end)])
    let result = parts.get(key)
    if (!result) {
      const pending = await bundle(files.slice(start, end), seen)
      result = {
        pending,
        inputs: pending.inputs,
        localScope: /@(?:namespace|import)\b/i.test(pending.css),
      }
      parts.set(key, result)
    }
    return result
  }
  return async (files: string[], cuts: number[] = []): Promise<Sheet[]> => {
    const segments: Part[] = []
    if (cuts.length && cuts[0] !== files.length) {
      const seen = new Set(shared)
      let start = 0
      for (const end of [...cuts, files.length]) {
        if (end === start) continue
        const group = await part(files, start, end, seen)
        // Namespaces are scoped to a stylesheet. A legacy transpiler can also pull in an
        // already bundled dependency. In either case let the page bundler handle the whole set.
        if (group.localScope || group.inputs.some((f) => f.endsWith('.css') && seen.has(f))) {
          segments.length = 0
          break
        }
        segments.push(group)
        for (const file of group.inputs) seen.add(file)
        start = end
      }
    }
    if (!segments.length) segments.push(await part(files, 0, files.length, shared))
    const sheets: Sheet[] = []
    for (const segment of segments) {
      if (segment.pending) {
        segment.sheet = await emit(segment.pending, link)
        // Keep the measurements and dependency names. Base64 source assets may dwarf the sheet.
        delete segment.pending
      }
      if (segment.sheet) sheets.push(segment.sheet)
    }
    return sheets
  }
}

/** Writes the build's stylesheets. */
export async function buildStyles(input: StylesInput): Promise<Styles> {
  const { config, plan } = input
  const out: Styles = { routeCss: {}, fonts: [], bytes: 0, inputs: [], written: [], outputs: [] }
  const faces = fontFallbacks(config.css.fontFallbacks)
  if (input.files.length === 0 && !faces) return out
  const dir = join(input.clientDir, input.assetDir)
  mkdirSync(dir, { recursive: true })
  const emitted = new Set<string>()
  const minify = config.css.minify && !input.dev
  const bundle: Bundle = (files, already) =>
    config.css.transpile
      ? transpileCss(files, dir, join(config.workDir, 'cache', 'css'), minify)
      : bundleCss(files, minify, already)
  const outputs = new Map<string, Sheet>()
  const emit: Emit = async (bundled, link = false) => {
    out.inputs.push(...bundled.inputs)
    const text = extractDataUrls(
      bundled.css,
      dir,
      input.assetsPrefix,
      config.cssAssetInlineLimit,
      emitted,
    )
    if (!text.trim()) return null
    const id = Bun.hash(text).toString(36)
    const small =
      !link && Buffer.byteLength(text) <= config.inlineCssLimit && !text.includes('url(')
    const key = (small ? 'inline-' : 'styles-') + id
    const known = outputs.get(key)
    if (known) return known
    const file = join(dir, `styles-${id.slice(0, 8)}.css`)
    // Secrets are scanned in both inline and linked styles.
    out.written.push({ file: relative(input.clientDir, file), text })
    if (!small && !emitted.has(file)) {
      writeFileSync(file, text)
      emitted.add(file)
    }
    const css: Css = small
      ? { inline: text }
      : { href: `/${relative(input.clientDir, file).split('\\').join('/')}` }
    const sheet = {
      css,
      id: key,
      fonts: latinFonts(text, config.fontPreloads),
      bytes: input.dev ? 0 : await (input.measure ?? brotli)(text),
    }
    outputs.set(key, sheet)
    return sheet
  }
  const record = (sheet: Sheet, pattern?: string) => {
    if (!input.report) return
    let output = sheet.detail
    if (!output) {
      output = {
        id: sheet.id,
        ...('href' in sheet.css ? { href: sheet.css.href } : {}),
        shared: pattern === undefined,
        brotli: sheet.bytes,
        routes: [],
      }
      sheet.detail = output
      input.report.bundles.push(output)
    }
    if (pattern !== undefined && output.routes.at(-1) !== pattern) output.routes.push(pattern)
  }
  const common = await bundle(plan?.shared ?? input.files, [])
  if (faces) common.css += faces
  const shared = await emit(common)
  if (shared) {
    if (input.report) input.report.brotli.shared = shared.bytes
    record(shared)
    out.css = shared.css
    out.fonts = shared.fonts
  }
  const buildRoute = routeSheets(bundle, emit, common.inputs, input.linkRoutes)
  let largest = 0
  for (const [pattern, files] of plan?.routes ?? []) {
    const sheets = await buildRoute(files, plan?.cuts?.get(pattern))
    const last = sheets.at(-1)
    if (!last) continue
    const fonts = new Set(out.fonts)
    let bytes = 0
    for (const sheet of sheets) {
      bytes += sheet.bytes
      record(sheet, pattern)
      for (const font of sheet.fonts) if (fonts.size < config.fontPreloads) fonts.add(font)
    }
    if (input.report) input.report.brotli.routes[pattern] = bytes
    largest = Math.max(largest, bytes)
    const layouts = sheets.slice(0, -1).map((sheet) => sheet.css)
    out.routeCss[pattern] = {
      ...(layouts.length ? { layouts } : {}),
      css: last.css,
      fonts: [...fonts].slice(out.fonts.length),
    }
  }
  out.outputs = [...emitted].map((file) => relative(input.clientDir, file))
  out.bytes = (shared?.bytes ?? 0) + largest
  if (plan && !input.dev && config.css.warnConflicts) warnConflicts(plan, config.root)
  return out
}

/**
 * Puts rebuilt stylesheets into the manifest of a running app. Where the sheet that every page links is all that
 * changed, says which file took the place of which.
 */
export function swapStyles(
  manifest: Pick<ClientManifest, 'css' | 'routeCss' | 'fonts'>,
  { css, routeCss, fonts }: Styles,
): { from: string; to: string } | undefined {
  const prior = manifest.css
  const alone = JSON.stringify(manifest.routeCss ?? {}) === JSON.stringify(routeCss)
  if (css) manifest.css = css
  else delete manifest.css
  if (Object.keys(routeCss).length > 0) manifest.routeCss = routeCss
  else delete manifest.routeCss
  manifest.fonts = fonts
  if (alone && prior && 'href' in prior && css && 'href' in css)
    return { from: prior.href, to: css.href }
  return undefined
}

/** The build warning for files that reach a page in another order than one stylesheet had them (`css.split`). */
function warnConflicts(plan: CssPlan, root: string): void {
  const known = new Map<string, ReturnType<typeof selectors>>()
  const of = (file: string): ReturnType<typeof selectors> => {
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
      `  [fyrqo] css.split: ${first} and ${second} both set \`${c.property}\` of \`${c.selector}\`. One stylesheet had ${second} after ${first}; on ${c.routes.join(', ')} it comes first, so ${first} wins there. Import both from one shared component, or \`@scope\` them (\`css.warnConflicts: false\` silences this).`,
    )
  }
}
