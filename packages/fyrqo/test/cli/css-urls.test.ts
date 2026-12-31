/**
 * What `bundleCss` reads as a URL, compared with a real CSS parser: Bun's (a port of Lightning CSS), whose
 * metafile lists the files a sheet names. An asset the bundler misses is a 404 in production.
 */
import { afterAll, beforeAll, describe, expect, spyOn, test } from 'bun:test'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { extractDataUrls, latinFonts } from '../../src/cli/css-assets.ts'
import { bundleCss, minifyCss } from '../../src/cli/css-bundle.ts'
import { selectors } from '../../src/cli/css-split.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-css-urls-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

/** File names with the characters a URL has to escape or quote. */
const FILES = ['a.png', 'b c.png', "it's.png", 'say"so.png', 'x(1).png', 'café.woff2', 'icons.svg']
beforeAll(() => {
  for (const file of FILES) writeFileSync(join(dir, file), file)
  writeFileSync(join(dir, 'part.css'), '.part{color:red}')
})

const put = (file: string, text: string) => {
  writeFileSync(join(dir, file), text)
  return join(dir, file)
}
/** The files `css` names, as the bundler found them. */
const found = (css: string) =>
  bundleCss([put('sheet.css', css)], true)
    .inputs.map((file) => basename(file))
    .filter((file) => file !== 'sheet.css')
    .sort()

