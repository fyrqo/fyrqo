// `fyrqo i18n translate`, `import`, `review` and `approve`: what a provider's answer must keep, what is saved of it, and
// what a run pays for. The provider is a function here: nothing leaves the machine.
import { afterAll, describe, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { type I18nConfig, loadConfig, resolveI18n } from '../../src/cli/config.ts'
import { developmentDrafts } from '../../src/cli/i18n/background.ts'
import { i18nCommand } from '../../src/cli/i18n/command.ts'
import { catalogFile, extract, readCatalog, syncCatalogs } from '../../src/cli/i18n/index.ts'
import { translationStore } from '../../src/i18n/index.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

type Ai = NonNullable<I18nConfig['ai']>

const page = (...texts: string[]) => `export default (props: { name: string }) => <main>
${texts.map((text) => `  <p>${text}</p>`).join('\n')}
</main>`

/** An app whose page has these texts, and what a provider that gives each its `answer` was asked for. */
async function app(
  texts: string[],
  answer: (text: string, request: number) => string | undefined,
  settings: Partial<Ai> = {},
) {
  const root = create({ 'src/routes/+page.tsx': page(...texts) })
  const sent: string[][] = []
  const provider: Ai['provider'] = async ({ messages }) => {
    const request = sent.push(messages.map((m) => m.id))
    return { translations: messages.map((m) => answer(m.id, request) ?? `${m.id} (es)`) }
  }
  const ai = { include: ['src/**'], provider, ...settings }
  const i18n = resolveI18n(root, { source: 'en', locales: ['en', 'es'], ai })
  const config = { ...(await loadConfig(root)), i18n }
  /** What `fyrqo dev` does after a save of the page. */
  const save = (...texts: string[]) => {
    writeFileSync(join(root, 'src/routes/+page.tsx'), page(...texts))
    syncCatalogs(i18n, extract(config, i18n).messages)
  }
  syncCatalogs(i18n, extract(config, i18n).messages)
  const run = async (...args: string[]) => {
    const lines: string[] = []
    await i18nCommand(config, [...args, '--locale', 'es'], (line) => lines.push(line))
    return lines.join('\n')
  }
  const saved = () =>
    Object.fromEntries(
      readCatalog(i18n, 'es').entries.flatMap((e) =>
        e.msgstr.some(Boolean) ? [[e.msgid, [e.msgstr.join(' / '), ...e.flags].join(', ')]] : [],
      ),
    )
  return { root, i18n, config, sent, run, save, saved }
}

describe('the glossary', () => {
  test('holds for whole words, in scripts without spaces too', async () => {
    const right: Record<string, string> = {
      Profile: 'Perfil',
      'Upgrade to Pro': 'Pásate a Pro',
      升级到Pro版: 'Pásate a Pro',
      'Sign in with Google': 'Entra con Google',
    }
    const { run, saved } = await app(Object.keys(right), (text) => right[text], {
      glossary: { Pro: false, Go: false },
    })
    await run('translate')
    expect(Object.keys(saved()).sort()).toEqual(Object.keys(right).sort())
    await run('approve', '--key', 'Profile')
    expect(saved().Profile).toBe('Perfil')
  })
  test('a word ends at an apostrophe or a dot too, and is read without tags and slots', async () => {
    const cases: [string, string, NonNullable<Ai['glossary']>, string[]][] = [
      ["Fyrqo's apps", 'Sus aplicaciones', { Fyrqo: false }, ['"Fyrqo" stays as it is']],
      ['More on Fyrqo.com', 'Más en la web', { Fyrqo: false }, ['"Fyrqo" stays as it is']],
      // The letter and its accent are two characters here.
      ['Cafe\u0301 menu', 'Carta', { Café: false }, ['"Café" stays as it is']],
      ['On <b>Fyrqo</b> Cloud', 'En <0>Fyrqo</0> Cloud', { 'Fyrqo Cloud': false }, []],
      ['Hello {props.name}', 'Hola {name}', { name: 'nombre' }, []],
    ]
    for (const [text, answer, glossary, hints] of cases) {
      const { run } = await app([text], () => answer, { glossary, retries: 0 })
      const said = await run('translate').then(
        () => run('review'),
        (error: Error) => error.message,
      )
      expect([text, ...Array.from(said.matchAll(/glossary: (.+?)\)?$/gm), (m) => m[1])]).toEqual([
        text,
        ...hints,
      ])
    }
  })
  test('a word that stays must be there; one with a translation is named in the review', async () => {
    const words: Record<string, string> = {
      'Your invoice': 'Tu factura',
      'The invoices': 'Las cuentas',
      'No invoice yet': 'Sin recibo',
    }
    const { run, saved } = await app(Object.keys(words), (text) => words[text], {
      glossary: { invoice: 'Factura' },
    })
    await run('translate')
    const review = await run('review')
    expect(review).toMatch(/Sin recibo\n {2}glossary: "invoice" is "Factura"$/)
    expect(review.split('glossary:')).toHaveLength(2)
    // A person decides: the hint stops nobody.
    await run('approve', '--all')
    expect(saved()['No invoice yet']).toBe('Sin recibo')
    const plan = await app(['Upgrade to Pro'], () => 'Pásate al plan', { glossary: { Pro: false } })
    await expect(plan.run('translate')).rejects.toThrow('glossary: "Pro" stays as it is')
  })
})

