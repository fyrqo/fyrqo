/**
 * A package with a form of its object in Duoryn (RFC 0051), and an app that calls it in the ways that apps do. It keeps
 * each document in a file, which its two forms share, and both note in another file what was called.
 */

import { rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

/** The variable with the folder of the documents. */
export const SHELF = 'SHELF_DIR'

const PACKAGE = {
  'package.json': JSON.stringify({
    name: 'shelf',
    version: '1.0.0',
    type: 'module',
    exports: { '.': { types: './index.d.ts', default: './index.js' } },
    fyrqo: {
      native: {
        duoryn: './native/shelf.duo',
        exports: ['DB', 'shelf'],
        parts: ['collection', 'guests', 'guests.earlier'],
        asks: [
          'version',
          'collection.get',
          'collection.find',
          'collection.has',
          'collection.odd',
          'guests.pass',
          'guests.earlier.pass',
        ],
        calls: ['collection.put', 'collection.remove', 'collection.bump'],
      },
    },
  }),
  'index.d.ts': `export interface Collection<T> {
  get(id: string): Promise<T | undefined>
  find(id: string, fallback?: T | null): Promise<T | null>
  has(id: string): Promise<boolean>
  put(id: string, doc: T): Promise<{ id: string; size: number }>
  remove(id: string): Promise<void>
  /** Gives what only JavaScript can tell. */
  odd(id: string): Promise<string>
  /** The same after a change. */
  bump(id: string): Promise<number>
  /** Its Duoryn file doesn't have it. */
  clear(id: string): Promise<boolean>
}
export interface Guests { pass(token: string): Promise<{ user: string } | null> }
export interface Shelf<S = Record<string, unknown>> {
  version(): Promise<string>
  /** A property, and one within it: parts that are no calls. */
  readonly guests: Guests & { readonly earlier: Guests }
  collection<N extends keyof S & string>(name: N): Collection<S[N]>
}
export const DB: Shelf
export function shelf<S>(): Shelf<S>
`,
  'index.js': `import { appendFileSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
const at = (name) => process.env.${SHELF} + '/' + name
const note = (path) => appendFileSync(at('calls'), 'javascript ' + path + '\\n')
const read = (file) => { try { return JSON.parse(readFileSync(at(file), 'utf8')) } catch { return undefined } }
const collection = (name) => ({
  async get(id) { note('get'); return read(name + '-' + id) },
  async find(id, fallback = null) { note('find'); return read(name + '-' + id) ?? fallback },
  async has(id) { note('has'); return read(name + '-' + id) !== undefined },
  async put(id, doc) {
    note('put')
    if (id === 'locked') throw new Error('the document is locked')
    const text = JSON.stringify(doc)
    writeFileSync(at(name + '-' + id), text)
    return { id, size: text.length }
  },
  async remove(id) { note('remove'); rmSync(at(name + '-' + id), { force: true }) },
  async odd(id) { note('odd'); return 'odd ' + id },
  async bump(id) { note('bump'); return 1 },
  async clear(id) { note('clear'); return true },
})
const pass = (kind) => async (token) => { note(kind + '.pass'); return token === 'none' ? null : { user: kind + ' ' + token } }
export const DB = { async version() { note('version'); return '1' }, collection, guests: { pass: pass('guests'), earlier: { pass: pass('guests.earlier') } } }
export const shelf = () => DB
`,
  'native/shelf.duo': `record Call { name: Text, id: Text }

private fn at(name: Text) -> Text uses env { return environment("${SHELF}").getOr("") + "/" + name }

private fn note(path: Text) uses env, files { let _ = appendFile(at("calls"), "duoryn " + path + "\\n") }

/// The part of a list of JSON texts that begins at \`from\`, up to its end.
private fn partsOf(given: Text) -> Result<List<Text>> {
    var parts = emptyList<Text>()
    var depth = 0
    var from = 1
    var quoted = false
    var skip = false
    let data = given.asBytes()
    for i in 0..data.len {
        let c = data[i]
        if skip { skip = false } else if quoted {
            if c == 92 { skip = true }
            if c == 34 { quoted = false }
        } else if c == 34 { quoted = true } else if c == 91 || c == 123 { depth += 1 } else if c == 93 || c == 125 {
            depth -= 1
            if depth == 0 && i > from { parts.push(given.slice(from, i)) }
        } else if c == 44 && depth == 1 {
            parts.push(given.slice(from, i))
            from = i + 1
        }
    }
    return Ok(parts)
}

fn call(path: Text, given: Text) -> Result<Text> uses env, files {
    let lists = partsOf(given)?
    if path == "version" {
        note("version")
        return Ok("\\"1\\"")
    }
    if path == "guests.pass" || path == "guests.earlier.pass" {
        note(path)
        // A property has a list of its own, an empty one.
        if lists.len != path.split(".").len || lists[0] != "[]" { return Err("not given as lists: " + given) }
        let token = fromJson<List<Text>>(lists[lists.len - 1])?[0]
        let kind = path.slice(0, path.len - ".pass".len)
        return Ok(if token == "none" { "null" } else { "{\\"user\\":" + toJson(kind + " " + token) + "}" })
    }
    let name = fromJson<List<Text>>(lists[0])?[0]
    let args = partsOf(lists[1])?
    let id = fromJson<List<Text>>("[" + args[0] + "]")?[0]
    let method = path.slice(path.indexOf(".") + 1, path.len)
    note(method)
    let file = at(name + "-" + id)
    match method {
        "get" { return Ok(readText(file).getOr("")) }
        "find" { return Ok(readText(file).getOr(if args.len > 1 { args[1] } else { "null" })) }
        "has" { return Ok(match readText(file) { Ok(_text) { "true" } Err(_why) { "false" } }) }
        "put" {
            if id == "locked" { return Err("the document is locked") }
            writeFile(file, args[1])?
            return Ok("{\\"id\\":" + args[0] + ",\\"size\\":" + intText(args[1].len) + "}")
        }
        "remove" {
            let _ = deleteFile(file)
            return Ok("")
        }
        else { return Err("") }
    }
}
`,
}

/** The files of an app with that package. */
export const BOUND_FILES: Readonly<Record<string, string>> = {
  ...Object.fromEntries(
    Object.entries(PACKAGE).map(([name, text]) => [`node_modules/shelf/${name}`, text]),
  ),
  'src/db.ts': `import { shelf } from 'shelf'
export interface User { name: string; age: number; tags: string[]; mail?: string }
export interface Schema { users: User; notes: { text: string }; crews: { all: User[]; lead?: User }; open: Open & { _key: string } }
type Any = string | number | bigint | boolean | null | Date | Uint8Array | Any[] | { [name: string]: Any }
export type Open = { [name: string]: Any }
export const DB = shelf<Schema>()
export const notes = DB.collection('notes')
export const guests = DB.guests
`,
  'src/routes/version/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export const GET = async (ctx: RequestContext<'/version'>) => json({ version: await ctx.platform.env.DB.version() })
`,
  // A part that is a property: where it stands, by a name for it, out of another file, and in a hook before the route.
  'src/routes/pass/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { guests, DB } from '../../../db.ts'
type Ctx = RequestContext<'/pass/[id]'>
export const GET = async (ctx: Ctx) => json(await ctx.platform.env.DB.guests.pass(ctx.params.id))
export const POST = async (ctx: Ctx) => {
  const { DB: db } = ctx.platform.env
  const own = db.guests
  const found = await own.pass(ctx.params.id)
  return json({ found: found?.user ?? '-', earlier: await own.earlier.pass(ctx.params.id) })
}
export const PUT = async (ctx: Ctx) => json([await guests.pass(ctx.params.id), await DB.guests.earlier.pass('x')])
`,
  'src/routes/member/+server.ts': `import { json } from 'fyrqo/server'
export const GET = () => json('for members')
`,
  'src/hooks.ts': `import type { Before } from 'fyrqo/server'
import { guests } from './db.ts'
const member: Before = async (ctx) => {
  if (ctx.url.pathname !== '/member') return
  const pass = await guests.pass(ctx.request.headers.get('x-token') ?? 'none')
  if (!pass) return new Response('who are you?', { status: 401 })
  ctx.setHeader('x-user', pass.user)
}
export const before = [member]
`,
  'src/routes/clear/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export const POST = async (ctx: RequestContext<'/clear/[id]'>) =>
  json({ cleared: await ctx.platform.env.DB.collection('users').clear(ctx.params.id) })
`,
  'src/routes/users/[id]/+server.ts': `import { error, json, type RequestContext } from 'fyrqo/server'
import type { User } from '../../../db.ts'
type Ctx = RequestContext<'/users/[id]'>
export const GET = async (ctx: Ctx) => {
  const { DB } = ctx.platform.env
  const user = await DB.collection('users').get(ctx.params.id)
  if (!user) return json({ error: 'nobody' }, { status: 404 })
  return json(user)
}
export const PUT = async (ctx: Ctx) => {
  const user: User = await ctx.request.json()
  const users = ctx.platform.env.DB.collection('users')
  const made = await users.put(ctx.params.id, user)
  const now = await users.get(ctx.params.id)
  return json({ made, name: now?.name.toUpperCase(), known: await users.has(ctx.params.id) }, { status: 201 })
}
export const DELETE = async (ctx: Ctx) => {
  await ctx.platform.env.DB.collection('users').remove(ctx.params.id)
  return new Response(null, { status: 204 })
}
`,
  // A document of any fields, alone in the answer.
  'src/routes/open/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { DB } from '../../../db.ts'
type Ctx = RequestContext<'/open/[id]'>
export const GET = async (ctx: Ctx) => json(await DB.collection('open').find(ctx.params.id))
export const POST = async (ctx: Ctx) => json(await DB.collection('open').get(ctx.params.id))
export const PUT = async () => {
  await DB.collection('open').put('new', { _key: 'new', n: 7 })
  return json(await DB.collection('open').find('new'))
}
`,
  'src/routes/tested/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { DB } from '../../../db.ts'
type Ctx = RequestContext<'/tested/[id]'>
export const GET = async (ctx: Ctx) => {
  const one = await DB.collection('open').find(ctx.params.id)
  if (!one) return json({ error: 'nothing' }, { status: 404 })
  return json(one)
}
export const PATCH = async (ctx: Ctx) => {
  const one = await DB.collection('open').find(ctx.params.id)
  return one ? json(one) : json(null, { status: 404 })
}
export const POST = async (ctx: Ctx) => {
  const one = await DB.collection('open').get(ctx.params.id)
  return json({ one, is: [one === undefined, one == null, !!one], more: one !== undefined ? [one] : [] })
}
export const PUT = async (ctx: Ctx) => {
  const one = await DB.collection('open').find(ctx.params.id)
  if (one === null) return json('none')
  return json({ found: one ? { one } : null })
}
export const DELETE = async (ctx: Ctx) => {
  const one = await DB.collection('open').get(ctx.params.id)
  return json(one)
}
`,
  'src/routes/raw/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export const GET = async (ctx: RequestContext<'/raw/[id]'>) =>
  json(await ctx.platform.env.DB.collection('users').find(ctx.params.id))
`,
  'src/routes/name/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export const GET = async (ctx: RequestContext<'/name/[id]'>) => {
  const users = ctx.platform.env.DB.collection('users')
  if (!(await users.has(ctx.params.id))) return json('nobody')
  return json({ name: (await users.find(ctx.params.id))?.name ?? '-', tags: (await users.get(ctx.params.id))?.tags.length })
}
`,
  'src/routes/several/+server.ts': `import { json } from 'fyrqo/server'
import { DB, notes } from '../../db.ts'
const load = async (id: string) => await DB.collection('users').find(id, { name: 'nobody', age: 0, tags: ['a, "b"', ']'] })
export const GET = async () => {
  const [ada, none, note] = await Promise.all([load('ada'), load('none'), notes.find('first')])
  return json({ ada: ada?.name, none: none?.tags, note })
}
`,
  'src/routes/together/+server.ts': `import { json } from 'fyrqo/server'
import { DB, notes } from '../../db.ts'
export const GET = async () => {
  const [ada, none, version] = await Promise.all([DB.collection('users').get('ada'), notes.get('none'), DB.version()])
  return json({ ada, none, version, list: [none, ada] })
}
export const PUT = async () => json(await Promise.all([notes.get('first'), notes.get('none'), notes.put('new', { text: 'n' })]))
export const POST = async () => {
  let why = ''
  try {
    await Promise.all([notes.put('locked', { text: 'x' }), notes.put('second', { text: 'y' })])
  } catch (error) {
    why = error instanceof Error ? error.message : '?'
  }
  return json({ why, second: await notes.get('second') })
}
`,
  'src/routes/some/+server.ts': `import { json } from 'fyrqo/server'
import { DB, notes } from '../../db.ts'
export const GET = async () => {
  const all = await Promise.all(['first', 'none'].map((id) => notes.get(id)))
  return json({ texts: all.map((note) => note?.text ?? '-'), user: await DB.collection('users').get('none') })
}
`,
  'src/routes/locked/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export const POST = async (ctx: RequestContext<'/locked'>) => {
  try {
    await ctx.platform.env.DB.collection('notes').put('locked', { text: 'x' })
    return json('open')
  } catch (error) {
    return json(error instanceof Error ? error.message : '?')
  }
}
`,
  'src/routes/odd/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
export const GET = async (ctx: RequestContext<'/odd'>) => json(await ctx.platform.env.DB.collection('notes').odd('one'))
export const POST = async (ctx: RequestContext<'/odd'>) => json(await ctx.platform.env.DB.collection('notes').bump('one'))
`,
  'src/routes/direct/+server.ts': `import { json } from 'fyrqo/server'
import { DB } from 'shelf'
export const GET = async () => json(await DB.version())
`,
  'src/routes/page/[id]/+page.tsx': `import type { PageProps, RequestContext } from 'fyrqo'
export const loader = async (ctx: RequestContext<'/page/[id]'>) => ({
  user: await ctx.platform.env.DB.collection('users').get(ctx.params.id),
})
export default ({ data }: PageProps<'/page/[id]'>) => <p>{data.user ? data.user.name : 'nobody'}</p>
`,
  'src/people.ts': `import { type RequestContext } from 'fyrqo/server'
import { DB, notes, type User } from './db.ts'
export const userOf = (id: string) => DB.collection('users').get(id)
export const foundUser = async (id: string): Promise<User | null> => {
  if (id === 'nobody') return null
  const user = await userOf(id)
  return user ?? null
}
export const noteOf = async (id: string) => (id ? await notes.find(id) : null)
export async function profileOf(id: string) {
  const [user, note] = await Promise.all([userOf(id), notes.get('first')])
  return { id, user, note, tags: user?.tags.length ?? 0 }
}
export const changedUser = async (id: string): Promise<User | undefined> => {
  let user = await userOf(id)
  if (id === 'none') user = { name: 'new', age: 0, tags: [] }
  return id === 'ada' ? userOf(id) : user
}
export const askedFor = async (ctx: RequestContext) => {
  ctx.setHeader('x-for', 'user')
  return DB.collection('users').find(ctx.url.searchParams.get('id') ?? 'ada')
}
export const nameOnly = async (id: string): Promise<{ name: string }> => {
  const user = await userOf(id)
  return user ?? { name: 'nobody' }
}
`,
  'src/routes/people/[id]/+server.ts': `import { error, json, type RequestContext } from 'fyrqo/server'
import { userOf } from '../../../people.ts'
export const GET = async (ctx: RequestContext<'/people/[id]'>) => {
  const user = await userOf(ctx.params.id)
  if (!user) return json({ error: 'nobody' }, { status: 404 })
  return json(user)
}
export const POST = async (ctx: RequestContext<'/people/[id]'>) => json({ user: await userOf(ctx.params.id), at: 1 })
export const PUT = async (ctx: RequestContext<'/people/[id]'>) => json((await userOf(ctx.params.id)) ?? null)
`,
  'src/routes/found/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { changedUser, foundUser, nameOnly, noteOf } from '../../../people.ts'
type Ctx = RequestContext<'/found/[id]'>
export const GET = async (ctx: Ctx) => json(await foundUser(ctx.params.id))
export const POST = async (ctx: Ctx) => json([await noteOf(''), await noteOf('first'), await noteOf(ctx.params.id)])
export const PUT = async (ctx: Ctx) => json(await nameOnly(ctx.params.id))
export const DELETE = async (ctx: Ctx) => json({ name: (await changedUser(ctx.params.id))?.name })
`,
  'src/routes/profile/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { profileOf, userOf } from '../../../people.ts'
type Ctx = RequestContext<'/profile/[id]'>
export const GET = async (ctx: Ctx) => json(await profileOf(ctx.params.id))
export const POST = async (ctx: Ctx) => {
  const [profile, user] = await Promise.all([profileOf(ctx.params.id), userOf('ada')])
  return json({ profile, name: user?.name, user })
}
export const PUT = async (ctx: Ctx) => {
  const user = await userOf(ctx.params.id)
  const out = { user, list: [user ?? null], at: 'x' }
  return json(out)
}
`,
  'src/routes/asked/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
import { askedFor } from '../../people.ts'
export const GET = async (ctx: RequestContext<'/asked'>) => json(await askedFor(ctx))
`,
  'src/routes/each/+server.ts': `import { json } from 'fyrqo/server'
import { notes } from '../../db.ts'
import { userOf } from '../../people.ts'
export const GET = async () => json(await Promise.all(['ada', 'none'].map((id) => userOf(id))))
export const PUT = async () => {
  const users = await Promise.all(['ada', 'none'].map(userOf))
  return json({ users, names: users.map((user) => user?.name ?? '-'), note: await notes.get('first') })
}
export const POST = async () => json({ all: await Promise.all(['first', 'none'].map((id) => notes.find(id))) })
`,
  // Objects from a list, which keep what their type does not name wherever they go.
  'src/routes/short/[id]/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
type Ctx = RequestContext<'/short/[id]'>
export const POST = async (ctx: Ctx) => {
  const short = ctx.params.id.slice(0, 3)
  const made = await ctx.platform.env.DB.collection('notes').put('short', { text: short })
  return json(made, { status: made.id === 'short' ? 201 : 500 })
}
`,
  'src/crew.ts': `import { DB, type User } from './db.ts'
export const crew = async (): Promise<User[]> => (await DB.collection('crews').get('all'))?.all ?? []
export const older = (all: readonly User[], than: number): User[] => all.filter((one) => one.age > than)
export const named = (one: { name: string }) => ({ person: one })
export const pick = <T,>(all: readonly T[], at: number): T | undefined => all[at]
`,
  'src/routes/crew/+server.ts': `import { json } from 'fyrqo/server'
import { crew, named, older, pick } from '../../crew.ts'
import { DB } from '../../db.ts'
export const GET = async () => {
  const all = await crew()
  const sorted = [...all].sort((a, b) => b.age - a.age)
  const [first, ...others] = sorted
  return json({ all, sorted, first, others, older: older(all, 30), found: all.find(({ age }) => age < 30) ?? null, pick: pick(all, 1), last: all.at(-1), some: all.slice(0, 1).concat(all.slice(2)) })
}
export const POST = async () => {
  const all = await crew()
  const rows = all.map((one, i) => ({ ...one, i, age: one.age + 1 }))
  const over = all.map((one) => ({ i: 0, at: { y: 1 }, ...one }))
  const both = all.length > 1 ? { ...all[0]!, ...all[1]! } : null
  return json({ rows, over, both, named: all.map(named), short: all.map(({ name, tags }) => ({ name, tags })), text: JSON.stringify(all) })
}
export const PUT = async () => {
  const all = await crew()
  const [one] = all
  if (!one) return json(null)
  const copy = { ...one }
  copy.age = 1
  const by: Record<string, typeof one> = {}
  for (const each of all) by[each.name] = each
  return json({ copy, by, lead: (await DB.collection('crews').get('all'))?.lead ?? one })
}
`,
  'src/routes/team/Badge.tsx': `import { signal } from 'fyrqo'
import type { User } from '../../db.ts'
export function Badge({ user, rest }: { user: User; rest?: User[] }) {
  const open = signal(false)
  return <button type="button" onClick={() => { open.value = !open.value }}>{user.name} {rest?.length ?? 0} {open.value ? 'open' : ''}</button>
}
`,
  'src/routes/team/+page.tsx': `import { For, type PageProps } from 'fyrqo'
import { crew, older } from '../../crew.ts'
import { Badge } from './Badge.tsx'
export const loader = async () => {
  const all = await crew()
  return { all, top: older(all, 30) }
}
export default ({ data }: PageProps<'/team'>) => <main><For each={data.all}>{(user) => <p title={user.name}><Badge user={user} rest={data.top} /></p>}</For></main>
`,
  'src/routes/whole/+server.ts': `import { json, type RequestContext } from 'fyrqo/server'
const known = (db: object) => Object.keys(db).length > 0
export const GET = (ctx: RequestContext<'/whole'>) => json(known(ctx.platform.env.DB))
`,
}

const ADA = '{"name":"Ada","age":36,"tags":["a","b"],"extra":{"2":1,"1":2.50}}'

const CREW = `{"at":1,"all":[${ADA},{"mail":"b@c.d","id":7,"name":"Bo <b>","tags":["☕"],"age":29,"3":null},{"name":"Cy","age":61,"tags":[],"of":{"x":[1.0,-0]}}]}`

/** The documents as each case begins with them. `shelf`: their folder. */
export function fillShelf(shelf: string): void {
  writeFileSync(join(shelf, 'calls'), '')
  writeFileSync(join(shelf, 'users-ada'), ADA)
  writeFileSync(join(shelf, 'notes-first'), '{ "text" : "é \\u00e9" }')
  writeFileSync(join(shelf, 'crews-all'), CREW)
  writeFileSync(join(shelf, 'open-one'), '{"_key":"one","b":[1,{"a":null}],"2":1.50,"1":"x"}')
  for (const name of ['users-bob', 'notes-second', 'notes-new', 'open-new'])
    rmSync(join(shelf, name), { force: true })
}

const BOB = {
  method: 'PUT',
  headers: { 'content-type': 'application/json' },
  body: '{"name":"Bob","age":4,"tags":[]}',
}
/** What is asked, and which methods of the package that calls. */
export const BOUND_CASES: readonly [path: string, calls: string[], init?: RequestInit][] = [
  ['/version', ['version']],
  ['/pass/ann', ['guests.pass']],
  ['/pass/none', ['guests.pass']],
  ['/pass/ann', ['guests.pass', 'guests.earlier.pass'], { method: 'POST' }],
  ['/pass/none', ['guests.pass', 'guests.earlier.pass'], { method: 'POST' }],
  ['/pass/none', ['guests.pass', 'guests.earlier.pass'], { method: 'PUT' }],
  ['/member', ['guests.pass']],
  ['/member', ['guests.pass'], { headers: { 'x-token': 'ann' } }],
  ['/open/one', ['find']],
  ['/open/none', ['find']],
  ['/open/one', ['get'], { method: 'POST' }],
  ['/open/none', ['get'], { method: 'POST' }],
  ['/open/new', ['put', 'find'], { method: 'PUT' }],
  ...(['GET', 'PATCH', 'POST', 'PUT', 'DELETE'] as const).flatMap((method) =>
    ['one', 'none'].map((id): [string, string[], RequestInit] => [
      `/tested/${id}`,
      [/GET|PUT|PATCH/.test(method) ? 'find' : 'get'],
      { method },
    ]),
  ),
  ['/direct', ['version']],
  ['/users/ada', ['get']],
  ['/users/none', ['get']],
  ['/users/bob', ['put', 'get', 'has'], BOB],
  ['/users/ada', ['remove'], { method: 'DELETE' }],
  ['/raw/ada', ['find']],
  ['/raw/none', ['find']],
  ['/name/ada', ['has', 'find', 'get']],
  ['/name/none', ['has']],
  ['/several', ['find', 'find', 'find']],
  ['/together', ['get', 'get', 'version']],
  ['/together', ['get', 'get', 'put'], { method: 'PUT' }],
  ['/together', ['put', 'put', 'get'], { method: 'POST' }],
  ['/some', ['get', 'get', 'get']],
  ['/locked', ['put'], { method: 'POST' }],
  ['/people/ada', ['get']],
  ['/people/none', ['get']],
  ['/people/ada', ['get'], { method: 'POST' }],
  ['/people/none', ['get'], { method: 'POST' }],
  ['/people/ada', ['get'], { method: 'PUT' }],
  ['/people/none', ['get'], { method: 'PUT' }],
  ['/found/ada', ['get']],
  ['/found/none', ['get']],
  ['/found/nobody', []],
  ['/found/none', ['find', 'find'], { method: 'POST' }],
  ['/found/ada', ['get'], { method: 'PUT' }],
  ['/found/none', ['get'], { method: 'PUT' }],
  ['/found/ada', ['get', 'get'], { method: 'DELETE' }],
  ['/found/none', ['get'], { method: 'DELETE' }],
  ['/profile/ada', ['get', 'get']],
  ['/profile/none', ['get', 'get']],
  ['/profile/ada', ['get', 'get', 'get'], { method: 'POST' }],
  ['/profile/ada', ['get'], { method: 'PUT' }],
  ['/profile/none', ['get'], { method: 'PUT' }],
  ['/asked', ['find']],
  ['/asked?id=none', ['find']],
  ['/each', ['get', 'get']],
  ['/each', ['find', 'find'], { method: 'POST' }],
  ['/each', ['get', 'get', 'get'], { method: 'PUT' }],
  ['/short/anna', ['put'], { method: 'POST' }],
  ['/crew', ['get']],
  ['/crew', ['get'], { method: 'POST' }],
  ['/crew', ['get', 'get'], { method: 'PUT' }],
  ['/team', ['get']],
  ['/page/ada', ['get']],
  ['/page/none', ['get']],
]
