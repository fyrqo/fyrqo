/**
 * Prerendered pages in languages without an address of their own (`routing: 'query'` and `'none'`: `about.es.html`
 * beside `about.html`) in a real browser, on a plain file server and on Fyrqo's own. The address stays the page's,
 * and the language switch, a reload, a link and a shared address all show the right language.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, chromium, type Page } from 'playwright-core'
import { startLocal } from '../scripts/local-server.ts'

const root = join(import.meta.dir, '..')
const folder = mkdtempSync(join(tmpdir(), 'fyrqo-locale-files-'))
const stops: (() => void)[] = []
let browser: Browser

const source = (file: string): string =>
  JSON.stringify(join(root, 'packages/fyrqo/src/adapters', file))
// A place to go to (`#team`), below the first screen.
const page = (text: string): string => `export const prerender = true
export default function Page() {
  return <main><h1>${text}</h1><p id="team" style="margin-top: 3000px" translate="no">Team</p></main>
}
`
const FILES = {
  'package.json': '{"type":"module","private":true}',
  'fyrqo.config.ts': `import { bunAdapter } from ${source('bun/index.ts')}
import { staticAdapter } from ${source('static/index.ts')}
const { ROUTING, NAVIGATION, HOST, PAGES } = process.env
export default {
  i18n: { source: 'en', locales: ['en', 'es'], routing: ROUTING, pages: JSON.parse(PAGES) },
  app: { navigation: NAVIGATION },
  adapter: HOST === 'static' ? staticAdapter() : bunAdapter(),
}
`,
  'src/routes/+layout.tsx': `import type { LayoutProps } from 'fyrqo'
import { Picker } from '../components/Picker.tsx'
export default function Layout(props: LayoutProps) {
  return <div><Picker /><a id="home" href="/">Home page</a><a id="about" href="/about">About us</a><form id="find" action="/about"><input name="q" value="x" /><button translate="no">?</button></form>{props.children}</div>
}
`,
  'src/routes/+page.tsx': page('Welcome'),
  'src/routes/about/+page.tsx': page('Our story'),
  'src/routes/legal/+page.tsx': page('Terms'),
  'src/routes/+error.tsx': `export default function Lost() {
  return <main><h1>Nothing here</h1></main>
}
`,
  // Its text comes from a catalog of its own, and its count is lost with a page load.
  'src/components/Picker.tsx': `import { signal } from 'fyrqo'
import { setLocale } from 'fyrqo/i18n'
export function Picker() {
  const count = signal(0)
  return <div>
    <p id="label">Choose a language</p>
    <button id="en" type="button" translate="no" onClick={() => setLocale('en')}>en</button>
    <button id="es" type="button" translate="no" onClick={() => setLocale('es')}>es</button>
    <button id="add" type="button" translate="no" onClick={() => count.value++}>+</button>
    <output>{count.value}</output>
  </div>
}
`,
  'src/locales/es.po': `msgid ""
msgstr "Language: es\\n"
${Object.entries({
  Welcome: 'Bienvenidos',
  'Our story': 'Nuestra historia',
  'Home page': 'Inicio',
  'About us': 'Quiénes somos',
  'Choose a language': 'Elige un idioma',
})
  .map(([text, spanish]) => `\nmsgid "${text}"\nmsgstr "${spanish}"\n`)
  .join('')}`,
}

/** The origin of a server with the app built this way. `pages`: those with languages of their own. */
async function serve(
  routing: string,
  navigation: string,
  host: string,
  pages: Record<string, { locales: string[] }> = {},
): Promise<string> {
  const app = join(
    folder,
    [routing, navigation, host, ...Object.keys(pages).map(Bun.hash)].join('-'),
  )
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(join(app, file, '..'), { recursive: true })
    writeFileSync(join(app, file), text)
  }
  cpSync(join(root, 'packages/create-fyrqo/template/tsconfig.json'), join(app, 'tsconfig.json'))
  // The workspace's packages, as if installed.
  symlinkSync(join(root, 'examples', 'basic', 'node_modules'), join(app, 'node_modules'), 'dir')
  const build = Bun.spawnSync(['bun', join(root, 'packages/fyrqo/bin/fyrqo.ts'), 'build'], {
    cwd: app,
    env: {
      ...process.env,
      ROUTING: routing,
      NAVIGATION: navigation,
      HOST: host,
      PAGES: JSON.stringify(pages),
    },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (build.exitCode !== 0) throw new Error(build.stderr.toString() || build.stdout.toString())
  if (host === 'own') {
    const own = await startLocal(
      'the app',
      (port) =>
        Bun.spawn(['bun', join(app, 'dist/index.js')], {
          env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', FYRQO_WORKERS: '1' },
          stdout: 'ignore',
          stderr: 'ignore',
        }),
      '/',
    )
    stops.push(() => own.proc.kill())
    return own.origin
  }
  // A file server as any host runs one: the file, then `.html`, then the folder's index, else the app's 404 page.
  const files = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(request) {
      const path = decodeURIComponent(new URL(request.url).pathname)
      for (const name of path.endsWith('/')
        ? [`${path}index.html`]
        : [path, `${path}.html`, `${path}/index.html`]) {
        const file = Bun.file(join(app, 'dist/static', name))
        if (await file.exists()) return new Response(file)
      }
      const lost = Bun.file(join(app, 'dist/static/404.html'))
      return new Response(lost, { status: 404, headers: { 'content-type': 'text/html' } })
    },
  })
  stops.push(() => void files.stop(true))
  return files.url.origin
}

