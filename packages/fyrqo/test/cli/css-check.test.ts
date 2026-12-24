/** Sheets are joined to one, so a mistake in one of them must not reach the next. */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { bundleCss, transpileCss } from '../../src/cli/css-bundle.ts'
import { buildApp, buildError, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** The message of a mistake in `css`, without the folder of its file. */
function mistake(css: string): string {
  const root = create({ 'a.css': css, 'b.css': '.b{color:red}' })
  try {
    bundleCss([join(root, 'a.css'), join(root, 'b.css')], true)
    return ''
  } catch (e) {
    return e instanceof Error ? e.message.replace(/^.*(?=a\.css)/, '') : String(e)
  }
}
const LOST = 'The styles after it would be lost, in other files too.'

test.each([
  ['@media (min-width: 40rem) {\n  .card { padding: 1px }\n', 'a.css:1: "{" has no "}"'],
  ['.a { color: red }\n.b {\n  color: blue;\n  .c { color: green }\n', 'a.css:2: "{" has no "}"'],
  ['.a { color: red }\n}\n.b { color: blue }', 'a.css:2: "}" ends no block'],
  ['.a { width: calc(1px + 2px }\n.b { color: blue }', 'a.css:1: "(" has no ")"'],
  ['.a { background: url(a.png }', 'a.css:1: "(" has no ")"'],
  ['.a[data-b { color: red }', 'a.css:1: "[" has no "]"'],
  ['.a { color: red }\n/* the rest', 'a.css:2: this comment has no "*/"'],
  ['.a { color: red }\n/*/', 'a.css:2: this comment has no "*/"'],
  [".a::before { content: 'x", 'a.css:1: this text has no quote at its end'],
])('%j', (css, message) => {
  expect(mistake(css)).toBe(`${message}. ${LOST}`)
})

test.each([
  '.a::before { content: "}"; } /* } */',
  '.\\[\\&\\>a\\]\\:x\\{ { color: red }',
  '.a { background: url(data:image/svg+xml,{}\\)}) }',
  '.a { background: url( "a}.svg" ) }'.replace('a}', '/a}'),
  '@supports (--a: {}) { .a { --b: ({ x: 1 }) } }',
  // A line break ends this text, and its declaration with it. The rest of the sheet is as it was.
  '.a { content: "x\n; color: red } .b { color: blue }',
  '@import"https://example.com/a.css";@media print{.a{color:red}}',
  '',
])('nothing to say about %j', (css) => {
  expect(mistake(css)).toBe('')
})

/** The two sheets as one, and what is said about them. The first is of a package. */
function withPackage(css: string): { css: string; said: string } {
  const root = create({ 'node_modules/old/a.css': css, 'b.css': '.b{color:red}' })
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const files = [join(root, 'node_modules/old/a.css'), join(root, 'b.css')]
    const joined = bundleCss(files, true).css
    return { css: joined, said: warn.mock.calls.join('\n').replace(/\S*(?=node_modules)/g, '') }
  } finally {
    warn.mockRestore()
  }
}

test.each([
  [
    '.a { order: 1 }\n@media print {\n  .c { order: 2 ',
    '.a{order:1}@media print{.c{order:2}}',
    '3: "{" has no "}"',
  ],
  [
    '.a { width: calc(1px }\n.c { order: 2 }',
    '.a{width:calc(1px}.c{order:2})}',
    '1: "(" has no ")"',
  ],
  ['.a:not(.c', '.a:not(.c){}', '1: "(" has no ")"'],
  // In a browser the rule after it is lost, and no other.
  ['.a { order: 1 } } .c { order: 2 }', '.a{order:1}) .c{order:2}', '1: "}" ends no block'],
  ['.a { order: 1 }\n}', '.a{order:1}){}', '2: "}" ends no block'],
  ['.a { order: 1 } /* the rest', '.a{order:1}', '1: this comment has no "*/"'],
  ['.a { content: "x', '.a{content:"x"}', '1: this text has no quote at its end'],
])("a package's mistake stays in its file: %j", (css, closed, message) => {
  const found = withPackage(css)
  expect(found.css).toBe(`${closed}.b{color:red}`)
  expect(found.said).toStartWith(
    `[fyrqo] node_modules/old/a.css:${message}. The styles after it in`,
  )
})

