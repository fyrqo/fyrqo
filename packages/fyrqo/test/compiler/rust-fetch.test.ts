import { expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

/** The Rust of a page module whose loader has `body`, after `imports`. */
const loader = (body: string, imports = ''): string => {
  const source = `${imports && `${imports}\n`}export async function loader(ctx) {\n${body}\n}\nexport default function P() { return <p /> }`
  return emitModule(scanModule('/app/src/routes/+page.tsx', 'src/routes/+page.tsx', source), {
    resolve: () => undefined,
  })
}

const fails = (body: string, message: string | RegExp): PortableError => {
  try {
    loader(body)
  } catch (e) {
    if (!(e instanceof PortableError)) throw e
    expect(e.message).toMatch(message)
    return e
  }
  throw new Error('expected a PortableError')
}

test('an awaited fetch becomes the runtime call, its options a value', () => {
  const code = loader(`const res = await fetch(\`\${ctx.platform.env.API}/rates\`, {
  method: 'POST',
  headers: { authorization: 'Bearer x', 'content-type': 'application/json' },
  body: JSON.stringify({ a: 1 }),
  signal: AbortSignal.timeout(500),
})
if (!res.ok) return { status: res.status, why: res.statusText }
return { rates: await res.json(), type: res.headers.get('content-type') }`)
  expect(code).toContain('fyrqo::fetch::fetch(&')
  expect(code).toContain('fyrqo::Value::object(vec![("method", ')
  expect(code).toContain('("headers", ')
  expect(code).toContain('("body", ')
  // The signal's timeout is the third argument.
  expect(code).toMatch(/fyrqo::fetch::fetch\(&.*, &fyrqo::Value::Number\(500(\.0)?\)\)\.await\?/)
  expect(code).toContain('.get("ok")')
  expect(code).toContain('.get("status")')
  expect(code).toContain('.get("statusText")')
  expect(code).toContain('fyrqo::fetch::json(&')
  expect(code).toContain('fyrqo::fetch::header(&')
})

test('a bare fetch passes no options, and the request signal goes with its request', () => {
  const target = '&fyrqo::Value::str("https://a.test"), &fyrqo::Value::Undefined'
  const code = loader(
    "const res = await fetch('https://a.test', { signal: ctx.request.signal })\nreturn { t: await res.text() }",
  )
  expect(code).toContain(`fyrqo::fetch::fetch_for(&ctx, ${target}).await?`)
  expect(code).toContain('fyrqo::fetch::text(&')
  expect(loader("await fetch('https://a.test')\nreturn {}")).toContain(
    `fyrqo::fetch::fetch(${target}, &fyrqo::Value::Undefined).await?`,
  )
})

test('`fetchPublic` is compiled as `fetch` is, to the call that checks the address', () => {
  const target = '&fyrqo::Value::str("https://a.test"), &fyrqo::Value::Undefined'
  const from = (name: string, body: string): string =>
    loader(body, `import { ${name} } from 'fyrqo/server'`)
  expect(
    from(
      'fetchPublic',
      "const r = await fetchPublic('https://a.test')\nreturn { t: await r.text() }",
    ),
  ).toContain(`fyrqo::fetch::fetch_public(${target}, &fyrqo::Value::Undefined).await?`)
  const renamed = "await get('https://a.test', { signal: ctx.request.signal })\nreturn {}"
  expect(from('fetchPublic as get', renamed)).toContain(
    `fyrqo::fetch::fetch_public_for(&ctx, ${target}).await?`,
  )
  const both =
    "const [a, b] = await Promise.all([fetchPublic('https://a.test'), fetch('https://a.test')])"
  const code = from('fetchPublic', `${both}\nreturn { a: a.ok, b: await b.text() }`)
  expect(code).toContain(`fyrqo::fetch::fetch_public(${target}`)
  expect(code).toContain(`fyrqo::fetch::fetch(${target}`)
  expect(() => from('fetchPublic', "const r = fetchPublic('https://a.test')\nreturn {}")).toThrow(
    '`fetchPublic()` must be awaited',
  )
  expect(() =>
    from('fetchPublic', "await fetchPublic('https://a.test', { redirect: 'manual' })\nreturn {}"),
  ).toThrow('is not portable')
})

test('a response in a `let` is read as a value that may be missing by now', () => {
  const code = loader(`let res = await fetch('https://a.test')
if (!res.ok) res = await fetch('https://b.test')
if (ctx.url.searchParams.get('drop')) res = null
return { status: res.status, body: await res.text() }`)
  expect(code).toContain('.read("ok")?')
  expect(code).toContain('.read("status")?')
  expect(code).toContain('fyrqo::fetch::text(&')
})

test('Promise.all over fetches runs them at once, and its items are responses', () => {
  const code =
    loader(`const [a, b] = await Promise.all([fetch('https://a.test'), fetch('https://b.test')])
return { a: await a.json(), b: b.status }`)
  expect(code).toContain('fyrqo::js::all(vec![Box::pin(async {')
  expect(code.match(/fyrqo::fetch::fetch\(/g)?.length).toBe(2)
  expect(code).toContain('fyrqo::fetch::json(&')
})

test('Promise.all takes any awaited call, not only fetch', () => {
  const code = loader(`const [n, r] = await Promise.all([ctx.kv.get('n'), fetch('https://a.test')])
return { n, ok: r.ok }`)
  expect(code).toContain('.kv_get(')
  expect(code).toContain('fyrqo::js::all(')
})

test('what portable fetch does not do stops the build with what to write', () => {
  fails("const res = fetch('https://a.test')\nreturn {}", /portable awaited where it is called/)
  fails(
    "const o = { method: 'POST' }\nawait fetch('https://a.test', o)\nreturn {}",
    /object literal/,
  )
  fails("await fetch(new Request('https://a.test'))\nreturn {}", /new Request/)
  fails("await fetch(new URL('https://a.test'))\nreturn {}", /new URL\(\)/)
  fails(
    "await fetch('https://a.test', { redirect: 'manual' })\nreturn {}",
    /redirects are followed/,
  )
  fails(
    "await fetch('https://a.test', { method: 'POST', body: new FormData() })\nreturn {}",
    /`FormData` body is not portable/,
  )
  fails(
    "const h = { a: '1' }\nawait fetch('https://a.test', { headers: h })\nreturn {}",
    /`headers` are an object literal/,
  )
  fails(
    "await fetch('https://a.test', { cache: 'no-store' })\nreturn {}",
    /`cache` is not a portable fetch option/,
  )
  fails(
    "const c = new AbortController()\nawait fetch('https://a.test', { signal: c.signal })\nreturn {}",
    /AbortController|signal/,
  )
  fails(
    "const res = await fetch('https://a.test')\nreturn { b: await res.arrayBuffer() }",
    /`res.arrayBuffer\(\)` is not portable/,
  )
  fails(
    "const res = await fetch('https://a.test')\nreturn { b: res.body }",
    /`res.body` \(a stream\)/,
  )
  fails(
    "const res = await fetch('https://a.test')\nconst c = res.clone()\nreturn {}",
    /read the body once/,
  )
  fails(
    "const res = await fetch('https://a.test')\nreturn { h: res.headers }",
    /res.headers.get\(name\)/,
  )
  fails("const res = await fetch('https://a.test')\nreturn { t: res.text() }", /Await the body/)
  fails(
    "const res = await fetch('https://a.test')\nreturn { h: res.headers.has('a') }",
    /`res.headers.has\(\)` is not portable/,
  )
  fails('const xs = []\nawait Promise.all(xs)\nreturn {}', /array literal/)
})

test("every option that only a platform's own fetch has stops the build", () => {
  const options = {
    redirect: "'error'",
    cache: "'reload'",
    credentials: "'omit'",
    integrity: "'sha256-x'",
    keepalive: 'true',
    mode: "'cors'",
    referrer: "''",
    proxy: "'http://proxy.test'",
    tls: '{}',
    unix: "'/run/api.sock'",
    dispatcher: '{}',
    cf: '{ cacheTtl: 5 }',
  }
  for (const [name, value] of Object.entries(options))
    fails(
      `await fetch('https://a.test', { ${name}: ${value} })\nreturn {}`,
      name === 'redirect' ? /is not portable/ : `\`${name}\` is not a portable fetch option`,
    )
})

test('the error points at the call', () => {
  const e = fails(
    "const x = 1\nconst res = await fetch('https://a.test', { cache: 'no-store' })\nreturn {}",
    /cache/,
  )
  expect(e.line).toBe(3)
})

test('a catch binds the error before its block, so the handler stays Send', () => {
  // The block is async: borrowing the error inside it would need `fyrqo::Error: Sync`, which it isn't. The value
  // that holds it is.
  const code = loader(`try {
  const res = await fetch('https://a.test')
  return { t: await res.text() }
} catch (e) {
  const err = e as Error
  return { name: err.name }
}`)
  expect(code).toMatch(
    /Thrown\(__err\d+\)\) => \{ let v_e: fyrqo::Value = fyrqo::answers::caught\(__err\d+\); \(async \{/,
  )
})
