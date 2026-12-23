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
const { ROUTING, NAVIGATION, HOST } = process.env
export default {
  i18n: { source: 'en', locales: ['en', 'es'], routing: ROUTING },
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

/** The origin of a server with the app built this way. */
async function serve(routing: string, navigation: string, host: string): Promise<string> {
  const app = join(folder, [routing, navigation, host].join('-'))
  for (const [file, text] of Object.entries(FILES)) {
    mkdirSync(join(app, file, '..'), { recursive: true })
    writeFileSync(join(app, file), text)
  }
  cpSync(join(root, 'packages/create-fyrqo/template/tsconfig.json'), join(app, 'tsconfig.json'))
  // The workspace's packages, as if installed.
  symlinkSync(join(root, 'examples', 'basic', 'node_modules'), join(app, 'node_modules'), 'dir')
  const build = Bun.spawnSync(['bun', join(root, 'packages/fyrqo/bin/fyrqo.ts'), 'build'], {
    cwd: app,
    env: { ...process.env, ROUTING: routing, NAVIGATION: navigation, HOST: host },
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
  // A file server as any host runs one: the file, then `.html`, then the folder's index.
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
      return new Response('Not found', { status: 404 })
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
  en: { '/': 'Welcome', '/about': 'Our story', label: 'Choose a language' },
  es: { '/': 'Bienvenidos', '/about': 'Nuestra historia', label: 'Elige un idioma' },
}

/** Runs `visit` in a new browser of a reader of `locale`: nothing may be missing or throw. */
async function reader(locale: string, visit: (page: Page) => Promise<void>): Promise<void> {
  const context = await browser.newContext({ locale })
  const wrong: string[] = []
  context.on('response', (r) => {
    if (r.status() >= 400 && !r.url().endsWith('/favicon.ico'))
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
  const path = url.pathname === '/' ? '/' : '/about'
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
    })