describe('an answer that cannot be used', () => {
  const texts = ['Home', 'Hello {props.name}', 'Profile', 'Settings', 'Help', 'Sign out']
  const wrong = (text: string) => (text.includes('{name}') ? 'Hola' : undefined)
  const message = `es: 1 message got no valid translation:
  src/routes/+page.tsx:3 "Hello {name}" (slots or markup)`

  test('costs no other message its translation, and is asked for again alone', async () => {
    const { run, sent, saved } = await app(texts, wrong, { batch: { maxMessages: 3 } })
    await expect(run('translate')).rejects.toThrow(message)
    expect(sent).toEqual([
      ['Home', 'Hello {name}', 'Profile'],
      ['Settings', 'Help', 'Sign out'],
      ['Hello {name}'],
    ])
    expect(Object.keys(saved())).toHaveLength(5)
    // The next run pays for that message only.
    await expect(run('translate')).rejects.toThrow(message)
    expect(sent.slice(3)).toEqual([['Hello {name}'], ['Hello {name}']])
  })
  test('is asked for as long as that helps, and no more often than `retries`', async () => {
    const answers = (text: string, request: number) =>
      text === 'Home' || request > Number(text.slice(-1)) ? undefined : ' '
    const three = ['Home', 'Text 1', 'Text 2', 'Text 3']
    const all = await app(three, answers)
    await all.run('translate')
    expect(all.sent.map((texts) => texts.length)).toEqual([4, 3, 2, 1])
    const once = await app(three, answers, { retries: 1 })
    await expect(once.run('translate')).rejects.toThrow('es: 2 messages got no valid translation')
    expect(once.sent.map((texts) => texts.length)).toEqual([4, 3])
    const none = await app(three, answers, { retries: 0 })
    await expect(none.run('translate')).rejects.toThrow('es: 3 messages')
    expect(none.sent).toHaveLength(1)
  })
  test('stays in the queue, and the others are staged', async () => {
    const kv = new Map<string, unknown>()
    const keys = ['Home', 'Hello {name}', 'Profile']
    const store = translationStore({
      namespace: 'test',
      keys: { es: keys },
      kv: {
        get: async (key) => kv.get(key) ?? null,
        set: async (key, value) => void kv.set(key, value),
      },
    })
    for (const key of keys) await store.queue.request('es', key)
    const { run } = await app(texts, wrong, { store })
    await expect(run('translate', '--queued')).rejects.toThrow(message)
    expect((await store.pending('es')).sort()).toEqual(['Home', 'Profile'])
    expect(await store.queue.waiting('es')).toEqual(['Hello {name}'])
  })
  test('is named with the others of its file by an import, which saves the right ones', async () => {
    const { root, run, saved } = await app(texts, wrong)
    const file = { locale: 'es', messages: { Home: 'Inicio', 'Hello {name}': 'Hola', Help: '' } }
    writeFileSync(join(root, 'es.json'), JSON.stringify(file))
    await expect(run('import', '--file', 'es.json')).rejects.toThrow(
      `${message.replace('1 message', '2 messages')}
  src/routes/+page.tsx:6 "Help" (empty or non-text value)
Correct them and import them again.`,
    )
    expect(saved()).toEqual({ Home: 'Inicio, ai' })
  })
  test('of another length than the request: smaller requests follow, and the dev server does not pay again', async () => {
    const eight = Array.from({ length: 8 }, (_, i) => `Text ${i}`)
    /** A provider that loses count of more than `most` texts. */
    const counting = async (most: number, settings: Partial<Ai> = {}) => {
      const sizes: number[] = []
      const provider: Ai['provider'] = async ({ messages }) => {
        sizes.push(messages.length)
        const all = messages.map((m) => `${m.id} (es)`)
        return { translations: messages.length > most ? all.slice(1) : all }
      }
      return { sizes, ...(await app(eight, () => undefined, { provider, ...settings })) }
    }
    const some = await counting(3, { batch: { maxMessages: 6 } })
    await some.run('translate')
    // The two of the first plan that fit are kept.
    expect(some.sizes).toEqual([6, 2, 3, 3])
    expect(Object.keys(some.saved())).toHaveLength(8)
    // One that never counts right costs a second try, not one for each half.
    const none = await counting(0, { dev: true, requestsPerMinute: 100 })
    await expect(none.run('translate')).rejects.toThrow('es: 8 messages got no valid translation')
    await expect(none.run('translate')).rejects.toThrow('"Text 0" (3 translations for 4 messages)')
    none.sizes.length = 0
    const jobs = developmentDrafts(() => {})
    await jobs.start(none.config)
    expect(none.sizes).toEqual([8, 4, 4])
    none.save(...eight, 'New')
    await jobs.start(none.config)
    expect(none.sizes.slice(3)).toEqual([1, 1])
  })
  test('is not paid for at each save during development', async () => {
    const { config, i18n, sent, save } = await app(texts, wrong, { dev: true })
    const warnings: string[] = []
    const jobs = developmentDrafts((text) => warnings.push(text))
    await jobs.start(config)
    expect(sent).toHaveLength(2)
    expect(warnings).toEqual([
      `${message}\nTranslate them in src/locales/es.po, or run the command again.`,
    ])
    save(...texts, 'New')
    await jobs.start(config)
    expect(sent.slice(2)).toEqual([['New']])
    expect(warnings).toHaveLength(1)
    // Another configuration can bring another answer.
    jobs.cancel()
    if (i18n.ai) i18n.ai.retries = 0
    await jobs.start(config)
    expect(sent.slice(3)).toEqual([['Hello {name}']])
  })
})

