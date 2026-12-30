/** An app whose hooks set cookies, for `e2e/duoryn-cookies.test.ts`. */

/** The files of the app. */
export const COOKIE_FILES: Readonly<Record<string, string>> = {
  'src/lib/remember.ts': `import type { RequestContext } from 'fyrqo/server'
/** A cookie that a function of the hook sets. */
export function remember(ctx: RequestContext, theme: string): void {
  ctx.cookies.set('theme', theme, { path: '/', maxAge: 60 * 60, httpOnly: false })
}
`,
  'src/hooks.ts': `import { error, json, redirect } from 'fyrqo/server'
import type { After, RequestContext } from 'fyrqo/server'
import { remember } from './lib/remember.ts'

/** A visitor without a name gets one, and all that follows has it. */
const visitor = ({ cookies, url }: RequestContext) => {
  const known = cookies.get('visitor')
  if (known) return { locals: { visitor: known } }
  const made = 'v-' + url.pathname.length
  cookies.set('visitor', made, { path: '/', sameSite: 'lax' })
  return { locals: { visitor: made } }
}

const themed = (ctx: RequestContext) => {
  const theme = ctx.url.searchParams.get('theme')
  if (theme) remember(ctx, theme)
  if (theme === 'none') ctx.cookies.delete('old', { path: '/' })
}

/** What was set before stands on these answers as well. */
const gate = ({ url }: RequestContext) => {
  switch (url.searchParams.get('stop')) {
    case 'answer':
      return json({ stopped: true }, { status: 403 })
    case 'away':
      throw redirect('/plain', 303)
    case 'error':
      throw error(418, 'stopped')
  }
  return
}

export const before = [visitor, themed, gate] as const

const seen: After = ({ ctx, response }) => {
  response.headers.set('x-visitor', ctx.locals.visitor)
}
export const after = [seen]
`,
  'src/routes/plain/+server.ts': `import { json } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'
export const GET = ({ locals }: RequestContext) => json({ visitor: locals.visitor })
/** One more beside those of the hooks, and one with the same name: both lines are sent. */
export const POST = ({ cookies, locals }: RequestContext) => {
  cookies.set('seen', 'é ' + locals.visitor)
  cookies.set('theme', 'mine')
  return json({ done: true }, { status: 201 })
}
export const DELETE = () => { throw new Error('a secret') }
`,
  'src/routes/again/+server.ts': `import { json } from 'fyrqo/server'
import type { RequestContext } from 'fyrqo/server'
/** The value that a hook has just set, and not what the visitor sent. */
export const GET = ({ cookies }: RequestContext) => json({ theme: cookies.get('theme') ?? null })
`,
  'src/routes/+page.tsx': `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
export const loader = ({ locals }: RequestContext) => ({ visitor: locals.visitor })
export default ({ data }: PageProps<'/'>) => <main>Hello {data.visitor}</main>
`,
}

const KNOWN = { cookie: 'visitor=ada; theme=dark; old=1' }

/** Each path, asked by a new visitor and by one with cookies. */
export const COOKIE_CASES: readonly (readonly [path: string, init: RequestInit])[] = [
  '/plain',
  '/plain?theme=light',
  '/plain?theme=none',
  '/plain?theme=a%20b%3B%C3%A9',
  '/plain?stop=answer&theme=light',
  '/plain?stop=away&theme=light',
  '/plain?stop=error&theme=light',
  '/again',
  '/again?theme=light',
  '/',
  '/?theme=light',
  '/?stop=away',
  '/nowhere?theme=light',
]
  .flatMap((path) => [{}, KNOWN].map((headers) => [path, { headers }] as const))
  .concat(
    ['POST', 'DELETE'].flatMap((method) =>
      [{}, KNOWN].map((headers) => ['/plain?theme=light', { method, headers }] as const),
    ),
  )
