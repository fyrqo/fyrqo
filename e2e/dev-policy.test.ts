/** `fyrqo dev` tries the Content-Security-Policy of the build: nothing is blocked, and the page says what would be. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { cpSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { type Browser, chromium, type Page } from 'playwright-core'

const root = join(import.meta.dir, '..')
const app = mkdtempSync(join(tmpdir(), 'fyrqo-dev-policy-'))
// The starter has the strict preset, so Trusted Types.
cpSync(join(root, 'packages/create-fyrqo/template'), app, { recursive: true })
symlinkSync(join(root, 'examples/basic/node_modules'), join(app, 'node_modules'), 'dir')
writeFileSync(join(app, 'package.json'), '{"type":"module","private":true}')
function add(path: string, source: string): void {
  mkdirSync(dirname(join(app, path)), { recursive: true })
  writeFileSync(join(app, path), source)
}
add(
  'src/components/Drawing.tsx',
  `import { onMount, signal } from 'fyrqo'
export function Drawing(props: { svg: string }) {
  let box: HTMLElement | undefined
  const ready = signal(false)
  onMount(() => {
    if (box) box.innerHTML = props.svg
    ready.value = true
  })
  return <p id="drawing" ref={(el) => (box = el)} data-ready={String(ready.value)} />
}
`,
)
add(
  'src/routes/drawing/+page.tsx',
  `import { Drawing } from '../../components/Drawing.tsx'
export default () => <Drawing svg="<svg id='drawn'></svg>" />
`,
)
add(
  'src/components/Call.tsx',
  `import { signal } from 'fyrqo'
export function Call() {
  const said = signal('')
  const call = () => fetch('http://127.0.0.1:9/').catch(() => (said.value = 'no answer'))
  return <button id="call" onClick={call}>Call {said.value}</button>
}
`,
)
add(
  'src/routes/call/+page.tsx',
  `import { Call } from '../../components/Call.tsx'
export default () => <Call />
`,
)

const port = 4987
const origin = `http://localhost:${port}`
const proc = Bun.spawn(
  ['bun', join(root, 'packages/fyrqo/bin/fyrqo.ts'), 'dev', '--port', String(port)],
  { cwd: app, stdout: 'ignore', stderr: 'ignore' },
)
let browser: Browser

beforeAll(async () => {
  for (let i = 0; i < 150; i++) {
    if (
      await fetch(origin).then(
        ({ ok }) => ok,
        () => false,
      )
    )
      break
    await Bun.sleep(100)
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})
afterAll(async () => {
  await browser?.close()
  proc.kill()
  rmSync(app, { recursive: true, force: true })
})

/** A page, and what its console says. */
async function open(path: string): Promise<{ page: Page; said: string[] }> {
  const page = await browser.newPage()
  const said: string[] = []
  page.on('console', (message) => said.push(message.text()))
  page.on('pageerror', (error) => said.push(String(error)))
  await page.goto(origin + path, { waitUntil: 'networkidle' })
  return { page, said }
}
const overlay = (page: Page) => page.locator('fyrqo-dev-overlay')

test('an app that keeps to its policy hears nothing', async () => {
  const { page, said } = await open('/')
  await page.locator('button').first().click()
  expect(await overlay(page).count()).toBe(0)
  expect(said.filter((text) => /polic|refuse|\[fyrqo\]/i.test(text))).toEqual([])
  await page.close()
})

test('HTML from a string is written, and the overlay says that the build refuses it', async () => {
  const { page, said } = await open('/drawing')
  await page.locator('#drawing[data-ready=true]').waitFor()
  expect(await page.locator('#drawn').count()).toBe(1)
  const text = await overlay(page).locator('.box').textContent()
  expect(text).toContain('Refused in the build')
  expect(text).toContain('Trusted Types')
  // The line of the source, not that of the bundle.
  await overlay(page).getByText('Drawing.tsx:6').waitFor()
  expect(said.filter((line) => line.includes('of your build refuses')).length).toBe(1)
  await page.keyboard.press('Escape')
  expect(await overlay(page).count()).toBe(0)
  await page.close()
})

test('an address that the policy does not name is said in the console alone', async () => {
  const { page, said } = await open('/call')
  await page.locator('#call').click()
  await page.getByText('Call no answer').waitFor()
  expect(said.join('\n')).toContain('http://127.0.0.1:9/ is not in `connect-src`')
  expect(await overlay(page).count()).toBe(0)
  await page.close()
})
