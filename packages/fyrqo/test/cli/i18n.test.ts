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
  extractProject,
  headIds,
  importClosure,
  localeInfo,
  localeTypes,
  localeWarnings,
  localizeOptions,
  preferenceScript,
  readCatalog,
  runtimeConfig,
  staticLocaleScript,
  syncCatalogs,
  writeIslandChunks,
} from '../../src/cli/i18n/index.ts'
import { writeLocaleManifest } from '../../src/cli/i18n/manifest.ts'
import { translatedPatterns } from '../../src/cli/i18n/paths.ts'
import type { PoFile } from '../../src/cli/i18n/po.ts'
import {
  bestFit,
  localePage,
  localeRedirect,
  resolveLocale,
  routeSpelling,
} from '../../src/i18n/resolve.ts'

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
  const i18n = resolveI18n(root, { source: 'en', locales: ['en', 'es'], ...i })
  return {
    root,
    config: {
      root,
      workDir: join(root, '.fyrqo'),
      srcDir: join(root, 'src'),
      routesDir: join(root, 'src/routes'),
      backend: {},
      api: {},
      i18n,
    } as unknown as ResolvedConfig,
  }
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
  test('translatePaths exposes literal segments only, with validated URL boundaries', async () => {
    const { config, root } = app({ translatePaths: true })
    const dir = join(root, 'src/routes/pricing/[id]')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, '+page.tsx'), 'export default function Page(){return <p>Product</p>}')
    await run(config, 'extract')
    expect(readFileSync(join(root, 'src/locales/es.po'), 'utf8')).toContain(
      'msgctxt "route"\nmsgid "pricing"',
    )
    if (!config.i18n) throw new Error('missing i18n')
    const i = config.i18n
    const out = await extractProject(config, i)
    expect(out.messages.filter((m) => m.context === 'route').map((m) => m.msgid)).toEqual([
      'pricing',
    ])
    const convert = (label: string) =>
      translatedPatterns(
        i,
        out,
        { es: out.messages.map((m) => (m.context === 'route' ? label : null)) },
        ['/pricing/[id]', '/news/[slug]'],
        ['/api'],
      )
    expect(convert('precios')).toEqual({ es: { '/pricing/[id]': '/precios/[id]' } })
    expect(convert('料金')).toEqual({ es: { '/pricing/[id]': '/%E6%96%99%E9%87%91/[id]' } })
    for (const unsafe of ['..', 'a/b', '%2f', 'x?y', 'api', 'news', 'en'])
      expect(() => convert(unsafe)).toThrow('translatePaths')
  })
  test('translatePaths spells every page, a static one beside a dynamic one too, in both directions', async () => {
    const { config, root } = app({ translatePaths: true })
    const spanish: Record<string, string> = {
      products: 'productos',
      new: 'nuevo',
      shop: 'tienda',
      cart: 'carrito',
      docs: 'documentos',
      search: 'buscar',
    }
    // As the build reads them from the folders: `[id]` before `new`.
    const patterns = [
      '/docs/[...path]',
      '/docs/search',
      '/products/[id]',
      '/products/new',
      '/shop/[[page]]',
      '/shop/cart',
    ]
    for (const pattern of patterns) {
      const dir = join(root, 'src/routes', pattern)
      mkdirSync(dir, { recursive: true })
      writeFileSync(join(dir, '+page.tsx'), 'export default function Page(){return <p>x</p>}')
    }
    const i18n = config.i18n
    if (!i18n) throw new Error('missing i18n')
    const out = await extractProject(config, i18n)
    const es = out.messages.map((m) => (m.context === 'route' ? (spanish[m.msgid] ?? null) : null))
    const pathTranslations = translatedPatterns(i18n, out, { es }, patterns, ['/api'])
    const table = { pathTranslations }
    for (const [path, local] of [
      ['/products/new', '/productos/nuevo'],
      ['/products/41', '/productos/41'],
      ['/shop/cart', '/tienda/carrito'],
      ['/shop/2', '/tienda/2'],
      ['/shop', '/tienda'],
      ['/docs/search', '/documentos/buscar'],
      ['/docs/a/b', '/documentos/a/b'],
      ['/docs', '/documentos'],
    ] as const) {
      expect([path, routeSpelling(table, path, 'es')]).toEqual([path, local])
      expect([local, routeSpelling(table, local, 'es', true)]).toEqual([local, path])
    }
    // What links named before their pages were translated opens them still.
    expect(routeSpelling(table, '/productos/new', 'es', true)).toBe('/products/new')
    expect(routeSpelling(table, '/docs/a/b', 'es', true)).toBe('/docs/a/b')
    // A folder of endpoints, and an address that is a file, keep theirs.
    const kept = ['/api/[...path]', '/docs/feed.xml']
    expect(translatedPatterns(i18n, out, { es }, kept, ['/api'])).toBeUndefined()
  })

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
    expect(status[1]).toMatch(/^es\s+60%\s+5\s+5\s+2\s+1\s+1\s+1\s+0\s+2$/)
    expect(status.join('\n')).toContain('[es] / src/routes/+page.tsx:5 "Hello, {name}!"')
    await expect(run(config, 'check')).rejects.toThrow(
      'i18n check failed: es 60% < 100%, es: 1 broken',
    )
    await expect(run(config, 'check', '--min', '70', '--no-ai', '--no-fuzzy')).rejects.toThrow(
      'i18n check failed: es 60% < 70%, es: 1 broken',
    )
    const file = join(root, 'src', 'locales', 'es.po')
    writeFileSync(file, readFileSync(file, 'utf8').replace('"¡Hola!"', '"¡Hola, {name}!"'))
    await expect(run(config, 'check')).rejects.toThrow('es 80% < 100%')
    expect((await run(config, 'check', '--min', '80')).at(-1)).toBe('i18n check passed')
    const [es] = coverage(
      config.i18n as NonNullable<ResolvedConfig['i18n']>,
      extract(config, config.i18n as never).messages,
    )
    expect(es).toMatchObject({
      locale: 'es',
      extracted: 5,
      verified: 3,
      draft: 1,
      fuzzy: 1,
      sourceFallback: 1,
      shipped: 4,
    })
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
    expect(r({ source: 'en', locales: ['en'], translatePaths: true })().translatePaths).toBe(true)
    expect(r({ source: 'en', locales: ['en'], routing: 'none', translatePaths: true })).toThrow(
      'prefix',
    )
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

  test('neutral paths and automatic storage are separate, validated opt-ins', () => {
    const base = { source: 'en', locales: ['en', 'es'] }
    const config = (i: Partial<I18nConfig>) => resolveI18n('/app', { ...base, ...i })
    expect(config({}).persistCountry).toBe(false)
    expect(config({}).neutralPaths).toBeUndefined()
    expect(() => config({ neutralPaths: ['/a?b'] })).toThrow('neutralPaths')
    expect(() => config({ routing: 'prefix', neutralPaths: ['/'] })).toThrow('prefix-except-source')
    expect(() => config({ persistCountry: true, cookie: { maxAge: -1 } })).toThrow('maxAge')
    const policy = appI18nOptions(
      config({ neutralPaths: [], persistCountry: true, cookie: false }),
      {},
      {},
      undefined,
    )
    expect(policy).toMatchObject({ neutralPaths: [], persistCountry: true, cookie: false })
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

describe('publication checks', () => {
  test('approved-only, region inheritance, read-only drift and source names', async () => {
    const { config, root } = app({ locales: ['en', 'es', 'es-MX'], ship: 'approved' })
    await run(config, 'extract')
    translate(root)
    const before = readFileSync(join(root, 'src/locales/es.po'), 'utf8')
    const args = ['--locale', 'es', '--route', '/', '--json']
    const [json] = await run(config, 'status', ...args)
    const report = JSON.parse(json ?? '')
    expect(report.locales).toHaveLength(1)
    expect(report.locales[0]).toMatchObject({
      extracted: 5,
      populated: 5,
      verified: 2,
      draft: 1,
      fuzzy: 1,
      malformed: 1,
      shipped: 2,
      sourceFallback: 3,
    })
    expect(report.locales[0].findings).toContainEqual({
      routes: ['/'],
      references: ['src/routes/+page.tsx:5'],
      source: 'A fjord',
      reason: 'ai',
      from: null,
    })
    await expect(run(config, 'check', ...args, '--min', '41')).rejects.toThrow('40% < 41%')
    const [region] = await run(config, 'status', '--locale', 'es-MX', '--json')
    expect(JSON.parse(region ?? '').locales[0]).toMatchObject({ shipped: 2, inherited: 2 })
    await expect(
      run(config, 'check', '--min', '0', '--locale', 'es-MX', '--no-fallback'),
    ).rejects.toThrow('5 fallbacks')
    writeFileSync(join(root, 'src/routes/+page.tsx'), PAGE.replace('A fjord', 'A fjord!'))
    await expect(run(config, 'check', '--ci', ...args)).rejects.toThrow('stale catalog')
    expect((await run(config, 'diff')).join('\n')).toContain('A fjord → A fjord!')
    expect(readFileSync(join(root, 'src/locales/es.po'), 'utf8')).toBe(before)
    await expect(run(config, 'status', '--route', '/absent')).rejects.toThrow('No page')
    await expect(run(config, 'check', '--locale', 'xx')).rejects.toThrow('Unknown locale')
    await expect(run(config, 'check', '--min', 'NaN')).rejects.toThrow('--min')
  })
  test('plain scripts are opt-in, parse errors name declared sources, and tests stay out', async () => {
    const { config, root } = app({ scripts: ['src/**/*.ts'] })
    const source = join(root, 'src/components/label.ts')
    writeFileSync(source, "export const label = /* @i18n */ 'Text in TypeScript'")
    writeFileSync(
      source.replace('.ts', '.test.ts'),
      "export const ignore = /* @i18n */ 'Test only'",
    )
    expect((await run(config, 'extract'))[0]).toBe('6 messages')
    expect(readFileSync(join(root, 'src/locales/es.po'), 'utf8')).toContain(
      'src/components/label.ts:1',
    )
    writeFileSync(source, 'export const label = (')
    await expect(run(config, 'extract')).rejects.toThrow('src/components/label.ts:1')
  })
})

test('a manifest says which attributes of an element are links', () => {
  const { config, root } = app({ manifests: ['./elements.json'], routing: 'query' })
  const attributes = [
    { name: 'href' },
    { name: 'heading', translatable: true },
    { name: 'to', link: true },
    { name: 'action', link: false },
    { name: 'src' },
  ]
  writeFileSync(
    join(root, 'elements.json'),
    JSON.stringify({ modules: [{ declarations: [{ tagName: 'x-item', attributes }] }] }),
  )
  const i18n = config.i18n
  if (!i18n) throw new Error('missing i18n')
  const options = localizeOptions(
    config,
    i18n,
    extract(config, i18n),
  )(join(root, 'src/routes/+page.tsx'))
  expect(Object.fromEntries(options?.componentAttributes?.get('x-item') ?? [])).toEqual({
    href: 'link',
    heading: 'text',
    to: 'link',
  })
  expect(options?.queryParam).toBe('lang')
})

test('fields, metadata and inspect opt in only the intended labels', async () => {
  const { config, root } = app({
    manifests: ['./elements.json'],
    content: [
      { include: 'src/cards.json', fields: ['items.*.title'] },
      { include: 'src/post.md', fields: ['heading', 'paragraph', 'frontmatter.description'] },
      {
        include: 'src/card.txt',
        fields: ['label'],
        extract: (text) => [
          { field: 'label', line: 1, text },
          { field: 'id', line: 2, text: 'internal-id' },
        ],
      },
    ],
  })
  writeFileSync(
    join(root, 'elements.json'),
    JSON.stringify({
      modules: [
        {
          declarations: [
            {
              tagName: 'a-card',
              attributes: ['heading', 'value', 'src', 'name'].map((name) => ({
                name,
                translatable: true,
              })),
            },
          ],
        },
      ],
    }),
  )
  writeFileSync(
    join(root, 'src/routes/+page.tsx'),
    `export default function View(){return <main>
    <a-card heading="Instructions" value="Literal" name="Field" src="External"/>
    <b-card heading="Secret"/>
    <span translate="no">Untouched</span>
  </main>}`,
  )
  writeFileSync(join(root, 'src/cards.json'), '{"items":[\n{"title":"A book","code":"stable-id"}]}')
  writeFileSync(
    join(root, 'src/post.md'),
    '---\ndescription: An entry\ntitle: Skip\n---\n# The page\nA short\nnote\n\n```ts\nnope()\n```\n',
  )
  writeFileSync(join(root, 'src/card.txt'), 'Other text')
  await run(config, 'extract')
  const text = readFileSync(join(root, 'src/locales/es.po'), 'utf8')
  for (const want of [
    'Instructions',
    'src/cards.json:2',
    'A book',
    'An entry',
    'The page',
    'A short note',
    'Other text',
  ])
    expect(text).toContain(want)
  for (const skip of [
    'Secret',
    'Literal',
    'Field',
    'External',
    'Untouched',
    'stable-id',
    'Skip',
    'nope',
    'internal-id',
  ])
    expect(text).not.toContain(skip)
  expect((await run(config, 'inspect', 'Instructions'))[0]).toContain('included')
  expect((await run(config, 'inspect', 'Untouched'))[0]).toContain('disabled')
  expect((await run(config, 'inspect', 'Secret'))[0]).toContain('protected attribute')
})

test('offline dictionary honors approved-only shipping and leaves the catalog untouched', async () => {
  const { config, root } = app({ ship: 'approved' })
  await run(config, 'extract')
  translate(root)
  const [json] = await run(config, 'export', '--locale', 'es')
  const catalog = JSON.parse(json ?? '')
  expect(catalog.messages['Add one']).toBe('Añadir uno')
  expect(catalog.messages.Home).toBeUndefined()
  expect(catalog.messages['A fjord']).toBeUndefined()
  await expect(run(config, 'export', '--locale', '../bad')).rejects.toThrow('configured code')
})

describe('explicit translation drafts', () => {
  const locale = ['--locale', 'es']
  test('dry run, checkpoints and review preserve human corrections after a source change', async () => {
    const sent: string[] = []
    const { config, root } = app({
      ship: 'approved',
      ai: {
        include: ['src/components/**'],
        costPerMillion: 2,
        provider: async (batch) => {
          expect(batch.messages.map((m) => m.references)).toEqual([[]])
          sent.push(...batch.messages.map((m) => m.id))
          return { translations: ['Añadir uno'] }
        },
      },
    })
    const path = join(root, 'src/locales/es.po')
    const [json] = await run(config, 'translate', ...locale, '--dry-run', '--json')
    expect(JSON.parse(json ?? '')).toMatchObject({ selected: 1, written: 0 })
    expect(existsSync(path)).toBe(false)
    await expect(run(config, 'translate', ...locale, '--dryrun')).rejects.toThrow('Unexpected')
    await expect(run(config, 'translate', ...locale, '--locale', 'de')).rejects.toThrow('repeated')
    expect(sent).toEqual([])
    await run(config, 'translate', ...locale)
    await run(config, 'translate', ...locale)
    expect(sent).toEqual(['Add one'])
    expect(readFileSync(path, 'utf8')).toContain('#, ai')
    await expect(run(config, 'approve', ...locale)).rejects.toThrow('reviewed --key')
    await run(config, 'approve', ...locale, '--key', 'Add one')
    writeFileSync(path, readFileSync(path, 'utf8').replace('Añadir uno', 'Sumar uno'))
    await run(config, 'extract')
    await run(config, 'translate', ...locale)
    expect(sent).toHaveLength(1)
    expect(readFileSync(path, 'utf8')).toContain('Sumar uno')
    writeFileSync(join(root, 'src/components/Counter.tsx'), COUNTER.replace('Add one', 'Add one!'))
    await run(config, 'translate', ...locale)
    expect(sent).toEqual(['Add one', 'Add one!'])
    const [review] = await run(config, 'review', ...locale, '--json')
    expect(JSON.parse(review ?? '').entries[0]).toMatchObject({
      oldSource: 'Add one',
      source: 'Add one!',
      previousTranslation: ['Sumar uno'],
      proposal: ['Añadir uno'],
    })
    await run(config, 'approve', ...locale, '--all')
    await run(config, 'extract')
    expect(readFileSync(path, 'utf8')).not.toContain('fuzzy')
  })
  test('a malformed batch and a broken term lock leave the catalog exactly as it was', async () => {
    const { root, config } = app({
      ai: {
        include: ['src/**'],
        glossary: { Add: 'Sumar' },
        provider: async () => ({ translations: ['Agregar uno'] }),
      },
    })
    await run(config, 'extract')
    const file = join(root, 'src/locales/es.po')
    const old = readFileSync(file, 'utf8')
    await expect(run(config, 'translate', ...locale, '--max-messages', '1')).rejects.toThrow(
      'glossary',
    )
    writeFileSync(
      join(root, 'x.json'),
      JSON.stringify({
        locale: 'es',
        messages: { 'Add one': 'Sumar uno', 'Hello, {name}!': 'Hola' },
      }),
    )
    await expect(run(config, 'pull', ...locale, '--file', 'x.json')).rejects.toThrow(
      'slots or markup',
    )
    expect(readFileSync(file, 'utf8')).toEqual(old)
    writeFileSync(
      join(root, 'x.json'),
      JSON.stringify({ locale: 'es', messages: { 'Add one': 'Sumar uno' } }),
    )
    await run(config, 'import', ...locale, '--file', 'x.json')
    expect(readFileSync(file, 'utf8')).toContain('#, ai')
  })
  test('the command adapter uses JSON stdin and stdout with no shell', async () => {
    const { config } = app({
      ai: {
        include: ['src/components/**'],
        retries: 0,
        provider: {
          command: [
            process.execPath,
            '-e',
            `const b=JSON.parse(await Bun.stdin.text()); console.log(JSON.stringify({translations:b.messages.map(()=>'Añadir')}))`,
          ],
        },
      },
    })
    expect((await run(config, 'translate', ...locale)).join()).toContain('1 drafts saved')
  })
  test('checkpoint on failure, resume, and avoid leaking provider errors', async () => {
    let calls = 0
    let offline = true
    const { config, root } = app({
      ai: {
        include: ['src/**'],
        batch: { maxMessages: 1 },
        retries: 0,
        provider: async () => {
          if (++calls === 2 && offline) throw new Error('untrusted provider detail')
          return { translations: ['Palabra'] }
        },
      },
    })
    await expect(run(config, 'translate', ...locale)).rejects.toThrow('Provider details withheld')
    expect(readFileSync(join(root, 'src/locales/es.po'), 'utf8')).toContain('Palabra')
    offline = false
    const [json] = await run(config, 'translate', ...locale, '--max-messages', '1', '--json')
    expect(JSON.parse(json ?? '')).toMatchObject({ eligible: 4, selected: 1, written: 1 })
  })
})

test('portable locale policy and optional worker include no server config or messages', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'manifest-'))
  dirs.push(dir)
  const i = resolveI18n(dir, {
    source: 'en',
    locales: ['en', 'zh-CN', 'ar', 'ar-EG', 'pnb', 'fil'],
    routing: 'prefix',
    detect: ['country', 'header'],
    countries: { pk: 'pnb' },
    aliases: { 'tl-PH': 'fil' },
    pages: { '/staff/**': { locales: ['en'], index: false, alternates: false } },
    metadata: {
      pnb: {
        name: 'پنجابی',
        dir: 'rtl',
        script: 'Arab',
        formatLocale: 'ur-PK',
        pluralLocale: 'ur',
        og: 'pnb_PK',
        hreflang: 'pa-PK',
      },
    },
  })
  const o = appI18nOptions(i, { pnb: ['catalog text'] }, { 'source text': 0 }, 'private()', [
    '/api',
  ])
  expect(o.locales.find((l) => l.code === 'pnb')).toMatchObject({
    ...i.metadata.pnb,
    plural: localeInfo('ur').plural,
  })
  expect(localeInfo('pnb').dir).toBe('rtl')
  expect(localeInfo('ar-Latn').dir).toBe('ltr')
  expect(localeWarnings(i).some((w) => w.includes('share og ar_EG'))).toBe(true)
  expect(bestFit('zh-TW', ['zh-CN'])).toBeUndefined()
  expect(bestFit('zh-Hant-HK, tl-PH;q=.8', i.locales, o)).toBe('fil')
  expect(bestFit('zh-TW;q=3,pnb;q=0', i.locales, o)).toBeUndefined()
  expect(bestFit('zh-HK', i.locales, o)).toBeUndefined()
  expect(bestFit('zh-HK', i.locales, { crossScript: true })).toBe('zh-CN')
  const options = { ...o, routes: ['/', '/staff/[tab]', '/news'] }
  const edge = localeRedirect(options)
  const page = (path: string, lang = 'tl-PH') =>
    new Request('https://app.test' + path, { headers: { 'accept-language': lang } })
  const result = edge(page('/news?x=1'), 'PK')
  expect(result?.headers.get('location')).toBe('/pnb/news?x=1')
  expect(result?.headers.get('vary')).toBe('*')
  expect(result?.headers.get('cache-control')).toBe('no-store')
  expect(edge(page('/news'))?.headers.get('location')).toBe('/fil/news')
  expect(edge(page('/news', 'zh-TW'))?.headers.get('location')).toBe('/en/news')
  expect(edge(page('/staff/team'), 'PK')?.headers.get('location')).toBe('/en/staff/team')
  expect(edge(page('/pnb/staff/team'))?.status).toBe(404)
  expect(edge(page('/fil/news'))).toBeUndefined()
  expect(edge(page('/api/items'))).toBeUndefined()
  expect(edge(page('/elsewhere'))).toBeUndefined()
  expect(edge(new Request('https://app.test/', { method: 'POST' }))).toBeUndefined()
  expect(localePage(o, '/staff/team')).toMatchObject({
    index: false,
    alternates: false,
    languages: [{ code: 'en' }],
  })
  expect(localePage(o, '/news').languages.find((l) => l.code === 'pnb')?.hreflang).toBe('pa-PK')
  writeLocaleManifest(dir, o, options.routes, true)
  const file = join(dir, 'i18n/manifest.json')
  const entry = join(dir, 'i18n/worker.ts')
  const text = readFileSync(file, 'utf8')
  expect(text).not.toMatch(/catalog text|source text|private\(\)/)
  expect(JSON.parse(text).routes).toEqual(options.routes)
  expect(readFileSync(entry, 'utf8')).toContain('localeHandler')
  writeLocaleManifest(dir, o, options.routes, false)
  expect(existsSync(entry)).toBe(false)
  writeLocaleManifest(dir, undefined, [], false)
  expect(existsSync(file)).toBe(false)
})

