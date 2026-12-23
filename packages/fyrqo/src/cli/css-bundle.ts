import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { importPath } from '#router/scan'
import { checkCss, shown } from './css-check.ts'
import {
  CSS_BARE_URL,
  CSS_COMMENT,
  CSS_ESCAPE,
  CSS_NAME,
  CSS_STRING,
  CSS_UNQUOTED,
  CSS_URL,
  cssText,
  unescapeCss,
  withoutComments,
} from './css-tokens.ts'

/** The type of an asset a stylesheet names, for its data URL (css-assets.ts moves the large ones back out). */
const MIME: Record<string, string> = {
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.cur': 'image/x-icon',
  '.bmp': 'image/bmp',
  '.apng': 'image/apng',
  '.eot': 'application/vnd.ms-fontobject',
}

/** One `@import` at the top of a sheet: what it names and its conditions (`layer(x) supports(y) screen`). */
const IMPORT = new RegExp(
  [
    String.raw`@import(?:\s|${CSS_COMMENT})*`,
    `(?:(${CSS_STRING})|${CSS_URL})`,
    `((?:${CSS_COMMENT}|${CSS_STRING}|[^;])*)(?:;|$)`,
  ].join(''),
  'iy',
)
const ORDER = new RegExp(String.raw`@layer(?=\s)(?:${CSS_COMMENT}|(?!\/\*)[^;{}])+;`, 'iy')

/** Comments, strings, names (a function's with its parenthesis) and parentheses: what can hold a URL or hide one. */
const TOKEN = new RegExp(String.raw`${CSS_COMMENT}|${CSS_STRING}|(${CSS_NAME})(\()?|[()]`, 'g')
/** What follows `url(`. */
const REFERENCE = new RegExp(
  [
    // A string, which request modifiers may follow: `url("a.png" crossorigin(anonymous))`.
    String.raw`\s*(${CSS_STRING})(\s*(?:\)|$))?`,
    String.raw`\s*(${CSS_BARE_URL})\s*(?:\)|$)`,
    CSS_UNQUOTED,
  ].join('|'),
  'y',
)
/** The pieces `minifyCss` keeps whole or drops, the most frequent first. */
const SPAN = new RegExp(
  [
    String.raw`[^"'\s\\;}/u]+|\s+`,
    String.raw`url\(\s*(?!["'\s])${CSS_UNQUOTED}`,
    String.raw`${CSS_COMMENT}|${CSS_STRING}|${CSS_ESCAPE}|[\s\S]`,
  ].join('|'),
  'iy',
)
const REMOTE = /^(?:[a-z][\w+.-]*:|\/\/)/i
/** An address of the app's own site, `/fonts/site.css`: a file in `public/`, not one of this machine. */
const isPublic = (spec: string): boolean => spec.startsWith('/') && !existsSync(spec)

/** The bundled stylesheet and every file it was made of (a dev server watches them). */
export interface CssBundle {
  css: string
  inputs: string[]
}

/**
 * The stylesheets `entries` name, as one: each `@import` replaced by the sheet it names (once per set of enclosing
 * conditions), in its layer, `@supports` and media conditions; each `url()` asset as a data URL; comments and spare
 * whitespace dropped when `minify`. Nothing is rewritten for older browsers: the CSS is served as written, so nesting,
 * `light-dark()`, `:is()` and the rest reach the browsers Fyrqo supports (Baseline Widely available) unchanged.
 * Lowering a sheet for older browsers can nearly double its size.
 */
export function bundleCss(
  entries: string[],
  minify: boolean,
  /** Files another sheet the page also links already holds (`css.split`'s shared sheet): left out of this one. */
  already: Iterable<string> = [],
): CssBundle {
  const skip = new Set(already)
  const state: Sheets = {
    skip,
    inputs: new Set(),
    emitted: new Set(),
    active: new Set(),
    header: [],
    headerEnd: 0,
  }
  const body = entries.map((file) => inline(resolve(file), state, [])).join('\n')
  const css = state.headerEnd ? [...state.header.slice(0, state.headerEnd), body].join('\n') : body
  return { css: minify ? minifyCss(css) : css, inputs: [...state.inputs] }
}

