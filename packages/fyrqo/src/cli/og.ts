/**
 * Link preview images (RFC 0008): a 1200 × 630 PNG for every prerendered page, drawn from the page's own title and
 * description, and the Open Graph and X/Twitter tags that point to it.
 *
 * The card is an ordinary component (`src/og.tsx`, else the built-in one). It is rendered to HTML by the server
 * runtime, laid out by satori and rasterised by resvg, all at build time: nothing reaches the browser or the server
 * bundle. A page that sets its own `og:image` keeps it. File mode inspects existing previews without a renderer.
 */
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { WORK_DIR } from '#config/defaults'
import {
  OG_DIR,
  OG_HEIGHT,
  OG_MISSING,
  OG_MODE,
  OG_TEMPLATE,
  OG_WIDTH,
} from '#config/defaults-media'
import { realPath, within } from '#config/fs'
import { missingPackages } from '#config/packages'
import { fileAddress, fileFor, slashHref, type TrailingSlash } from '#config/paths'
import { escapeHtml, firstOf } from '#config/text'
import { hasAxes } from './font-axes.ts'
import { loadResvg, renderPng } from './icons.ts'
import { type Probe, probe } from './images/probe.ts'
import { requirePackages, resolveFrom } from './packages.ts'
import { areaSpecifier } from './resolve.ts'

/** What a card is drawn from: the page's own head, plus the site. */
export interface OgCard {
  title: string
  description: string
  /** URL path of the page (`/docs/routing`). */
  path: string
  /** Name of the site (`og.name`, else the part of the title after the last `|`, `–` or `—`). */
  site: string
  /** The page's `<html lang>`. */
  lang: string
  width: number
  height: number
}

/** A font the card can use. satori reads TTF, OTF, WOFF and WOFF2. */
export interface OgFont {
  /** Path to the file, relative to the project root, or a package path (`@fontsource/inter/files/…`). */
  path: string
  name: string
  weight?: 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900
  style?: 'normal' | 'italic'
}

export interface OgOptions {
  /** Draw cards or read prebuilt files and add only missing tags. */
  mode?: 'render' | 'files'
  /** In files mode, fail (default) or warn and skip pages with missing or invalid previews. */
  missing?: 'error' | 'warn'
  /** The card component (default `src/og.tsx` when it exists, else the built-in card). */
  template?: string
  /** Origin of the site (`https://acme.dev`), for the image URLs and the `url` of prerendered pages; else each page's canonical link. */
  site?: string
  /** Site name on the built-in card; also what is cut from the end of page titles. */
  name?: string
  /** Logo on the built-in card: an SVG or PNG file, relative to the project root. */
  logo?: string
  /** Colours of the built-in card. */
  background?: string
  foreground?: string
  accent?: string
  /** Fonts for the card (default Inter 400 and 700, with its Latin, Greek and Cyrillic letters). */
  fonts?: OgFont[]
  width?: number
  height?: number
  /** Folder of the images in the output: `og` puts a page's image at `/og/<path>.png`. */
  dir?: string
}

type Template = (card: OgCard) => unknown

interface Head {
  title: string
  description: string
  lang: string
  canonical: string | undefined
  images: string[]
  twitter: string | undefined
  /** `property`/`name` of every meta tag the page already has. */
  has: Set<string>
}

const decode = (s: string): string =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, '&')

/** Attributes of a tag's source (`<meta property="og:title" content="…">`). */
function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const m of tag.matchAll(
    /\s([a-zA-Z:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'][^\s>]*))/g,
  )) {
    if (m[1]) out[m[1].toLowerCase()] = decode(m[2] ?? m[3] ?? m[4] ?? '')
  }
  return out
}

