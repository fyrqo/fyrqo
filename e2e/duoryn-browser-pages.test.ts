/**
 * End-to-end: pages that only the browser draws (`ssr = false`), in a server in Duoryn: what the server sends is that of
 * the app on Bun alone, and the page comes to life in a browser. Skipped without the compiler (`FYRQO_DUORYN`) and where
 * Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { chromium } from 'playwright-core'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const catalog = `msgid ""\nmsgstr ""\n"Content-Type: text/plain; charset=UTF-8\\n"\n"Language: es\\n"\n\nmsgid "Loading"\nmsgstr "Cargando"\n\nmsgid "Map"\nmsgstr "Mapa"\n`
const FILES = {
  'src/locales/es.po': catalog,
  'src/routes/+layout.tsx': `import type { JSX } from 'fyrqo'
export const head = { title: 'Shop' }
export default ({ children }: { children?: JSX.Element }) => <main>{children}</main>
`,
  'src/routes/+page.tsx': 'export default () => <h1>Shop</h1>\n',
  'src/components/Count.tsx': `import { signal } from 'fyrqo'
export function Count({ from }: { from: number }) {
  const n = signal(from)
  return <button onClick={() => n.value++}>{n.value}</button>
}
`,
  'src/routes/plain/+page.tsx': `export const ssr = false
const width = () => window.innerWidth
export default function Plain() { return <p id="up">{width() > 0 ? 'wide' : 'none'}</p> }
`,
  'src/routes/map/+loading.tsx': `import { Count } from '../../components/Count.tsx'
export default function Loading() { return <div class="wait"><p>Loading</p><Count from={2} /></div> }
`,
  'src/routes/map/[id]/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import type { PageProps } from 'fyrqo/router'
import { signal } from 'fyrqo'
export const ssr = false
export const head = ({ data }: { data: { name: string } }) => ({ title: 'Map', meta: [{ name: 'place', content: data.name }] })
export const loader = ({ params, url, cookies, setHeader }: RequestContext<'/map/[id]'>) => {
  setHeader('x-map', params.id)
  return { name: params.id.toUpperCase(), q: url.searchParams.get('q'), who: cookies.get('who') ?? null, points: [1.5, 2], text: '</script><b>"&\\'' }
}
export default function Chart({ data, params, url }: PageProps<'/map/[id]'>) {
  const n = signal(0)
  return <section id="up"><h1>Map</h1><p>{document.title} {params.id} {data.name} {data.q ?? '-'} {data.points.join('|')} {data.text} {url.pathname}</p><button onClick={() => n.value++}>{n.value}</button></section>
}
`,
  'src/routes/map/hidden/+page.tsx': `import { notFound } from 'fyrqo/server'
export const ssr = false
export const loader = () => { throw notFound('No map') }
export default function Hidden() { return <p>{window.name}</p> }
`,
  'src/routes/map/sent/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
export const ssr = false
export const loader = ({ path }: RequestContext) => ({ path })
export const action = async ({ request }: RequestContext) => {
  const said = (await request.formData()).get('said')?.toString() ?? ''
  if (said) return { said, list: [1, null, 0.5], none: undefined, deep: { a: said.length } }
}
export default function Sent({ data }: { data: { path: string } }) { return <p>{data.path}{window.name}</p> }
`,
  'src/routes/island/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import { signal } from 'fyrqo'
export const action = async ({ request }: RequestContext) => {
  const said = (await request.formData()).get('said')?.toString() ?? ''
  return { said, wrong: said === '' ? 'Say something' : null }
}
export default function Island({ form }: { form?: { said: string; wrong: string | null } }) {
  const n = signal(form?.said.length ?? 0)
  return <form method="post"><input name="said" value={form?.said ?? ''} /><b>{form?.wrong}</b><button type="button" onClick={() => n.value++}>{n.value}</button></form>
}
`,
  'src/routes/unread/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
import { signal } from 'fyrqo'
export const action = async ({ request }: RequestContext) => ({ said: (await request.formData()).get('said')?.toString() ?? '' })
export default function Unread() {
  const n = signal(0)
  return <button onClick={() => n.value++}>{n.value}</button>
}
`,
  'src/routes/sends/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
export const ssr = false
export const action = async ({ request }: RequestContext) => ({ said: (await request.formData()).get('said')?.toString() ?? '' })
export default function Sends({ form }: { form?: { said: string } }) { return <p id="up">{form?.said ?? 'nothing'}</p> }
`,
}
const PATHS = [
  '/',
  '/plain',
  '/plain?a=1',
  '/map/oslo',
  '/map/a%20b?q=%3Cb%3E%22&q=2',
  '/map/hidden',
  '/map/sent',
  '/island',
  '/unread',
  '/sends',
]
/** Those with an action. */
const FORMS = ['/sends', '/map/sent', '/island', '/unread']
const HTML = { accept: 'text/html', 'accept-encoding': 'identity' }
const post = (said: string): RequestInit => ({
  method: 'POST',
  headers: { ...HTML, 'sec-fetch-site': 'same-origin' },
  body: new URLSearchParams({ said }),
})

