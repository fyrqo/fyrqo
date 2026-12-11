import { afterAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type I18nConfig, type ResolvedConfig, resolveI18n } from '../../src/cli/config.ts'
import { coverage, i18nCommand } from '../../src/cli/i18n/command.ts'
import {
  appI18nOptions,
  compileCatalogs,
  extract,
  headIds,
  importClosure,
  localeInfo,
  localeTypes,
  preferenceScript,
  readCatalog,
  runtimeConfig,
  staticLocaleScript,
  syncCatalogs,
  writeIslandChunks,
} from '../../src/cli/i18n/index.ts'
import type { PoFile } from '../../src/cli/i18n/po.ts'
import { resolveLocale } from '../../src/i18n/resolve.ts'

const dirs: string[] = []
afterAll(() => {
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

const PAGE = `import { plural } from 'fyrqo/i18n'
import Counter from '../components/Counter.tsx'
export const head = { title: 'Home' }
export default function Page(props: { n: number; name: string }) {
  return <main><h1>Hello, {props.name}!</h1><img alt="A fjord" src="/f.svg" /><p>{plural(props.n, { one: '# file', other: '# files' })}</p><Counter client:load /></main>
}
`
const COUNTER = `import { label } from './label.ts'
export default function Counter() { return <button type="button" title={label}>Add one</button> }
`

/** A small translated app in a temp folder: a page, an island, and the config. */
function app(i: Partial<I18nConfig> = {}): { config: ResolvedConfig; root: string } {
  const root = mkdtempSync(join(tmpdir(), 'fyrqo-i18n-'))
  dirs.push(root)
  mkdirSync(join(root, 'src', 'routes'), { recursive: true })
  mkdirSync(join(root, 'src', 'components'), { recursive: true })
  writeFileSync(
    join(root, 'fyrqo.config.ts'),
    `export default { i18n: { source: 'en', locales: ['en', 'es'] } }\n`,
  )
  writeFileSync(join(root, 'src', 'routes', '+page.tsx'), PAGE)
  writeFileSync(join(root, 'src', 'components', 'Counter.tsx'), COUNTER)
  writeFileSync(join(root, 'src', 'components', 'label.ts'), `export const label = 'x'\n`)
  // Neither parses nor is extracted: the bundler reports it.
  writeFileSync(join(root, 'src', 'routes', 'broken.tsx'), 'export default () => <p>\n')
  const i18n = resolveI18n(root, { source: 'en', locales: ['en', 'es'], ...i })
  return { root, config: { root, srcDir: join(root, 'src'), i18n } as unknown as ResolvedConfig }
}

const run = async (config: ResolvedConfig, ...args: string[]): Promise<string[]> => {
  const logs: string[] = []
  await i18nCommand(config, args, (m) => logs.push(m))
  return logs
}

/** Translates the Spanish catalog: some done, one fuzzy, one by AI, one broken. */
function translate(root: string): void {
  const file = join(root, 'src', 'locales', 'es.po')
  const po = readFileSync(file, 'utf8')
    .replace('msgid "Add one"\nmsgstr ""', 'msgid "Add one"\nmsgstr "Añadir uno"')
    .replace('msgid "Home"\nmsgstr ""', '#, fuzzy\nmsgid "Home"\nmsgstr "Inicio"')
    .replace('msgid "A fjord"\nmsgstr ""', '#, ai\nmsgid "A fjord"\nmsgstr "Un fiordo"')
    .replace('msgid "Hello, {name}!"\nmsgstr ""', 'msgid "Hello, {name}!"\nmsgstr "¡Hola!"')
    .replace(
      'msgstr[0] ""\nmsgstr[1] ""\nmsgstr[2] ""',
      'msgstr[0] "# archivo"\nmsgstr[1] "# de archivos"\nmsgstr[2] "# archivos"',
    )
  writeFileSync(file, po)
}

describe('fyrqo i18n', () => {
  test('extract writes the catalogs; a second run changes nothing', async () => {
    const { config, root } = app()
    expect(await run(config, 'extract')).toEqual(['5 messages', 'src/locales/es.po: updated'])
    const po = readFileSync(join(root, 'src', 'locales', 'es.po'), 'utf8')
    expect(po).toContain('"Plural-Forms: nplurals=3;')
    expect(po).toContain('#: src/components/Counter.tsx:2\nmsgid "Add one"\nmsgstr ""')
    expect(po).toContain('msgid "# file"\nmsgid_plural "# files"\nmsgstr[0] ""')
    // The source's catalog is the code.
    expect(existsSync(join(root, 'src', 'locales', 'en.po'))).toBe(false)
    expect(await run(config, 'extract')).toEqual(['5 messages', 'src/locales/es.po: unchanged'])
  })

  test('status and check count translations and report broken ones', async () => {
    const { config, root } = app()
    await run(config, 'extract')
    translate(root)
    const status = await run(config, 'status')
    expect(status[1]).toMatch(/^es\s+80%\s+3\s+1\s+1\s+0$/)
    expect(status[2]).toContain('broken [es] src/routes/+page.tsx:5 "Hello, {name}!"')
    await expect(run(config, 'check')).rejects.toThrow('i18n check failed: es: 1 broken')
    await expect(run(config, 'check', '--min', '70', '--no-ai', '--no-fuzzy')).rejects.toThrow(
      'i18n check failed: es 60% < 70%, es: 1 broken',
    )
    const file = join(root, 'src', 'locales', 'es.po')
    writeFileSync(file, readFileSync(file, 'utf8').replace('"¡Hola!"', '"¡Hola, {name}!"'))
    expect((await run(config, 'check')).at(-1)).toBe('i18n check passed')
    const [es] = coverage(
      config.i18n as NonNullable<ResolvedConfig['i18n']>,
      extract(config, config.i18n as never).messages,
    )
    expect(es).toMatchObject({ locale: 'es', total: 5, translated: 3, ai: 1, fuzzy: 1, missing: 0 })
  })

  test('add writes a catalog and the config; prune drops what the code no longer has', async () => {
    const { config, root } = app()
    expect(await run(config, 'add', 'ar', '--from', 'es')).toEqual([
      '+ src/locales/ar.po (6 plural forms)',
      'fyrqo.config.ts: added ar to i18n.locales',
      "Translated from es: set i18n.from to { 'ar': 'es' }.",
    ])
    expect(readFileSync(join(root, 'fyrqo.config.ts'), 'utf8')).toContain(
      "locales: ['en', 'es', 'ar']",
    )
    expect(readFileSync(join(root, 'src', 'locales', 'ar.po'), 'utf8')).toContain('msgstr[5] ""')
    await expect(run(config, 'add', 'ar')).rejects.toThrow('src/locales/ar.po exists already.')
    await expect(run(config, 'add')).rejects.toThrow('Usage: fyrqo i18n add')
    expect(await run(config, 'prune')).toEqual(['nothing to prune'])
    // The island's text changes: its old entry is kept as obsolete until prune.
    await run(config, 'extract')
    translate(root)
    writeFileSync(
      join(root, 'src', 'components', 'Counter.tsx'),
      COUNTER.replace('Add one', 'Remove everything'),
    )
    await run(config, 'extract')
    expect(readFileSync(join(root, 'src', 'locales', 'es.po'), 'utf8')).toContain(
      '#~ msgid "Add one"',
    )
    expect(await run(config, 'prune')).toEqual(['src/locales/es.po: 1 obsolete entry removed'])
    await expect(run(config, 'translate')).rejects.toThrow('Usage: fyrqo i18n')
    await expect(
      i18nCommand(
        { ...config, i18n: undefined } as unknown as ResolvedConfig,
        ['extract'],
        () => {},
      ),
    ).rejects.toThrow('i18n is off')
  })

  test('add without a locales list in the config says what to add; JSON catalogs', async () => {
    const { config, root } = app({ format: 'json' })
    writeFileSync(join(root, 'fyrqo.config.ts'), 'export default {}\n')
    expect((await run(config, 'add', 'fr'))[1]).toBe('Add fr to i18n.locales in fyrqo.config.ts.')
    const json = JSON.parse(readFileSync(join(root, 'src', 'locales', 'fr.json'), 'utf8'))
    expect(JSON.stringify(json)).toContain('Add one')
    expect(readCatalog(config.i18n as never, 'fr').entries).toHaveLength(5)
  })
})

describe('the build', () => {
  const setup = () => {
    const { config, root } = app({ locales: ['en', 'es', 'es-MX', 'de'], fallback: { de: 'es' } })
    const i18n = config.i18n as NonNullable<ResolvedConfig['i18n']>
    const { messages, ids } = extract(config, i18n)
    syncCatalogs(i18n, messages)
    translate(root)
    const files = new Map<string, PoFile>(i18n.locales.map((l) => [l, readCatalog(i18n, l)]))
    return { config, root, i18n, messages, ids, files }
  }

  test('compiled catalogs: unusable translations fall back, regions fall back to their language', () => {
    const { i18n, messages, files } = setup()
    const { catalogs, report } = compileCatalogs(i18n, messages, files, false)
    const id = (msgid: string): number => messages.findIndex((m) => m.msgid === msgid)
    expect(catalogs.en?.every((v) => v === null)).toBe(true)
    expect(catalogs.es?.[id('Add one')]).toBe('Añadir uno')
    expect(catalogs.es?.[id('A fjord')]).toBe('Un fiordo')
    // Fuzzy shows the source; broken falls back with a problem reported.
    expect(catalogs.es?.[id('Home')]).toBeNull()
    expect(catalogs.es?.[id('Hello, {name}!')]).toBeNull()
    expect(report.problems).toEqual([
      'src/routes/+page.tsx:5 [es] "Hello, {name}!": placeholders or tags differ from the source ("¡Hola!")',
    ])
    expect(catalogs['es-MX']?.[id('# file')]).toEqual(['# archivo', '# de archivos', '# archivos'])
    // `fallback` only applies with missing: 'fallback'.
    expect(catalogs.de?.[id('Add one')]).toBeNull()
    expect(report.missing).toEqual({ es: 2, 'es-MX': 2, de: 5 })
    const fb = compileCatalogs({ ...i18n, missing: 'fallback' }, messages, files, false)
    expect(fb.catalogs.de?.[id('Add one')]).toBe('Añadir uno')
    // Dev with missing: 'key' shows what is untranslated.
    const keys = compileCatalogs({ ...i18n, missing: 'key' }, messages, files, true).catalogs.de
    expect(keys?.[id('Add one')]).toBe('[Add one]')
    expect(keys?.[id('# file')]).toEqual(['[# files]', '[# files]'])
    const strict = compileCatalogs(
      { ...i18n, ship: 'approved', fuzzy: 'show' },
      messages,
      files,
      false,
    )
    expect(strict.catalogs.es?.[id('A fjord')]).toBeNull()
    expect(strict.catalogs.es?.[id('Home')]).toBe('Inicio')
  })

  test('options, runtime config, island chunks and scripts', () => {
    const { config, root, i18n, messages, ids, files } = setup()
    const { catalogs } = compileCatalogs(i18n, messages, files, false)
    const head = headIds(messages)
    expect(head).toEqual({ Home: messages.findIndex((m) => m.msgid === 'Home') })
    const o = appI18nOptions({ ...i18n, site: 'https://acme.dev' }, catalogs, head, 'S()')
    expect(o.locales.map((l) => [l.code, l.dir, l.og])).toEqual([
      ['en', 'ltr', 'en_US'],
      ['es', 'ltr', 'es_ES'],
      ['es-MX', 'ltr', 'es_MX'],
      ['de', 'ltr', 'de_DE'],
    ])
    expect([o.site, o.script]).toEqual(['https://acme.dev', 'S()'])
    expect(runtimeConfig(i18n)).toMatchObject({ source: 'en', switch: 'swap' })
    expect(localeInfo('ar')).toMatchObject({ name: 'العربية', dir: 'rtl', og: 'ar_EG' })
    expect(localeInfo('he').dir).toBe('rtl')

    const counter = join(root, 'src', 'components', 'Counter.tsx')
    expect(importClosure(counter, root)).toEqual([
      counter,
      join(root, 'src', 'components', 'label.ts'),
    ])
    const out = join(root, 'dist')
    const chunks = writeIslandChunks(
      out,
      new Map([['counter', counter]]),
      root,
      new Map([[counter, new Set(['Add one'])]]),
      ids,
      catalogs,
    )
    expect(Object.keys(chunks.counter ?? {})).toEqual(['es', 'es-MX'])
    const url = chunks.counter?.es as string
    expect(url).toMatch(/^\/_fyrqo\/i18n\/es\/Counter-[a-z0-9]+\.js$/)
    expect(readFileSync(join(out, url), 'utf8')).toContain(`{${ids.get('Add one')}:"Añadir uno"}`)

    const script = staticLocaleScript({ ...i18n, routing: 'query' }, 300)
    expect(script).toContain('L=["en","es","es-MX","de"]')
    expect(script).toContain('p="lang",k="fyrqo-locale"')
    expect(
      staticLocaleScript({ ...i18n, routing: 'none', cookie: false, detect: ['url'] }, 1),
    ).toContain('p=0,k=0')
    expect(
      preferenceScript([{ name: 'size', attribute: 'data-size', values: ['s', 'l'] }], 'k'),
    ).toContain('localStorage.getItem("k")')
    // Config text cannot end the inline <script> it is written into.
    const odd = staticLocaleScript(
      {
        ...i18n,
        routing: 'query',
        queryParam: '</script><b>',
        cookie: { name: 'a\u2028', maxAge: 1 },
      },
      1,
    )
    expect(odd).toContain('p="\\u003c/script\\u003e\\u003cb\\u003e",k="a\\u2028"')
    expect(odd).not.toContain('</script')
    expect(preferenceScript([{ name: '<!--', attribute: 'a', values: ['x'] }], '</script>')).toBe(
      'try{var d=document.documentElement,s=JSON.parse(localStorage.getItem("\\u003c/script\\u003e")||"{}");for(var[n,a,v]of [["\\u003c!--","a",["x"]]])if(v.includes(s[n]))d.setAttribute(a,s[n])}catch(e){}',
    )
    expect(localeTypes(i18n)).toContain('"es-MX": true')
    void config
  })

  test('config: i18n options are checked', () => {
    const r = (i: I18nConfig) => () => resolveI18n('/app', i)
    expect(r({ source: 'en', locales: ['es'] })).toThrow('locales must include the source')
    expect(r({ source: 'en', locales: ['en', 'en'] })).toThrow('listed twice')
    expect(r({ source: 'en', locales: ['en', 'e s'] })).toThrow('not a BCP 47 language tag')
    expect(r({ source: 'en', locales: ['en'], translatePaths: true })).toThrow('phase 4')
    expect(
      r({ source: 'en', locales: ['en', 'es'], routing: 'domain', domains: { a: 'en' } }),
    ).toThrow('no domain for "es"')
    expect(r({ source: 'en', locales: ['en'], fallback: { en: 'fr' } })).toThrow(
      'both must be in locales',
    )
    expect(
      resolveI18n('/app', { source: 'en', locales: ['en'], site: 'https://a.dev/' }).site,
    ).toBe('https://a.dev')
    // A status that is not a redirect a browser follows to the page is refused. The type allows only the five.
    const status: number = 300
    expect(
      r({ source: 'en', locales: ['en'], ...{ redirectStatus: status } } as I18nConfig),
    ).toThrow('redirectStatus must be 301, 302, 303, 307 or 308')
    expect(r({ source: 'en', locales: ['en'], crawlers: ['bot', ''] })).toThrow(
      'crawlers must be non-empty strings',
    )
  })

  test('`i18n.crawlers` and `i18n.redirectStatus` reach the runtime, which redirects by them', () => {
    const plain = resolveI18n('/app', { source: 'en', locales: ['en', 'es'] })
    expect(plain.redirectStatus).toBe(302)
    expect(plain.crawlers).toContain('bot')

    const set = resolveI18n('/app', {
      source: 'en',
      locales: ['en', 'es'],
      crawlers: ['AcmeBot'],
      redirectStatus: 307,
    })
    const options = appI18nOptions(set, {}, {}, undefined)
    // Matched against a lowercased user agent: the list is lowercased once, by the build.
    expect(options.crawlers).toEqual(['acmebot'])
    expect(options.redirectStatus).toBe(307)
    const to = (userAgent: string) =>
      resolveLocale(options, { url: 'http://localhost/', acceptLanguage: 'es', userAgent })
    expect(to('Mozilla/5.0 Firefox/140')).toMatchObject({ redirect: '/es', status: 307 })
    expect(to('ACMEBOT/2.0').redirect).toBeUndefined()
    // The built-in list is replaced, not added to.
    expect(to('Mozilla/5.0 (compatible; Googlebot/2.1)')).toMatchObject({ redirect: '/es' })
  })
})
