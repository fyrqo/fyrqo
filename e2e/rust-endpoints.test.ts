/**
 * End-to-end: Rust endpoints (`#[fyrqo::api]`) with the request they answer (RFC 0045 §8), behind the TypeScript server
 * (Bun, the crate as an addon) and on the Rust server, and what `fetchPublic` (§9) refuses on both. The same app is built for each, and both get the same requests.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { hostname } from 'node:os'
import type { Subprocess } from 'bun'
import { CRATE_VERSION, cargoBin } from '../packages/fyrqo/src/cli/rust.ts'
import { linkFyrqo, projects } from '../packages/fyrqo/test/cli/fixtures/app.ts'
import { type LocalServer, startLocal } from '../scripts/local-server.ts'

const { create, remove } = projects()
const cargo = Bun.which(cargoBin()) !== null

const APP = {
  'package.json': '{"name":"endpoints","private":true}',
  'fyrqo.config.ts': `import { sessions } from 'fyrqo/plugins'
export default { portable: true, rust: { release: false }, plugins: [sessions({ store: 'kv' })] }
`,
  'server/Cargo.toml': `[package]
name = "app-server"
version = "0.0.0"
edition = "2024"

[dependencies]
fyrqo = { version = "${CRATE_VERSION}", default-features = false }
serde = { version = "1", features = ["derive"] }

[workspace]
`,
  'server/src/lib.rs': `use fyrqo::{Ctx, Error, Result, Value};

#[derive(serde::Serialize, serde::Deserialize)]
pub struct Item { pub name: String, pub by: String }

fn told(value: Value) -> String { value.to_js_string() }

/// What it sees of the request.
#[fyrqo::api(GET, "/api/seen/[id]")]
pub fn seen(ctx: &Ctx, id: u32, q: Option<String>) -> Vec<String> {
    vec![
        format!("{id} {q:?}"),
        ctx.method.to_string(),
        ctx.url.pathname.clone(),
        ctx.url.search.clone(),
        ctx.params.get("id").cloned().unwrap_or_default(),
        ctx.header("x-from").unwrap_or("nowhere").into(),
        told(ctx.local("user").get("name")),
        told(ctx.local("none")),
    ]
}

/// It sends what the visitor's cookie says, so the answer is theirs alone.
#[fyrqo::api(GET, "/api/cookie")]
pub fn cookie(ctx: &Ctx) -> Option<String> { ctx.cookie("seen") }

/// Anybody's.
#[fyrqo::api(GET, "/api/shared")]
pub fn shared(ctx: &Ctx) -> String { ctx.url.pathname.clone() }

#[fyrqo::api(POST, "/api/items", status = 201)]
pub fn add(ctx: &Ctx, body: Item) -> Result<Item> {
    if body.name.is_empty() { return Err(fyrqo::error(422, "A name, please")) }
    ctx.set_header("location", "/api/items/1");
    ctx.set_cookie("last", &body.name, &Value::Undefined);
    ctx.set_cookie("other", "1", &Value::Undefined);
    Ok(Item { by: told(ctx.local("user").get("name")), ..body })
}

#[fyrqo::api(DELETE, "/api/items/[id]", status = 204)]
pub async fn drop_item(id: u32) -> Result<()> {
    if id == 1 { Ok(()) } else { Err(fyrqo::error(404, "No such item")) }
}

/// Ends the request in each way there is.
#[fyrqo::api(GET, "/api/ends/[how]")]
pub async fn ends(ctx: &Ctx, how: String) -> Result<String> {
    ctx.set_header("x-ends", "1");
    ctx.set_cookie("ends", &how, &Value::Undefined);
    ctx.set_local("ended", Value::Bool(true));
    Err(match how.as_str() {
        "missing" => fyrqo::not_found(),
        "refused" => fyrqo::error(403, "Not yours"),
        "server" => fyrqo::error(503, "Closed for the night"),
        "login" => fyrqo::redirect("/login", 303),
        "moved" => fyrqo::redirect("/é?q=1", 308),
        "away" => fyrqo::redirect("//elsewhere.example/", 303),
        "script" => fyrqo::redirect("javascript:alert(1)", 303),
        "outside" => fyrqo::redirect("https://elsewhere.example/", 303),
        "text" => Error::Response(fyrqo::text("closed today", 403)),
        "json" => Error::Response(fyrqo::json(&Value::str("taken"))),
        "late" => Error::Timeout,
        "fails" => fyrqo::other("db.internal is away"),
        "panics" => panic!("no shelf 7"),
        _ => return Ok(how),
    })
}

/// An error of another type is a text for the log.
#[fyrqo::api(GET, "/api/parsed/[text]")]
pub fn parsed(text: String) -> std::result::Result<u32, std::num::ParseIntError> { text.parse() }

#[fyrqo::api(POST, "/api/session/[how]")]
pub async fn session(ctx: &Ctx, how: String) -> Result<Vec<String>> {
    let before = told(ctx.session_get("user")?);
    match how.as_str() {
        "in" => {
            ctx.session_regenerate()?;
            ctx.session_set("user", &Value::str("ada"))?;
        }
        "alone" => {
            let options = Value::object([("owner", Value::str("u7")), ("others", Value::str("end"))]);
            ctx.session_regenerate_with(&options).await?;
            ctx.session_set("user", &Value::str("ada"))?;
        }
        "everywhere" => {
            ctx.session_destroy_with(&Value::object([("everywhere", Value::Bool(true))]))?;
        }
        "blocked" => ctx.end_sessions("u7").await?,
        "name" => drop(ctx.session_set("user", &Value::str("bo"))?),
        "forget" => drop(ctx.session_delete("user")?),
        "out" => drop(ctx.session_destroy()?),
        "refused" => {
            ctx.session_set("user", &Value::str("eve"))?;
            return Err(fyrqo::error(403, "Not yours"));
        }
        _ => {}
    }
    Ok(vec![before, told(ctx.session_get("user")?), told(ctx.session_is_new()?)])
}

/// After \`route()\` read the body, there is none left to read.
#[fyrqo::api(POST, "/api/twice")]
pub async fn twice(ctx: &Ctx, body: Item) -> Result<String> { Ok(body.name + &ctx.text().await?) }

/// Signs somebody in, and drops the copies of a page.
#[fyrqo::api(POST, "/api/fresh")]
pub async fn fresh(ctx: &Ctx, tag: Option<String>) {
    ctx.audit("shelf.asked", Value::Undefined);
    ctx.set_local("user", Value::object([("id", Value::str("u-2"))]));
    ctx.audit("shelf.changed", Value::Undefined);
    match tag {
        Some(tag) => ctx.revalidate_tag(&tag).await,
        None => ctx.revalidate_path("/shelf").await,
    }
}

/// What only the log gets.
#[fyrqo::api(GET, "/api/audited")]
pub fn audited(ctx: &Ctx) -> bool {
    ctx.audit("shelf.opened", Value::object([("shelf", Value::from(7))]));
    true
}
`,
  'src/hooks.ts': `import type { After, Handle, RequestContext } from 'fyrqo/server'
export const handle: Handle = async ({ ctx, resolve }) => {
  const response = await resolve(ctx)
  if (ctx.locals.ended) response.headers.set('x-ended', String(ctx.locals.ended))
  return response
}
async function who(ctx: RequestContext) {
  ctx.setHeader('x-who', '1')
  return { locals: { user: { id: 'u-1', name: 'ada', tags: ['a', 'b'] } } }
}
export const before = [who]
const last: After = async ({ response }) => { response.headers.set('x-last', '1'); return response }
export const after = [last]
`,
  'src/routes/api/public/+server.ts': `import { fetchPublic, json, type RequestContext } from 'fyrqo/server'
export async function GET(ctx: RequestContext) {
  try {
    const res = await fetchPublic(ctx.url.searchParams.get('at') ?? '')
    return json({ status: res.status, message: '' })
  } catch (e) {
    return json({ status: 0, message: (e as Error).message })
  }
}
`,
  'src/routes/shelf/+page.tsx': `export const revalidate = { every: 3600, tags: ['shelf'] }
export const loader = async () => ({ at: Date.now() })
export default ({ data }: { data: { at: number } }) => <p>drawn at {data.at}</p>
`,
  'src/routes/+page.tsx': 'export default () => <h1>root</h1>\n',
}

interface Server extends LocalServer<Subprocess<'ignore', 'pipe', 'pipe'>> {
  /** What it printed so far. */
  readonly printed: string
}
/** The TypeScript server, then the Rust server. */
let servers: Server[] = []

