// `plural()` with other values in its forms, from the source to the page; and the texts that nobody searches for.
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { loadConfig } from '../../src/cli/config.ts'
import { i18nCommand } from '../../src/cli/i18n/command.ts'
import { buildApp, linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
const warn = spyOn(console, 'warn').mockImplementation(() => {})
beforeAll(() => warn.mockClear())
afterAll(() => {
  warn.mockRestore()
  remove()
})

const app = (files: Record<string, string>) =>
  linkFyrqo(
    create({
      'fyrqo.config.ts':
        "export default { i18n: { source: 'en', locales: ['en', 'es'], scripts: ['src/lib/texts.ts'] } }",
      ...files,
    }),
  )

test('a sentence with a count and another value is translated, and its text is text', async () => {
  const root = app({
    'src/routes/+page.tsx': `import { plural } from 'fyrqo/i18n'
export default function Page() {
  const folder = 'C# <0>'
  return <main>
    <p>{plural(3, { one: \`# file in \${folder}\`, other: \`# files in \${folder}\` })}</p>
    <p>{plural(2, { one: '# point', other: '# points <5 km {a} \\\\ <0>x</0>' })}</p>
  </main>
}`,
  })
  const config = await loadConfig(root, 'production')
  const run = (...args: string[]) => i18nCommand(config, args, () => {})
  await run('extract')
  // Not one of the two is counted as translated before it is.
  await expect(run('check', '--min', '100')).rejects.toThrow('es 0% < 100%')
  const file = join(root, 'src/locales/es.po')
  const translations: Record<string, string[]> = {
    '# file in {folder}': ['# archivo en {folder}', '', 'En {folder}: # archivos'],
    '# point': ['# punto', '', '# puntos'],
  }
  const entries = readFileSync(file, 'utf8').split('\n\n')
  for (const [msgid, forms] of Object.entries(translations)) {
    const at = entries.findIndex((entry) => entry.includes(`msgid "${msgid}"\nmsgid_plural `))
    const [head = ''] = (entries[at] ?? '').split('msgstr[0] ""')
    entries[at] = head + forms.map((form, i) => `msgstr[${i}] "${form || forms.at(-1)}"`).join('\n')
  }
  writeFileSync(file, `${entries.join('\n\n').trimEnd()}\n`)
  await run('check', '--min', '100')
  const { serverEntry } = await buildApp(root)
  const { handler }: { handler: (r: Request) => Promise<Response> } = await import(serverEntry)
  const texts = async (path: string) => {
    const html = await (await handler(new Request(`https://a.dev${path}`))).text()
    return [...html.matchAll(/<p>(.*?)<\/p>/g)].map((p) => p[1])
  }
  expect(await texts('/')).toEqual([
    '3 files in C# &lt;0&gt;',
    '2 points &lt;5 km {a} \\ &lt;0&gt;x&lt;/0&gt;',
  ])
  expect(await texts('/es')).toEqual(['En C# &lt;0&gt;: 3 archivos', '2 puntos'])
})

test('texts that are not searched for are named once, and by `inspect`', async () => {
  const root = app({
    'src/routes/+page.tsx': `import { plural } from 'fyrqo/i18n'
const FORMS = { one: '# file', other: '# files' }
export default () => <p>
  {plural(3, FORMS)}
</p>`,
    'src/lib/labels.ts': `import { message } from 'fyrqo/i18n'

export const label = message('Open the menu')`,
    'src/lib/count.ts': `import { plural } from 'fyrqo/i18n'
export const rows = (n: number) => plural(n, { one: '# row', other: '# rows' })`,
    'src/lib/marked.ts': `export const open = () => /* @i18n */ 'Open'`,
    // Searched, ignored on purpose, a test, and one that only imports.
    'src/lib/texts.ts': `import { message } from 'fyrqo/i18n'
export const title = message('A title')`,
    'src/lib/plain.ts': `// @i18n-ignore-file
import { message } from 'fyrqo/i18n'
export const code = message('Code')`,
    'src/lib/labels.test.ts': `import { message } from 'fyrqo/i18n'
export const label = message('Only in a test')`,
    'src/lib/current.ts': `import { locale } from 'fyrqo/i18n'
export const isSpanish = () => locale() === 'es'`,
  })
  const config = await loadConfig(root, 'production')
  const lines: string[] = []
  const run = (...args: string[]) => i18nCommand(config, args, (line) => lines.push(line))
  await run('extract')
  await run('status')
  const said = warn.mock.calls.map(String).filter((line) => line.includes('i18n: src/'))
  const outside = 'the texts of this file are not translated.'
  expect(said.map((line) => line.slice(0, line.indexOf('.', line.indexOf(': ', 20)) + 1))).toEqual([
    `[fyrqo] i18n: src/lib/count.ts:2: ${outside}`,
    `[fyrqo] i18n: src/lib/labels.ts:3: ${outside}`,
    `[fyrqo] i18n: src/lib/marked.ts:1: ${outside}`,
    '[fyrqo] i18n: src/routes/+page.tsx:4: `plural()` is not translated here.',
  ])
  lines.length = 0
  await run('inspect', 'Open the menu')
  expect(lines.join()).toContain(`src/lib/labels.ts:3 skipped — ${outside}`)
})
