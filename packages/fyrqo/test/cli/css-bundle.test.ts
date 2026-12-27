import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { extractDataUrls } from '../../src/cli/css-assets.ts'
import { bundleCss, minifyCss } from '../../src/cli/css-bundle.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-css-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const put = (file: string, text: string | Uint8Array) => {
  mkdirSync(join(dir, file, '..'), { recursive: true })
  writeFileSync(join(dir, file), text)
  return join(dir, file)
}

describe('bundleCss', () => {
  test('modern syntax is kept as written', () => {
    const css =
      '.a {\n  color: light-dark(#000, #fff);\n  & :is(b, i) { color: oklch(50% 0.1 200) }\n}\n'
    expect(bundleCss([put('modern.css', css)], true).css).toBe(
      '.a{color:light-dark(#000,#fff);& :is(b,i){color:oklch(50% 0.1 200)}}',
    )
  })

  test('a list of languages is written out, as Chrome knows one in `:lang()` only', () => {
    const all = [
      [':root:lang(th, my) p{}', ':root:is(:lang(th),:lang(my)) p{}'],
      [
        '.x:not(:LANG("*-Latn", /* a, b */ en-GB , \\*-Arab))::before{content:":lang(a, b)"}',
        '.x:not(:is(:lang("*-Latn"),:lang(en-GB),:lang(\\*-Arab)))::before{content:":lang(a, b)"}',
      ],
      ['a:lang(th){}', 'a:lang(th){}'],
      ['a\\:lang(a,b){}', 'a\\:lang(a,b){}'],
      ['a:lang(th,){}', 'a:lang(th,){}'],
    ]
    for (const [css = '', out = ''] of all)
      expect(bundleCss([put('lang.css', css)], true).css).toBe(out)
    // In an imported sheet, inside a block, and from a sheet that Bun lowers.
    put('parts/lang.css', '@media print{a:lang(th,my){color:red}}')
    const entry = put('lang-entry.css', '@import "./parts/lang.css";')
    expect(bundleCss([entry], true).css).toBe('@media print{a:is(:lang(th),:lang(my)){color:red}}')
  })

  test('imports are inlined once, in their layer, supports and media conditions', () => {
    put('parts/base.css', '.base{color:red}')
    put('parts/wide.css', '.wide{color:blue}')
    put('parts/grid.css', '.grid{display:grid}')
    const entry = put(
      'entry.css',
      [
        '@charset "utf-8";',
        '/* a comment before the imports */',
        '@import "./parts/base.css" layer(app.base);',
        "@import url('./parts/wide.css') screen and (width > 40rem);",
        '@import "./parts/grid.css" layer supports(display: grid);',
        '@import "./parts/base.css";',
        '.own{color:green}',
      ].join('\n'),
    )
    const { css, inputs } = bundleCss([entry], true)
    expect(css).toBe(
      '@layer app.base{.base{color:red}}' +
        '@media screen and (width > 40rem){.wide{color:blue}}' +
        '@supports (display:grid){@layer{.grid{display:grid}}}' +
        '.base{color:red}.own{color:green}',
    )
    expect(inputs).toHaveLength(4)
  })

  test('layer order statements can precede and separate local imports in nested sheets', () => {
    put('ordered/base.css', '.base{color:red}')
    put('ordered/local.css', '@import url(./base.css) layer(base);.local{color:blue}')
    put('ordered/high.css', '.high{color:green}')
    const entry = put(
      'ordered.css',
      '@layer base,theme;@import "./ordered/local.css" layer(theme);@layer high;@import "./ordered/high.css" layer(high);',
    )
    const { css, inputs } = bundleCss([entry], true)
    expect(css).toBe(
      '@layer base,theme;@layer theme{@layer base{.base{color:red}}.local{color:blue}}@layer high;@layer high{.high{color:green}}',
    )
    expect(inputs).toHaveLength(4)
  })

  test('unquoted remote imports stay untouched and import examples in rule strings stay text', () => {
    const css = `@import url(https://example.com/external.css);\na::before{content:'@import "./absent.css";'}`
    expect(bundleCss([put('import-text.css', css)], false).css).toBe(css)
  })

  test('a url() asset is read beside the sheet that names it; other urls stay', () => {
    put('fonts/x.woff2', new Uint8Array([1, 2, 3]))
    put('fonts/face.css', '@font-face{font-family:X;src:url(./x.woff2)format("woff2")}')
    const entry = put(
      'with-font.css',
      '@import "./fonts/face.css";\n.a{background:url(/img.png)}.b{background:url("data:image/png;base64,AA==")}.c{mask:url(#m)}',
    )
    const { css, inputs } = bundleCss([entry], true)
    expect(inputs).toContain(join(dir, 'fonts/x.woff2'))
    expect(css).toContain('src:url(data:font/woff2;base64,AQID)format("woff2")')
    expect(css).toContain('.a{background:url(/img.png)}')
    expect(css).toContain('.b{background:url("data:image/png;base64,AA==")}')
    expect(css).toContain('.c{mask:url(#m)}')
  })

  test('without minify the text is joined as it is', () => {
    const file = put('plain.css', '.a {\n  color: red;\n}\n')
    expect(bundleCss([file], false).css).toBe('.a {\n  color: red;\n}\n')
  })
})

