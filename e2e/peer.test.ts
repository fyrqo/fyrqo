/**
 * `peer()` between two visitors, on Chrome's own WebRTC: no fake shows what crossing offers do to a call.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { type Browser, chromium, type Page } from 'playwright-core'
import type { Turn } from './fixtures/peer/page.ts'

let site: ReturnType<typeof Bun.serve> | undefined
let browser: Browser | undefined
let page: Page | undefined

beforeAll(async () => {
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, 'fixtures', 'peer', 'page.ts')],
  })
  const script = await built.outputs[0]?.text()
  site = Bun.serve({
    port: 0,
    fetch: () =>
      new Response(`<!doctype html><title>call</title><script type="module">${script}</script>`, {
        headers: { 'content-type': 'text/html' },
      }),
  })
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
  // A page that may use the camera gives its addresses as they are. Others give names that need multicast DNS.
  page = await browser.newPage({ permissions: ['camera', 'microphone'] })
  await page.goto(`http://localhost:${site.port}`)
}, 60_000)

afterAll(async () => {
  await browser?.close()
  site?.stop(true)
})

const calls: [string, Turn][] = [
  ['who called turns a camera on', { during: ['ann'] }],
  ['who was called turns a camera on', { during: ['bob'] }],
  ['both turn one on in the same moment', { during: ['ann', 'bob'] }],
  ['who was called has one on already', { before: ['bob'] }],
  ['both have one on already', { before: ['ann', 'bob'] }],
]
test.each(calls)('%s: the other one sees it', async (_, turn) => {
  const all = [...(turn.before ?? []), ...(turn.during ?? [])]
  expect(await page?.evaluate((turn) => globalThis.call(turn), turn)).toEqual({
    got: {
      ann: all.filter((who) => who === 'bob').length,
      bob: all.filter((who) => who === 'ann').length,
    },
    errors: [],
    states: ['stable', 'stable'],
  })
})