/** Builds the app with `build`, and starts it with `command`. */
async function serve(build: string[], ...command: string[]): Promise<Server> {
  const cwd = linkFyrqo(create(APP))
  const cli = [process.execPath, 'node_modules/fyrqo/bin/fyrqo.ts', 'build', ...build]
  const built = Bun.spawn(cli, { cwd, stdout: 'pipe', stderr: 'pipe' })
  const said = await Promise.all([built.stdout, built.stderr].map((s) => new Response(s).text()))
  expect(await built.exited, said.join('')).toBe(0)
  let printed = ''
  const keep = async (stream: ReadableStream<Uint8Array>): Promise<void> => {
    const text = new TextDecoder()
    for await (const chunk of stream) printed += text.decode(chunk, { stream: true })
  }
  const started = await startLocal(
    command.join(' '),
    (port) => {
      const own = { NODE_ENV: undefined, SESSION_SECRET: 'k'.repeat(32), PORT: String(port) }
      const env = { ...process.env, ...own }
      const proc = Bun.spawn(command, { cwd, env, stdout: 'pipe', stderr: 'pipe' })
      void keep(proc.stdout)
      void keep(proc.stderr)
      return proc
    },
    '/api/shared',
  )
  return {
    ...started,
    get printed() {
      return printed
    },
  }
}

