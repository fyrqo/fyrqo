/** An app that reads forms and has pages with an `action`, for `e2e/duoryn-posts.test.ts`. */

/** The files of the app. `process.env.STORE` is the address of a server that counts what is changed there. */
export const POST_FILES: Readonly<Record<string, string>> = {
  'src/lib/store.ts': `export const store = () => process.env.STORE ?? ''
export const kept = async (name: string): Promise<number> => {
  const answer = await fetch(store() + '/keep', { method: 'POST', body: name })
  return Number(await answer.text())
}
export const field = (form: FormData, name: string): string => {
  const value = form.get(name)
  return typeof value === 'string' ? value.trim() : ''
}
`,
  'src/hooks.ts': `import type { After, HookRequestContext } from 'fyrqo/server'
export const before = [
  ({ request, setHeader, cookies }: HookRequestContext) => {
    setHeader('x-app', '1')
    cookies.set('visit', 'yes', { path: '/' })
    return { locals: { from: request.headers.get('x-from') ?? 'nowhere' } }
  },
]
const last: After = ({ response }) => { response.headers.append('x-order', 'app ' + response.status) }
export const after = [last]
`,
  'src/routes/api/read/+server.ts': `import { json } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo'
import { field } from '../../../lib/store.ts'
export const POST = async ({ request }: RequestContext) => {
  const form = await request.formData()
  const kind = form.get('kind')
  return json({
    name: String(form.get('name') ?? 'none'),
    has: form.has('name'),
    all: form.getAll('tag').map(String),
    kind: typeof kind === 'string' ? kind.length : null,
    as: (form.get('name') as string | null)?.length ?? -1,
    sure: form.has('name') ? (form.get('name') as string).toUpperCase() : '',
    trimmed: field(form, 'name'),
    strange: String(form.get('a b&c=é') ?? ''),
  })
}
`,
  'src/routes/api/keep/+server.ts': `import { json } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo'
import { field, kept } from '../../../lib/store.ts'
export const POST = async ({ request }: RequestContext) => {
  const form = await request.formData()
  return json({ count: await kept(field(form, 'name')) }, { status: 201 })
}
`,
  // An action of each kind of outcome, before and after a change.
  'src/routes/login/+page.tsx': `import { error, notFound, redirect } from 'fyrqo/server'
import type { PageProps, RequestContext } from 'fyrqo'
import { field, kept } from '../../lib/store.ts'

export const loader = ({ cookies, request, locals }: RequestContext<'/login'>) => ({
  who: cookies.get('who') ?? 'nobody',
  gone: cookies.get('old') ?? 'gone',
  method: request.method,
  from: locals.from,
})

export const action = async ({ request, cookies, setHeader, url }: RequestContext<'/login'>) => {
  const form = await request.formData()
  const name = field(form, 'name')
  const does = field(form, 'does')
  setHeader('x-action', does)
  if (!name) return { problem: 'Who are you?', name }
  if (does === 'away') return redirect('/home?from=' + encodeURIComponent(name))
  if (does === 'refuse') return error(403, 'Not you, ' + name)
  if (does === 'crash') throw new Error('a secret')
  const count = await kept(name)
  cookies.set('who', name, { path: '/', httpOnly: true })
  if (does === 'gone') cookies.delete('old', { path: '/' })
  if (does === 'throw') throw redirect('/home', 303)
  if (does === 'missing') return notFound('No ' + name)
  if (does === 'late') throw new Error('a late secret')
  if (does === 'nothing') return undefined
  if (does === 'answer') return new Response('plain ' + name, { status: 202 })
  return does === 'choice' && url.searchParams.has('go')
    ? redirect('/home')
    : { problem: undefined, name: name + ' é \\u2028 <b>', count: count > 0, list: [{ id: 1.5, on: true, no: null }] }
}

export default function Login({ data, form }: PageProps<'/login'>) {
  return (
    <main>
      <p id="who">{data.who} {data.gone} {data.method} {data.from}</p>
      <form method="post"><input name="name" value={form?.name ?? ''} /></form>
      <pre>{JSON.stringify(form ?? null)}</pre>
    </main>
  )
}
`,
  // The program draws the page behind the action too.
  'src/routes/note/+page.tsx': `import { error, redirect } from 'fyrqo/server'
import type { PageProps, RequestContext } from 'fyrqo'
import { field, kept } from '../../lib/store.ts'

export const loader = ({ url, setHeader }: RequestContext<'/note'>) => {
  setHeader('x-loader', 'yes')
  if (url.searchParams.has('lost')) throw error(404, 'No such note')
  if (url.searchParams.has('away')) throw redirect('/home', 307)
  return { path: url.pathname }
}
export const head = ({ data }: Pick<PageProps<'/note'>, 'data'>) => ({ title: 'Note ' + data.path })

interface Said { ok: boolean; text: string; count: number; all: string[]; more?: { at: string | null; is: string } }

export const action = async ({ request, cookies, setHeader }: RequestContext<'/note'>): Promise<Said | undefined> => {
  const form = await request.formData()
  const does = field(form, 'does')
  setHeader('x-action', does)
  setHeader('x-loader', 'no')
  const wrong = { ok: false, text: does, count: does === 'uncounted' ? Number('x') : 1.5, all: ['a', '<b>'] }
  if (does === 'wrong' || does === 'uncounted') return wrong
  await kept(does)
  cookies.set('note', 'made', { path: '/' })
  if (does === 'nothing') return undefined
  return { ok: true, text: does + ' é \\u2028 <i>', count: does === 'late' ? Number('x') : does === 'much' ? Number('Infinity') : -2, all: [], more: { at: null, is: 'x' } }
}

export default function Note({ data, form }: PageProps<'/note'>) {
  if (form?.text.startsWith('dark')) throw new Error('a secret in the dark')
  return (
    <main>
      <p title={form?.text ?? 'none'}>{data.path} {form ? (form.ok ? 'kept' : 'not kept') : 'new'}</p>
      {form && <ul>{form.all.map((one) => <li>{one}</li>)}</ul>}
      {form?.more && <b>{form.more.is} {String(form.more.at)}</b>}
      <i>{form?.count}</i>
    </main>
  )
}
`,
  // The page itself stays JavaScript, its action does not.
  'src/routes/raw/+page.tsx': `import type { PageProps, RequestContext } from 'fyrqo'
import { kept } from '../../lib/store.ts'
const COUNTS = new Map<string, unknown>([['a', 1]])
export async function action({ request }: RequestContext<'/raw'>) {
  const form = await request.formData()
  await kept('raw')
  return { size: form.getAll('name').length }
}
export default function Raw({ form }: PageProps<'/raw'>) {
  return <p>{String(COUNTS.get('a'))} {form?.size ?? 'none'}</p>
}
`,
  // An action that never reads its form, and one without an answer of its own.
  'src/routes/press/+page.tsx': `import type { PageProps } from 'fyrqo'
import { kept } from '../../lib/store.ts'
export const action = async () => { await kept('press') }
export default function Press({ form }: PageProps<'/press'>) {
  return <p>{form === undefined ? 'nothing' : 'something'}</p>
}
`,
  'src/routes/checked/+page.tsx': `import { route, s } from 'fyrqo/openapi'
import type { PageProps } from 'fyrqo'
export const action = route({ body: s.object({ name: s.string({ minLength: 2 }) }) }, (_ctx, { body }) => ({ hello: body.name }))
export default function Checked({ form }: PageProps<'/checked'>) {
  return <pre>{JSON.stringify(form ?? null)}</pre>
}
`,
}