/** Title, description, language, canonical link and existing meta tags of a page's `<head>`. */
export function readHead(html: string): Head {
  const head = html.slice(0, html.search(/<\/head>/i) + 1 || html.length)
  const has = new Set<string>()
  const images: string[] = []
  let twitter: string | undefined
  let ogTitle: string | undefined
  let ogDescription: string | undefined
  let description = ''
  for (const m of head.matchAll(/<meta\b[^>]*>/gi)) {
    const a = attrs(m[0])
    const key = (a.property ?? a.name)?.toLowerCase()
    if (!key) continue
    has.add(key)
    if (key === 'og:title') ogTitle = a.content
    if (key === 'og:description') ogDescription = a.content
    if (key === 'og:image' || key === 'og:image:url') {
      has.add('og:image')
      images.push(a.content ?? '')
    }
    if (key === 'twitter:image') twitter = a.content ?? ''
    if (key === 'description') description = a.content ?? ''
  }
  let canonical: string | undefined
  for (const m of head.matchAll(/<link\b[^>]*>/gi)) {
    const a = attrs(m[0])
    if (a.rel === 'canonical' && a.href) canonical = a.href
  }
  const title = decode(/<title>([\s\S]*?)<\/title>/i.exec(head)?.[1] ?? '').trim()
  return {
    title: ogTitle ?? title,
    description: ogDescription ?? description,
    lang: attrs(/<html\b[^>]*>/i.exec(html)?.[0] ?? '').lang ?? 'en',
    canonical,
    images,
    twitter,
    has,
  }
}

/** A satori element: what React would make of the card's HTML. */
interface Node {
  type: string
  props: {
    style?: Record<string, string>
    children?: (Node | string)[] | Node | string
    [k: string]: unknown
  }
}

const VOID = new Set(['img', 'br', 'hr', 'source', 'meta', 'link', 'input'])

/** A declaration: up to a `;` that is in no text and in no `url(…)`. */
const DECLARATION = /(?:"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\((?:"[^"]*"|'[^']*'|[^)"'])*\)|[^;])+/g

/** `font-size: 12px; color: red` → `{ fontSize: '12px', color: 'red' }`. */
function styleObject(css: string): Record<string, string> {
  const out: Record<string, string> = {}
  for (const decl of css.match(DECLARATION) ?? []) {
    const i = decl.indexOf(':')
    if (i < 0) continue
    const key = decl.slice(0, i).trim()
    if (key)
      out[
        key.startsWith('--') ? key : key.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase())
      ] = decl.slice(i + 1).trim()
  }
  return out
}