test.each([
  ['@layer base, page', '@layer base,page;'],
  ['.a { order: 1 };', '.a{order:1};{}'],
  ['.a { order: 1 }\n// the end', '.a{order:1}// the end{}'],
  ['.a { order: 1 } .c \\', '.a{order:1}.c{}'],
  ['.a { order: 1 } \\\n', '.a{order:1}\\\n{}'],
])('the end of the file ends the last statement: %j', (css, closed) => {
  expect(withPackage(css)).toEqual({ css: `${closed}.b{color:red}`, said: '' })
  const root = create({ 'a.css': css, 'b.css': '.b{color:red}' })
  const own = [join(root, 'a.css'), join(root, 'b.css')]
  expect(bundleCss(own, true).css).toBe(`${closed}.b{color:red}`)
})

describe('in a build', () => {
  const app = (files: Record<string, string>) =>
    create({
      'src/routes/+page.tsx': `import '../card.css'\nimport '../nav.css'\nexport default () => <p>x</p>`,
      'src/card.css': '.card { padding: 1px }',
      'src/nav.css': '.nav { display: flex }',
      ...files,
    })

  test('the file and the line stop it, with every way to bundle', async () => {
    const broken = { 'src/card.css': '.a { color: red }\n@media print {\n  .card { padding: 1px }' }
    expect(await buildError(app(broken))).toMatch(
      /^CSS build failed:\n {2}\S*src\/card\.css:2: "\{" has no "}"/,
    )
    const root = app({
      ...broken,
      'fyrqo.config.ts': 'export default { css: { transpile: true } }',
    })
    expect(await buildError(root)).toContain('src/card.css:2: "{" has no "}"')
  })

  test("a package's sheet does not stop it", async () => {
    const files = {
      'node_modules/old/package.json': '{ "name": "old", "version": "1.0.0" }',
      'node_modules/old/old.css': '.old { order: 1 }\n@media print {\n  .old { order: 2 }',
      'src/routes/+page.tsx': `import 'old/old.css'\nimport '../nav.css'\nexport default () => <p>x</p>`,
    }
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      for (const css of ['{}', '{ transpile: true }']) {
        const root = app({ ...files, 'fyrqo.config.ts': `export default { css: ${css} }` })
        const { clientDir } = await buildApp(root)
        expect(readFileSync(join(clientDir, '../server/manifest.json'), 'utf8')).toContain(
          '.old{order:1}@media print{.old{order:2}}.nav{display:flex}',
        )
      }
      expect(warn.mock.calls.join('\n')).toContain(
        'old.css:2: "{" has no "}". The styles after it in',
      )
    } finally {
      warn.mockRestore()
    }
  })

  test('a sheet in `public/` stays an import, and one the browser skips is named', async () => {
    const root = app({
      'src/card.css': '.card { padding: 1px }\n@import "./late.css";',
      'src/nav.css': '@import nav.css;',
    })
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await buildError(root)).toBe('')
      const said = warn.mock.calls.join('\n')
      expect(said).toContain(
        'src/card.css:2: browsers skip an @import that comes after other rules.',
      )
      expect(said).toContain(
        'src/nav.css:1: browsers skip this @import. Put quotes around its path.',
      )
    } finally {
      warn.mockRestore()
    }
    const sheets = create({
      'a.css': '@import"/fonts/site.css"screen;@import "./b.css";.a{mask:url(/a.svg)}',
      'b.css': '@import url(/fonts/other.css);.b{order:1}',
    })
    const entry = join(sheets, 'a.css')
    expect(bundleCss([entry], true).css).toBe(
      '@import"/fonts/site.css"screen;@import url(/fonts/other.css);.b{order:1}.a{mask:url(/a.svg)}',
    )
    const lowered = await transpileCss([entry], join(sheets, 'out'), join(sheets, 'work'), true)
    expect(lowered.css).toStartWith('@import "/fonts/site.css" screen;')
    expect(lowered.css).toContain('url(/a.svg)')
  })
})
