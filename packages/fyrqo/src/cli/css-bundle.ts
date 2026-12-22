import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, extname, isAbsolute, join, resolve } from 'node:path'
import { importPath } from '#router/scan'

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
const IMPORT =
  /@import\s+(?:(["'])([^"']+)\1|url\(\s*(?:(["'])([^"']+)\3|([^\s"')]+))\s*\))([^;]*);/iy
const ORDER = /@layer(?=\s)[^;{}]+;/iy

/** Quoted strings and comments, skipped or dropped as one piece wherever the text is scanned. */
const STRING_OR_COMMENT =
  /"(?:[^"\\]|\\(?:\r\n|[\s\S]))*"|'(?:[^'\\]|\\(?:\r\n|[\s\S]))*'|\/\*[\s\S]*?\*\//y
const REMOTE = /^(?:[a-z][\w+.-]*:|\/\/)/i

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
      rules.push(order[0])
      at = skipBlank(text, ORDER.lastIndex)
      continue
    }
    IMPORT.lastIndex = at
    const m = IMPORT.exec(text)
    if (!m) break
    const [, , quoted, , url, bare, conditions = ''] = m
    rules.push({ spec: quoted ?? url ?? bare ?? '', conditions: conditions.trim(), raw: m[0] })
    at = skipBlank(text, IMPORT.lastIndex)
  }
  return { rules, body: text.slice(at) }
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
  const { rules, body } = cssHeader(readFileSync(file, 'utf8'))
  const prefix = parents
    .map((c) => splitConditions(c).layer)
    .filter(Boolean)
    .join('.')
  let out = ''
  for (const rule of rules) {
    if (typeof rule === 'string') {
      state.header.push(prefix ? rule.replace(/(@layer\s+|,\s*)/g, `$1${prefix}.`) : rule)
      out += rule
    } else if (REMOTE.test(rule.spec)) {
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
  return out + withAssets(body, dirname(file), state.inputs)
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

function asset(ref: string, original: string, dir: string, inputs: Set<string>) {
  const path = ref.split(/[?#]/)[0] ?? ref
  if (!path || path.startsWith('/') || REMOTE.test(path)) return original
  const mime = MIME[extname(path).toLowerCase()]
  if (!mime) {
    console.warn(
      `[fyrqo] Unsupported CSS asset ${path}. Use an absolute public URL or a supported image or font format.`,
    )
    return original
  }
  const file = resolve(dir, path)
  inputs.add(file)
  const fragment = ref.includes('#') ? ref.slice(ref.indexOf('#')) : ''
  const encoded = readFileSync(file).toString('base64')
  return `url(data:${mime};base64,${encoded}${fragment})`
}

/** Resolve actual URL tokens and image-set candidates without touching strings in rules or comments. */
function withAssets(css: string, dir: string, inputs: Set<string>): string {
  const tokens =
    /\/\*[\s\S]*?\*\/|url\(\s*(?:"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'|([^'"\s)]*))\s*\)|(?:-webkit-)?image-set\(|"(?:[^"\\]|\\[\s\S])*"|'(?:[^'\\]|\\[\s\S])*'|[()]/gi
  let depth = 0
  const sets: number[] = []
  return css.replace(
    tokens,
    (
      token: string,
      double: string | undefined,
      single: string | undefined,
      bare: string | undefined,
    ) => {
      const ref = double ?? single ?? bare
      if (ref !== undefined) return asset(ref, token, dir, inputs)
      if (token.startsWith('/*')) return token
      if (token.endsWith('(')) {
        depth++
        if (token.length > 1) sets.push(depth)
      } else if (token === ')') {
        if (sets.at(-1) === depth) sets.pop()
        depth--
      } else if (sets.at(-1) === depth) return asset(token.slice(1, -1), token, dir, inputs)
      return token
    },
  )
}

/**
 * Comments and spare whitespace out, nothing else: strings as they are, one space where whitespace separates
 * (a descendant selector, `a :hover`, `calc(1px + 2px)`), none beside `{`, `}`, `;` and `,`, nor after `:` (a space there never means anything).
 */
export function minifyCss(css: string): string {
  // Keep long runs (especially base64) as slices. Inspecting the end of a growing
  // concatenated string repeatedly flattens it, copying earlier font data for every rule.
  const spans = /url\(\s*[^"')\s][^)]*\)|\\[^\r\n]|[^"'\s\\;}/u]+|\/(?!\*)|\s+|[\s\S]/iy
  const out: string[] = []
  let i = 0
  while (i < css.length) {
    STRING_OR_COMMENT.lastIndex = spans.lastIndex = i
    const piece = STRING_OR_COMMENT.exec(css)?.[0] ?? spans.exec(css)?.[0]
    if (!piece) break
    i += piece.length
    const last = out.at(-1)
    if (piece.startsWith('/*')) {
      // Discard comments between tokens only when doing so cannot merge them.
      if (/[\w%.-]/.test(last?.at(-1) ?? '') && /[\w.(%-]/.test(css.charAt(i))) out.push('/**/')
      continue
    }
    if (/^\s/.test(piece)) {
      const prev = last?.at(-1)
      const next = css.charAt(i)
      if (prev && !' {};,:'.includes(prev) && next && !'{};,'.includes(next)) out.push(' ')
      continue
    }
    if (piece === '}' && last === ';') out.pop()
    out.push(piece)
  }
  return out.join('').trim()
}