/**
 * Bundle the stylesheets with Bun's legacy browser targets (`css.transpile`). Write their assets to
 * `outDir` (`a-<hash>`) and the entry containing the `@import` rules to `workDir`.
 */
export async function transpileCss(
  entries: string[],
  outDir: string,
  workDir: string,
  minify: boolean,
): Promise<CssBundle> {
  for (const file of entries) readSheet(file)
  mkdirSync(workDir, { recursive: true })
  const entry = join(workDir, `styles-${Bun.hash(entries.join('\n')).toString(36)}.css`)
  writeFileSync(
    entry,
    entries.map((f) => `@import ${JSON.stringify(importPath(workDir, f))};`).join('\n'),
  )
  // Bun 1.4 targets these browsers implicitly. From 1.5 its default leaves newer media queries intact.
  const options = {
    cssTarget: 'chrome80,safari14',
    entrypoints: [entry],
    outdir: outDir,
    naming: { entry: 'styles-[hash].[ext]', asset: 'a-[hash].[ext]' },
    // Files of `public/`: the browser asks for them by the same address.
    external: ['/*'],
    minify,
    metafile: true,
    throw: false,
  }
  const built = await Bun.build(options)
  if (!built.success) throw new Error(built.logs.map((l) => l.message).join('\n'))
  // The sheet (Bun calls it an asset, like the files it names): the only `.css` output.
  const out = built.outputs.find((o) => o.path.endsWith('.css'))
  const css = out ? await out.text() : ''
  // The caller writes the finished sheet under its own name (after `extractDataUrls`).
  if (out) rmSync(out.path)
  const inputs = Object.keys(built.metafile?.inputs ?? {})
    .filter((key) => !key.includes(':'))
    .map((key) => resolve(key))
    .filter((f) => f !== entry)
  return { css, inputs }
}

/**
 * Imports may be interleaved with layer order declarations before the first rule. Read the
 * header once before descending into imports so a child cannot reset the parent's regex cursor.
 */
export function cssHeader(text: string) {
  const rules: (string | { spec: string; conditions: string; raw: string })[] = []
  let at = skipBlank(text, 0)
  if (text.startsWith('@charset', at)) at = skipBlank(text, text.indexOf(';', at) + 1)
  for (;;) {
    ORDER.lastIndex = at
    const order = ORDER.exec(text)
    if (order) {
      rules.push(withoutComments(order[0]))
      at = skipBlank(text, ORDER.lastIndex)
      continue
    }
    IMPORT.lastIndex = at
    const m = IMPORT.exec(text)
    if (!m) break
    const [raw, string, quoted, bare, conditions = ''] = m
    rules.push({
      spec: cssText(string ?? quoted, bare) ?? raw,
      conditions: withoutComments(conditions).trim(),
      raw: raw.endsWith(';') ? raw : `${raw};`,
    })
    at = skipBlank(text, IMPORT.lastIndex)
  }
  return { rules, body: text.slice(at) }
}

/** The imports and the rules of a stylesheet that can be joined with others. */
function readSheet(file: string) {
  const css = readFileSync(file, 'utf8')
  const sheet = cssHeader(css)
  checkCss(css, file, css.length - sheet.body.length)
  return sheet
}

interface Sheets {
  skip: Set<string>
  inputs: Set<string>
  active: Set<string>
  emitted: Set<string>
  header: string[]
  headerEnd: number
}

// Imports have to precede ordinary rules, even if the import was inside a second entry.
// Declare layer names in their original order before the last remote import.
function remoteImport(raw: string, spec: string, conditions: string, parents: string[]) {
  if (!parents.length) return raw
  const all = [...parents, conditions].map(splitConditions)
  const layers = all.flatMap(({ layer }) => (layer === undefined ? [] : [layer]))
  const supports = all.flatMap(({ supports }) => (supports ? [`(${supports})`] : []))
  const media = all.map(({ media }) => media).filter(Boolean)
  if (layers.includes('') || media.length > 1)
    throw new Error(
      `Move ${spec} to a top-level @import to preserve its anonymous layer or nested media queries.`,
    )
  const parts = [
    layers.length && `layer(${layers.join('.')})`,
    supports.length && `supports(${supports.join(' and ')})`,
    ...media,
  ]
  return `@import ${JSON.stringify(spec)} ${parts.filter(Boolean).join(' ')};`
}