beforeAll(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})

afterAll(async () => {
  await browser?.close()
  for (const stop of stops) stop()
  rmSync(folder, { recursive: true, force: true })
})

const TEXTS = {
  en: {
    '/': 'Welcome',
    '/about': 'Our story',
    '/legal': 'Terms',
    '/missing': 'Nothing here',
    label: 'Choose a language',
  },
  es: {
    '/': 'Bienvenidos',
    '/about': 'Nuestra historia',
    '/legal': 'Terms',
    '/missing': 'Nothing here',
    label: 'Elige un idioma',
  },
}
type Path = Exclude<keyof typeof TEXTS.en, 'label'>
const isPath = (path: string): path is Path => path !== 'label' && path in TEXTS.en

/** Runs `visit` in a new browser of a reader of `locale`: nothing may be missing or throw. */
async function reader(locale: string, visit: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ locale })
  const wrong: string[] = []
  context.on('response', (r) => {
    if (r.status() >= 400 && !/\/(favicon\.ico|missing)$/.test(r.url()))
      wrong.push(`${r.status()} ${r.url()}`)
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => wrong.push(e.message))
  page.setDefaultTimeout(10_000)
  try {
    await visit(page)
    expect(wrong).toEqual([])
  } finally {
    await context.close()
  }
}

/** Waits until the page is at `address` and wholly in `lang`. */
async function shows(page: Page, address: string, lang: 'en' | 'es'): Promise<void> {
  const url = new URL(address, page.url())
  const path = isPath(url.pathname) ? url.pathname : '/about'
  const want = {
    at: url.pathname + url.search + url.hash,
    lang,
    h1: TEXTS[lang][path],
    label: TEXTS[lang].label,
    visible: true,
    scrolled: url.hash !== '',
  }
  const look = () =>
    page
      .evaluate(() => ({
        at: location.pathname + location.search + location.hash,
        lang: document.documentElement.lang,
        h1: document.querySelector('h1')?.textContent,
        label: document.querySelector('#label')?.textContent,
        visible: getComputedStyle(document.documentElement).visibility === 'visible',
        scrolled: scrollY > 1000,
      }))
      // The page is on its way to another file.
      .catch(() => undefined)
  let seen = await look()
  for (let i = 0; i < 100 && JSON.stringify(seen) !== JSON.stringify(want); i++) {
    await Bun.sleep(50)
    seen = await look()
  }
  expect(seen).toEqual({ ...want })
}

/** Follows a link as it is written, one no compiler has seen (from Markdown, say): its address says what it says. */
const follow = (page: Page, href: string): Promise<void> =>
  page.evaluate((to) => {
    const link = document.createElement('a')
    link.href = to
    document.body.append(link)
    link.click()
  }, href)

/** Holds back the code of the island on the page at `address`, until the function that comes back is called. */
async function holdIsland(page: Page, address: string): Promise<() => void> {
  const html = await (await page.request.get(address)).text()
  const island = html.match(/<fyrqo-island[^>]* data-c="([^"]+)"/)?.[1] ?? ''
  expect(island).toEndWith('.js')
  let come = (): void => {}
  const late = new Promise<void>((done) => {
    come = done
  })
  await page.route(`**${island}`, async (route) => {
    await late
    await route.continue()
  })
  return come
}

/** Follows a link from one to the other, and back, each while the code of the island is on its way. */
async function lateIsland(origin: string, english: string, spanish: string): Promise<void> {
  for (const [from, to, lang] of [
    [english, spanish, 'es'],
    [spanish, english, 'en'],
  ] as const)
    await reader('en-US', async (page) => {
      const come = await holdIsland(page, origin + from)
      await page.goto(origin + from, { waitUntil: 'commit' })
      await page.waitForFunction(() => history.state?.fyrqo === 1)
      // A press waits for the code, also over the change of page.
      await page.click('#add')
      await follow(page, to)
      await page.waitForFunction((code) => document.documentElement.lang === code, lang)
      come()
      await page.waitForFunction(() => document.querySelector('output')?.textContent === '1')
      await shows(page, to, lang)
    })
}

