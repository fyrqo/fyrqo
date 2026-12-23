/**
 * `fyrqo dev` updates open pages in place, driven by a real browser: an edit to a page, its CSS, a file
 * outside the app (a linked package) or an island shows up without a reload, and what did not change keeps
 * its state.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Browser, Page } from 'playwright-core'
import { chromium } from 'playwright-core'

const root = join(import.meta.dir, '..')
const temp = mkdtempSync(join(tmpdir(), 'fyrqo-dev-live-'))
const app = join(temp, 'app')
// A package the app links to from outside its folder (`file:`, a workspace): not under src/.
const linked = join(temp, 'linked')
cpSync(join(root, 'packages', 'create-fyrqo', 'template'), app, { recursive: true })
const config = join(app, 'fyrqo.config.ts')
writeFileSync(
  config,
  (await Bun.file(config).text()).replace(
    'defineConfig({',
    `defineConfig({ inlineCssLimit: 0,
  types: { generate: [['bun','generate.ts']], inputs: ['schema.txt'] },`,
  ),
)
writeFileSync(join(app, 'package.json'), '{"type":"module","private":true}')
symlinkSync(join(root, 'examples', 'basic', 'node_modules'), join(app, 'node_modules'), 'dir')
mkdirSync(linked)
writeFileSync(join(app, 'schema.txt'), 'first')
writeFileSync(
  join(app, 'generate.ts'),
  `const name=await Bun.file('schema.txt').text()
await Bun.write('src/generated.ts','export const name='+JSON.stringify(name))`,
)
writeFileSync(join(linked, 'tile.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>')
writeFileSync(join(linked, 'theme.css'), 'h1 { color: rgb(1, 2, 3); --tile:url(./tile.svg); }\n')
writeFileSync(join(linked, 'message.ts'), "export const message = 'from the package'\n")
const css = join(app, 'src', 'app.css')
writeFileSync(css, `@import "../../linked/theme.css";\n${await Bun.file(css).text()}`)
const pageFile = join(app, 'src', 'routes', '+page.tsx')
const counterFile = join(app, 'src', 'components', 'Counter.tsx')
const noteFile = join(app, 'src', 'components', 'Note.tsx')
writeFileSync(
  noteFile,
  `import { signal } from 'fyrqo'

export function Note() {
  const note = signal('')
  return (
    <p id="note">
      Note <textarea value={note.value} onInput={(e) => (note.value = e.currentTarget.value)} />
      <output>{note.value.length}</output>
    </p>
  )
}
`,
)
writeFileSync(
  pageFile,
  `import { message } from '../../../linked/message.ts'
import { name } from '../generated.ts'
import { Counter } from '../components/Counter.tsx'
import { Note } from '../components/Note.tsx'

export default function Home() {
  return (
    <>
      <h1>First title</h1>
      <p id="schema">{name}</p>
      <p id="message">{message}</p>
      <input id="typed" />
      <Counter />
      <Note />
    </>
  )
}
`,
)

const port = 4993
const origin = `http://localhost:${port}`
const proc = Bun.spawn(
  ['bun', join(root, 'packages', 'fyrqo', 'bin', 'fyrqo.ts'), 'dev', '--port', String(port)],
  { cwd: app, stdout: 'ignore', stderr: 'ignore' },
)
let browser: Browser
let page: Page

async function until(check: () => Promise<boolean>): Promise<void> {
  for (let i = 0; i < 150; i++) {
    if (await check().catch(() => false)) return
    await Bun.sleep(100)
  }
  throw new Error('timed out')
}

/** Rewrites `file` with `edit` applied, then waits for `check` in the page. */
async function change(
  file: string,
  edit: (text: string) => string,
  check: () => Promise<boolean>,
): Promise<void> {
  writeFileSync(file, edit(await Bun.file(file).text()))
  await until(check)
}

const text = (selector: string): Promise<string> =>
  page
    .locator(selector)
    .textContent()
    .then((t) => t ?? '')
const colour = (): Promise<string> => page.$eval('h1', (h) => getComputedStyle(h).color)
/** Set once; a reload clears it. */
const notReloaded = (): Promise<boolean> =>
  page.evaluate(() => Reflect.get(window, '__kept') === true)

