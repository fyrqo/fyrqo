/**
 * The local translation editor (`i18n.editor`) of `fyrqo dev` in a real browser: its forms save, approve and reject,
 * the catalog and the running app follow, and a form of another origin changes nothing.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type Browser, chromium, type Page } from 'playwright-core'
import { parsePo } from '../packages/fyrqo/src/cli/i18n/po.ts'
import { startLocal } from '../scripts/local-server.ts'

const root = join(import.meta.dir, '..')
const app = mkdtempSync(join(tmpdir(), 'fyrqo-editor-'))
const catalog = join(app, 'src', 'locales', 'es.po')
let browser: Browser
let origin: string
let stop: () => void = () => {}

beforeAll(async () => {
  for (const [file, text] of Object.entries({
    'package.json': '{"type":"module","private":true}',
    'fyrqo.config.ts':
      "export default { i18n: { source: 'en', locales: ['en', 'es'], editor: true } }",
    'src/routes/+page.tsx': `export default function Home() {
  return <main><h1>Welcome home</h1><p>Opening hours</p><p>Read the guide</p></main>
}`,
    // One text without a translation, and two drafts.
    'src/locales/es.po': `msgid ""
msgstr ""
"Language: es\\n"

#: src/routes/+page.tsx:2
msgid "Welcome home"
msgstr ""

#: src/routes/+page.tsx:2
#, fuzzy, ai
msgid "Opening hours"
msgstr "Horario"

#: src/routes/+page.tsx:2
#, fuzzy, ai
msgid "Read the guide"
msgstr "Lee la guerra"
`,
  })) {
    mkdirSync(join(app, file, '..'), { recursive: true })
    writeFileSync(join(app, file), text)
  }
  cpSync(join(root, 'packages/create-fyrqo/template/tsconfig.json'), join(app, 'tsconfig.json'))
  // The workspace's packages, as if installed.
  symlinkSync(join(root, 'examples', 'basic', 'node_modules'), join(app, 'node_modules'), 'dir')
  const cli = join(root, 'packages', 'fyrqo', 'bin', 'fyrqo.ts')
  const dev = await startLocal(
    'fyrqo dev',
    (port) =>
      Bun.spawn(['bun', cli, 'dev', '--port', String(port)], {
        cwd: app,
        stdout: 'ignore',
        stderr: 'ignore',
      }),
    '/',
  )
  stop = () => dev.proc.kill()
  origin = dev.origin
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})

afterAll(async () => {
  await browser?.close()
  stop()
  rmSync(app, { recursive: true, force: true })
})

const entry = (msgid: string) => {
  const found = parsePo(readFileSync(catalog, 'utf8')).entries.find((e) => e.msgid === msgid)
  return { text: found?.msgstr[0], flags: found?.flags }
}
/** The editor's form of one text. */
const form = (page: Page, msgid: string) => page.locator('form', { hasText: msgid })
const editor = () => `${origin}/_fyrqo/dev/translations?locale=es`

test('saves, approves and rejects', async () => {
  const page = await browser.newPage()
  try {
    await page.goto(editor())
    const press = async (msgid: string, button: string, state: string) => {
      await Promise.all([
        page.waitForEvent('load'),
        form(page, msgid).getByRole('button', { name: button }).click(),
      ])
      expect(page.url()).toBe(editor())
      expect(await form(page, msgid).locator('small').textContent()).toStartWith(state)
    }
    await form(page, 'Welcome home').locator('textarea').fill('Bienvenidos a casa')
    await press('Welcome home', 'Save', 'Approved')
    expect(entry('Welcome home')).toEqual({ text: 'Bienvenidos a casa', flags: [] })
    await press('Opening hours', 'Approve', 'Approved')
    expect(entry('Opening hours')).toEqual({ text: 'Horario', flags: [] })
    await press('Read the guide', 'Reject', 'Rejected')
    expect(entry('Read the guide')).toEqual({ text: '', flags: ['rejected'] })
    // The running app shows it.
    await page.goto(`${origin}/es`)
    await page.locator('h1', { hasText: 'Bienvenidos a casa' }).waitFor()
  } finally {
    await page.close()
  }
})

test('a form of another origin changes nothing', async () => {
  const before = readFileSync(catalog, 'utf8')
  const other = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: () =>
      new Response(
        `<form method="post" action="${editor()}"><input name="action" value="approve"><button>Send</button></form>`,
        { headers: { 'content-type': 'text/html' } },
      ),
  })
  const page = await browser.newPage()
  try {
    await page.goto(other.url.href)
    const [answer] = await Promise.all([
      page.waitForResponse((r) => r.request().method() === 'POST'),
      page.click('button'),
    ])
    expect(answer.status()).toBe(403)
    expect(readFileSync(catalog, 'utf8')).toBe(before)
  } finally {
    await page.close()
    await other.stop(true)
  }
})
