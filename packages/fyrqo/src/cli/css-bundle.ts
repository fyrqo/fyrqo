import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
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
}

/** One `@import` at the top of a sheet: what it names and its conditions (`layer(x) supports(y) screen`). */
const IMPORT =
  /@import\s+(?:(["'])([^"']+)\1|url\(\s*(?:(["'])([^"']+)\3|([^\s"')]+))\s*\))([^;]*);/iy
const ORDER = /@layer(?=\s)[^;{}]+;/iy

/** Quoted strings and comments, skipped or dropped as one piece wherever the text is scanned. */
const STRING_OR_COMMENT = /"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\*[\s\S]*?\*\//y

/** The bundled stylesheet and every file it was made of (a dev server watches them). */
export interface CssBundle {
  css: string
  inputs: string[]
}

/**
 * The stylesheets `entries` name, as one: each `@import` replaced by the sheet it names (once, where it is first
 * imported), in its layer, `@supports` and media conditions; each `url()` asset as a data URL; comments and spare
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
  const seen = new Set(skip)
  const css = entries.map((file) => inline(resolve(file), seen)).join('\n')
  return { css: minify ? minifyCss(css) : css, inputs: [...seen].filter((f) => !skip.has(f)) }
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
  const rules: (string | { spec: string; conditions: string })[] = []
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
    // Preserve an unquoted remote URL verbatim. Only local URLs go through the resolver.
    if (bare && /^(?:[a-z][\w+.-]*:|\/\/)/i.test(bare)) break
    rules.push({ spec: quoted ?? url ?? bare ?? '', conditions: conditions.trim() })
    at = skipBlank(text, IMPORT.lastIndex)
  }
  return { rules, body: text.slice(at) }
}

function inline(file: string, seen: Set<string>): string {
  if (seen.has(file)) return ''
  seen.add(file)
  const dir = dirname(file)
  const { rules, body } = cssHeader(readFileSync(file, 'utf8'))
  let out = ''
  for (const rule of rules)
    out +=
      typeof rule === 'string' ? rule : wrap(inline(locate(rule.spec, file), seen), rule.conditions)
  return out + withAssets(body, dir, seen)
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
  if (spec.startsWith('.') || isAbsolute(spec)) return resolve(dirname(from), spec)
  return Bun.resolveSync(spec, dirname(from))
}

/** A sheet inside its import's conditions: `layer` or `layer(name)`, then `supports(…)`, then a media query list. */
function wrap(css: string, conditions: string): string {
  if (!css || !conditions) return css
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
  let out = css
  if (layer !== undefined) out = `@layer${layer ? ` ${layer}` : ''} {\n${out}\n}`
  if (supports !== undefined) out = `@supports (${supports}) {\n${out}\n}`
  if (rest) out = `@media ${rest} {\n${out}\n}`
  return out
}

/** Each local `url()` in a sheet as a data URL of the file it names, beside that sheet. */
function withAssets(css: string, dir: string, inputs: Set<string>): string {
  return css.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (match, _q, ref: string) => {
    const path = ref.split(/[?#]/)[0] ?? ref
    if (/^(?:data:|[a-z][a-z0-9+.-]*:|\/|#)/i.test(path)) return match
    const mime = MIME[extname(path).toLowerCase()]
    if (!mime) return match
    const file = resolve(dir, path)
    inputs.add(file)
    const bytes = readFileSync(file)
    return `url(data:${mime};base64,${bytes.toString('base64')})`
  })
}

/**
 * Comments and spare whitespace out, nothing else: strings as they are, one space where whitespace separates
 * (a descendant selector, `a :hover`, `calc(1px + 2px)`), none beside `{`, `}`, `;` and `,`, nor after `:` (a space there never means anything).
 */
export function minifyCss(css: string): string {
  // Keep long runs (especially base64) as slices. Inspecting the end of a growing
  // concatenated string repeatedly flattens it, copying earlier font data for every rule.
  const spans = /\\[^\r\n]|[^"'\s\\;}/]+|\/(?!\*)|\s+|[\s\S]/y
  const out: string[] = []
  let i = 0
  while (i < css.length) {
    STRING_OR_COMMENT.lastIndex = spans.lastIndex = i
    const piece = STRING_OR_COMMENT.exec(css)?.[0] ?? spans.exec(css)?.[0]
    if (!piece) break
    i += piece.length
    if (piece.startsWith('/*')) continue
    const last = out.at(-1)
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
