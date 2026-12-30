/**
 * End-to-end: a page that ends with an error at a server in Duoryn, `throw notFound()` or `throw error(403)`. The answer is
 * that of the app on Bun alone, and the program gives it itself. Skipped without the compiler (`FYRQO_DUORYN`) and where
 * Duoryn has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const ITEM = `import { error, HttpError, notFound, redirect, type RequestContext } from 'fyrqo/server'
import type { PageProps } from 'fyrqo/router'
const names: Record<string, string> = { a: 'Lamp', b: 'Chair' }
export const loader = async ({ params, url, cookies, setHeader }: RequestContext<'/item/[id]'>) => {
  setHeader('x-asked', params.id)
  if (url.searchParams.has('cookie')) cookies.set('seen', params.id)
  if (params.id === 'gone') throw error(410, 'It is <gone> & "away"')
  if (params.id === 'mine') throw error(403, 'Not yours')
  if (params.id === 'moved') throw redirect('/item/a')
  if (params.id === 'own') throw new HttpError(404, 'Kein Ding, größer')
  if (params.id === 'broken') throw new Error('secret')
  if (params.id === 'busy') throw error(503, '')
  const name = names[params.id]
  if (!name) throw notFound()
  return { name }
}
export default function Item({ data }: PageProps<'/item/[id]'>) {
  if (data.name === 'Chair') throw error(409, 'Drawn too late')
  return <h1>{data.name}</h1>
}
`
const ASKED = ['a', 'b', 'c', 'gone', 'mine', 'moved', 'own', 'broken', 'busy', 'c?cookie', 'x%20y']
/** Of these the JavaScript keeps the error without a name, which it writes to its log with a stack. */
const OWN = ASKED.filter((id) => id !== 'broken')

const page = (title: string): string => `import type { ErrorProps } from 'fyrqo/router'
export const head = { title: '${title}' }
export default function Failed({ status, message, params, url }: ErrorProps) {
  return <section class={status === 404 ? 'none' : 'other'}><h1>{status + 0} ${title}</h1>{message && <p>{message}</p>}<i>{params.id ?? 'no id'} {url.pathname}</i></section>
}
`
const layout = (name: string, more = ''): string => `import type { JSX } from 'fyrqo'
import { redirect, type RequestContext } from 'fyrqo/server'
export const loader = ({ url, params }: RequestContext) => ({ at: url.pathname, id: params.id ?? '' })
${more}
export default ({ data, children }: { data: { at: string; id: string }; children?: JSX.Element }) => <div id="${name}" title={data.at + data.id}>{children}</div>
`
const PAGES = { 'src/routes/item/[id]/+page.tsx': ITEM }

interface App {
  readonly name: string
  readonly files: Readonly<Record<string, string>>
  readonly options?: string
  /** The ones that the program answers itself. */
  readonly own?: readonly string[]
}
const APPS: readonly App[] = [
  { name: 'an app without error pages', files: PAGES },
  {
    name: 'a page for each kind of error in a layout with a loader',
    files: {
      ...PAGES,
      'src/routes/+layout.tsx': layout('all'),
      'src/routes/+404.tsx': page('nothing'),
      'src/routes/+error.tsx': page('failed'),
    },
    options: 'plugins: [compression(), etag(), requestId(), sessions()]',
  },
  {
    name: 'pages whose head is worked out',
    files: {
      ...PAGES,
      'src/routes/+layout.tsx': layout(
        'all',
        "export const head = ({ data }: { data: { at: string } }) => ({ title: 'At ' + data.at, description: data.at })",
      ),
      'src/routes/+404.tsx': page('nothing').replace(
        /^export const head .*$/m,
        'export const head = ({ url, data: { status, message } }: { url: URL; data: ErrorProps }) => ({ title: `${status}: ${message} ${url.pathname}` })',
      ),
      'src/routes/+error.tsx': page('failed').replace(
        /^export const head .*$/m,
        "export const head = ({ data }: { data: ErrorProps }) => ({ title: `Error ${data.status} at ${data.url.pathname}`, meta: [{ name: 'robots', content: data.status === 403 ? 'none' : data.message }] })",
      ),
    },
  },
  {
    name: 'only a page for a 404, hooks and a guard that lets in',
    files: {
      ...PAGES,
      'src/routes/+404.tsx': page('nothing'),
      'src/routes/item/+layout.tsx': `import type { JSX } from 'fyrqo'
import { redirect } from 'fyrqo/server'
export const guard = ({ params }: { params: { id?: string } }) => { if (params.id === 'a') throw redirect('/') }
export default ({ children }: { children?: JSX.Element }) => <main>{children}</main>
`,
      'src/hooks.ts': `import type { After, Before } from 'fyrqo/server'
const user: Before = ({ setHeader }) => { setHeader('x-hook', 'ran'); return { locals: { user: 'Ada' } } }
const late: After = ({ response }) => { response.headers.set('x-late', String(response.status)); return response }
export const before = [user]
export const after = [late]
`,
    },
    own: OWN.filter((id) => id !== 'a'),
  },
  {
    name: 'a page of its own in the folder, and a layout that the error page is not in',
    files: {
      ...PAGES,
      'src/routes/+error.tsx': page('failed'),
      'src/routes/item/+404.tsx': page('no item'),
      'src/routes/item/+layout.tsx': layout('items'),
    },
    // Any other error stands outside of a layout whose loader may have failed first.
    own: ['a', 'c', 'own', 'x%20y', 'c?cookie'],
  },
  {
    name: 'an app in two languages, with preferences',
    files: {
      ...PAGES,
      'src/routes/+error.tsx': page('failed'),
      'src/i18n/fr.json': '{}',
    },
    options: `i18n: { locales: ['en', 'fr'], source: 'en' }`,
  },
]
const HTML = { headers: { accept: 'text/html', 'accept-encoding': 'identity' } }
const ANY = { headers: { accept: '*/*', 'accept-encoding': 'identity' } }

describe.skipIf(!hasDuoryn)('pages that end with an error in Duoryn', () => {
  for (const { name, files, options = '', own = OWN } of APPS)
    describe(name, () => {
      let app: ReturnType<typeof bothServers>
      let both: Both
      beforeAll(async () => {
        app = bothServers('duoryn-failures', files)
        both = await app.serve('failures', options, {
          SESSION_SECRET: 'a secret of thirty-two letters!!',
        })
      }, 600_000)
      afterAll(() => app?.end())

      for (const id of ASKED)
        for (const prefix of name.includes('languages') ? ['', '/fr'] : [''])
          test(`${prefix}/item/${id}`, async () => {
            for (const init of [HTML, ANY, { ...HTML, method: 'HEAD' }]) {
              const path = `${prefix}/item/${id}`
              const [duo, right] = [
                await got(both.duo, path, init),
                await got(both.alone, path, init),
              ]
              for (const { headers } of [duo, right])
                for (const one of headers) if (one[0] === 'x-request-id') one[1] = 'id'
              expect(duo, JSON.stringify(init)).toEqual(right)
            }
          })
      test('the program answers itself', async () => {
        const waits: string[] = []
        await both.withoutJavaScript(async () => {
          for (const id of own)
            for (const init of [HTML, ANY]) {
              const signal = AbortSignal.timeout(1500)
              await fetch(`${both.duo}/item/${id}`, { ...init, signal, redirect: 'manual' }).catch(
                () => waits.push(`${id} ${init.headers.accept}`),
              )
            }
        })
        expect(waits, both.log).toEqual([])
      })
    })
})