/** The same of an app with languages, sessions, guards, limits and what hears of errors. */
export const AROUND_FILES: Readonly<Record<string, string>> = {
  'src/lib/store.ts': POST_FILES['src/lib/store.ts'] ?? '',
  'src/hooks.ts': `import type { HandleError } from 'fyrqo/server'
export const handleError: HandleError = ({ error, status }) => {
  console.error('told of ' + status + ': ' + (error instanceof Error ? error.message : 'nothing'))
}
`,
  'src/routes/+layout.tsx': `import type { LayoutProps } from 'fyrqo'
export default ({ children }: LayoutProps) => <div class="all">{children}</div>
`,
  'src/routes/inside/+layout.tsx': `import type { LayoutProps } from 'fyrqo'
import type { Guard } from 'fyrqo/router'
export const guard: Guard = ({ request }) => request.headers.get('x-key') === 'open'
export default ({ children }: LayoutProps) => <section>{children}</section>
`,
  'src/routes/inside/[id]/+page.tsx': `import { error, redirect } from 'fyrqo/server'
import { s } from 'fyrqo/openapi'
import type { PageProps, RequestContext } from 'fyrqo'
import { field, kept } from '../../../lib/store.ts'
export const search = s.object({ page: s.integer({ minimum: 1 }).optional() })
export const loader = ({ params }: RequestContext<'/inside/[id]'>) => ({ id: params.id })
export const action = async ({ request, params, locale, session }: RequestContext<'/inside/[id]'>) => {
  const form = await request.formData()
  const does = field(form, 'does')
  const who = session.id === undefined ? 'no one' : 'someone'
  if (does === 'early') return redirect('/inside/1')
  await kept(params.id + ' ' + locale)
  if (does === 'away') return redirect('/inside/2')
  if (does === 'late') throw new Error('late ' + params.id)
  if (does === 'refuse') throw error(409, 'taken')
  if (does === 'long') return { text: '${'é'.repeat(3000)}', locale }
  return { text: 'saved ' + params.id + ' ' + who, locale }
}
export default function Inside({ data, form, search }: PageProps<'/inside/[id]'>) {
  return <p title={String(search.page ?? 1)}>{data.id} {form?.text ?? 'none'} {form?.locale ?? ''}</p>
}
`,
  'src/routes/some/+page.tsx': `import type { PageProps } from 'fyrqo'
import { kept } from '../../lib/store.ts'
export const action = async () => { await kept('some'); return { done: true } }
export default function Some(props: PageProps<'/some'>) {
  return <p>{String(props.form?.done)}</p>
}
`,
}

