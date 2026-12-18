/**
 * End-to-end (RFC 0014): examples/basic built with a before-paint module and a strict Content Security Policy, in a
 * real browser. On a prerendered page with a saved state the first frame already has the attribute, the policy
 * allows the script, and in-place navigation keeps what it set.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { prerenderPages } from '../packages/fyrqo/src/cli/prerender.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, '..', 'examples', 'basic')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-before-paint-e2e-'))
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
let origin = ''

beforeAll(async () => {
  const base = await loadConfig(root)
  const result = await build({
    ...base,
    outDir: join(temp, 'dist'),
    app: { ...base.app, navigation: 'client' },
    beforePaint: {
      ...base.beforePaint,
      modules: [join(import.meta.dir, 'fixtures', 'before-paint', 'mode.ts')],
    },
    security: {
      ...base.security,
      csp: { 'style-src': ["'self'"], 'style-src-attr': ["'unsafe-inline'"] },
    },
  })
  await prerenderPages(result.serverEntry, result.clientDir, () => {})
  const { handler } = (await import(result.serverEntry)) as {
    handler: (r: Request) => Promise<Response>
  }
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      return (
        (await serveStatic(
          request,
          { dir: result.clientDir, headers: result.headers },
          bunFiles,
        )) ?? handler(request)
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

/** A page with a saved `e2e-prefs` copy, that records what `<html>` had at the first frame, and every problem. */
async function withSavedMode(mode: string): Promise<{ page: Page; problems: string[] }> {
  const page = await browser.newPage()
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text())
  })
  await page.addInitScript((saved) => {
    localStorage.setItem(
      'fyrqo:e2e-prefs',
      JSON.stringify({ v: 1, f: 1, w: Date.now(), d: [{ mode: 1 }, saved] }),
    )
    document.addEventListener('securitypolicyviolation', (e) =>
      console.error(`violation: ${e.violatedDirective} ${e.blockedURI}`),
    )
    // Runs before the first paint: what the page shows in its first frame.
    requestAnimationFrame(() =>
      Reflect.set(window, 'e2eFirstFrame', document.documentElement.dataset.mode),
    )
  }, mode)
  return { page, problems }
}

test('a prerendered page has the saved state in its first frame, under a strict policy', async () => {
  const { page, problems } = await withSavedMode('dark')
  const res = await page.goto(`${origin}/about`)
  expect(res?.headers()['content-security-policy']).toContain("'sha256-")
  await page.waitForFunction(() => Reflect.get(window, 'e2eFirstFrame') !== undefined)
  expect(await page.evaluate(() => Reflect.get(window, 'e2eFirstFrame'))).toBe('dark')
  expect(await page.evaluate(() => document.documentElement.dataset.parsed)).toBe('true')
  expect(problems).toEqual([])
  await page.close()
})

test('in-place navigation keeps what the script set; it runs once per page load', async () => {
  const { page, problems } = await withSavedMode('dark')
  await page.goto(`${origin}/about`)
  await page.evaluate(() => {
    document.documentElement.dataset.mode = 'changed-here'
    const a = document.createElement('a')
    a.href = '/counter'
    a.id = 'e2e-link'
    a.textContent = 'counter'
    document.querySelector('fyrqo-outlet')?.append(a)
  })
  await page.click('#e2e-link')
  await page.waitForURL(`${origin}/counter`)
  await page.waitForSelector('#e2e-link', { state: 'detached' })
  // Not run again: a new run would have set it back to the saved `dark`.
  expect(await page.evaluate(() => document.documentElement.dataset.mode)).toBe('changed-here')
  expect(problems).toEqual([])
  await page.close()
})
