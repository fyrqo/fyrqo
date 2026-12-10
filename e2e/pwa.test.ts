/**
 * End-to-end: examples/basic built with `icon` and `pwa` (and a CSP), served, and driven by a real
 * browser: the icons and manifest are linked, the service worker installs, and the app opens offline.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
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
    security: { csp: true },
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
      return (
        (await serveStatic(request, { dir: clientDir, headers: result.headers }, bunFiles)) ??
        handler(request)
      )
    },
  })
  origin = `http://localhost:${server.port}`
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})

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
  const html = await res.text()
  const register = /<script>(if\("serviceWorker"[^<]*)<\/script>/.exec(html)?.[1]
  expect(register).toBeDefined()
  const hash = new Bun.CryptoHasher('sha256').update(register ?? '').digest('base64')
  expect(csp).toContain(`'sha256-${hash}'`)
})

test('installs the service worker without CSP errors, then opens offline', async () => {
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
  expect(await page.evaluate(() => caches.keys())).toEqual([expect.stringMatching(/^fyrqo-/)])
  // Install cached the start page and the build files it loads, not the whole build.
  const cachedUrls = await page.evaluate(async () => {
    const cache = await caches.open((await caches.keys())[0] ?? '')
    return (await cache.keys()).map((r) => new URL(r.url).pathname)
  })
  expect(cachedUrls).toContain('/')
  const loaded = await page.evaluate(() =>
    performance
      .getEntriesByType('resource')
      .map((e) => new URL(e.name).pathname)
      .filter((p) => p.startsWith('/_fyrqo/')),
  )
  for (const path of loaded) expect(cachedUrls).toContain(path)
  const failed: string[] = []
  page.on('requestfailed', (r) => failed.push(new URL(r.url()).pathname))
  await context.setOffline(true)
  await page.reload()
  expect(await page.textContent('h1')).toBe('Hello from Fyrqo')
  await context.setOffline(false)
  // Offline, everything the page loads came from the cache: build files and public/ (its icon).
  expect(failed).toEqual([])
  expect(errors.filter((e) => /Content Security Policy/i.test(e))).toEqual([])
  await context.close()
})
