/**
 * End-to-end: a server in Duoryn writes pages that are islands themselves, and knows the whole address of a request
 * (`fixtures/duoryn-live.ts`). Bun alone gives the same, and a browser goes on with what was sent. Skipped without the
 * compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Browser, chromium } from 'playwright-core'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { HOSTS, LIVE_FILES, LIVE_PATHS } from './fixtures/duoryn-live.ts'

const as = (host: string): RequestInit => ({ headers: { host } })

describe.skipIf(!hasDuoryn)('pages that are islands, from a server in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  let browser: Browser
  beforeAll(async () => {
    app = bothServers('duoryn-live', LIVE_FILES)
    both = await app.serve('live', '')
    browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
    })
  }, 600_000)
  afterAll(async () => {
    await browser?.close()
    await app?.end()
  })

  test('the build compiles all of them', () => {
    expect(both.log).not.toContain('JavaScript answers')
  })

  for (const path of LIVE_PATHS)
    test(path, async () => {
      const [duo, alone] = [both.duo, both.alone].map((url) => got(url, path, as('shop.example')))
      expect(await duo).toEqual(await alone)
    })

  for (const host of HOSTS)
    test(`the site ${host}`, async () => {
      for (const path of ['/address/x?y', '/plain', '/inside']) {
        const [duo, alone] = [both.duo, both.alone].map((url) => got(url, path, as(host)))
        expect([path, await duo]).toEqual([path, await alone])
      }
    })

  test('the program answers them itself', () =>
    both.withoutJavaScript(async () => {
      for (const path of LIVE_PATHS) {
        const answer = await fetch(both.duo + path, { signal: AbortSignal.timeout(2000) })
        expect([path, answer.status]).toEqual([path, 200])
        await answer.arrayBuffer()
      }
    }))

  test('they start in a browser, which keeps the elements', async () => {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (said) => said.type() === 'error' && errors.push(said.text()))
    await page.goto(`${both.duo}/shop/tea?names=a`)
    await page.evaluate(() => document.querySelector('h1')?.toggleAttribute('data-sent', true))
    const items = page.locator('li')
    await expect
      .poll(async () => {
        await page.getByText('add').click()
        return items.count()
      })
      .toBeGreaterThan(1)
    expect(await page.locator('main > b').textContent()).toBe('many')
    await page.locator('button.count').click()
    expect(await page.locator('button.count').textContent()).toBe('3')
    expect(await page.locator('h1[data-sent]').count()).toBe(1)
    await page.goto(`${both.duo}/example`)
    await expect
      .poll(async () => {
        await page.getByText('Get a greeting').click()
        return page.locator('p[role=status]').textContent()
      })
      .toBe('Hello, you!')
    // One that has no name in its file.
    await page.goto(`${both.duo}/wide`)
    await page.locator('button.fold').scrollIntoViewIfNeeded()
    await expect
      .poll(async () => {
        await page.locator('button.fold').click()
        return page.locator('button.fold').textContent()
      })
      .toBe('shut')
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)
})