beforeAll(async () => {
  await until(async () => (await fetch(origin, { headers: { accept: 'text/html' } })).ok)
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
  page = await browser.newPage()
  await page.goto(origin)
  await page.locator('button').click()
  await page.locator('button').click()
  await page.fill('#typed', 'still here')
  await page.evaluate(() => Reflect.set(window, '__kept', true))
  expect(await text('button')).toContain('2')
})

afterAll(async () => {
  await browser?.close()
  proc.kill()
  rmSync(temp, { recursive: true, force: true })
})

test('an edit to the page updates it in place: the island and what was typed keep their state', async () => {
  await change(
    pageFile,
    (t) => t.replace('First title', 'Second title'),
    async () => (await text('h1')) === 'Second title',
  )
  expect(await notReloaded()).toBe(true)
  expect(await text('button')).toContain('2')
  expect(await page.inputValue('#typed')).toBe('still here')
})

const documents = () => page.evaluate(() => performance.getEntriesByName(location.href).length)

test("an edit to the app's CSS swaps the stylesheet, nothing else", async () => {
  const before = await documents()
  expect(await page.locator('link[rel=stylesheet]').count()).toBeGreaterThan(0)
  await change(
    css,
    (t) => `${t}\nh1 { letter-spacing: 3px; }\n`,
    async () => (await page.$eval('h1', (h) => getComputedStyle(h).letterSpacing)) === '3px',
  )
  expect(await documents()).toBe(before)
  expect(await notReloaded()).toBe(true)
  expect(await text('button')).toContain('2')
})

test('generator inputs outside src update the page without restarting dev', async () => {
  expect(await text('#schema')).toBe('first')
  await change(
    join(app, 'schema.txt'),
    () => 'second',
    async () => (await text('#schema')) === 'second',
  )
  expect(await notReloaded()).toBe(true)
  expect(await text('button')).toContain('2')
})
test('an asset used only by CSS swaps the stylesheet without fetching the page', async () => {
  const requests = await documents()
  const tile = () => page.$eval('h1', (el) => getComputedStyle(el).getPropertyValue('--tile'))
  const before = await tile()
  expect(before).toContain('base64')
  await change(
    join(linked, 'tile.svg'),
    (s) => s.replace('/>', ' width="20"/>'),
    async () => (await tile()) !== before,
  )
  expect(await tile()).toContain('base64')
  expect(await documents()).toBe(requests)
  expect(await notReloaded()).toBe(true)
})
test('an edit to CSS in a linked package outside the app is seen', async () => {
  const before = await documents()
  expect(await colour()).toBe('rgb(1, 2, 3)')
  await change(
    join(linked, 'theme.css'),
    () => 'h1 { color: rgb(4, 5, 6); }\n',
    async () => (await colour()) === 'rgb(4, 5, 6)',
  )
  expect(await documents()).toBe(before)
  expect(await notReloaded()).toBe(true)
})

test('an edit to a module in a linked package outside the app is seen', async () => {
  await change(
    join(linked, 'message.ts'),
    () => "export const message = 'changed in the package'\n",
    async () => (await text('#message')) === 'changed in the package',
  )
  expect(await notReloaded()).toBe(true)
  expect(await text('button')).toContain('2')
})

test('a changed island keeps the local signal but binds the new event handler', async () => {
  await change(
    counterFile,
    (t) => t.replace('Clicked', 'Pressed').replace('count.value++', 'count.value += 2'),
    async () => (await text('button')).includes('Pressed 2 times'),
  )
  expect(await notReloaded()).toBe(true)
  await page.locator('button').click()
  expect(await text('button')).toContain('Pressed 4 times')
  await change(
    counterFile,
    (t) => t.replace('signal(0)', 'signal(11)'),
    async () => (await text('button')).includes('Pressed 11 times'),
  )
  await page.locator('button').click()
  expect(await text('button')).toContain('Pressed 13 times')
})

test('a changed island keeps the text of its textarea, on screen and in its signal', async () => {
  const note = page.locator('#note textarea')
  await note.fill('my long note')
  expect(await text('#note output')).toBe('12')
  await change(
    noteFile,
    (t) => t.replace('Note <textarea', 'Memo <textarea'),
    async () => (await text('#note')).includes('Memo'),
  )
  await until(async () => (await text('#note output')) === '12')
  expect(await note.inputValue()).toBe('my long note')
  await note.press('End')
  await note.pressSequentially('!')
  expect(await note.inputValue()).toBe('my long note!')
  expect(await text('#note output')).toBe('13')
  expect(await notReloaded()).toBe(true)
})

