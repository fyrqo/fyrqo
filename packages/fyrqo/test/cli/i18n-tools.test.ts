import { afterAll, expect, test } from 'bun:test'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  fileTranslationStore,
  type I18nConfig,
  loadConfig,
  resolveI18n,
} from '../../src/cli/config.ts'
import { devApp } from '../../src/cli/dev.ts'
import { developmentDrafts } from '../../src/cli/i18n/background.ts'
import { i18nCommand } from '../../src/cli/i18n/command.ts'
import { translationEditor } from '../../src/cli/i18n/editor.ts'
import {
  catalogFile,
  compileCatalogs,
  extract,
  readCatalog,
  syncCatalogs,
} from '../../src/cli/i18n/index.ts'
import { reserve } from '../../src/cli/i18n/usage.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)
const app = async (settings: Partial<I18nConfig> = {}) => {
  const root = create({
    'src/routes/+page.tsx':
      'export default function Page(){return <main><h1>Welcome</h1><p>Save</p></main>}',
    'content/fr/guide.md': '# Guide français',
    'content/xx/guide.md': '# Other language',
  })
  const i = resolveI18n(root, { source: 'en', locales: ['en', 'fr'], ...settings })
  const config = { ...(await loadConfig(root)), i18n: i }
  const { messages } = extract(config, i)
  syncCatalogs(i, messages)
  return { root, i, config, messages }
}
const ai = { include: ['src/routes/**'] }
test('the shared rolling ledger reserves provider attempts across jobs and recovers each window', async () => {
  const { config } = await app()
  const limited = { ...ai, requestsPerMinute: 1, tokensPerDay: 20 }
  expect(reserve(config, limited, 10, 0)).toBe(0)
  expect(reserve(config, limited, 10, 1000)).toBe(59000)
  expect(reserve(config, limited, 10, 60000)).toBe(0)
  expect(reserve(config, limited, 10, 120000)).toBe(86280000)
  expect(reserve(config, limited, 10, 86400000)).toBe(0)
  expect(() => reserve(config, limited, 30, 86400001)).toThrow('quota')
})

test('a queued worker stages only requested catalog keys in a durable file and pull keeps review flags', async () => {
  const { root, i, config } = await app()
  const file = join(root, 'translation.db')
  const options = { namespace: 'test', keys: { fr: ['Save', 'Welcome', 'unknown'] } }
  const store = fileTranslationStore(file, options)
  await store.queue.request('fr', 'Save')
  await store.queue.request('fr', 'unknown')
  const sent: string[] = []
  i.ai = {
    ...ai,
    store: fileTranslationStore(file, options),
    provider: async (batch) => {
      sent.push(...batch.messages.map((m) => m.id))
      return { translations: batch.messages.map(() => 'Enregistrer') }
    },
  }
  const run = (...args: string[]) => i18nCommand(config, [...args, '--locale', 'fr'], () => {})
  await run('translate', '--queued')
  await run('translate', '--queued')
  expect(sent).toEqual(['Save'])
  expect(await store.get('fr', 'Save')).toBe('Enregistrer')
  expect(readCatalog(i, 'fr').entries.every((e) => e.msgstr.every((v) => !v))).toBe(true)
  await run('pull')
  expect(readCatalog(i, 'fr').entries.find((e) => e.msgid === 'Save')?.flags).toContain('ai')
})

test('dev jobs require explicit consent, coalesce and skip completed entries', async () => {
  let calls = 0
  const { i, config } = await app({
    ai: {
      ...ai,
      batch: { maxMessages: 1 },
      provider: async () => {
        calls++
        return { translations: ['Bonjour'] }
      },
    },
  })
  const jobs = developmentDrafts(() => {})
  await jobs.start(config)
  expect(calls).toBe(0)
  if (!i.ai) throw new Error('missing AI config')
  i.ai.dev = true
  await Promise.all([jobs.start(config), jobs.start(config)])
  expect(calls).toBe(2)
  jobs.cancel()
  await i18nCommand(config, ['translate', '--watch', '--locale', 'fr'], () => {})
  expect(calls).toBe(2)
})

