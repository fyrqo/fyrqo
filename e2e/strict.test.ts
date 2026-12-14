/**
 * End-to-end: examples/basic built with Trusted Types enforced, Subresource Integrity and client navigation, driven
 * by a real browser. Islands load (their `import()` checked by the import map), react, and pages navigate in place
 * with no policy violation; a module whose bytes changed is refused.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, '..', 'examples', 'basic')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-strict-e2e-'))
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
let origin = ''
let clientDir = ''

beforeAll(async () => {
  const base = await loadConfig(root)
  const result = await build({
    ...base,
    outDir: join(temp, 'dist'),
    app: { ...base.app, navigation: 'client' },
    security: {
      ...base.security,
      sri: true,
      csp: {
        'require-trusted-types-for': ["'script'"],
        'trusted-types': ['fyrqo'],
      },
    },
  })
  clientDir = result.clientDir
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

/** A page that records policy violations and errors. */
async function watched(): Promise<{ page: Page; problems: string[] }> {
  const page = await browser.newPage()
  const problems: string[] = []
  page.on('pageerror', (e) => problems.push(e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') problems.push(m.text())
  })
  await page.addInitScript(() =>
    document.addEventListener('securitypolicyviolation', (e) =>
      console.error(`violation: ${e.violatedDirective} ${e.blockedURI}`),
    ),
  )
  return { page, problems }
}

test('islands load and react under Trusted Types and SRI, with no violation', async () => {
  const { page, problems } = await watched()
  await page.goto(`${origin}/counter`)
  expect(await page.locator('script[type="importmap"]').count()).toBe(1)
  await page.click('button[aria-label="Increment"]')
  await page.waitForFunction(
    () => document.querySelector('fyrqo-island output')?.textContent?.trim() === '4',
  )
  // Client navigation parses the next page (a Trusted Types sink) and morphs it in.
  await page.evaluate(() => Reflect.set(window, 'e2eMark', 1))
  await page.evaluate(() => {
    const a = document.createElement('a')
    a.href = '/about'
    a.id = 'e2e-link'
    a.textContent = 'about'
    document.querySelector('fyrqo-outlet')?.append(a)
  })
  await page.click('#e2e-link')
  await page.waitForURL(`${origin}/about`)
  await page.waitForSelector('#e2e-link', { state: 'detached' })
  expect(await page.evaluate(() => Reflect.get(window, 'e2eMark'))).toBe(1)
  expect(problems).toEqual([])
  await page.close()
})

test('a module changed after the build is refused', async () => {
  const map: { integrity: Record<string, string> } = JSON.parse(
    (await (await fetch(`${origin}/counter`, { headers: { accept: 'text/html' } })).text()).match(
      /<script type="importmap">(.*?)<\/script>/,
    )?.[1] ?? '{}',
  )
  const counter = Object.keys(map.integrity).find((u) => u.includes('Counter'))
  expect(counter).toBeDefined()
  const file = join(clientDir, counter ?? '')
  writeFileSync(file, `${readFileSync(file, 'utf8')}\n// changed`)
  // Precompressed copies would still have the old bytes.
  for (const ext of ['.br', '.gz', '.zst']) rmSync(`${file}${ext}`, { force: true })
  const { page, problems } = await watched()
  await page.goto(`${origin}/counter`)
  await page.click('button[aria-label="Increment"]')
  await page.waitForTimeout(500)
  expect(problems.join('\n')).toMatch(/integrity/i)
  // Still the server's count: the island never ran.
  expect((await page.locator('fyrqo-island output').textContent())?.trim()).toBe('3')
  await page.close()
})
