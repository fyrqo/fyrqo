/**
 * End-to-end: examples/i18n (RFC 0007) in a real browser. Switching language swaps the page in
 * place, keeps island state, and never shows two languages at once; preferences render on the
 * server from the first byte. Run with `bun run e2e`.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { resolveI18n } from '../packages/fyrqo/src/cli/config.ts'
import { staticLocaleScript } from '../packages/fyrqo/src/cli/i18n/index.ts'
import { freePort } from '../scripts/local-server.ts'

const example = join(import.meta.dir, '..', 'examples', 'i18n')
const port = freePort()
const origin = `http://localhost:${port}`
let server: ReturnType<typeof Bun.spawn>
let browser: Browser

beforeAll(async () => {
  const build = Bun.spawnSync(['bun', 'run', 'build'], {
    cwd: example,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (build.exitCode !== 0) throw new Error(build.stderr.toString())
  server = Bun.spawn(['bun', join(example, 'dist', 'index.js')], {
    env: { ...process.env, PORT: String(port), FYRQO_WORKERS: '1' },
    stdout: 'pipe',
  })
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(origin)
      break
    } catch {
      await Bun.sleep(100)
    }
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})

afterAll(async () => {
  await browser?.close()
  server?.kill()
})

/** Every text on the page, by language: a state mixing two is a bug. */
const LANGUAGES: Record<string, string[]> = {
  en: ['Simple pricing', 'Add one', 'Home'],
  es: ['Precios sencillos', 'Sumar uno', 'Inicio'],
  ar: ['أسعار بسيطة', 'أضف واحدًا', 'الرئيسية'],
}

/** Records the page's language-bearing texts after every DOM change (before it is painted). */
async function watch(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { states: string[][] }
    w.states = []
    const snap = (): void => {
      const text = (s: string) => document.querySelector(s)?.textContent?.trim() ?? ''
      w.states.push([
        text('h1'),
        text('.counter button'),
        text('nav a'),
        document.documentElement.lang,
      ])
    }
    new MutationObserver(snap).observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    })
  })
}

async function states(page: Page): Promise<string[][]> {
  return page.evaluate(() => (window as unknown as { states: string[][] }).states)
}

/** The language of a state, or `mixed`. */
function languageOf(state: string[]): string {
  const [h1, button, nav, lang] = state
  const found = Object.entries(LANGUAGES).filter(([, texts]) =>
    [h1, button, nav].every((t) => texts.includes(t as string)),
  )
  return found.length === 1 && found[0]?.[0] === lang
    ? (lang as string)
    : `mixed ${JSON.stringify(state)}`
}

test('switching language swaps the page in place, keeps island state, never mixes languages', async () => {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(origin)
  expect(await page.textContent('h1')).toBe('Simple pricing')
  const output = page.locator('.counter output')
  expect((await output.textContent())?.trim()).toBe('Clicked 1 time')
  await page.click('.counter button')
  await page.waitForFunction(
    () => document.querySelector('.counter output')?.textContent?.trim() === 'Clicked 2 times',
  )
  // No reload: this survives the switch.
  await page.evaluate(() => {
    ;(window as unknown as { kept: boolean }).kept = true
  })
  await watch(page)

  await page.selectOption('select[aria-label="Language"]', 'es')
  await page.waitForFunction(() => document.documentElement.lang === 'es')
  await page.waitForFunction(
    () => document.querySelector('.counter output')?.textContent?.trim() === '2 clics',
  )
  expect(new URL(page.url()).pathname).toBe('/es')
  expect(await page.textContent('h1')).toBe('Precios sencillos')
  expect(await page.title()).toBe('Precios sencillos')
  expect(await page.getAttribute('select', 'aria-label')).toBe('Idioma')
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true)
  for (const s of await states(page)) expect(languageOf(s)).toMatch(/^(en|es)$/)

  // The island is still live, now in Spanish.
  await page.click('.counter button')
  await page.waitForFunction(
    () => document.querySelector('.counter output')?.textContent?.trim() === '3 clics',
  )

  // Arabic: right to left, its own plural rules.
  await watch(page)
  await page.selectOption('select', 'ar')
  await page.waitForFunction(() => document.documentElement.lang === 'ar')
  await page.waitForFunction(
    () => document.querySelector('.counter output')?.textContent?.trim() === '3 نقرات',
  )
  expect(await page.getAttribute('html', 'dir')).toBe('rtl')
  expect(new URL(page.url()).pathname).toBe('/ar')
  expect(await page.evaluate(() => (window as unknown as { kept?: boolean }).kept)).toBe(true)
  for (const s of await states(page)) expect(languageOf(s)).toMatch(/^(es|ar)$/)

  // Links on the page follow the locale; the choice is kept for the next visit to `/`.
  expect(await page.getAttribute('nav a', 'href')).toBe('/ar')
  const cookies = await page.context().cookies()
  expect(cookies.find((c) => c.name === 'fyrqo-locale')?.value).toBe('ar')
  expect(errors).toEqual([])
  await page.close()
})

