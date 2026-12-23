/**
 * End-to-end: examples/basic built with `icon`, `pwa` and the strict security preset, served, and driven by a real
 * browser: the icons and manifest are linked, the service worker installs, and the app opens offline.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { securityHeaders } from '../packages/fyrqo/src/cli/builtin-plugins.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { resolveIcon } from '../packages/fyrqo/src/cli/icons.ts'
import { resolvePwa } from '../packages/fyrqo/src/cli/pwa.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, '..', 'examples', 'basic')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-pwa-e2e-'))
const outDir = join(temp, 'dist')
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
let origin = ''
let clientDir = ''
/** `Cache-Control` the server gives `/about` from now on, when set (the page became personal). */
let aboutPolicy: string | undefined

beforeAll(async () => {
  const svg = join(temp, 'icon.svg')
  writeFileSync(
    svg,
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><circle cx="32" cy="32" r="30" fill="#ff5a1f"/></svg>',
  )
  const base = await loadConfig(root)
  const icon = resolveIcon(svg, root)
  const pwa = resolvePwa({ name: 'Fyrqo basic', themeColor: '#ff5a1f' }, { name: 'basic' })
  const result = await build({
    ...base,
    outDir,
    // What a new app has: a policy with Trusted Types.
    security: securityHeaders({ preset: 'strict' }).options,
    ...(icon ? { icon } : {}),
    ...(pwa ? { pwa } : {}),
  })
  clientDir = result.clientDir
  const { handler } = (await import(result.serverEntry)) as {
    handler: (r: Request) => Promise<Response>
  }
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const response =
        (await serveStatic(request, { dir: clientDir, headers: result.headers }, bunFiles)) ??
        (await handler(request))
      if (aboutPolicy && new URL(request.url).pathname === '/about')
        response.headers.set('cache-control', aboutPolicy)
      return response
    },
  })
  origin = `http://localhost:${server.port}`
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})

/** A worker that never installs leaves `serviceWorker.ready` pending: fail before the suite's long limit. */
const LIMIT = 60_000

/** Waits for something the worker does behind an answer (it stores and deletes without making the page wait). */
async function until(check: () => Promise<boolean>): Promise<boolean> {
  for (let i = 0; i < 50; i++) {
    if (await check()) return true
    await Bun.sleep(100)
  }
  return false
}

afterAll(async () => {
  await browser?.close()
  server?.stop(true)
  rmSync(temp, { recursive: true, force: true })
})

test('the build writes the icons, the manifest and the worker; every page links them', async () => {
  for (const f of [
    'favicon.ico',
    'icons/icon.svg',
    'icons/apple-touch-icon.png',
    'icons/icon-512-maskable.png',
    'manifest.webmanifest',
    'sw.js',
  ])
    expect(existsSync(join(clientDir, f))).toBe(true)
  const manifest = JSON.parse(readFileSync(join(clientDir, 'manifest.webmanifest'), 'utf8'))
  expect(manifest).toMatchObject({
    name: 'Fyrqo basic',
    short_name: 'Fyrqo basic',
    display: 'standalone',
  })
  expect(manifest.icons).toHaveLength(4)
  const res = await fetch(origin)
  const html = await res.text()
  for (const tag of [
    '<link rel="apple-touch-icon" href="/icons/apple-touch-icon.png">',
    '<link rel="manifest" href="/manifest.webmanifest">',
  ])
    expect(html).toContain(tag)
  // The example's head has its own favicon and theme color: those stay, without duplicates.
  expect(html).toContain('<link rel="icon" href="/favicon.svg" type="image/svg+xml">')
  expect(html.match(/rel="icon"/g)).toHaveLength(1)
  expect(html.match(/name="theme-color"/g)).toHaveLength(1)
  const manifestRes = await fetch(`${origin}/manifest.webmanifest`)
  expect(manifestRes.headers.get('content-type')).toContain('application/manifest+json')
})

