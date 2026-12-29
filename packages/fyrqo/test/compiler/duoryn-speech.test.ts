/**
 * Messages, plurals and links in a server in Duoryn (`compiler/duoryn/speech.ts`): what the text that the extraction writes
 * becomes, and what stays JavaScript. `e2e/duoryn-languages.test.ts` asks the real program and Bun for the same pages.
 */
import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { tableOf } from '../../src/compiler/duoryn/names.ts'
import { duorynServer } from '../../src/compiler/duoryn/serve.ts'
import { typedApp } from '../cli/fixtures/app.ts'
import { speech } from '../cli/fixtures/speech.ts'

const { root, remove } = typedApp()
afterAll(remove)

/** The program's text for one page, or why it stays JavaScript. */
async function page(body: string, before = ''): Promise<string> {
  const file = join(root, 'page.tsx')
  const text = `import { l, m, t } from 'fyrqo:speech'\nimport { locale, plural, select } from 'fyrqo/i18n'\n${before}\nexport default function Page({ url }: { url: URL }) { const q = url.searchParams.get('q') ?? ''\nreturn ${body} }`
  const made = await duorynServer(
    root,
    new Map(),
    async () => [],
    {
      files: new Map([[file, { kind: 'page' as const, loader: false, head: false, text }]]),
      routes: [{ page: file, layouts: [] }],
      urls: () => '/_fyrqo/page.js',
    },
    { speech },
  )
  return made.stays[0]?.reason ?? made.code
}

test('a text is chosen by the language of the request, from data that is read once', async () => {
  const forms: Record<string, [body: string, ...has: string[]]> = {
    'a text': ['<p>{m(0, "Hello")}</p>', '"Hello\\u0001Hola".split("\\u0001")', '[_lang]'],
    'an attribute': ['<p title={t(3, "a \\\\{b\\\\} & c")} />', 'a {b} & c'],
    'values and elements': [
      '<p>{m(1, "<0>{n}</0> points", { n: q }, [(c) => <b>{c}</b>])}</p>',
      'js_pieces_by(',
      '999:\\u00030:\\u00031000:',
    ],
    'a plural': [
      '<p>{plural(q.length, { one: "# thing", other: "# things" }, 2)}</p>',
      'js_forms_by(',
    ],
    'the language': ['<p lang={locale()} />', '"en\\u0001es"'],
    'a link that is written out': ['<a href={l("/x")}>x</a>', '"/x\\u0001/es/x"'],
    'a link that is worked out': ['<a href={l("/x/" + q)}>x</a>', 'linkIn(LANGUAGES, '],
  }
  for (const [what, [body, ...has]] of Object.entries(forms)) {
    const code = await page(body)
    for (const part of has) expect(code, what).toContain(part)
  }
})

test('one text for all languages is there once', async () => {
  const code = await page('<p>{m(9, "Same")}</p>')
  expect(code).toContain('Same')
  expect(code).not.toContain('Same\\u0001')
})

test('a choice whose forms are not written out stays JavaScript', async () => {
  expect(
    await page('<p>{select(q, Object.fromEntries([["other", q]]) as { other: string })}</p>'),
  ).toContain('Write the forms where they are used')
})

test('a constant that takes a text apart would keep its first language', async () => {
  const code = await page('<p>{HERE}</p>', 'const HERE = locale().toUpperCase()')
  expect(code).toContain('`HERE` is worked out once in JavaScript, in the language of the code.')
})

test('a table is one text, or a list when a text has a mark of ours', () => {
  expect(tableOf(['a', 'b'])).toBe('"a\\u0001b".split("\\u0001")')
  expect(tableOf(['a', 'b\u0001'])).toBe('["a", "b\\u0001"]')
  expect(tableOf([])).toBe('emptyList<Text>()')
})
