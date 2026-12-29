/** An app whose guards, loaders and endpoints read the visitor's session, for `duoryn-session.test.ts`. */
import { sealSession } from '#server/session'

export const COOKIE = '__Host-fyrqo-session'

const NEW = 'a new secret of more than 32 characters'
const OLD = 'ein älteres Geheimnis mit mehr als 32 Zeichen'
export const SECRETS = `${NEW} , ${OLD}`

export const SESSION_PLUGINS = 'plugins: [sessions()],'

const TYPED = `import type { EndpointHandler } from 'fyrqo/server'
import { error, json, redirect } from 'fyrqo/server'\n`

export const SESSION_FILES = {
  'src/session.d.ts': `declare module 'fyrqo/router' {
  interface SessionData {
    user: string
    role: 'admin' | 'member'
    visits: number
    cart: { id: string; count: number }[]
    team?: { name: string; lead: string | null }
  }
  interface Locals { user?: string }
}
export {}\n`,
  'src/routes/+page.tsx': `import type { PageProps } from 'fyrqo'
import type { RequestContext } from 'fyrqo/server'
export const loader = ({ session }: RequestContext) => ({ user: session.get('user') ?? 'nobody', cart: session.get('cart') ?? [] })
export default (props: PageProps<'/'>) => <ul><li>{props.data.user}</li>{props.data.cart.map((c) => <li>{c.id} {c.count}</li>)}</ul>\n`,
  // It does not ask for the session, so its answer is for everybody. The cookie is looked at all the same.
  'src/routes/plain/+server.ts': `${TYPED}export const GET: EndpointHandler = () => json({ plain: true })\n`,
  'src/routes/me/+server.ts': `${TYPED}export const GET: EndpointHandler = (ctx) => {
  const { session } = ctx
  const age = session.authAge()
  return json({ user: session.get('user') ?? null, team: session.get('team') ?? null, visits: session.get('visits') ?? 0,
    has: session.has('user'), odd: session.has('toString'), isNew: session.isNew, signedIn: age !== undefined && age >= 100 })
}
export const POST: EndpointHandler = async (ctx) => json({ to: ctx.session.get('user') ?? null }, { status: 201 })\n`,
  'src/routes/id/+server.ts': `${TYPED}export const GET: EndpointHandler = (ctx) => json({ id: ctx.session.id })\n`,
  'src/routes/public/+server.ts': `${TYPED}export const GET: EndpointHandler = (ctx) =>
  json({ user: ctx.session.has('user') }, { headers: { 'cache-control': 'public, max-age=9' } })\n`,
  // The usual guard of an app with sign-ins, for all below it.
  'src/routes/app/+layout.ts': `import type { RequestContext } from 'fyrqo/server'
import { redirect } from 'fyrqo/server'
export const guard = (ctx: RequestContext) => { if (!ctx.session.has('user')) throw redirect('/login', 303) }
export const before = [(ctx: RequestContext) => ({ locals: { user: ctx.session.get('user') } })]\n`,
  'src/routes/app/+server.ts': `${TYPED}export const GET: EndpointHandler = (ctx) => json({ user: ctx.locals.user ?? null })\n`,
  'src/routes/app/admin/+server.ts': `${TYPED}import type { Guard } from 'fyrqo'
export const guard: Guard = (ctx) => ctx.session.get('role') === 'admin'
export const GET: EndpointHandler = () => json({ admin: true })\n`,
  // These change it, or read what nobody has said the type of.
  'src/routes/out/+server.ts': `${TYPED}export const POST: EndpointHandler = (ctx) => { ctx.session.destroy(); return json({ out: true }) }\n`,
  'src/routes/in/+server.ts': `${TYPED}export const POST: EndpointHandler = async (ctx) => {
  await ctx.session.regenerate()
  ctx.session.set('user', 'ada')
  return json({ user: ctx.session.get('user') })
}\n`,
  'src/routes/other/+server.ts': `${TYPED}export const GET: EndpointHandler = (ctx) => json({ other: ctx.session.get('nobody said') ?? null })\n`,
}

const now = (): number => Math.floor(Date.now() / 1000)

const ADA = { user: 'ada', role: 'admin', visits: 3, cart: [{ id: 'tea', count: 2 }] } as const

/** What browsers may send, by what it is. The first ones the program answers itself. */
export async function cookies(): Promise<{ mine: [string, string][]; others: [string, string][] }> {
  const at = now()
  const made = async (more: object = {}, secret = NEW, name = COOKIE): Promise<string> =>
    `${COOKIE}=${await sealSession({ i: 'id-1', d: { ...ADA }, c: at - 500, a: at - 100, r: at - 300, ...more }, secret, name)}`
  const good = await made()
  return {
    mine: [
      ['no cookie', ''],
      ['another cookie', 'theme=dark'],
      ['an empty one', `${COOKIE}=`],
      ['a session', good],
      ['one among others', `theme=dark; ${good}; b=1`],
      ['the first of two', `${good}; ${await made({ d: { user: 'eve' } })}`],
      ['one in quotes', `${COOKIE}="${good.slice(COOKIE.length + 1)}"`],
      ['one of the older secret', await made({}, OLD)],
      ['one without a sign-in', await made({ r: undefined })],
      ['one with no values', await made({ d: {} })],
      ['a member', await made({ d: { user: 'bob', role: 'member' } })],
      [
        'characters of all kinds',
        await made({ d: { user: 'Zoë 🦊 "x" \\ \u2028', visits: -0.5 } }),
      ],
      ['a team', await made({ d: { user: 'ada', team: { name: 'a', lead: null } } })],
      ['a clock that is ahead', await made({ c: at + 50, a: at + 50 })],
    ],
    others: [
      ['one that is written anew', await made({ a: at - 500 })],
      ['one that nobody used for long', await made({ a: at - 1900 })],
      ['one that is too old', await made({ c: at - 90_000 })],
      ['one of another secret', await made({}, 'a secret that this app does not have')],
      ['one of another cookie', await made({}, NEW, 'other')],
      ['one that is cut', good.slice(0, -3)],
      ['one that is changed', `${good.slice(0, -6)}AAAAAA`],
      ['no session at all', `${COOKIE}=v1.`],
      ['another version', good.replace('=v1.', '=v2.')],
      ['one with an owner', await made({ o: 'ada', m: '' })],
      ['values of other types', await made({ d: { user: 5, cart: 'none', visits: '3' } })],
      ['a value that is null', await made({ d: { user: null } })],
    ],
  }
}

export const SESSION_ASKS: readonly (readonly [string, string?])[] = [
  ['/'],
  ['/plain'],
  ['/plain', 'HEAD'],
  ['/me'],
  ['/me', 'POST'],
  ['/public'],
  ['/app'],
  ['/app/admin'],
  ['/other'],
]