test('replacement state survives a hydration retry and belongs to the working instance', async () => {
  const original = await Bun.file(counterFile).text()
  await change(
    counterFile,
    (t) =>
      t.replace(
        '  return (',
        '  if (count.value > 11) return <div><button onClick={() => count.value++}>Recovered {count.value}</button></div>\n  return (',
      ),
    async () => (await text('button')).includes('Recovered 13'),
  )
  await page.locator('button').click()
  expect(await text('button')).toContain('Recovered 14')
  await change(
    counterFile,
    () => original,
    async () => (await text('button')).includes('Pressed 14 times'),
  )
})

test('a handler passed with a spread runs once after live updates', async () => {
  const original = await Bun.file(counterFile).text()
  const count = async () => Number.parseInt((await text('button')).replace(/\D+/, ''), 10)
  for (const word of ['Spread', 'Again']) {
    await change(
      counterFile,
      () =>
        original.replace(/onClick=\{(.+?)\}\s*>/, '{...{ onClick: $1 }}>').replace('Pressed', word),
      async () => (await text('button')).startsWith(word),
    )
    const before = await count()
    await page.locator('button').click()
    expect(await count()).toBe(before + 2)
  }
  await change(
    counterFile,
    () => original,
    async () => (await text('button')).startsWith('Pressed'),
  )
})

test('a browser error resolves to the source component in the dev overlay', async () => {
  const original = await Bun.file(counterFile).text()
  const source = original
    .replace('  return (', '  function fail() { throw new Error("dev probe") }\n  return (')
    .replace('count.value += 2', 'fail()')
    .replace('Pressed', 'Throw')
  const line = source.split('\n').findIndex((part) => part.includes('dev probe')) + 1
  await change(
    counterFile,
    () => source,
    async () => (await text('button')).startsWith('Throw'),
  )
  await page.locator('button').click()
  await until(async () => (await text('fyrqo-dev-overlay pre')).includes(`Counter.tsx:${line}:`))
  await change(
    counterFile,
    () => original,
    async () => (await text('button')).startsWith('Pressed'),
  )
  expect(await page.locator('fyrqo-dev-overlay').count()).toBe(0)
})

test('a build error shows the overlay; the fix updates the page in place', async () => {
  const good = await Bun.file(pageFile).text()
  writeFileSync(pageFile, `${good}\nexport const broken = (`)
  await until(async () => (await page.locator('fyrqo-dev-overlay').count()) === 1)
  await change(
    pageFile,
    () => good.replace('Second title', 'Third title'),
    async () => (await text('h1')) === 'Third title',
  )
  expect(await page.locator('fyrqo-dev-overlay').count()).toBe(0)
  expect(await notReloaded()).toBe(true)
})

test('live CSS accepts only generated siblings of the active stylesheet', async () => {
  const tab = await browser.newPage()
  try {
    const sent = Promise.withResolvers<(payload: string) => void>()
    await tab.routeWebSocket('**/__fyrqo/reload', (socket) => {
      sent.resolve((payload) => socket.send(payload))
    })
    await tab.goto(origin)
    const from = await tab.locator('link[rel=stylesheet]').first().getAttribute('href')
    if (!from) throw new Error('Missing dev stylesheet')
    const loaded: string[] = []
    await tab.route('**/*', (route) => {
      if (route.request().resourceType() === 'stylesheet') loaded.push(route.request().url())
      return route.fulfill({ contentType: 'text/css', body: 'body{}' })
    })
    const send = await sent.promise
    const valid = from.replace(/styles-[a-z0-9]+\.css$/, 'styles-abc123.css')
    for (const to of [
      '//other.invalid/styles-abc123.css',
      '/other/styles-abc123.css',
      `${from}?redirect`,
      valid,
    ])
      send(JSON.stringify({ type: 'css', swap: { from, to } }))
    await tab.waitForFunction(
      (href) => [...document.styleSheets].some((s) => s.href === href),
      origin + valid,
      { timeout: 5000 },
    )
    expect(loaded).toEqual([origin + valid])
  } finally {
    await tab.close()
  }
})