describe('minifyCss', () => {
  test('keeps the spaces that mean something, and strings as they are', () => {
    expect(
      minifyCss('a :hover , b > c { width: calc(1px + 2px) ; content: "  x  /* y */ " ; }'),
    ).toBe('a :hover,b > c{width:calc(1px + 2px);content:"  x  /* y */ "}')
    expect(minifyCss('.a /* one */ .b { color: red }')).toBe('.a .b{color:red}')
  })
})

test('minification keeps escapes and opaque embedded bytes intact across comments and rules', () => {
  const url = `url(data:font/woff2;base64,${'aZ09+/'.repeat(50000)})`
  const text = `@font-face { src: ${url}; /* font */ } .a { content: " } /*"; }`
  expect(minifyCss(text)).toBe(`@font-face{src:${url}}.a{content:" } /*"}`)
  expect(minifyCss(String.raw`.a\; { --x: \;; } .b { --y: \; }`)).toBe(
    String.raw`.a\;{--x:\;}.b{--y:\;}`,
  )
})

test('external imports share the header with layer order and keep conditions across entries', () => {
  put('spare.css', '.extra{color:green}')
  put('printer.css', '@import "spare.css" print;@import "spare.css" screen;')
  const sheet = put(
    'remote.css',
    '@layer base,theme;@import "https://example.com/theme.css" layer(theme) print;@import url("//example.net/font.css");@import "printer.css";',
  )
  const { css } = bundleCss([put('first.css', '.first{display:flex}'), sheet], true)
  expect(
    css.startsWith(
      '@layer base,theme;@import "https://example.com/theme.css" layer(theme) print;@import url("//example.net/font.css");',
    ),
  ).toBe(true)
  expect(css).toContain('@media print{.extra{color:green}}@media screen{.extra{color:green}}')
})

test('fragments survive asset extraction and image-set resolves only image candidates', () => {
  put('sprite.svg', '<svg></svg>')
  put('sample.png', new Uint8Array([10]))
  const entry = put(
    'asset.css',
    `.a{mask:url(sprite.svg#stamp);background:image-set("sample.png" type("image/png") 1x,url(sample.png) 2x);content:"url(missing.png)"}`,
  )
  const { css, inputs } = bundleCss([entry], true)
  const moved = extractDataUrls(css, dir, '/assets/', 0)
  expect(moved).toMatch(/url\(\/assets\/a-[a-z0-9]+\.svg#stamp\)/)
  expect(moved.match(/\.png\)/g)).toHaveLength(3)
  expect(moved).toContain('type("image/png")')
  expect(moved).toContain('content:"url(missing.png)"')
  expect(inputs).toHaveLength(3)
})

test('comments, escaped newlines and opaque url contents preserve token boundaries', () => {
  const css =
    'a{margin:1px/**/2px;content:"first\\\nline" "one , two";background:url(https://example.com/*/a.png)}'
  expect(minifyCss(css)).toBe(css)
})
