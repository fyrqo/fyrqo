import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Glob } from 'bun'
import { buildApp } from '../../src/cli/build-command.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const FRENCH: Record<string, string> = {
  'First steps': 'Premiers pas',
  'Go \\{far}': 'Allez \\{loin}',
  'menu\u0004Open': 'Ouvrir',
}
/** An app whose texts are in a JSON file. */
const app = (page: string, more: Record<string, string> = {}, content = true) => ({
  'fyrqo.config.ts': `export default { portable: false, i18n: { source: 'en', locales: ['en', 'fr'], routing: 'prefix', dir: 'locales'${
    content
      ? ", content: [{ include: 'src/cards/*.json', fields: ['title'], extract: (source) => JSON.parse(source).map(({ title, context }) => ({ field: 'title', text: title, line: 1, ...(context ? { context } : {}) })) }]"
      : ''
  } } }\n`,
  'src/cards/list.json': JSON.stringify([
    { title: 'First steps' },
    { title: 'Go {far}' },
    { title: 'Open', context: 'menu' },
    { title: '2026' },
  ]),
  'locales/fr.po': `msgid ""\nmsgstr ""\n"Language: fr\\n"\n"Plural-Forms: nplurals=3; plural=n >= 0 && n <= 1 ? 0 : n != 0 && n % 1000000 == 0 ? 1 : 2;\\n"\n\n${Object.entries(
    FRENCH,
  )
    .map(([key, text]) => {
      const [id = '', context] = key.split('\u0004').reverse()
      const po = (s: string) => JSON.stringify(s)
      return `${context ? `msgctxt ${po(context)}\n` : ''}msgid ${po(id)}\nmsgstr ${po(text)}\n`
    })
    .join('\n')}`,
  'src/routes/+page.tsx': page,
  ...more,
})

/** Builds it: a page's file, everything the browser gets, and what the build says of the texts. */
async function built(files: Record<string, string>) {
  const root = create(files)
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  try {
    await buildApp(await loadConfig(root, 'production'), { sbom: false, version: '1.0.0' })
    const client = join(root, 'dist/client')
    return {
      page: (file: string) => readFileSync(join(client, file), 'utf8'),
      scripts: [...new Glob('**/*.js').scanSync({ cwd: client })]
        .map((f) => readFileSync(join(client, f), 'utf8'))
        .join('\n'),
      said: warn.mock.calls.map((c) => String(c[0]).trim()).filter((m) => m.includes(' i18n: "')),
    }
  } finally {
    warn.mockRestore()
  }
}

const HEAD = `import { message, resolveMessage } from 'fyrqo/i18n'
import cards from '../cards/list.json'
export const prerender = true
`

describe('texts of the documents in `i18n.content`', () => {
  test('a prerendered page has them in its language: head, loader and body, without a catalog of the app', async () => {
    const { page, said } = await built(
      app(
        `${HEAD}import { titles } from '../titles.ts'
export const head = () => ({ title: resolveMessage(message(cards[0].title)) })
export const loader = () => ({ titles: titles() })
export default function Page(props) {
  return <main><h1>{resolveMessage(message(cards[1].title))}</h1><b>{resolveMessage(message(cards[2].title, cards[2].context))}</b><i>{props.data.titles.join()}</i></main>
}
`,
        {
          'src/titles.ts': `import { message, resolveMessage } from 'fyrqo/i18n'
import cards from './cards/list.json'
export const titles = () => [cards[0], cards[3]].map((c) => resolveMessage(message(c.title)))
`,
        },
      ),
    )
    const shown = (html: string) =>
      [...html.matchAll(/<(title|h1|b|i)>(.*?)<\/\1>/g)].map(([, , text]) => text)
    expect(shown(page('en.html'))).toEqual(['First steps', 'Go {far}', 'Open', 'First steps,2026'])
    expect(shown(page('fr.html'))).toEqual([
      'Premiers pas',
      'Allez {loin}',
      'Ouvrir',
      'Premiers pas,2026',
    ])
    expect(said).toEqual([])
  })

  test('a value without a catalog entry is named once, also when only its context is missing', async () => {
    const { page, said } = await built(
      app(`${HEAD}export default function Page() {
  return <main>{['Elsewhere', cards[2].title].map((s) => <b>{resolveMessage(message(s))}</b>)}</main>
}
`),
    )
    expect(page('fr.html')).toContain('<b>Elsewhere</b><b>Open</b>')
    expect(said.map((s) => s.slice(0, s.indexOf('.')))).toEqual([
      '[fyrqo] i18n: "Elsewhere" has no catalog entry and stays as it is',
      '[fyrqo] i18n: "Open" has no catalog entry and stays as it is',
    ])
  })

  test('a value with line breaks is named on one line', async () => {
    const { said } = await built(
      app(`${HEAD}export default function Page() {
  return <p>{resolveMessage(message('Two\\nlines\\u001b here'.slice(0)))}</p>
}
`),
    )
    expect(said.map((s) => s.slice(0, s.indexOf('.')))).toEqual([
      '[fyrqo] i18n: "Two\\nlines\\u001b here" has no catalog entry and stays as it is',
    ])
  })

  test('the browser gets no catalog of them, and a lookup in an island is named', async () => {
    const { page, scripts, said } = await built(
      app(
        `${HEAD}import { Card } from '../Card.tsx'
export default function Page() { return <main><Card client:load title={cards[0].title} /></main> }
`,
        {
          'src/Card.tsx': `import { signal } from 'fyrqo'
import { message, resolveMessage } from 'fyrqo/i18n'
export function Card(props) {
  const n = signal(0)
  return <button onClick={() => { n.value++ }}>{resolveMessage(message(props.title))} {n.value}</button>
}
`,
        },
      ),
    )
    expect(page('fr.html')).toContain('Premiers pas')
    expect(scripts).not.toMatch(/Premiers pas|Go \{far|i18n\.content/)
    expect(said).toHaveLength(1)
    expect(said[0]).toContain('"First steps" is looked up in an island.')
  })

  test('without `i18n.content`, or for a text put together in code, `message()` needs a literal', async () => {
    const page = (value: string) =>
      `${HEAD}export default function Page() { return <p>{resolveMessage(message(${value}))}</p> }\n`
    const why = 'message() needs literal text and optional literal context. For the texts of a JSON'
    await expect(built(app(page('cards[0].title'), {}, false))).rejects.toThrow(why)
    // biome-ignore lint/suspicious/noTemplateCurlyInString: the page's code
    await expect(built(app(page('`Card ${cards.length}`')))).rejects.toThrow(why)
    await expect(built(app(page("'Card ' + cards.length")))).rejects.toThrow(why)
  })
})