function inline(file: string, state: Sheets, parents: string[]): string {
  if (state.skip.has(file) || state.active.has(file)) return ''
  const key = JSON.stringify([file, ...parents])
  if (state.emitted.has(key)) return ''
  state.emitted.add(key)
  state.inputs.add(file)
  state.active.add(file)
  const { rules, body } = readSheet(file)
  const prefix = parents
    .map((c) => splitConditions(c).layer)
    .filter(Boolean)
    .join('.')
  let out = ''
  for (const rule of rules) {
    if (typeof rule === 'string') {
      state.header.push(prefix ? rule.replace(/(@layer\s+|,\s*)/g, `$1${prefix}.`) : rule)
      out += rule
    } else if (REMOTE.test(rule.spec) || isPublic(rule.spec)) {
      state.header.push(remoteImport(rule.raw, rule.spec, rule.conditions, parents))
      state.headerEnd = state.header.length
    } else {
      const { layer } = splitConditions(rule.conditions)
      if (layer) state.header.push(`@layer ${prefix ? prefix + '.' : ''}${layer};`)
      const child = inline(
        locate(rule.spec, file),
        state,
        rule.conditions ? [...parents, rule.conditions] : parents,
      )
      out += wrap(child, rule.conditions)
    }
  }
  state.active.delete(file)
  return out + withAssets(body, file, state.inputs)
}

/** Past whitespace and comments. */
function skipBlank(text: string, at: number): number {
  for (;;) {
    while (at < text.length && /\s/.test(text.charAt(at))) at++
    if (!text.startsWith('/*', at)) return at
    const end = text.indexOf('*/', at + 2)
    at = end < 0 ? text.length : end + 2
  }
}

/** The file an import names: a path beside the importing sheet, or a package's export. */
function locate(spec: string, from: string): string {
  const local = resolve(dirname(from), spec)
  if (
    spec.startsWith('.') ||
    isAbsolute(spec) ||
    statSync(local, { throwIfNoEntry: false })?.isFile()
  )
    return local
  return Bun.resolveSync(spec, dirname(from))
}

/** A sheet inside its import's conditions: `layer` or `layer(name)`, then `supports(…)`, then a media query list. */
function splitConditions(conditions: string) {
  let rest = conditions
  let layer: string | undefined
  const named = /^layer(?:\(\s*([^)]*?)\s*\))?(?=\s|$)/.exec(rest)
  if (named) {
    layer = named[1] ?? ''
    rest = rest.slice(named[0].length).trim()
  }
  let supports: string | undefined
  if (rest.startsWith('supports(')) {
    let depth = 0
    let i = 'supports'.length
    for (; i < rest.length; i++) {
      if (rest[i] === '(') depth++
      else if (rest[i] === ')' && --depth === 0) break
    }
    supports = rest.slice('supports('.length, i).trim()
    rest = rest.slice(i + 1).trim()
  }
  return { layer, supports, media: rest }
}

function wrap(css: string, conditions: string): string {
  if (!css || !conditions) return css
  const { layer, supports, media: rest } = splitConditions(conditions)
  let out = css
  if (layer !== undefined) out = `@layer${layer ? ` ${layer}` : ''} {\n${out}\n}`
  if (supports !== undefined) out = `@supports (${supports}) {\n${out}\n}`
  if (rest) out = `@media ${rest} {\n${out}\n}`
  return out
}