describe.skipIf(!hasDuoryn)('pages that only the browser draws, in Duoryn', () => {
  for (const [name, options, prefixes] of [
    ['one language', '', ['']],
    ['two languages', "i18n: { source: 'en', locales: ['en', 'es'] }", ['', '/es']],
  ] as const)
    describe(name, () => {
      let app: ReturnType<typeof bothServers>
      let both: Both
      beforeAll(async () => {
        app = bothServers('duoryn-browser-pages', FILES)
        both = await app.serve('apart', options, {})
      }, 600_000)
      afterAll(() => app?.end())

      test('the program has them', () => expect(both.log).not.toContain('JavaScript answers'))
      for (const prefix of prefixes)
        for (const path of PATHS)
          test(prefix + path, async () => {
            for (const method of ['GET', 'HEAD'])
              for (const cookie of ['', 'who=ada']) {
                const init = { method, headers: { ...HTML, ...(cookie && { cookie }) } }
                expect(await got(both.duo, prefix + path, init)).toEqual(
                  await got(both.alone, prefix + path, init),
                )
              }
          })
      for (const path of FORMS)
        test(`a form to ${path}`, async () => {
          for (const prefix of prefixes)
            for (const said of ['', '<i> "ü" \\ \'&', 'x'])
              expect(await got(both.duo, prefix + path, post(said))).toEqual(
                await got(both.alone, prefix + path, post(said)),
              )
        })
      test('the program needs no JavaScript for them', async () => {
        const waits: string[] = []
        await both.withoutJavaScript(async () => {
          for (const prefix of prefixes)
            for (const path of prefix ? PATHS.slice(1) : PATHS)
              await fetch(both.duo + prefix + path, {
                headers: HTML,
                signal: AbortSignal.timeout(1500),
              }).catch(() => waits.push(prefix + path))
          for (const path of FORMS)
            await fetch(both.duo + path, { ...post('x'), signal: AbortSignal.timeout(1500) }).catch(
              () => waits.push(`POST ${path}`),
            )
        })
        expect(waits).toEqual([])
      })
      test('they come to life in a browser', async () => {
        const browser = await chromium.launch({
          executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
        })
        try {
          for (const prefix of prefixes) {
            const page = await browser.newPage()
            const errors: string[] = []
            page.on('pageerror', (error) => errors.push(String(error)))
            await page.goto(`${both.duo}${prefix}/map/oslo?q=1`)
            await page.waitForSelector('#up button')
            await page.click('#up button')
            const text = await page.textContent('#up')
            const title = prefix ? 'Mapa' : 'Map'
            expect(text).toBe(
              `${title}${title} oslo OSLO 1 1.5|2 </script><b>"&' ${prefix}/map/oslo1`,
            )
            expect(await page.locator('.wait').count()).toBe(0)
            await page.goto(`${both.duo}${prefix}/plain`)
            await page.waitForSelector('#up')
            expect(await page.textContent('#up')).toBe('wide')
            expect(errors).toEqual([])
            await page.close()
          }
        } finally {
          await browser.close()
        }
      }, 60_000)
    })
})
