/**
 * End-to-end: the API reference page (RFC 0031 §7) of examples/basic in a real browser. "Try it" sends real requests
 * and shows the response; a credential is entered once, kept in this tab only and sent only with the operations that
 * name its scheme; the color scheme toggle survives a reload; `/` searches and Enter goes to the result.
 * Run with `bun test e2e/api-docs.test.ts` (or `bun run e2e`). Set CHROME_PATH to use a specific Chrome/Chromium.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { freePort } from '../scripts/local-server.ts'

const example = join(import.meta.dir, '..', 'examples', 'basic')
const port = freePort()
const origin = `http://localhost:${port}`
const ID = '0e1d2c3b-4a59-4687-9a1b-2c3d4e5f6a7b'
const KEY = 'k-only-for-greeting-7f3a'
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
}, 120_000)

afterAll(async () => {
  await browser?.close()
  server?.kill()
})

/** A fresh tab (its own storage) on the reference page, its script running. */
async function docs(colorScheme: 'light' | 'dark' = 'light'): Promise<Page> {
  const context = await browser.newContext({ colorScheme })
  const page = await context.newPage()
  await page.goto(`${origin}/docs/api`)
  // The script shows the copy buttons: it has run.
  await page.waitForSelector('.fq-copy:not([hidden])')
  return page
}

/** Opens an operation's "Try it" and sends it; the response panel once it shows a status. */
async function send(page: Page, id: string, fields: Record<string, string> = {}): Promise<void> {
  const op = page.locator(`#${id}`)
  await op.locator('.fq-try > summary').click()
  for (const [name, value] of Object.entries(fields))
    await op.locator(`.fq-tryf [name="${name}"]`).fill(value)
  await op.locator('.fq-tryf button[type="submit"]').click()
  await op.locator('.fq-out .fq-st').waitFor()
}

test('"Try it" sends the request built from the fields and shows the real response', async () => {
  const page = await docs()
  const urls: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/api/users/')) urls.push(r.url())
  })
  await send(page, 'getApiUsersId', { 'path:id': ID, 'query:limit': '7' })
  expect(urls).toHaveLength(1)
  const url = new URL(urls[0] ?? '')
  expect(url.pathname).toBe(`/api/users/${ID}`)
  expect(url.searchParams.get('limit')).toBe('7')

  const out = page.locator('#getApiUsersId .fq-out')
  // Status, time and size.
  expect(await out.locator('.fq-st').textContent()).toMatch(/^200( OK)? · \d+ ms · \d+ bytes?$/)
  expect(await out.locator('.fq-rh pre').textContent()).toContain('content-type: application/json')
  // The body as text: pretty JSON in a code element, no markup made from it.
  const code = out.locator('pre > code')
  expect(await code.evaluate((c) => c.childElementCount)).toBe(0)
  const body = JSON.parse((await code.textContent()) ?? '')
  expect(body).toMatchObject({ id: ID, name: 'Ada', limit: 7 })
  await page.context().close()
})