beforeAll(async () => {
  if (cargo)
    servers = await Promise.all([
      serve([], process.execPath, 'dist/index.js'),
      serve(['--runtime', 'rust'], 'dist/server/app'),
    ])
}, 900_000)
afterAll(async () => {
  for (const { proc } of servers) {
    proc.kill()
    await proc.exited
  }
  remove()
})

/** The value of a session is drawn anew each time. */
const plain = (line: string) =>
  line.replace(/((?:__Host-)?[\w-]*session)=v1\.[\w-]+/i, '$1=<session>')

interface Answer {
  status: number
  headers: string[]
  text: string
}

/** Asks both servers. They have to agree on everything that no host adds itself, and that answer comes back. */
async function both(method: string, path: string, init: RequestInit = {}): Promise<Answer> {
  const answers = await Promise.all(
    servers.map(async ({ origin }): Promise<Answer> => {
      const response = await fetch(`${origin}${path}`, {
        redirect: 'manual',
        ...init,
        method,
        headers: { accept: 'application/json', origin, ...init.headers },
      })
      const text = await response.text()
      const own = ['connection', 'content-length', 'date', 'keep-alive', 'transfer-encoding']
      for (const name of own) response.headers.delete(name)
      const headers = [...response.headers].map(([name, value]) => `${name}: ${plain(value)}`)
      return { status: response.status, headers, text }
    }),
  )
  const [typescript, rust] = answers
  if (!typescript) throw new Error('no server runs')
  expect(rust, `${method} ${path}`).toEqual(typescript)
  return typescript
}
const header = (answer: Answer, name: string): string[] =>
  answer.headers
    .filter((line) => line.startsWith(`${name}: `))
    .map((line) => line.slice(name.length + 2))

const json = (body: unknown): RequestInit => ({
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json' },
})

test.skipIf(!cargo)('a function sees the request it answers', async () => {
  const headers = { 'x-from': 'Koeln' }
  const answer = await both('GET', '/api/seen/7?q=a%20b&z=1', { headers })
  expect(answer.status).toBe(200)
  expect(JSON.parse(answer.text)).toEqual([
    '7 Some("a b")',
    'GET',
    '/api/seen/7',
    '?q=a%20b&z=1',
    '7',
    'Koeln',
    'ada',
    'undefined',
  ])
  expect(header(answer, 'x-who')).toEqual(['1'])
})

test.skipIf(!cargo)('an answer made from a cookie is for that visitor alone', async () => {
  const mine = await both('GET', '/api/cookie', { headers: { cookie: 'seen=today' } })
  expect(mine.text).toBe('"today"')
  expect(header(mine, 'cache-control').join()).toContain('private')
  const shared = await both('GET', '/api/shared', { headers: { cookie: 'seen=today' } })
  expect(header(shared, 'cache-control').join()).not.toContain('private')
})