/** Parses the card's HTML (the output of a component or the built-in card) into satori's element tree. */
export function toNodes(html: string): Node {
  const root: Node = {
    type: 'div',
    props: { style: { display: 'flex', width: '100%', height: '100%' }, children: [] },
  }
  const stack: Node[] = [root]
  const kids = (n: Node) => n.props.children as (Node | string)[]
  // An unquoted value does not start with a quote (as in HTML): `""` is one quoted value, not also an unquoted one,
  // which made a tag that never closes exponential.
  for (const m of html.matchAll(
    /<!--[\s\S]*?-->|<\/([a-zA-Z0-9-]+)\s*>|<([a-zA-Z0-9-]+)((?:\s+[^\s=>/]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>"'][^\s>]*))?)*)\s*(\/?)>|([^<]+)/g,
  )) {
    const top = stack.at(-1) ?? root
    if (m[5] !== undefined) {
      const text = decode(m[5])
      if (text.trim()) kids(top).push(text.replace(/\s+/g, ' '))
    } else if (m[1]) {
      if (stack.length > 1 && top.type === m[1].toLowerCase()) stack.pop()
    } else if (m[2]) {
      const type = m[2].toLowerCase()
      const props: Node['props'] = { children: [] }
      for (const a of (m[3] ?? '').matchAll(
        /([^\s=>/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>"'][^\s>]*)))?/g,
      )) {
        const name = a[1] ?? ''
        const value = decode(a[2] ?? a[3] ?? a[4] ?? '')
        if (name === 'style') props.style = styleObject(value)
        else props[name === 'class' ? 'className' : name] = value
      }
      const node: Node = { type, props }
      kids(top).push(node)
      if (!m[4] && !VOID.has(type)) stack.push(node)
    }
  }
  const only = kids(root)
  const [first] = only
  return only.length === 1 && first !== undefined && typeof first !== 'string' ? first : root
}

/** `"Routing | Fyrqo"` → `["Routing", "Fyrqo"]`; the site name is what follows the last separator. */
export function splitTitle(title: string, name?: string): { title: string; site: string } {
  if (name) {
    const cut = title.replace(
      new RegExp(`\\s*[|–—-]\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*$`),
      '',
    )
    return { title: cut || title, site: name }
  }
  const m = /^(.*\S)\s+[|–—]\s+([^|–—]+)$/.exec(title)
  return m?.[1] && m[2] ? { title: m[1], site: m[2].trim() } : { title, site: '' }
}

/** The image file of a page in the folder `dir` (`og.dir`): `/` → `og/index.png`, `/docs/routing` → `og/docs/routing.png`. */
export function imageFile(path: string, dir: string = OG_DIR): string {
  const clean = path.replace(/^\/+|\/+$/g, '')
  const folder = dir.replace(/^\/+|\/+$/g, '')
  return `${folder ? `${folder}/` : ''}${fileFor(`/${clean || 'index'}.png`, false)}`
}

/** Font size of the built-in card's title: large for a short title, smaller as it grows, never past three lines. */
const titleSize = (title: string): number =>
  title.length <= 24 ? 84 : title.length <= 48 ? 68 : title.length <= 80 ? 56 : 46

/** The built-in card: the site's name (and logo) on top, the page title large, its description, and the path. */
export function builtInCard(o: OgOptions, logo: string | undefined): Template {
  const bg = o.background ?? '#0b0b10'
  const fg = o.foreground ?? '#f5f5f7'
  const accent = o.accent ?? '#ff7a1a'
  return (card) => {
    const description =
      card.description.length > 180
        ? `${card.description.slice(0, 177).trimEnd()}…`
        : card.description
    // satori sizes boxes by their content: the padding goes on an inner box that grows into the card.
    return `<div style="display:flex;width:100%;height:100%;background:${escapeHtml(bg)};color:${escapeHtml(fg)};font-family:Inter"><div style="display:flex;flex-direction:column;justify-content:space-between;flex-grow:1;margin:72px 80px">
  <div style="display:flex;align-items:center;gap:20px;font-size:34px;font-weight:700">${logo ? `<img src="${logo}" width="56" height="56" style="border-radius:12px" />` : `<div style="display:flex;width:20px;height:56px;border-radius:6px;background:${escapeHtml(accent)}"></div>`}<span>${escapeHtml(card.site)}</span></div>
  <div style="display:flex;flex-direction:column;gap:24px">
    <div style="display:flex;font-size:${titleSize(card.title)}px;font-weight:700;line-height:1.08;letter-spacing:-0.02em">${escapeHtml(card.title)}</div>
    ${description ? `<div style="display:flex;font-size:30px;line-height:1.4;opacity:0.78">${escapeHtml(description)}</div>` : ''}
  </div>
  <div style="display:flex;align-items:center;gap:16px;font-size:24px;opacity:0.6"><div style="display:flex;width:48px;height:6px;border-radius:3px;background:${escapeHtml(accent)}"></div>${escapeHtml(card.path)}</div>
</div></div>`
  }
}

/** A logo file as a data URL the card can draw. */
function dataUrl(file: string): string {
  const type = file.endsWith('.svg')
    ? 'image/svg+xml'
    : file.endsWith('.png')
      ? 'image/png'
      : 'image/jpeg'
  return `data:${type};base64,${readFileSync(file).toString('base64')}`
}

/** Compiles the app's card component for the server and returns it, or `undefined` when there is none. */
async function appTemplate(
  root: string,
  file: string,
  cacheDir: string,
): Promise<{ render: Template; source: string } | undefined> {
  if (!existsSync(file)) return undefined
  const { fyrqoPlugin } = await import('#compiler')
  const out = join(cacheDir, 'template')
  rmSync(out, { recursive: true, force: true })
  const built = await Bun.build({
    entrypoints: [file],
    outdir: out,
    target: 'bun',
    format: 'esm',
    plugins: [
      fyrqoPlugin({ mode: 'ssr', root }),
      // The card's compiled code imports Fyrqo's SSR runtime: the CLI's own copy, wherever the app is.
      {
        name: 'fyrqo:og-runtime',
        setup(b) {
          b.onResolve({ filter: /^@fyrqo\/(server|core)(\/.*)?$/ }, (args) => ({
            path: Bun.resolveSync(areaSpecifier(args.path), import.meta.dir),
          }))
        },
      },
    ],
  })
  if (!built.success)
    throw new Error(`og: ${file} did not compile:\n${built.logs.map(String).join('\n')}`)
  const entry = built.outputs.find((o) => o.kind === 'entry-point')
  if (!entry) throw new Error(`og: ${file} produced no module`)
  const mod = (await import(`${entry.path}?t=${Date.now()}`)) as { default?: unknown }
  if (typeof mod.default !== 'function')
    throw new Error(`og: ${file} must export the card component as its default export`)
  return { render: mod.default as Template, source: readFileSync(file, 'utf8') }
}

/** What `@fontsource/inter` has files for, besides `latin`. */
const INTER_FILES = ['latin-ext', 'vietnamese', 'greek', 'greek-ext', 'cyrillic', 'cyrillic-ext']

/** The card's fonts when the app names none: Inter 400 and 700, with all the letters the installed package has. */
function defaultFonts(root: string): OgFont[] {
  const inter = (letters: string): OgFont[] =>
    ([400, 700] as const).map((weight) => {
      const woff = `@fontsource/inter/files/inter-${letters}-${weight}-normal.woff`
      // From version 6 on the package has WOFF2 files alone.
      const path = [woff, `${woff}2`].find((file) => resolveFrom(root, file)) ?? woff
      return { path, name: 'Inter', weight }
    })
  // The Latin files are in the list whether they are there or not: `checkOgPackages` says what to install.
  const others = INTER_FILES.flatMap(inter).filter((font) => resolveFrom(root, font.path))
  return [...inter('latin'), ...others]
}

/** satori's `satori(element, options)`: the part of it Fyrqo uses (the app installs satori). */
type Satori = (
  element: Node,
  options: {
    width: number
    height: number
    fonts: ReturnType<typeof loadFonts>
    /** Asked for the letters that none of the fonts has. */
    loadAdditionalAsset: (language: string, letters: string) => Promise<[]>
  },
) => Promise<string>

const isSatori = (fn: unknown): fn is Satori => typeof fn === 'function'

/** satori, from the app at `root`. */
async function loadSatori(root: string): Promise<Satori> {
  const entry = resolveFrom(root, 'satori')
  if (!entry) throw new Error(missingPackages('og', ['satori']))
  const mod: unknown = await import(entry)
  const satori: unknown =
    typeof mod === 'object' && mod !== null ? Reflect.get(mod, 'default') : mod
  if (!isSatori(satori)) throw new Error(`${entry} does not export satori()`)
  return satori
}

/**
 * Throws the install command when one of og's packages is missing, instead of a bare module error later. The
 * default fonts come from `@fontsource/inter`; fonts of the app's own need no package.
 */
export function checkOgPackages(root: string, fonts: readonly OgFont[]): void {
  requirePackages(root, 'og', [
    'satori',
    '@resvg/resvg-wasm',
    ...fonts.filter((f) => f.path.startsWith('@fontsource/inter/')).map((f) => f.path),
  ])
}

function loadFonts(root: string, fonts: OgFont[], log: (m: string) => void) {
  const files = new Map<string, number>()
  return fonts.map((f) => {
    const local = resolve(root, f.path)
    const file = existsSync(local) ? local : resolveFrom(root, f.path)
    if (!file)
      throw new Error(
        `og.fonts: ${f.path} is neither a file in the project nor an installed package`,
      )
    const { name, weight = 400, style = 'normal' } = f
    const data = readFileSync(file)
    if (hasAxes(data))
      log(
        `warning: og: ${f.path} is a variable font, and the pictures show it in one weight whatever the card asks for. Name a file for each weight in \`og.fonts\``,
      )
    // satori asks one file per name, weight and style, and those of other names for the letters it lacks. So a
    // family in several files (`latin`, `cyrillic`) has a name for each.
    const face = `${name.toLowerCase()} ${weight} ${style}`
    const nth = (files.get(face) ?? 0) + 1
    files.set(face, nth)
    return { name: nth > 1 ? `${name} ${nth}` : name, data, weight, style }
  })
}

/** Names the pages with letters that no font of the card has: their pictures show a box for each. */
function sayMissingLetters(missing: ReadonlyMap<string, string>, log: (m: string) => void): void {
  if (missing.size === 0) return
  const pages = [...missing].map(([page, text]) => {
    const letters = [...text]
    return `${page} (${letters.slice(0, 12).join('')}${letters.length > 12 ? '…' : ''})`
  })
  log(
    `warning: og: the fonts of the card do not have all letters of these pages, and their pictures show a box for each of them: ${firstOf(pages)}. Name a font that has them in \`og.fonts\` (a TTF, OTF, WOFF or WOFF2 file)`,
  )
}

/** The tags a page gets, leaving out every one it already has. */
export function previewTags(
  head: Head,
  card: OgCard,
  image: string,
  url: string | undefined,
  format: Probe['format'] | null = 'png',
): string {
  const tags: [string, string, string][] = [
    ['property', 'og:title', card.title],
    ['property', 'og:description', card.description],
    ['property', 'og:type', 'website'],
    ['property', 'og:url', url ?? ''],
    ['property', 'og:image', image],
    ['property', 'og:image:width', format ? String(card.width) : ''],
    ['property', 'og:image:height', format ? String(card.height) : ''],
    ['property', 'og:image:type', format ? `image/${format}` : ''],
    ['property', 'og:image:alt', card.title],
    ['name', 'twitter:card', 'summary_large_image'],
    ['name', 'twitter:image', image],
  ]
  return tags
    .filter(([, key, value]) => value && !head.has.has(key))
    .map(([attr, key, value]) => `<meta ${attr}="${key}" content="${escapeHtml(value)}">`)
    .join('')
}

interface PreviewOptions {
  root: string
  /** Fyrqo's work folder (`workDir`), where drawn images are cached. Default `<root>/.fyrqo`. */
  workDir?: string
  clientDir: string
  paths: string[]
  options: OgOptions
  /** `app.trailingSlash`: `og:url` is the address that answers without a redirect. */
  trailingSlash?: TrailingSlash | undefined
  log: (message: string) => void
}

/** Only the render path loads a template, fonts, satori or resvg and opens a write cache. */
async function renderer(opts: PreviewOptions) {
  const { root, options: o } = opts
  const width = o.width ?? OG_WIDTH
  const height = o.height ?? OG_HEIGHT
  const cacheDir = join(opts.workDir ?? join(root, WORK_DIR), 'cache', 'og')
  mkdirSync(cacheDir, { recursive: true })
  const logo = o.logo ? dataUrl(resolve(root, o.logo)) : undefined
  const custom = await appTemplate(root, resolve(root, o.template ?? OG_TEMPLATE), cacheDir)
  const render = custom?.render ?? builtInCard(o, logo)
  const named = o.fonts ?? defaultFonts(root)
  checkOgPackages(root, named)
  const fonts = loadFonts(root, named, opts.log)
  const version = createHash('sha256')
    .update(custom?.source ?? builtInCard.toString())
    .update(JSON.stringify({ o, width, height, fonts: fonts.map((f) => f.name) }))
    .update(logo ?? '')
    .update(Buffer.concat(fonts.map((f) => f.data)))
    .digest('hex')
  const [satori, resvg] = await Promise.all([loadSatori(root), loadResvg(root, 'og')])
  /** Draws a card into the file `target`. `missing`: the letters no font has. */
  return async (card: OgCard, target: string) => {
    const key = createHash('sha256')
      .update(version)
      .update(JSON.stringify(card))
      .digest('hex')
      .slice(0, 24)
    const cached = join(cacheDir, `${key}.png`)
    // Next to the picture, so that a build which takes it from the cache says so too.
    const note = join(cacheDir, `${key}.missing.txt`)
    const draw = !existsSync(cached)
    if (draw) {
      const markup = String(render(card))
      let missing = ''
      const svg = await satori(toNodes(markup), {
        width,
        height,
        fonts,
        loadAdditionalAsset: async (_language, letters) => {
          // Nothing is drawn for spaces, soft hyphens and marks of direction. U+200D joins the parts of an emoji.
          missing += letters.replace(/(?!\u200d)[\p{Z}\p{Cc}\p{Cf}]/gu, '')
          return []
        },
      })
      const png = renderPng(new resvg.Resvg(svg, { fitTo: { mode: 'original' } }))
      if (missing) writeFileSync(note, missing)
      writeFileSync(cached, png)
    }
    mkdirSync(dirname(target), { recursive: true })
    copyFileSync(cached, target)
    return { draw, missing: existsSync(note) ? readFileSync(note, 'utf8') : '' }
  }
}

/** Inspect one local header at most once per build. Never request a remote URL. */
async function inspectPreview(
  value: string,
  page: string,
  origin: string | undefined,
  dir: string,
  cache: Map<string, Probe>,
) {
  const raw = value.trim()
  if (!raw || raw.includes('\\')) throw new Error('invalid image URL')
  const absolute = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(raw)
  const url = new URL(
    !origin && raw.startsWith('//') ? `https:${raw}` : raw,
    new URL(page, origin ?? 'file:///'),
  )
  if ((origin || absolute) && url.protocol !== 'https:' && url.protocol !== 'http:')
    throw new Error('expected an HTTP(S) image URL or local path')
  if (absolute && url.origin !== origin) return { image: url.href }
  const path = decodeURIComponent(url.pathname)
  const file = join(dir, path)
  let info = cache.get(file)
  if (!info) {
    if (!within(dir, file) || !within(realPath(dir), realPath(file)))
      throw new Error(`${path} outside output`)
    if (!statSync(file, { throwIfNoEntry: false })?.isFile()) throw new Error(`missing ${path}`)
    // PNG (signature and IHDR), GIF and WebP fit in 33 bytes. JPEG segments and AVIF boxes vary.
    const source = Bun.file(file)
    const header = Buffer.from(await source.slice(0, 33).arrayBuffer())
    const variable =
      (header[0] === 0xff && header[1] === 0xd8) || header.toString('ascii', 4, 8) === 'ftyp'
    info = probe(variable ? await source.bytes() : header, path)
    if (info.format === 'svg' || !info.width || !info.height)
      throw new Error(`expected a raster image with positive dimensions at ${path}`)
    cache.set(file, info)
  }
  return { image: origin ? url.href : url.pathname + url.search + url.hash, info }
}

/** Draw or validate each prerendered page's previews and fill its missing tags. Returns the number drawn. */
export async function generatePreviews(opts: PreviewOptions): Promise<number> {
  const { clientDir, paths, options: o, log } = opts
  if (o.dir?.split(/[\\/]/).includes('..')) throw new Error('og.dir must be inside the output')
  const draw = (o.mode ?? OG_MODE) === 'files' ? undefined : await renderer(opts)
  const errors: string[] = []
  const cache = new Map<string, Probe>()
  const letters = new Map<string, string>()
  let drawn = 0
  let pages = 0
  let warned = false
  for (const path of paths) {
    const htmlFile = join(clientDir, fileFor(path))
    if (!existsSync(htmlFile)) continue
    const page = readFileSync(htmlFile, 'utf8')
    const head = readHead(page)
    if (draw && head.has.has('og:image')) continue
    const split = splitTitle(head.title, o.name)
    const origin = o.site
      ? new URL(o.site).origin
      : head.canonical
        ? URL.parse(head.canonical)?.origin
        : undefined
    const file = imageFile(path, o.dir)
    const address = fileAddress(`/${file}`)
    let image = origin ? new URL(address, origin).href : address
    let info: Probe | undefined
    if (!draw) {
      // Existing social images win. Also check distinct secondary and Twitter files.
      const first = head.images[0] ?? head.twitter ?? image
      const before = errors.length
      for (const value of new Set([first, ...head.images, head.twitter])) {
        if (value === undefined) continue
        try {
          const preview = await inspectPreview(value, path, origin, clientDir, cache)
          if (value === first) {
            image = preview.image
            // With several images, appending structured tags would describe the last one.
            if (head.images.length <= 1) info = preview.info
          }
        } catch (e) {
          errors.push(`${path}: ${e instanceof Error ? e.message : String(e)}`)
        }
      }
      if (errors.length > before) continue
    }
    if (!origin && !warned && image.startsWith('/')) {
      log(
        'og: no `app.site` and no canonical link: image URLs are relative, and some apps will not show them',
      )
      warned = true
    }
    const card: OgCard = {
      title: split.title,
      description: head.description,
      path,
      site: o.name ?? split.site,
      lang: head.lang,
      width: info?.width ?? o.width ?? OG_WIDTH,
      height: info?.height ?? o.height ?? OG_HEIGHT,
    }
    if (draw) {
      const picture = await draw(card, join(clientDir, file))
      if (picture.draw) drawn++
      if (picture.missing) letters.set(path, picture.missing)
    }
    pages++
    const url = origin ? new URL(slashHref(path, opts.trailingSlash), origin).href : undefined
    const tags = previewTags(head, card, image, url, draw ? 'png' : (info?.format ?? null))
    if (tags)
      writeFileSync(
        htmlFile,
        page.replace(/<\/head>/i, () => `${tags}</head>`),
      )
  }
  if (errors.length) {
    const message = `og: invalid preview files:\n${errors.join('\n')}`
    if ((o.missing ?? OG_MISSING) === 'error') throw new Error(message)
    log(message)
  }
  sayMissingLetters(letters, log)
  log(
    draw
      ? `og: ${pages} preview image${pages === 1 ? '' : 's'} (${drawn} drawn, ${pages - drawn} from cache)`
      : `og: pages ${pages}, local files verified ${cache.size}, 0 drawn`,
  )
  return drawn
}
