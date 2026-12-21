import { afterAll, describe, expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
        '.own{color:green}',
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