test('a generated island catalog is shared by byte-identical consumers', () => {
  const dir = mkdtempSync(join(tmpdir(), 'same-'))
  dirs.push(dir)
  const files = ['one.ts', 'two.ts'].map((name) => join(dir, name))
  for (const f of files) writeFileSync(f, 'export const header="Hello"')
  const chunks = writeIslandChunks(
    dir,
    new Map(files.map((f) => [f, f])),
    dir,
    new Map(files.map((f) => [f, new Set(['Hello'])])),
    new Map([['Hello', 0]]),
    { fr: ['Bonjour'] },
  )
  expect(new Set(Object.values(chunks).map((c) => c.fr)).size).toBe(1)
  expect(Object.values(chunks)).toHaveLength(2)
})

test('use only reviewed intermediate translations and require every reference to be allowed', async () => {
  const sent: string[] = []
  const { config, root } = app({
    locales: ['en', 'es', 'fr'],
    from: { fr: 'es' },
    ai: {
      include: ['src/components/**'],
      provider: async ({ messages }) => {
        sent.push(...messages.map((m) => m.id))
        return { translations: ['Ajouter'] }
      },
    },
  })
  await run(config, 'extract')
  translate(root)
  const opts = ['translate', '--locale', 'fr']
  const es = join(root, 'src/locales/es.po')
  const original = readFileSync(es, 'utf8')
  writeFileSync(es, original.replace('msgid "Add one"', '#, ai\nmsgid "Add one"'))
  await expect(run(config, ...opts)).rejects.toThrow('reviewed es')
  writeFileSync(es, original)
  const page = join(root, 'src/routes/+page.tsx')
  writeFileSync(page, PAGE.replace('</main>', '<p>Add one</p></main>'))
  await run(config, ...opts)
  expect(sent).toEqual([])
  writeFileSync(page, PAGE)
  await run(config, ...opts)
  expect(sent).toEqual(['Añadir uno'])
})