/** The file `ref` names as a data URL, or `undefined` for one the browser asks for itself. */
function asset(ref: string, sheet: string, inputs: Set<string>): string | undefined {
  const path = ref.split(/[?#]/)[0] ?? ref
  if (!path || path.startsWith('/') || REMOTE.test(path)) return undefined
  const mime = MIME[extname(path).toLowerCase()]
  if (!mime) {
    console.warn(
      `[fyrqo] Unsupported CSS asset ${path} in ${shown(sheet)}. Use an absolute public URL or a supported image or font format.`,
    )
    return undefined
  }
  const file = resolve(dirname(sheet), path)
  inputs.add(file)
  // A fragment may hold what a bare `url()` has to escape: `#svgView(viewBox(0,0,8,8))`.
  const fragment = ref.includes('#')
    ? ref.slice(ref.indexOf('#')).replace(/[\s"'()\\]/g, '\\$&')
    : ''
  return `data:${mime};base64,${readFileSync(file).toString('base64')}${fragment}`
}

/** Resolve actual URL tokens and image-set candidates without touching strings in rules or comments. */
function withAssets(css: string, sheet: string, inputs: Set<string>): string {
  const out: string[] = []
  let copied = 0
  const put = (from: number, to: number, text: string): void => {
    out.push(css.slice(copied, from), text)
    copied = to
  }
  let depth = 0
  const sets: number[] = []
  TOKEN.lastIndex = 0
  for (let m = TOKEN.exec(css); m; m = TOKEN.exec(css)) {
    const [token, name = '', call] = m
    const called = call ? unescapeCss(name).toLowerCase() : ''
    if (called === 'url') {
      const start = TOKEN.lastIndex
      REFERENCE.lastIndex = start
      const [text = '', quoted, closed, bare] = REFERENCE.exec(css) ?? []
      TOKEN.lastIndex = start + text.length
      // Modifiers are read on like the arguments of any function. Only the string before them is replaced.
      const modified = quoted !== undefined && closed === undefined
      if (modified) depth++
      const ref = cssText(quoted, bare)
      if (ref === undefined)
        console.warn(
          `[fyrqo] Browsers skip url(${text.trim().slice(0, 80)} in ${shown(sheet)}. Put quotes around a path with spaces, quotes or parentheses.`,
        )
      const data = ref && asset(ref, sheet, inputs)
      if (data) put(m.index, TOKEN.lastIndex, modified ? `url("${data}"` : `url(${data})`)
    } else if (call || token === '(') {
      depth++
      if (/^(?:-webkit-)?image-set$/.test(called)) sets.push(depth)
    } else if (token === ')') {
      if (sets.at(-1) === depth) sets.pop()
      depth--
    } else if (sets.at(-1) === depth && /^["']/.test(token)) {
      const ref = cssText(token)
      const data = ref && asset(ref, sheet, inputs)
      if (data) put(m.index, TOKEN.lastIndex, `url(${data})`)
    }
  }
  out.push(css.slice(copied))
  return out.join('')
}

/**
 * Comments and spare whitespace out, nothing else: strings as they are, one space where whitespace separates
 * (a descendant selector, `a :hover`, `calc(1px + 2px)`), none beside `{`, `}`, `;` and `,`, nor after `:` (a space
 * there never means anything). An escaped character is part of a name: `.a\: .b` keeps its space.
 */
export function minifyCss(css: string): string {
  // Keep long runs (especially base64) as slices. Inspecting the end of a growing
  // concatenated string repeatedly flattens it, copying earlier font data for every rule.
  const out: string[] = []
  let i = 0
  while (i < css.length) {
    SPAN.lastIndex = i
    const piece = SPAN.exec(css)?.[0]
    if (!piece) break
    i += piece.length
    const last = out.at(-1)
    const escaped = last?.startsWith('\\')
    if (piece.startsWith('/*')) {
      // Discard comments between tokens only when doing so cannot merge them.
      if (escaped || (/[\w%.-]/.test(last?.at(-1) ?? '') && /[\w.(%-]/.test(css.charAt(i))))
        out.push('/**/')
      continue
    }
    if (/^\s/.test(piece)) {
      const prev = escaped ? '\\' : last?.at(-1)
      const next = css.charAt(i)
      if (prev && !' {};,:'.includes(prev) && next && !'{};,'.includes(next)) out.push(' ')
      continue
    }
    if (piece === '}' && last === ';') out.pop()
    out.push(piece)
  }
  return out.join('').trim()
}