test('a credential is entered once, kept in this tab only, and sent only where its scheme is named', async () => {
  const page = await docs()
  const sent: { method: string; url: string; headers: Record<string, string> }[] = []
  page.on('request', (r) => sent.push({ method: r.method(), url: r.url(), headers: r.headers() }))

  await page.locator('#fq-auth-open').click()
  await page.locator('#fq-auth input[name="apiKey"]').fill(KEY)
  await page.locator('#fq-auth button[value="save"]').click()
  expect(await page.locator('#fq-auth-open').textContent()).toBe('Credentials (1)')

  const stored = await page.evaluate(() => {
    const all = (s: Storage) =>
      Array.from({ length: s.length }, (_, i) => s.getItem(s.key(i) ?? '') ?? '').join('\n')
    return { session: all(sessionStorage), local: all(localStorage) }
  })
  expect(stored.session).toContain(KEY)
  expect(stored.local).not.toContain(KEY)

  // `api.security` of examples/basic: GET /api/v1/greeting takes a bearer token or the key (`X-Api-Key`), POST
  // /api/v1/drafts a bearer token only, GET /api/users/{id} neither.
  await send(page, 'getApiUsersId', { 'path:id': ID })
  // The page opens on the latest version (v2): version 1's operations show once it is picked.
  await page.locator('#fq-ver').selectOption('v1')
  await send(page, 'getApiV1Greeting')
  await send(page, 'postApiV1Drafts')
  const withKey = sent.filter((r) => Object.values(r.headers).some((v) => v.includes(KEY)))
  expect(withKey.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual([
    'GET /api/v1/greeting',
  ])
  expect(withKey[0]?.headers['x-api-key']).toBe(KEY)
  // Nowhere else: no URL, no other request, nothing in the page.
  expect(sent.some((r) => r.url.includes(KEY))).toBe(false)
  expect(await page.content()).not.toContain(KEY)
  // `securityCheck: 'enforce'`: the key passes; the deprecated version says so in its headers.
  const greeting = page.locator('#getApiV1Greeting .fq-out')
  expect(await greeting.locator('.fq-st').textContent()).toMatch(/^200/)
  const headers = (await greeting.locator('.fq-rh pre').textContent()) ?? ''
  expect(headers).toMatch(/^deprecation: @\d+$/m)
  expect(headers).toMatch(/^sunset: .*2027/m)
  // No bearer token: the page says what is missing, and the server answers 401.
  const drafts = page.locator('#postApiV1Drafts .fq-out')
  expect(await drafts.locator('.fq-st').textContent()).toMatch(/^401/)
  expect(await drafts.textContent()).toContain(
    'Sent without credentials: set bearer under Credentials.',
  )

  // Forget clears it.
  await page.locator('#fq-auth-open').click()
  await page.locator('#fq-auth .fq-clear').click()
  await page.locator('#fq-auth button[value="close"]').click()
  expect(
    await page.evaluate(() => sessionStorage.getItem(`fq:${location.pathname}:auth`)),
  ).toBeNull()
  await page.context().close()
})

test('the color scheme: the toggle sets it on <html>, and it survives a reload', async () => {
  const page = await docs('light')
  const scheme = () =>
    page.evaluate(() => getComputedStyle(document.documentElement).colorScheme.trim())
  const background = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  expect(await scheme()).toBe('light dark')
  const light = await background()

  await page.locator('#fq-theme').click()
  expect(await scheme()).toBe('dark')
  expect(await background()).not.toBe(light)
  await page.reload()
  await page.waitForSelector('.fq-copy:not([hidden])')
  expect(await scheme()).toBe('dark')

  // Back to the system's (light here): nothing is kept.
  await page.locator('#fq-theme').click()
  expect(await scheme()).toBe('light dark')
  expect(await background()).toBe(light)
  await page.reload()
  await page.waitForSelector('.fq-copy:not([hidden])')
  expect(await scheme()).toBe('light dark')
  expect(await page.evaluate(() => localStorage.getItem('fq-scheme'))).toBeNull()
  await page.context().close()
})

test('search: `/` focuses it, a path fragment narrows the list, Enter goes to the operation', async () => {
  const page = await docs()
  await page.keyboard.press('/')
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('fq-q')
  await page.keyboard.type('news/ref')

  const listed = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLAnchorElement>('.fq-nav li > a')]
      .filter((a) => a.checkVisibility())
      .map((a) => a.getAttribute('href')),
  )
  expect(listed).toEqual(['#postNewsRefresh'])
  expect(await page.locator('#fq-count').textContent()).toBe('1 result')
  const shown = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.fq-op')].filter((o) => !o.hidden).map((o) => o.id),
  )
  expect(shown).toEqual(['postNewsRefresh'])

  await page.keyboard.press('Enter')
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('postNewsRefresh')
  expect(new URL(page.url()).hash).toBe('#postNewsRefresh')
  expect(await page.locator('#postNewsRefresh').isVisible()).toBe(true)
  await page.context().close()
})
