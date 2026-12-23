/** Sheets are joined to one, so a mistake in one of them must not reach the next. */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { join } from 'node:path'
import { bundleCss, transpileCss } from '../../src/cli/css-bundle.ts'
import { buildError, projects } from './fixtures/app.ts'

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

  test('a sheet in `public/` stays an import, and one the browser skips is named', async () => {
    const root = app({ 'src/card.css': '.card { padding: 1px }\n@import "./late.css";' })
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    try {
      expect(await buildError(root)).toBe('')
      expect(warn.mock.calls.join('\n')).toContain('src/card.css:2: browsers skip an @import that')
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
