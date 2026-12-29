/**
 * End-to-end: the islands of pages that a server in Duoryn writes itself (`fixtures/duoryn-pages.ts`) start in a real
 * browser, which goes on with the elements that it was sent. `duoryn-main.test.ts` compares the HTML with Bun's. Skipped
 * without the compiler (`FYRQO_DUORYN`) and where Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type ChildProcess, spawn } from 'node:child_process'
import { join, resolve } from 'node:path'
import { type Browser, chromium, type Page } from 'playwright-core'
import { thisSystem } from '../packages/fyrqo/src/cli/languages/systems.ts'
import { linkFyrqo, projects, TSCONFIG } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { freePort } from '../scripts/local-server.ts'
import { PAGE_FILES } from './fixtures/duoryn-pages.ts'

const runs = Boolean(process.env.FYRQO_DUORYN) && thisSystem()?.startsWith('linux-x64') === true
const cli = resolve(import.meta.dir, '../packages/fyrqo/bin/fyrqo.ts')
const { create, remove } = projects()

describe.skipIf(!runs)('islands in the pages of a server in Duoryn', () => {
  const url = `http://127.0.0.1:${freePort()}`
  let server: ChildProcess | undefined
  let browser: Browser

  beforeAll(async () => {
    const root = create({
      'package.json': '{"name":"shop","private":true,"type":"module"}',
      'tsconfig.json': TSCONFIG,
      ...PAGE_FILES,
    })
    linkFyrqo(root, { typescript: true })
    const run = Bun.spawnSync([process.execPath, cli, 'build', '--runtime', 'duoryn'], {
      cwd: root,
    })
    if (!run.success) throw new Error(`${run.stdout}${run.stderr}`)
    for (const page of ['load', 'later', 'flow', 'children'])
      expect(String(run.stdout)).toContain(`GET /islands/${page}`)
    const { port, hostname } = new URL(url)
    server = spawn(process.execPath, [join(root, 'dist', 'index.js')], {
      cwd: root,
      stdio: 'ignore',
      env: { ...process.env, NODE_ENV: 'production', PORT: port, HOST: hostname },
    })
    browser = await chromium.launch({
      executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
    })
  }, 240_000)

  afterAll(async () => {
    await browser?.close()
    server?.kill()
    remove()
  })

  /** Opens `path` and marks its elements before any script of the app has run, then lets the scripts go. */
  async function open(path: string): Promise<{ page: Page; errors: string[] }> {
    const page = await browser.newPage()
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    page.on('console', (said) => said.type() === 'error' && errors.push(said.text()))
    const go = Promise.withResolvers<void>()
    await page.route('**/*.js', async (route) => {
      await go.promise
      await route.continue()
    })
    await page.goto(url + path, { waitUntil: 'commit' })
    await page.locator('main, ul').first().waitFor()
    await page.evaluate(() => {
      for (const one of document.body.querySelectorAll('*')) one.toggleAttribute('data-sent', true)
    })
    go.resolve()
    return { page, errors }
  }

  /** The texts of the elements that fit, each with whether the server had sent it. */
  const shown = (page: Page, selector: string): Promise<string[]> =>
    page
      .locator(selector)
      .evaluateAll((all) =>
        all.map((one) => `${one.textContent}${one.hasAttribute('data-sent') ? '' : ' (new)'}`),
      )

  test('those that start with the page and those that wait to be seen', async () => {
    const { page, errors } = await open('/islands/load?show=ocva')
    const other = page.locator('button').first()
    await expect
      .poll(async () => {
        await other.click()
        return other.textContent()
      })
      .toBe('on ocva')
    await page.locator('button.count').first().click()
    await page.locator('button.count').first().click()
    await expect
      .poll(() => shown(page, 'button.count'))
      .toEqual(['Count 3 / 6 many', 'Count 2 / 4 '])
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)

  test('lists, conditions and computed values go on from what was sent', async () => {
    const { page, errors } = await open('/islands/later?q=a&start=3')
    const field = page.locator('input')
    await field.scrollIntoViewIfNeeded()
    await expect
      .poll(async () => {
        await field.fill('é')
        return page.locator('div ul li').count()
      })
      .toBe(1)
    await field.fill('nowhere')
    await expect.poll(() => shown(page, 'div > i')).toEqual(['none (new)'])
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)

  test('children of an island are those that were sent', async () => {
    const { page, errors } = await open('/islands/children?q=q')
    const first = page.locator('section').first()
    await expect
      .poll(async () => {
        await first.click()
        return first.locator('b').count()
      })
      .toBe(0)
    await first.click()
    await expect.poll(() => first.locator('b').textContent()).toBe('one')
    expect(await shown(page, 'section:first-of-type h2')).toContain('q')
    expect(errors).toEqual([])
    await page.close()
  }, 60_000)
})