test('drafts reach the catalog though a build and a person write it while the provider works', async () => {
  const project = await app(
    ['Home', 'Profile', 'Help', 'Settings'],
    (text, request) => {
      if (request === 1 && text === 'Home') meanwhile()
      return undefined
    },
    { batch: { maxMessages: 3 } },
  )
  const { root, i18n, sent, run, save, saved } = project
  const path = catalogFile(i18n, 'es')
  const meanwhile = () => {
    // "Help" is gone, and every other line moves.
    save('First', 'Second', 'Home', 'Profile', 'Settings')
    const text = readFileSync(path, 'utf8')
    writeFileSync(
      path,
      text.replace('msgid "Profile"\nmsgstr ""', 'msgid "Profile"\nmsgstr "Mi perfil"'),
    )
  }
  // No build has written this one: the run finds it itself.
  writeFileSync(
    join(root, 'src/routes/+page.tsx'),
    page('Home', 'Profile', 'Help', 'Settings', 'New'),
  )
  await run('translate')
  expect(sent).toEqual([
    ['Home', 'Profile', 'Help'],
    ['Settings', 'New'],
  ])
  expect(saved()).toEqual({
    Home: 'Home (es), ai',
    Profile: 'Mi perfil',
    Settings: 'Settings (es), ai',
    New: 'New (es), ai',
  })
  const lines = readCatalog(i18n, 'es').entries.map((e) => [e.msgid, e.references.join()])
  expect(lines).toContainEqual(['Home', 'src/routes/+page.tsx:4'])
})
