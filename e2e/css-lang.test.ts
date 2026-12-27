/** Lists of languages in `:lang()`, which Chrome does not know: the rules apply there, built and in dev. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { type Browser, chromium } from 'playwright-core'
import { buildApp } from '../packages/fyrqo/src/cli/build-command.ts'
import { loadConfig } from '../packages/fyrqo/src/cli/config.ts'
import { projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { devServer } from '../packages/fyrqo/test/cli/fixtures/dev.ts'

const { create, remove } = projects()
let browser: Browser
beforeAll(async () => {
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})
afterAll(async () => {
  await browser?.close()
  remove()
})

const files = {
  'fyrqo.config.ts': "export default { portable: false, app: { lang: 'my' } }\n",
  'src/app.css': `:root:lang(th, my) p { letter-spacing: 1px }
:root:is([dir='rtl'], :lang(th, my)) a { letter-spacing: 2px }
:root:is(:lang(th), :lang(my)) i { letter-spacing: 3px }
:root:not(:lang(en, 'th')) b { letter-spacing: 4px }
:root:lang(en, th) :is(p, a, i, b) { letter-spacing: 9px }
`,
  'src/routes/+page.tsx': `export const prerender = true
export default () => <main><p>p</p><a href="/">a</a><i>i</i><b>b</b></main>
`,
}

/** The letter spacing of the page's elements. */
async function shown(html: string): Promise<string[]> {
  const page = await browser.newPage()
  try {
    await page.setContent(html)
    return await page.evaluate(() =>
      [...document.querySelectorAll('main > *')].map((el) => getComputedStyle(el).letterSpacing),
    )
  } finally {
    await page.close()
  }
}

const SPACED = ['1px', '2px', '3px', '4px']

test('after a build', async () => {
  const root = create(files)
  await buildApp(await loadConfig(root, 'production'), { sbom: false, version: '1.0.0' })
  const html = await Bun.file(join(root, 'dist/client/index.html')).text()
  expect(await shown(html)).toEqual(SPACED)
})

test('in dev', async () => {
  const dev = await devServer(create(files))
  try {
    expect(await shown(await (await dev.get('/')).text())).toEqual(SPACED)
  } finally {
    await dev.stop()
  }
})