export const AROUND_OPTIONS = `i18n: { source: 'en', locales: ['en', 'fr'], routing: 'prefix-except-source' },
rules: { '/inside/**': { bodyLimit: 60 }, '/some': { rateLimit: { limit: 2, window: 86400 } } },
plugins: [sessions(), etag()],`

const FORM = 'application/x-www-form-urlencoded'
const enc = (text: string) => new TextEncoder().encode(text)

/** A body with its type. */
interface Sent {
  readonly body: string | Uint8Array<ArrayBuffer>
  readonly type?: string
}

const plain = (body: string): Sent => ({ body, type: FORM })
const parts = (body: string, type = 'multipart/form-data; boundary=x1'): Sent => ({
  body: body.replaceAll('\n', '\r\n'),
  type,
})
const part = (name: string, value: string, more = '') =>
  `--x1\nContent-Disposition: form-data; name="${name}"${more}\n\n${value}\n`

/** Bodies of forms, well made and not, by what they are. */
export const FORMS: Readonly<Record<string, Sent>> = {
  plain: plain('name=ada&tag=a&tag=b&kind=x'),
  'plus and percent': plain('name=+a+b%20c%2B&a+b%26c%3D%C3%A9=y&kind='),
  empty: plain(''),
  'empty names and values': plain('&&=x&name&tag=&=&name=second'),
  'broken escapes': plain('name=%zz%4&tag=%'),
  'bytes that are no text': {
    body: new Uint8Array([...enc('name='), 0xff, 0xc3, 0x28]),
    type: FORM,
  },
  'raw letters': plain('name=é😀&tag=\u2028'),
  'half of a character': plain('name=%C3&tag=%F0%9F'),
  'a mark at the start': {
    body: new Uint8Array([0xef, 0xbb, 0xbf, ...enc('name=ada')]),
    type: FORM,
  },
  'a mark in a value': plain('name=%EF%BB%BFada'),
  'a type with a charset': { body: 'name=ada', type: `${FORM};charset=UTF-8` },
  'a type in capitals': { body: 'name=ada', type: 'Application/X-WWW-Form-Urlencoded' },
  'a type of text': { body: 'name=ada', type: 'text/plain' },
  'no type': { body: 'name=ada' },
  'a type of JSON': { body: '{"name":"ada"}', type: 'application/json' },
  parts: parts(`${part('name', 'ada')}${part('tag', 'a')}${part('tag', 'b\nc')}--x1--\n`),
  'a quoted boundary': parts(
    `${part('name', 'ada')}--x1--\n`,
    'multipart/form-data; boundary="x1"',
  ),
  'no boundary': parts(`${part('name', 'ada')}--x1--\n`, 'multipart/form-data'),
  'another boundary': parts(`${part('name', 'ada')}--x1--\n`, 'multipart/form-data; boundary=x2'),
  'no end': parts(part('name', 'ada')),
  'nothing in it': parts('--x1--\n'),
  'no bytes': parts(''),
  'letters in parts': parts(`${part('name', 'é😀')}--x1--\n`),
  'quotes in a name': parts(`${part('a%22b', 'x')}${part('name', 'ada')}--x1--\n`),
  'no name': parts('--x1\nContent-Disposition: form-data\n\nx\n--x1--\n'),
  'a file': parts(
    `${part('name', 'ada')}--x1\nContent-Disposition: form-data; name="kind"; filename="a.txt"\nContent-Type: text/plain\n\nabc\n--x1--\n`,
  ),
  'an empty file': parts(
    `${part('name', 'ada')}--x1\nContent-Disposition: form-data; name="kind"; filename=""\nContent-Type: application/octet-stream\n\n\n--x1--\n`,
  ),
}

/** What the action of `/login` does by its field `does`. */
export const DOES = [
  ...['away', 'refuse', 'crash', 'gone', 'throw', 'missing', 'late', 'nothing', 'answer', 'choice'],
  '',
] as const

/** What the action of `/note` does by its field `does`. */
export const NOTES = ['wrong', 'uncounted', 'nothing', 'late', 'much', 'dark', 'kept'] as const

/** Those that change something in the store. */
export const CHANGES: ReadonlySet<string> = new Set(
  DOES.filter((does) => !['away', 'refuse', 'crash'].includes(does)),
)
