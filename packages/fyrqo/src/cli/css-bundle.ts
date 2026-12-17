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
const IMPORT = /@import\s+(?:url\(\s*)?(["'])([^"']+)\1\s*\)?\s*([^;]*);/y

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
 * `light-dark()`, `:is()` and the rest reach the browsers Fyrqo supports (Baseline Widely available) unchanged. Bun's
 * bundler lowers them for Chrome 80 and Safari 14 and cannot be told otherwise, which nearly doubled a sheet.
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
 * The stylesheets `entries` name, as one, through Bun's bundler (`css.transpile`): lowered for Chrome 80 and Safari
 * 14 (nesting flattened, `light-dark()` and `:is()` rewritten), as Fyrqo built CSS before 0.11.3. The assets it
 * names are written to `outDir` (`a-<hash>`); its entry, a file of `@import`s, to `workDir`.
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
  const built = await Bun.build({
    entrypoints: [entry],
    outdir: outDir,
    naming: { entry: 'styles-[hash].[ext]', asset: 'a-[hash].[ext]' },
    minify,
    metafile: true,
    throw: false,
  })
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

function inline(file: string, seen: Set<string>): string {
  if (seen.has(file)) return ''
  seen.add(file)
  const text = withAssets(readFileSync(file, 'utf8'), dirname(file), seen)
  let at = skipBlank(text, 0)
  let out = ''
  for (;;) {
    if (text.startsWith('@charset', at)) at = skipBlank(text, text.indexOf(';', at) + 1)
    IMPORT.lastIndex = at
    const m = IMPORT.exec(text)
    if (!m) break
    const [, , spec = '', conditions = ''] = m
    out += wrap(inline(locate(spec, file), seen), conditions.trim())
    at = skipBlank(text, IMPORT.lastIndex)
  }
  return out + text.slice(at)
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
  let out = ''
  let i = 0
  while (i < css.length) {
    STRING_OR_COMMENT.lastIndex = i
    const piece = STRING_OR_COMMENT.exec(css)
    if (piece) {
      if (!piece[0].startsWith('/*')) out += piece[0]
      i = STRING_OR_COMMENT.lastIndex
      continue
    }
    const c = css.charAt(i)
    if (/\s/.test(c)) {
      while (i < css.length && /\s/.test(css.charAt(i))) i++
      const prev = out.at(-1) ?? ''
      const next = css.charAt(i)
      if (prev && !' {};,:'.includes(prev) && next && !'{};,'.includes(next)) out += ' '
      continue
    }
    if (c === '}' && out.endsWith(';')) out = out.slice(0, -1)
    out += c
    i++
  }
  return out.trim()
}