test('the local editor checks the peer, origin, revision and translation structure', async () => {
  const { i } = await app({ editor: true })
  const url = 'http://localhost/_fyrqo/dev/translations?locale=fr'
  const get = (peer = '127.0.0.1') => translationEditor(i, new Request(url), peer)
  expect((await get('192.0.2.1')).status).toBe(403)
  const panel = await get()
  expect(panel.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  const revision = /name="revision" value="(\w+)"/.exec(await panel.text())?.[1]
  if (!revision) throw new Error('expected form')
  // The `Origin` a browser sends with a form of this page: `null` under `no-referrer` (Fetch, "append a request
  // `Origin` header"). `e2e/translation-editor.test.ts` saves in a real one.
  const own = panel.headers.get('referrer-policy') === 'no-referrer' ? 'null' : 'http://localhost'
  const submit = (text: string, origin = own) => {
    const body = new URLSearchParams({ revision, text, action: 'approve' }).toString()
    const headers = {
      origin,
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': String(body.length),
    }
    return translationEditor(i, new Request(url, { method: 'POST', headers, body }), '::1')
  }
  for (const other of ['https://other.test', 'null'])
    expect((await submit('Bonjour', other)).status).toBe(403)
  expect((await submit('Bonjour {user}')).status).toBe(422)
  expect((await submit('<script>alert(1)</script>')).status).toBe(303)
  expect((await submit('stale')).status).toBe(409)
  expect(await (await get()).text()).toContain('&lt;script&gt;')
  const path = catalogFile(i, 'fr')
  const old = readFileSync(path, 'utf8')
  writeFileSync(path, old.replace('alert(1)', 'edited'))
  expect(await (await get()).text()).toContain('edited')
})

test("the plural forms of another tool's file are taken by its header, once", async () => {
  const { i, messages } = await app({ locales: ['en', 'lv'] })
  const files = {
    key: '# file',
    msgid: '# file',
    plural: '# files',
    notes: [],
    references: ['src/a.tsx:1'],
  }
  const path = catalogFile(i, 'lv')
  const file = (header: string) =>
    `msgid ""\nmsgstr ""\n"Plural-Forms: ${header}\\n"\n
msgid "# file"\nmsgid_plural "# files"\nmsgstr[0] "# fails"\nmsgstr[1] "# faili"\nmsgstr[2] "# failu"\n`
  const forms = () => {
    const catalogs = new Map([['lv', readCatalog(i, 'lv')]])
    return compileCatalogs(i, [files], catalogs, false).catalogs.lv?.[0]
  }
  // zero, one, other
  const right = ['# failu', '# fails', '# faili']
  writeFileSync(path, file('nplurals=3; plural=(n%10==1 && n%100!=11 ? 0 : n != 0 ? 1 : 2);'))
  expect(forms()).toEqual(right)
  // The build writes the file in its own order, with the header that says so.
  for (const changed of [true, false]) {
    expect(syncCatalogs(i, [...messages, files])[0]?.changed).toBe(changed)
    expect(forms()).toEqual(right)
  }
  // Without a rule they are taken in the locale's order.
  writeFileSync(path, file('nplurals=INTEGER; plural=EXPRESSION;'))
  expect(forms()).toEqual(['# fails', '# faili', '# failu'])
  writeFileSync(path, file('nplurals=3; plural=gt(n, 1);'))
  expect(forms).toThrow(
    `${path}: Cannot read its header "Plural-Forms: nplurals=3; plural=gt(n, 1);" (unexpected "gt(n, 1)")`,
  )
})

test('a byte order mark at the start of a file is not a part of its text', async () => {
  const mark = '\uFEFF'
  const { root, i, config } = await app({
    format: 'json',
    content: [
      { include: 'content/fr/*.md', fields: ['frontmatter.title', 'heading', 'paragraph'] },
    ],
  })
  writeFileSync(join(root, 'content/fr/guide.md'), `${mark}---\ntitle: Deep page\n---\nA text`)
  expect(extract(config, i).messages.map((m) => m.msgid)).toEqual(
    expect.arrayContaining(['Deep page', 'A text']),
  )
  const path = catalogFile(i, 'fr')
  const entry = { msgid: 'Save', msgstr: 'Enregistrer' }
  writeFileSync(path, mark + JSON.stringify({ entries: [entry] }))
  expect(readCatalog(i, 'fr').entries).toMatchObject([{ msgid: 'Save', msgstr: ['Enregistrer'] }])
  writeFileSync(path, '<<<<<<< HEAD')
  expect(() => readCatalog(i, 'fr')).toThrow(`${path}:1: Unresolved merge conflict`)
})

test('a catalog in another encoding is refused: a build would write it back without its letters', async () => {
  for (const [format, text] of [
    ['po', 'msgid "Save"\nmsgstr "Équipe"\n'],
    ['json', '{ "entries": [{ "msgid": "Save", "msgstr": "Équipe" }] }'],
  ] as const) {
    const { i, messages } = await app({ format })
    const path = catalogFile(i, 'fr')
    writeFileSync(path, text)
    expect(readCatalog(i, 'fr').entries[0]?.msgstr).toEqual(['Équipe'])
    writeFileSync(path, text, 'latin1')
    expect(() => syncCatalogs(i, messages)).toThrow(`${path}: This catalog is not UTF-8.`)
    expect(readFileSync(path, 'latin1')).toBe(text)
  }
})

test('the pseudo locale is dev-only and explicit locale folders set the source language', async () => {
  const { i, config, messages } = await app({
    pseudo: 'fr',
    content: [{ include: 'content/{locale}/**/*.md', fields: ['heading'] }],
  })
  expect(messages.find((m) => m.msgid === 'Guide français')?.lang).toBe('fr')
  expect(messages.some((m) => m.msgid === 'Other language')).toBe(false)
  const demo = { key: 'k', msgid: 'Hello {name} <0>World</0>', notes: [], references: ['source:1'] }
  const run = (dev: boolean) => compileCatalogs(i, [demo], new Map(), dev).catalogs.fr?.[0]
  expect(run(false)).toBeNull()
  expect(run(true)).toContain('{name} <0>Wórld</0>')
  const path = { ...demo, context: 'route', msgid: 'items' }
  expect(compileCatalogs(i, [path], new Map(), true).catalogs.fr?.[0]).toBeNull()
  expect(config.i18n.pseudo).toBe('fr')
})

test('saving a local translation updates the running app without a reload', async () => {
  const root = create({
    'fyrqo.config.ts':
      "export default { i18n: { source:'en', locales:['en','fr'], editor:true, dir:'catalogs' } }",
    'src/routes/+page.tsx': 'export default function Home(){return <h1>Welcome</h1>}',
  })
  const app = await devApp({ root, overrides: {} })
  const server = { remoteAddress: '127.0.0.1', upgrade: () => false, timeout: () => {} }
  const editor = 'http://localhost/_fyrqo/dev/translations?locale=fr'
  try {
    const page = await app.fetch(new Request(editor), server)
    const revision = /name="revision" value="(\w+)"/.exec((await page?.text()) ?? '')?.[1]
    if (!revision) throw new Error('expected local editor')
    const body = new URLSearchParams({ revision, text: 'Bienvenue', action: 'approve' }).toString()
    const headers = {
      origin: 'http://localhost',
      'content-type': 'application/x-www-form-urlencoded',
      'content-length': String(body.length),
    }
    const updated = Promise.withResolvers<string>()
    app.publish = (message) => updated.resolve(message)
    const saved = await app.fetch(new Request(editor, { method: 'POST', headers, body }), server)
    expect(saved?.status).toBe(303)
    expect(await updated.promise).toContain('"type":"update"')
    const answer = await app.fetch(
      new Request('http://localhost/fr', { headers: { accept: 'text/html' } }),
      server,
    )
    expect(answer?.status).toBe(200)
    expect(await answer?.text()).toContain('Bienvenue')
  } finally {
    await app.stop()
  }
}, 10000)