test.skipIf(!cargo)('the status of a success, with the headers and cookies it set', async () => {
  const made = await both('POST', '/api/items', json({ name: 'lamp', by: '' }))
  expect(made.status).toBe(201)
  expect(JSON.parse(made.text)).toEqual({ name: 'lamp', by: 'ada' })
  expect(header(made, 'location')).toEqual(['/api/items/1'])
  expect(header(made, 'set-cookie').map((line) => line.split(';')[0])).toEqual([
    'last=lamp',
    'other=1',
  ])
  const refused = await both('POST', '/api/items', json({ name: '', by: '' }))
  expect([refused.status, refused.text]).toEqual([422, expect.stringContaining('A name, please')])
  expect((await both('POST', '/api/items', json({ name: 1 }))).status).toBe(400)
  // Half of a character, and a number beyond all numbers: JavaScript reads them, and Rust has no value for them.
  for (const body of ['{"name":"a\\ud83c","by":""}', '{"name":"lamp","by":"","n":1e400}']) {
    const headers = { 'content-type': 'application/json' }
    expect((await both('POST', '/api/items', { headers, body })).status).toBe(400)
  }
  const gone = await both('DELETE', '/api/items/1')
  expect([gone.status, gone.text, header(gone, 'content-type')]).toEqual([204, '', []])
  expect((await both('DELETE', '/api/items/2')).status).toBe(404)
})

test.skipIf(!cargo)('an `Err` is the answer, by the rules of error() and redirect()', async () => {
  const status = { missing: 404, refused: 403, server: 503, login: 303, moved: 308, text: 403 }
  for (const [how, expected] of Object.entries(status)) {
    const answer = await both('GET', `/api/ends/${how}`)
    expect([how, answer.status]).toEqual([how, expected])
    // What it did to the request before that stays done.
    expect([header(answer, 'x-ends'), header(answer, 'x-ended')]).toEqual([['1'], ['true']])
    expect(header(answer, 'set-cookie').join()).toStartWith(`ends=${how};`)
  }
  expect(header(await both('GET', '/api/ends/login'), 'location')).toEqual(['/login'])
  expect(header(await both('GET', '/api/ends/moved'), 'location')).toEqual(['/%C3%A9?q=1'])
  expect((await both('GET', '/api/ends/json')).text).toBe('"taken"')
  expect((await both('GET', '/api/ends/text')).text).toBe('closed today')
  expect((await both('GET', '/api/ends/ok')).status).toBe(200)
  for (const how of ['away', 'script', 'outside', 'late']) await both('GET', `/api/ends/${how}`)
})

test.skipIf(!cargo)('any other error is a 500 whose text only the log gets', async () => {
  for (const [path, text] of [
    ['/api/ends/fails', 'db.internal is away'],
    ['/api/ends/panics', 'no shelf 7'],
    ['/api/parsed/x', 'invalid digit found in string'],
    ['/api/twice', 'read already'],
  ] as const) {
    const twice = path === '/api/twice'
    const answer = await both(
      twice ? 'POST' : 'GET',
      path,
      twice ? json({ name: 'a', by: '' }) : {},
    )
    expect([path, answer.status]).toEqual([path, 500])
    expect(answer.text).not.toContain(text)
    expect(answer.text).toContain('Something went wrong')
    if (!twice) for (const { printed } of servers) expect(printed).toContain(text)
  }
  expect((await both('GET', '/api/parsed/7')).text).toBe('7')
})

