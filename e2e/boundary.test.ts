/**
 * End-to-end: what the server receives when a form is saved after client navigation, on both servers. The
 * portable pages of `e2e/fixtures/workflow` (an order form whose fields are not all inside it, with checkboxes,
 * radios and form-associated custom elements) are built once with `--runtime rust`: the TS handler of that
 * build and the native binary serve the same pages, and a real browser saves on each. The other pages of the
 * fixture use what portable code cannot express (`getAll`, a regular expression): they stay with
 * `e2e/workflow.test.ts`, on the TS server.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { cpSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import type { Subprocess } from 'bun'
import type { Browser, Page } from 'playwright-core'
import { chromium } from 'playwright-core'
import { build } from '../packages/fyrqo/src/cli/build.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { buildRust } from '../packages/fyrqo/src/cli/rust.ts'
import { bunFiles } from '../packages/fyrqo/src/serve/hosts/bun.ts'
import { serveStatic } from '../packages/fyrqo/src/serve/index.ts'

const fixture = join(import.meta.dir, 'fixtures', 'workflow')
// Inside the repository, so the app resolves `fyrqo` as the fixture does.
const app = join(import.meta.dir, '..', '.fyrqo', 'boundary-e2e')
const origins: Record<'ts' | 'rust', string> = { ts: '', rust: '' }
let server: ReturnType<typeof Bun.serve> | undefined
let native: Subprocess | undefined
let browser: Browser

beforeAll(async () => {
  rmSync(app, { recursive: true, force: true })
  mkdirSync(join(app, 'src', 'routes'), { recursive: true })
  for (const name of ['fyrqo.config.ts', 'tsconfig.json', 'public', 'src/components'])
    cpSync(join(fixture, name), join(app, name), { recursive: true })
  for (const name of ['+layout.tsx', 'orders'])
    cpSync(join(fixture, 'src', 'routes', name), join(app, 'src', 'routes', name), {
      recursive: true,
    })
  const config = await loadConfig(app, 'production', { runtime: 'rust' })
  const result = await build(config)
  const { binary } = await buildRust(config, () => {})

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
  origins.ts = `http://localhost:${server.port}`

  const port = 41_000 + Math.floor(Math.random() * 9_000)
  native = Bun.spawn([binary, '--port', String(port), '--host', '127.0.0.1'], {
    env: { ...process.env, FYRQO_DIST: config.outDir },
    stdout: 'ignore',
    stderr: 'inherit',
  })
  origins.rust = `http://127.0.0.1:${port}`
  for (let i = 0; ; i++) {
    const up = await fetch(`${origins.rust}/_fyrqo/health`).then(
      () => true,
      () => false,
    )
    if (up) break
    if (i > 200) throw new Error('the Rust server did not start')
    await Bun.sleep(50)
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})

afterAll(async () => {
  await browser?.close()
  server?.stop(true)
  native?.kill()
  await native?.exited
  rmSync(app, { recursive: true, force: true })
})

/** Opens `path` on one server and waits for the client router and the custom elements to be running. */
async function open(origin: string, path: string): Promise<Page> {
  const page = await browser.newPage()
  await page.goto(`${origin}${path}`)
  await page.waitForFunction(
    () =>
      history.state?.fyrqo === 1 &&
      (!document.querySelector('x-field') || !!customElements.get('x-field')),
  )
  return page
}

/** Clicks `selector` and waits for the navigation it starts to end. */
async function follow(page: Page, selector: string): Promise<void> {
  const done = page.evaluate(
    () =>
      new Promise<string>((resolve) => {
        for (const name of ['end', 'cancel', 'error'])
          document.addEventListener(`fyrqo:navigate-${name}`, () => resolve(name), { once: true })
      }),
  )
  await page.click(selector)
  expect(await done).toBe('end')
}

/** Saves with the button `selector` and returns what the server received. */
async function save(page: Page, selector = 'form button'): Promise<unknown> {
  await follow(page, selector)
  return JSON.parse((await page.textContent('#received')) ?? 'null')
}

for (const runtime of ['ts', 'rust'] as const) {
  test(`${runtime}: a checkbox or radio without a value sends "on", one with value="" sends ""`, async () => {
    const page = await open(origins[runtime], '/orders/1')
    await follow(page, '#order-2')
    // The DOM still says what the server sent: no `value` where it sent none.
    expect(
      await page.evaluate(() =>
        ['rush', 'gift', 'wrap'].map((name) =>
          document.querySelector(`[name=${name}]`)?.getAttribute('value'),
        ),
      ),
    ).toEqual([null, '', 'yes'])
    const received = (await save(page)) as Record<string, unknown>
    expect([received.rush, received.gift, received.wrap, received.ship]).toEqual([
      'on',
      '',
      'yes',
      'on',
    ])
    await page.close()
  })
}