test('fallback plural categories follow the target and script variants need explicit opt-in', async () => {
  const { config, root } = app({
    locales: ['en', 'es', 'ar', 'zh', 'zh-Hant'],
    missing: 'fallback',
    fallback: { ar: 'es' },
  })
  await run(config, 'extract')
  translate(root)
  const { i18n } = config
  if (!i18n) throw new Error('Expected locale config')
  const { messages } = extract(config, i18n)
  const files = new Map([
    ['es', readCatalog(i18n, 'es')],
    ['zh', readCatalog(i18n, 'es')],
  ])
  const { catalogs } = compileCatalogs(i18n, messages, files, false)
  const filesId = messages.findIndex((m) => m.plural)
  const addId = messages.findIndex((m) => m.msgid === 'Add one')
  expect(catalogs.ar?.[filesId]).toEqual([
    '# archivos',
    '# archivo',
    '# archivos',
    '# archivos',
    '# de archivos',
    '# archivos',
  ])
  expect(catalogs['zh-Hant']?.[addId]).toBeNull()
  expect(
    compileCatalogs({ ...i18n, crossScript: true }, messages, files, false).catalogs['zh-Hant']?.[
      addId
    ],
  ).toBe('Añadir uno')
})

test('globs only interpret configured patterns and keep path punctuation literal', async () => {
  const { config, root } = app({
    scripts: ['src/components/*.ts'],
    sourceByPath: { 'src/components/*.ts': 'es' },
  })
  const { i18n } = config
  if (!i18n) throw new Error('expected i18n')
  writeFileSync(
    join(root, 'src/components/[id]+(.ts'),
    "export const note = /* @i18n */ 'Buenas tardes'",
  )
  const m = extract(config, i18n).messages.find((m) => m.msgid === 'Buenas tardes')
  expect(m?.lang).toBe('es')
  expect(m?.references).toEqual(['src/components/[id]+(.ts:1'])
})