test('the CSP allows the registration script by its hash', async () => {
  const res = await fetch(origin)
  const csp = res.headers.get('content-security-policy') ?? ''
  expect(csp).toContain("require-trusted-types-for 'script'")
  const html = await res.text()
  const register = /<script>(if\("serviceWorker"[^<]*)<\/script>/.exec(html)?.[1]
  expect(register).toBeDefined()
  const hash = new Bun.CryptoHasher('sha256').update(register ?? '').digest('base64')
  expect(csp).toContain(`'sha256-${hash}'`)
})

test(
  'installs the service worker without CSP errors, then opens offline',
  async () => {
    const context = await browser.newContext()
    const page = await context.newPage()
    const errors: string[] = []
    page.on('console', (m) => {
      if (m.type() === 'error') errors.push(m.text())
    })
    await page.goto(origin)
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    // Controlled from the next load on (the worker claims clients when it activates).
    await page.reload()
    expect(await page.evaluate(() => Boolean(navigator.serviceWorker.controller))).toBe(true)
    // One for what the install stored, and beside it those of the visits.
    const names = (await page.evaluate(() => caches.keys())).sort()
    expect(names[0]).toMatch(/^fyrqo-[0-9a-z]+$/)
    for (const name of names.slice(1)) expect(name).toStartWith(`${names[0]}.`)
    // Install cached the start page and the build files it loads, not the whole build.
    const cachedUrls = await page.evaluate(async (name) => {
      const cache = await caches.open(name)
      return (await cache.keys()).map((r) => new URL(r.url).pathname)
    }, names[0] ?? '')
    expect(cachedUrls).toContain('/')
    // The icon the page names is precached with it.
    expect(cachedUrls).toContain('/favicon.svg')
    const loaded = await page.evaluate(() =>
      performance
        .getEntriesByType('resource')
        .map((e) => new URL(e.name).pathname)
        .filter((p) => p.startsWith('/_fyrqo/')),
    )
    for (const path of loaded) expect(cachedUrls).toContain(path)
    const failed: string[] = []
    // The browser asks for the tab's icon itself, not the page, and Chrome doesn't always send that request through
    // the service worker: offline it can fail although the icon is cached (checked above). Everything the page loads
    // must come from the cache.
    page.on('requestfailed', (r) => {
      if (new URL(r.url()).pathname !== '/favicon.svg') failed.push(new URL(r.url()).pathname)
    })
    await context.setOffline(true)
    await page.reload()
    expect(await page.textContent('h1')).toBe('Hello from Fyrqo')
    await context.setOffline(false)
    // Offline, everything the page loads came from the cache: the build files and what it uses from public/.
    expect(failed).toEqual([])
    // Islands build their HTML through the policy that registered the worker.
    await page.goto(`${origin}/counter`)
    const count = page.locator('fyrqo-island output').first()
    const before = Number(await count.textContent())
    await page.click('button[aria-label="Increment"]')
    await page.waitForFunction(
      (next) => document.querySelector('fyrqo-island output')?.textContent?.trim() === next,
      String(before + 1),
    )
    expect(errors.filter((e) => /Content Security Policy|Trusted/i.test(e))).toEqual([])
    await context.close()
  },
  LIMIT,
)

test(
  'offline, a page comes from this app’s cache only, and a page that turned private is forgotten',
  async () => {
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(origin)
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    await page.reload()
    const stored = (): Promise<string[]> =>
      page.evaluate(async () => {
        const names = (await caches.keys()).filter((k) => k.startsWith('fyrqo-'))
        const requests = names.map(async (name) => (await caches.open(name)).keys())
        return (await Promise.all(requests)).flat().map((r) => new URL(r.url).pathname)
      })
    // Another cache on the origin (another app's, say) holds a page this app never stored.
    await page.evaluate(async () => {
      const other = await caches.open('docs-1')
      await other.put(
        '/only-elsewhere',
        new Response('<h1>elsewhere</h1>', { headers: { 'content-type': 'text/html' } }),
      )
    })
    // Visited online: kept for offline.
    await page.goto(`${origin}/about`)
    expect(await until(async () => (await stored()).includes('/about'))).toBe(true)
    // The page turns personal: the answer is shown, and the copy from before goes.
    aboutPolicy = 'private, max-age=0'
    await page.goto(`${origin}/about`)
    expect(await until(async () => !(await stored()).includes('/about'))).toBe(true)
    await context.setOffline(true)
    // A tab of its own for each visit: after a failed one the browser is still putting up its error page, and
    // a visit begun in that tab meanwhile is interrupted by it.
    const offline = async (path: string): Promise<string> => {
      const tab = await context.newPage()
      try {
        await tab.goto(origin + path)
        return (await tab.textContent('h1')) ?? ''
      } catch {
        return 'NO ANSWER'
      } finally {
        await tab.close()
      }
    }
    expect(await offline('/about')).toBe('NO ANSWER')
    expect(await offline('/only-elsewhere')).toBe('NO ANSWER')
    // What this app stored still opens.
    expect(await offline('/')).toBe('Hello from Fyrqo')
    await context.setOffline(false)
    aboutPolicy = undefined
    await context.close()
  },
  LIMIT,
)