for (const routing of ['none', 'query'])
  for (const [host, navigation] of [
    ['static', 'document'],
    ['static', 'client'],
    ['own', 'document'],
    ['own', 'client'],
  ] as const)
    describe(`${routing} routing, ${host === 'own' ? 'Fyrqo’s server' : 'a plain file server'}, ${navigation} navigation`, () => {
      const query = routing === 'query'
      /** A page's address as the app links it in this language. */
      const at = (path: string, lang: string): string => (query ? `${path}?lang=${lang}` : path)
      let origin: string
      beforeAll(async () => {
        origin = await serve(routing, navigation, host)
      }, 120_000)

      test('a page opens in the reader’s language, at its plain address', async () => {
        await reader('es-ES', async (page) => {
          await page.goto(`${origin}/about?x=1#team`)
          await shows(page, '/about?x=1#team', 'es')
          await page.goto(`${origin}/`)
          await shows(page, '/', 'es')
          await page.reload()
          await shows(page, '/', 'es')
        })
        await reader('en-US', async (page) => {
          await page.goto(`${origin}/about`)
          await shows(page, '/about', 'en')
        })
      })

      test('the switch changes the language, and a reload and the links keep it', async () => {
        await reader('es-ES', async (page) => {
          await page.goto(`${origin}/about`)
          await shows(page, '/about', 'es')
          await page.click('#add')
          for (const lang of ['en', 'es', 'en'] as const) {
            await page.click(`#${lang}`)
            await shows(page, at('/about', lang), lang)
          }
          // The same page in another language: what the reader did on it stays.
          expect(await page.textContent('output')).toBe('1')
          await page.reload()
          await shows(page, at('/about', 'en'), 'en')
          await page.click('#home')
          await shows(page, at('/', 'en'), 'en')
          await page.click('#es')
          await shows(page, at('/', 'es'), 'es')
          await page.click('#about')
          await shows(page, at('/about', 'es'), 'es')
          await page.goBack()
          await shows(page, at('/', 'es'), 'es')
          await page.reload()
          await shows(page, at('/', 'es'), 'es')
        })
      })

      test('a shared address opens for a reader of another language', async () => {
        // The address of a file, as older versions showed it: the page, in the reader’s language.
        await reader('en-US', async (page) => {
          await page.goto(`${origin}/about.es.html`)
          await shows(page, '/about', 'en')
          await page.goto(`${origin}/index.es.html`)
          await shows(page, '/', 'en')
        })
        await reader('es-ES', async (page) => {
          await page.goto(`${origin}/about.es.html`)
          await shows(page, '/about', 'es')
        })
        if (query)
          await reader('en-US', async (page) => {
            await page.goto(`${origin}/about?lang=es#team`)
            await shows(page, '/about?lang=es#team', 'es')
            await page.click('#home')
            await shows(page, '/?lang=es', 'es')
            // The fields of a form take the place of its address's query: the language is one of them.
            await page.click('#find button')
            await shows(page, '/about?q=x&lang=es', 'es')
          })
      })

      if (query)
        test('an address shows the same after a link, after Back and after a reload', async () => {
          for (const [locale, own, other] of [
            ['en-US', 'en', 'es'],
            ['es-ES', 'es', 'en'],
          ] as const)
            await reader(locale, async (page) => {
              await page.goto(`${origin}/about`)
              await shows(page, '/about', own)
              await follow(page, `/?lang=${other}`)
              await shows(page, `/?lang=${other}`, other)
              await page.goBack()
              await shows(page, '/about', own)
              await page.goForward()
              await shows(page, `/?lang=${other}`, other)
              await follow(page, '/about')
              await shows(page, '/about', own)
              await page.reload()
              await shows(page, '/about', own)
            })
        })

      if (navigation === 'client')
        test('a link opens in the reader’s language before the code of the islands is there', async () => {
          await reader('es-ES', async (page) => {
            const come = await holdIsland(page, `${origin}/about`)
            await page.goto(`${origin}/about`, { waitUntil: 'commit' })
            await shows(page, '/about', 'es')
            await page.waitForFunction(() => history.state?.fyrqo === 1)
            await page.evaluate(() => {
              document.documentElement.dataset.first = ''
            })
            await page.click('#home')
            await shows(page, at('/', 'es'), 'es')
            // By the client router, without a page load. And the island that starts now speaks the language too.
            expect(await page.getAttribute('html', 'data-first')).toBe('')
            come()
            await page.click('#add')
            await page.waitForFunction(() => document.querySelector('output')?.textContent === '1')
            await shows(page, at('/', 'es'), 'es')
          })
        })

      if (navigation === 'client' && query)
        test('an island whose code comes after a link to another language starts in that one', () =>
          lateIsland(origin, '/about', '/?lang=es'))
    })

test('after a page that is in English for everybody, the next one is in the reader’s language', async () => {
  const origin = await serve('none', 'client', 'static', { '/legal': { locales: ['en'] } })
  await reader('es-ES', async (page) => {
    // Published in no other language, and the page a file host shows for an address without a file.
    for (const path of ['/legal', '/missing']) {
      await page.goto(origin + path)
      await shows(page, path, 'en')
      await page.click('#about')
      await shows(page, '/about', 'es')
      await page.goBack()
      await shows(page, path, 'en')
      await page.goForward()
      await shows(page, '/about', 'es')
    }
  })
}, 120_000)

test('an island that comes late is in the page’s language too where each has an address of its own', async () => {
  const origin = await serve('prefix-except-source', 'client', 'static')
  await lateIsland(origin, '/', '/es/about')
}, 120_000)
