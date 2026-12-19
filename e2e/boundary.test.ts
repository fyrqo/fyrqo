/**
 * End-to-end: what the server receives when a form is saved after client navigation, on both servers. The
 * portable pages of `e2e/fixtures/workflow` (an order form whose fields are not all inside it, with checkboxes,
 * radios and form-associated custom elements, and a form with fields named like the form's own properties) are
 * built once with `--runtime rust`: the TS handler of that build and the native binary serve the same pages, and
 * a real browser saves on each. The other pages of the fixture use what portable code cannot express
 * (`getAll`, a regular expression): they stay with `e2e/workflow.test.ts`, on the TS server.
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
import { freePort } from '../scripts/local-server.ts'
import { withPendingRouter } from './pending-router.ts'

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
  for (const name of ['+layout.tsx', 'orders', 'ship'])
    cpSync(join(fixture, 'src', 'routes', name), join(app, 'src', 'routes', name), {
      recursive: true,
    })
  // Exercise the same visible island on both servers with the default loader.
  const basic = join(import.meta.dir, '..', 'examples', 'basic', 'src')
  for (const name of ['components/Counter.tsx', 'routes/counter'])
    cpSync(join(basic, name), join(app, 'src', name), { recursive: true })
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

  const port = freePort()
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

/** Re-fetches the page in place, as `refresh()` from `fyrqo/navigation` does. */
async function refresh(page: Page): Promise<void> {
  const done = page.evaluate(
    () =>
      new Promise<string>((resolve) =>
        document.addEventListener('fyrqo:navigate-end', () => resolve('end'), { once: true }),
      ),
  )
  await page.evaluate(() => {
    const shared: { go?: (href: string, options: object) => unknown } = Reflect.get(
      globalThis,
      Symbol.for('fyrqo.navigation'),
    )
    shared.go?.(location.href, { replace: true, keepScroll: true, type: 'code' })
  })
  expect(await done).toBe('end')
}

/** Edits order 1: its own fields, the ones outside the form, both custom elements, a box, a radio and a file. */
async function edit(page: Page): Promise<void> {
  await page.fill('[name=before]', 'extra #1 before')
  await page.fill('[name=note]', 'note #1')
  await page.fill('[name=after]', 'extra #1')
  await page.fill('x-field[name=contact] input', 'Ada typed')
  await page.fill('x-field[name=external] input', 'invoice 1 instructions')
  await page.check('[name=gift]')
  await page.check('[aria-label="Ship empty"]')
  await page.setInputFiles('[name=attachment]', {
    name: 'invoice-one.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.7'),
  })
}

/** What order 2 sends untouched: its own defaults, whatever was typed into order 1. */
const ORDER_2 = {
  order: '2',
  before: '',
  note: '',
  contact: 'Bea',
  external: '',
  rush: 'on',
  gift: '',
  wrap: 'yes',
  ship: 'on',
  after: '',
  attachment: '',
}

/** What order 1 sends after `edit`. */
const DRAFT_1 = {
  order: '1',
  before: 'extra #1 before',
  note: 'note #1',
  contact: 'Ada typed',
  external: 'invoice 1 instructions',
  rush: null,
  gift: '',
  wrap: null,
  ship: '',
  after: 'extra #1',
  attachment: 'invoice-one.pdf',
}

for (const runtime of ['ts', 'rust'] as const) {
  test(`${runtime}: the first counter click works before the router arrives`, async () => {
    const page = await browser.newPage()
    page.setDefaultTimeout(5000)
    try {
      const output = page.locator('.counter output')
      await withPendingRouter(page, `${origins[runtime]}/counter`, async () => {
        await page.getByRole('button', { name: 'Increment' }).click()
        await output.filter({ hasText: /^\s*4\s*$/ }).waitFor()
      })
      expect((await output.textContent())?.trim()).toBe('4')
      expect(await page.evaluate(() => history.state?.fyrqo)).toBe(1)
    } finally {
      await page.close()
    }
  })

  test(`${runtime}: fields and a file outside the form (form="…") belong to the next order once it is open`, async () => {
    const page = await open(origins[runtime], '/orders/1')
    await edit(page)
    await follow(page, '#order-2')
    expect(await page.textContent('h1')).toBe('Order 2')
    expect(await save(page)).toEqual(ORDER_2)
    await page.close()
  })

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

  test(`${runtime}: form-associated custom elements show the next order's defaults, changed or not`, async () => {
    const page = await open(origins[runtime], '/orders/1')
    await page.fill('x-field[name=contact] input', 'Ada typed')
    await page.fill('x-field[name=external] input', 'invoice 1 instructions')
    await follow(page, '#order-2')
    expect(await page.inputValue('x-field[name=contact] input')).toBe('Bea')
    expect(await page.inputValue('x-field[name=external] input')).toBe('')
    const received = (await save(page)) as Record<string, unknown>
    expect([received.contact, received.external]).toEqual(['Bea', ''])
    await page.close()
  })

  test(`${runtime}: an answer on the same order keeps what was typed, inside the form and out of it`, async () => {
    const page = await open(origins[runtime], '/orders/1')
    await edit(page)
    // Sent and answered on the same record (a validation error would be): nothing typed is lost.
    expect(await save(page)).toEqual(DRAFT_1)
    expect(await page.inputValue('x-field[name=external] input')).toBe('invoice 1 instructions')
    expect(await page.inputValue('[name=after]')).toBe('extra #1')
    // Refreshed: still the same record.
    await refresh(page)
    expect(await save(page)).toEqual(DRAFT_1)
    await page.close()
  })

  test(`${runtime}: the record id outside the form changes: the fields are the new record's`, async () => {
    const page = await open(origins[runtime], '/orders/1')
    await edit(page)
    // Same address, another record: only the hidden id, outside the form, says so.
    await page.route('**/orders/1', async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const response = await route.fetch()
      const html = (await response.text()).replace(
        '<input type="hidden" form="order" name="order" value="1">',
        '<input type="hidden" form="order" name="order" value="9">',
      )
      await route.fulfill({ response, body: html })
    })
    await refresh(page)
    await page.unroute('**/orders/1')
    expect(await save(page)).toEqual({
      order: '9',
      before: '',
      note: '',
      contact: 'Ada',
      external: '',
      rush: null,
      gift: null,
      wrap: null,
      ship: 'air',
      after: '',
      attachment: '',
    })
    await page.close()
  })

  test(`${runtime}: fields named id, action, method, target and enctype do not redirect the form`, async () => {
    const page = await open(origins[runtime], '/ship/standard')
    const fields = {
      id: 'shipping',
      action: 'preview',
      method: 'get',
      target: '_self',
      enctype: 'text/plain',
      order: '18',
    }
    await page.fill('[name=order]', '18')
    expect(await save(page, '#standard')).toEqual({ how: 'standard', multipart: true, ...fields })
    expect(new URL(page.url()).pathname).toBe('/ship/standard')
    // Answered where it was sent from: the same form, with what was typed in it.
    expect(await page.inputValue('[name=order]')).toBe('18')
    // The button's own `formaction` still wins.
    expect(await save(page, '#express')).toEqual({ how: 'express', multipart: true, ...fields })
    expect(new URL(page.url()).pathname).toBe('/ship/express')
    await page.close()
  })
}