test('a Tailwind sheet: quotes, commas and parentheses in class names hide no asset', () => {
  const tailwind = join(dir, 'tailwind')
  mkdirSync(join(tailwind, 'fonts'), { recursive: true })
  const files = ['fonts/Inter.woff2', 'hero.png', 'photo.png', 'photo2x.png', 'plain.png']
  for (const file of files) writeFileSync(join(tailwind, file), file)
  const entry = join(tailwind, 'app.css')
  copyFileSync(join(import.meta.dir, 'fixtures/css/tailwind.css'), entry)
  const { css, inputs } = bundleCss([entry], true)
  expect(inputs.slice(1).sort()).toEqual(files.map((file) => join(tailwind, file)).sort())
  // Nothing relative is left for the browser to ask for beside the built stylesheet.
  expect(css).not.toMatch(/(?:url\(|image-set\()\s*['"]?\.\//)
  // The class names are as Tailwind wrote them.
  expect(css).toContain(String.raw`.before\:content-\[\'\'\]::before{--tw-content:''`)
  expect(css).toContain(String.raw`.\32 xl\:w-1\/2{`)
  const names = [...selectors(css).keys()]
  expect(names).toContain(String.raw`.grid-cols-\[1fr\,2fr\]`)
  expect(names).toContain(String.raw`.after\:content-\[\"It\\\'s_\(new\)\"\]::after`)
  expect(names).toContain('.hero')
})

describe('one spelling at a time', () => {
  const cases: [string, string, string[]][] = [
    ['an escaped space', String.raw`.a{background:url(./b\ c.png)}`, ['b c.png']],
    ['an escaped parenthesis', String.raw`.a{background:url(x\(1\).png)}`, ['x(1).png']],
    ['a hex escape', String.raw`@font-face{src:url("./caf\e9 .woff2")}`, ['café.woff2']],
    ['an escaped name', String.raw`.a{background:u\72 l(a.png)}`, ['a.png']],
    ['another quote inside', `.a{background:url("./it's.png")}`, ["it's.png"]],
    ['a string over two lines', '.a{background:url("./a\\\r\n.png")}', ['a.png']],
    ['a function of another name', '.a{background:my-url(gone.png);mask:url(a.png)}', ['a.png']],
    ['request modifiers', '.a{background:url("a.png" crossorigin(anonymous))}', ['a.png']],
    ['an import without a space', '@import"./part.css";.a{color:red}', ['part.css']],
    ['a comment in an import', '@import/* x */url(./part.css);.a{color:red}', ['part.css']],
    ['an import as the last line', '@import "./part.css"', ['part.css']],
    // A line break ends a string without its quote, so the mistake stays in its own rule.
    ['an unclosed string', `.a{content:"oops\n;color:red}.b{mask:url('a.png')}`, ['a.png']],
    ['text in strings and comments', `.a{content:"url(no.png)"}/* ' url(no.png) */`, []],
  ]
  for (const [name, css, files] of cases) test(name, () => expect(found(css)).toEqual(files))
})

test('says so when a sheet names a file that no browser would load', () => {
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const lines = () => warn.mock.calls.map(([line]) => String(line))
  try {
    expect(found(`.a{background:url(./b c.png)}.b{mask:url("a.png")}`)).toEqual(['a.png'])
    expect(lines()).toEqual([
      expect.stringMatching(
        /Browsers skip url\(\.\/b c\.png\) in \S*sheet\.css\. Put quotes around/,
      ),
    ])
    warn.mockClear()
    // What stays an address of the browser's, and an empty one, need no word.
    const kept =
      '.a{background:url(/x.png)}.b{fill:url(#y)}.c{mask:url(//cdn.test/z.png)}.d{mask:url()}'
    expect(bundleCss([put('kept.css', kept)], true).css).toBe(kept)
    expect(lines()).toEqual([])
  } finally {
    warn.mockRestore()
  }
})

test('an import keeps its place, layer and condition whatever stands around them', () => {
  const css = (text: string) => bundleCss([put('imports.css', text)], true).css
  expect(css('@import "./part.css" /* a; b */ layer(base) screen;.a{color:red}')).toBe(
    '@media screen{@layer base{.part{color:red}}}.a{color:red}',
  )
  expect(css('@layer /* first; */ reset, base;@import"./part.css"layer(base);')).toBe(
    '@layer reset,base;@layer base{.part{color:red}}',
  )
  expect(css('@import url(https://cdn.test/a.css)')).toBe('@import url(https://cdn.test/a.css);')
})

test('large assets move to files of their own, with what follows their URL', () => {
  const out = join(dir, 'assets')
  mkdirSync(out)
  const text = '.a{mask:url("icons.svg#view(1,2)")}.b{mask:url("icons.svg" crossorigin(anonymous))}'
  const css = extractDataUrls(bundleCss([put('large.css', text)], true).css, out, '/assets/', 0)
  const [file] = readdirSync(out)
  expect(css).toBe(
    String.raw`.a{mask:url(/assets/${file}#view\(1,2\))}.b{mask:url("/assets/${file}" crossorigin(anonymous))}`,
  )
  const quoted = `.a{mask:url("data:image/svg+xml;base64,${btoa('icons.svg')}#view(1,2)")}`
  expect(extractDataUrls(quoted, out, '/assets/', 0)).toBe(
    `.a{mask:url("/assets/${file}#view(1,2)")}`,
  )
})

test('a preloaded font has the address the browser will ask for', () => {
  const face = (src: string) => `@font-face{src:${src};unicode-range:U+0000-00FF}`
  expect(latinFonts(face(String.raw`url(/my\ font.woff2)`))).toEqual(['/my font.woff2'])
  expect(latinFonts(face(`url("/a.eot"),url("/it's.woff2")`))).toEqual(["/it's.woff2"])
})

describe('minifyCss', () => {
  const cases: [string, string][] = [
    // A space after an escaped character separates two selectors.
    [String.raw`.a\: .b { color: red }`, String.raw`.a\: .b{color:red}`],
    [String.raw`.a\  .b { color: red }`, String.raw`.a\  .b{color:red}`],
    // One space ends a hex escape, the next one separates.
    [String.raw`.\31  .b { color: red }`, String.raw`.\31  .b{color:red}`],
    [String.raw`.\31 .b { color: red }`, String.raw`.\31 .b{color:red}`],
    [String.raw`.\31/**/ .b { color: red }`, String.raw`.\31/**/ .b{color:red}`],
    [String.raw`.a\, , .b\{ { color: red }`, String.raw`.a\,,.b\{{color:red}`],
    [String.raw`.a { background: url(x\)/*.png) }`, String.raw`.a{background:url(x\)/*.png)}`],
  ]
  for (const [css, small] of cases) test(css, () => expect(minifyCss(css)).toBe(small))
})

/** Random sheets, the same on every run. */
function sheets(seed: number) {
  let state = seed
  const random = () => {
    state = (state + 0x6d2b79f5) | 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32
  }
  const pick = <T>(list: readonly [T, ...T[]]): T =>
    list[Math.floor(random() * list.length)] ?? list[0]
  const some = (n: number, make: () => string) =>
    Array.from({ length: Math.floor(random() * (n + 1)) }, make).join('')
  const escaped = (char: string, next = '') => {
    const hex = (char.codePointAt(0) ?? 0).toString(16)
    if (!/[\da-f\n]/i.test(char) && random() < 0.6) return `\\${char}`
    // One space ends the digits, also after six of them. Needed only before a digit or a space of the text.
    const end = /[\da-f\s]/i.test(next) || random() < 0.5 ? pick([' ', '\n']) : ''
    return `\\${pick([hex, hex.padStart(6, '0')])}${end}`
  }
  /** `text` with what `must` be escaped, and now and then something else. */
  const spell = (text: string, must: RegExp) =>
    Array.from(text)
      .map((c, i, all) => (must.test(c) || random() < 0.05 ? escaped(c, all[i + 1]) : c))
      .join('')
  const quoted = (text: string) => {
    const quote = pick(['"', "'"])
    return quote + spell(text, quote === '"' ? /["\\]/ : /['\\]/) + quote
  }
  const space = () => pick(['', '', ' ', '\n  '])
  const text = () =>
    some(6, () =>
      pick(['a', ' ', "'", '"', '(', ')', '{', '}', ';', ',', '/*', 'url(no.png)', '→']),
    )
  const url = (file: string) => {
    const ref = random() < 0.5 ? file : `./${file}`
    const inside = random() < 0.5 ? quoted(ref) : spell(ref, /[\s"'()\\]/)
    return `${pick(['url', 'URL', 'Url', '\\75rl', 'u\\72 l'])}(${space()}${inside}${space()})`
  }
  const image = () =>
    url(pick(['a.png', 'b c.png', "it's.png", 'say"so.png', 'x(1).png', 'icons.svg#a']))
  const declaration = () => {
    switch (pick(['image', 'set', 'content', 'variable', 'plain'])) {
      case 'image':
        return `background-image:${image()}`
      case 'set':
        return `background-image:image-set(${quoted('a.png')} type("image/png") 1x,${space()}${image()} 2x)`
      case 'content':
        return `content:${quoted(text())}`
      case 'variable':
        return `--x:${pick([quoted(text()), image()])}`
      default:
        return 'width:calc((1px + 2px) * 3)'
    }
  }
  const comment = () => (random() < 0.2 ? `/*${text().replaceAll('/*', '')}*/` : '')
  const selector = () =>
    pick([
      () => `.${spell(`x${text()}`, /[^\w-]/)}`,
      () => `a[title=${quoted(text())}]`,
      () => `.x:not(.${spell(`y${text()}`, /[^\w-]/)}, b)`,
    ])()
  const rule = (): string => {
    const body = some(3, () => `${comment()}${declaration()};${space()}`)
    const own = `${selector()}${space()}{${comment()}${body}}`
    return pick([
      () => own,
      () => `@media (width >= 1px){${own}}`,
      () => `@font-face{font-family:${quoted('F')};src:${url('café.woff2')}}`,
      () => own,
    ])()
  }
  return () => `.first{color:red}${some(12, () => rule() + space())}`
}

// Bun 1.4 does not say which files a sheet names, so there is nothing to compare with.
const parser = Bun.semver.satisfies(Bun.version, '>=1.5.0')
const compare = async (): Promise<void> => {
  const next = sheets(20261222)
  const files = Array.from({ length: 300 }, (_, i) => put(`random-${i}.css`, next()))
  const parsed = await Bun.build({ entrypoints: files, metafile: true, throw: false })
  expect(parsed.logs.map((log) => log.message)).toEqual([])
  const inputs = Object.entries(parsed.metafile?.inputs ?? {})
  let assets = 0
  for (const file of files) {
    const [, input] = inputs.find(([path]) => basename(path) === basename(file)) ?? []
    const named = new Set((input?.imports ?? []).map((i) => basename(i.path)))
    assets += named.size
    const { css, inputs: read } = bundleCss([file], true)
    expect({ file, named: new Set(read.slice(1).map((f) => basename(f))) }).toEqual({ file, named })
    // Minified or not, the sheet still says the same: nothing relative is left in it.
    expect(css).not.toMatch(/url\(\s*["']?\.\//i)
  }
  expect(assets).toBeGreaterThan(300)
}
// Not a skipped test: a skipped one says that something is missing on the machine.
if (parser) test('random sheets name the same files as for a real CSS parser', compare)
