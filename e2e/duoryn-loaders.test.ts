/**
 * End-to-end: loaders that answer in the place of their page, `return redirect('/login')` or `throw notFound()`, in a
 * server in Duoryn. The app on Bun alone answers the same. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn
 * has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

const LOADERS = {
  always: "() => redirect('/new')",
  thrown: "() => { throw redirect('/new', 308) }",
  missing: "() => { throw notFound('No map') }",
  some: "({ url }: RequestContext) => { if (url.search) return redirect('/new' + url.search); return { a: 1 } }",
  either: "({ url }: RequestContext) => url.search ? redirect('/new') : { a: 1 }",
  other: "({ url }: RequestContext) => url.search === '' ? { a: 1 } : error(403, 'No')",
  waits:
    "async ({ url }: RequestContext) => { if (url.search) return error(403, 'No'); return { a: 1 } }",
  nested:
    "({ url }: RequestContext) => url.search ? url.search.length > 4 ? notFound() : redirect('/new', 308) : [1, 2]",
  loop: "async ({ url }: RequestContext) => { for (const x of [1, 2]) { if (url.search && x > 1) return redirect('/new?x=' + x) } return { a: 1 } }",
  cookie:
    "({ url, cookies, setHeader }: RequestContext) => { cookies.set('a', 'b'); setHeader('x-seen', 'yes'); switch (url.search) { case '?a=1': return redirect('/new'); default: return { a: 1 } } }",
} as const
const page = (
  name: string,
  loader: string,
): string => `import { error, notFound, redirect, type RequestContext } from 'fyrqo/server'
import type { PageProps } from 'fyrqo/router'
export const loader = ${loader}
export default ({ data }: PageProps<'/${name}'>) => <p>${name === 'always' || name === 'thrown' || name === 'missing' ? '' : '{JSON.stringify(data)}'}</p>
`
const FILES = {
  'src/routes/new/+page.tsx': 'export default () => <p>new</p>\n',
  'src/routes/+404.tsx': 'export default () => <h1>None</h1>\n',
  'src/routes/in/+layout.tsx': `import type { JSX } from 'fyrqo'
import { redirect, type RequestContext } from 'fyrqo/server'
async function load({ cookies }: RequestContext) {
  const who = cookies.get('who')
  if (!who) return redirect('/new?from=in')
  return { who }
}
export { load as loader }
export default ({ data, children }: { data: { who: string }; children?: JSX.Element }) => <main title={data.who}>{children}</main>
`,
  'src/routes/in/+page.tsx': 'export default () => <p>in</p>\n',
  // In a `try`, what is returned is not caught, and what is thrown would be.
  'src/routes/tries/+page.tsx': page(
    'tries',
    "({ url }: RequestContext) => { try { if (url.search) return redirect('/new') } catch { return { a: 2 } } return { a: 1 } }",
  ),
  ...Object.fromEntries(
    Object.entries(LOADERS).map(([name, loader]) => [
      `src/routes/${name}/+page.tsx`,
      page(name, loader),
    ]),
  ),
}
const PATHS = [...Object.keys(LOADERS), 'in', 'tries'].flatMap((name) =>
  ['', '?a=1', '?a=12'].map((search) => `/${name}${search}`),
)

describe.skipIf(!hasDuoryn)('loaders that answer, in Duoryn', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-loaders', FILES)
    both = await app.serve('loaders', '', {})
  }, 600_000)
  afterAll(() => app?.end())

  test('only the one in a `try` stays JavaScript', () => {
    const told = both.log.split('JavaScript answers')[1]?.split('packaging')[0] ?? ''
    expect(told.match(/\/\w+: line/g)).toEqual(['/tries: line'])
  })
  for (const path of PATHS)
    test(path, async () => {
      for (const accept of ['text/html', '*/*'])
        for (const cookie of ['', 'who=ada']) {
          const headers = { accept, 'accept-encoding': 'identity', ...(cookie && { cookie }) }
          expect(await got(both.duo, path, { headers, redirect: 'manual' })).toEqual(
            await got(both.alone, path, { headers, redirect: 'manual' }),
          )
        }
    })
})