test.skipIf(!cargo)('the session is the request’s, and a change of it is kept', async () => {
  /** Runs the steps on both servers, each with its own cookie, on one of a person's devices. */
  const devices = { phone: servers.map(() => ''), laptop: servers.map(() => '') }
  const step = async (
    how: string,
    device: keyof typeof devices = 'phone',
  ): Promise<[status: number, body: unknown, cookie: string]> => {
    const cookies = devices[device]
    const all = await Promise.all(
      servers.map(async ({ origin }, i) => {
        const response = await fetch(`${origin}/api/session/${how}`, {
          method: 'POST',
          headers: { origin, accept: 'application/json', cookie: cookies[i] ?? '' },
        })
        const line = response.headers.getSetCookie().find((l) => /session/i.test(l))
        if (line) cookies[i] = line.split(';')[0] ?? ''
        // What is left of a session, in whole minutes: a second can pass between the two servers.
        const left = plain(line ?? 'none').replace(
          /Max-Age=(\d+)/,
          (_, seconds: string) => `Max-Age=${Math.ceil(Number(seconds) / 60) * 60}`,
        )
        const shown = [response.status, await response.json(), left] as const
        return { shown, cache: response.headers.get('cache-control') }
      }),
    )
    expect(all[1]).toEqual(all[0] as (typeof all)[number])
    return [...(all[0]?.shown ?? [0, 0, ''])]
  }
  expect(await step('read')).toEqual([200, ['undefined', 'undefined', 'true'], 'none'])
  expect((await step('in')).slice(0, 2)).toEqual([200, ['undefined', 'ada', expect.any(String)]])
  expect((await step('read'))[1]).toEqual(['ada', 'ada', 'false'])
  expect((await step('name'))[1]).toEqual(['ada', 'bo', 'false'])
  expect((await step('refused'))[0]).toBe(403)
  // Set before the refusal, as a TypeScript handler's would be.
  expect((await step('read'))[1]).toEqual(['eve', 'eve', 'false'])
  expect((await step('forget'))[1]).toEqual(['eve', 'undefined', 'false'])
  await step('in')
  expect((await step('out'))[2]).toContain('Max-Age=0')
  const signedIn = ['ada', 'ada', 'false']
  const signedOut = ['undefined', 'undefined', 'true']
  for (const end of ['alone', 'everywhere', 'blocked']) {
    await step('alone', 'laptop')
    // The phone's sign-in names the same owner, and ends the laptop's.
    await step('alone')
    expect((await step('read', 'laptop'))[1]).toEqual(signedOut)
    expect((await step('read'))[1]).toEqual(signedIn)
    await step(end, end === 'blocked' ? 'laptop' : 'phone')
    expect((await step('read'))[1]).toEqual(end === 'alone' ? signedIn : signedOut)
  }
})

test.skipIf(!cargo)('an audit event says who and where, on both', async () => {
  await both('GET', '/api/audited')
  for (const { printed } of servers) {
    const line = printed.split('\n').find((l) => l.includes('shelf.opened'))
    const { audit } = JSON.parse(line ?? '{}')
    expect(audit).toEqual({
      event: 'shelf.opened',
      at: expect.any(String),
      requestId: expect.any(String),
      ip: '127.0.0.1',
      user: 'u-1',
      details: { shelf: 7 },
    })
  }
})

test.skipIf(!cargo)('a page that an endpoint changed is drawn again, on both', async () => {
  const drawn = (): Promise<(string | null)[]> =>
    Promise.all(
      servers.map(async ({ origin }) => {
        const page = await fetch(`${origin}/shelf`, { headers: { accept: 'text/html' } })
        await page.text()
        return page.headers.get('x-fyrqo-cache')
      }),
    )
  await drawn()
  for (const query of ['?tag=shelf', '']) {
    expect(await drawn()).toEqual(['HIT', 'HIT'])
    await both('POST', `/api/fresh${query}`)
    expect(await drawn()).toEqual(['MISS', 'MISS'])
  }
  // An audit event names the user of its moment.
  for (const { printed } of servers) {
    const lines = printed.split('\n').filter((l) => /shelf\.(asked|changed)/.test(l))
    const said = lines.map((line) => JSON.parse(line).audit)
    expect(said.slice(0, 2)).toMatchObject([
      { event: 'shelf.asked', user: 'u-1', details: {} },
      { event: 'shelf.changed', user: 'u-2', details: {} },
    ])
  }
})

test.skipIf(!cargo)('`fetchPublic` reaches no address of this machine, on both', async () => {
  const said = async (at: string): Promise<unknown> =>
    JSON.parse((await both('GET', `/api/public?at=${encodeURIComponent(at)}`)).text)
  // Both servers listen there, and would answer.
  const ports = servers.map(({ origin }) => new URL(origin).port)
  for (const host of ['127.0.0.1', '2130706433', '0x7f.1', 'localhost', '[::1]', '[::ffff:7f00:1]'])
    for (const port of ports) {
      const at = `http://${host}:${port}/api/shared`
      const message = `fetchPublic: ${new URL(at).hostname} does not lead to a public address`
      expect(await said(at)).toEqual({ status: 0, message })
    }
  // The system's resolver knows this name: an address of this machine, or of its own network.
  expect(await said(`http://${hostname()}:${ports[0]}/api/shared`)).toMatchObject({ status: 0 })
  expect(await said('file:///etc/hostname')).toEqual({
    status: 0,
    message: 'fetch: file: URLs are not supported in server code',
  })
  expect(await said('')).toEqual({ status: 0, message: 'fetch:  is not a valid URL' })
})
