/**
 * End-to-end: the control-flow components and `<Image>` in islands that are live, changed afterwards by real
 * clicks and keys in a real browser. One case per finding of the GPT audit of 2026-12-12 (73 to 77), which
 * reproduced each in Chromium, Firefox and WebKit: a label and an action kept the previous account, a row
 * addressed by its position reached another row, Retry could not recover a first failure, a late answer to an
 * older request erased a newer record's draft, and an image kept the previous record's source.
 *
 * `e2e/fixtures/components` has the islands, one per finding, all on `/`.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const root = join(import.meta.dir, 'fixtures', 'components')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-components-e2e-'))
let server: ReturnType<typeof Bun.serve> | undefined
let browser: Browser
let origin = ''

beforeAll(async () => {
  const result = await build({ ...(await loadConfig(root)), outDir: join(temp, 'dist') })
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

/** Opens the page and waits until the island `id` is live (its `onMount` marks it). */
async function open(id: string): Promise<Page> {
  const page = await browser.newPage()
  await page.goto(`${origin}/`)
  await page.waitForSelector(`#${id}[data-ready]`)
  return page
}

test('Show: the label and the action follow the account (finding 73)', async () => {
  const page = await open('show')
  expect(await page.textContent('#show .account')).toBe('Ada')
  await page.click('#show .bea')
  // Before the fix the label stayed Ada, and choosing it chose Ada.
  expect(await page.textContent('#show .account')).toBe('Bea')
  await page.click('#show .account')
  expect(await page.textContent('#show output')).toBe('Bea')
  await page.close()
})