test('a page loaded in a locale hydrates its islands with that locale’s catalog', async () => {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${origin}/es`)
  await page.click('.counter button')
  await page.waitForFunction(
    () => document.querySelector('.counter output')?.textContent?.trim() === '2 clics',
  )
  expect(await page.textContent('.counter button')).toBe('Sumar uno')
  expect(errors).toEqual([])
  await page.close()
})

test('preferences render on the server: no flash after a reload', async () => {
  const context = await browser.newContext()
  const page = await context.newPage()
  await page.goto(`${origin}/about`)
  expect(await page.getAttribute('html', 'data-text-size')).toBe('normal')
  await page.click('button[aria-pressed]')
  await page.waitForFunction(() => document.documentElement.dataset.textSize === 'large')
  // The first byte of the next page already has it.
  const res = await page.request.get(`${origin}/about`, { headers: { accept: 'text/html' } })
  expect(await res.text()).toContain('<html lang="en" dir="ltr" data-text-size="large">')
  await page.reload()
  expect(await page.getAttribute('html', 'data-text-size')).toBe('large')
  expect(await page.getAttribute('button[aria-pressed]', 'aria-pressed')).toBe('true')
  // Another tab follows.
  const other = await context.newPage()
  await other.goto(`${origin}/about`)
  await page.click('button[aria-pressed]')
  await other.waitForFunction(() => document.documentElement.dataset.textSize === 'normal')
  await context.close()
})

test('prerendered pages: one file per locale, each complete in its language', async () => {
  const client = join(example, 'dist', 'client')
  for (const [file, lang, h1] of [
    ['index.html', 'en', 'Simple pricing'],
    ['es.html', 'es', 'Precios sencillos'],
    ['ar.html', 'ar', 'أسعار بسيطة'],
    ['fr.html', 'fr', 'Tarifs simples'],
  ] as const) {
    const html = readFileSync(join(client, file), 'utf8')
    expect(html).toContain(`<html lang="${lang}"`)
    expect(html).toContain(`<h1>${h1}</h1>`)
    expect(html).toContain(
      '<link rel="alternate" hreflang="x-default" href="https://i18n.example.com/">',
    )
  }
  expect(existsSync(join(client, 'sitemap.xml'))).toBe(true)
  const page = await browser.newPage()
  await page.goto(`${origin}/es`)
  expect(await page.textContent('h1')).toBe('Precios sencillos')
  await page.close()
})

test('translated data stays request-local in HTML, during hydration and across swaps', async () => {
  const fr = ['Réseau de l’équipe', 'Adhésion', 'Membres de l’équipe']
  const en = ['Team network', 'Membership', 'Team members']
  const html = readFileSync(join(example, 'dist/client/fr.html'), 'utf8')
  for (const label of fr) expect(html).toContain(`>${label}<`)
  for (const order of [
    ['fr', 'en'],
    ['en', 'fr'],
  ])
    await Promise.all(
      order.map(async (code) => {
        const response = await fetch(origin + (code === 'fr' ? '/fr/about' : '/about'))
        const body = await response.text()
        expect(body).toContain(code === 'fr' ? 'Disponible maintenant' : 'Available now')
        for (const i of [0, 2]) expect(body).toContain(`>${(code === 'fr' ? fr : en)[i]}<`)
      }),
    )
  const page = await browser.newPage()
  await page.goto(origin + '/fr')
  await page.click('.counter button')
  const labels = page.locator('.labels span')
  expect(await labels.allTextContents()).toEqual(fr)
  for (const code of ['en', 'fr']) {
    await page.selectOption('select', code)
    await page.waitForFunction((lang) => document.documentElement.lang === lang, code)
    expect(await labels.allTextContents()).toEqual(code === 'fr' ? fr : en)
    expect(await page.textContent('.counter output')).toContain('2')
  }
  await page.close()
})

test('static negotiation keeps script, detector order, route policy, query and fragment', async () => {
  const i = resolveI18n(example, {
    source: 'en',
    locales: ['en', 'fil', 'zh-CN'],
    aliases: { 'tl-PH': 'fil' },
    routing: 'query',
    detect: ['url', 'header', 'cookie'],
    pages: { '/private': { locales: ['en'] } },
  })
  const script = await staticLocaleScript(i, 300)
  const page = await browser.newPage({ locale: 'tl-PH' })
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.context().addCookies([{ url: origin, name: 'fyrqo-locale', value: 'zh-CN' }])
  // Each page and its files in the other languages: `/guide`, `/guide.fil.html`.
  await page.route(origin + '/**', (route) => {
    const { pathname } = new URL(route.request().url())
    const [, path = '', lang = 'en'] = /^(\/\w+)(?:\.([\w-]+)\.html)?$/.exec(pathname) ?? []
    return route.fulfill({
      contentType: 'text/html',
      body: `<html lang="${lang}" data-fyrqo-page="${path}"><head><script>${script}</script></head><body>${lang}</body></html>`,
    })
  })
  try {
    for (const [address, lang] of [
      ['/private', 'en'],
      ['/guide?x=1#part', 'fil'],
      ['/guide?lang=zh-CN', 'zh-CN'],
    ] as const) {
      await page.goto(origin + address)
      await page.waitForFunction(
        ([href, text]) => location.href === href && document.body.textContent === text,
        [origin + address, lang],
        { timeout: 3000 },
      )
    }
    expect(errors).toEqual([])
  } finally {
    await page.close()
  }
})
