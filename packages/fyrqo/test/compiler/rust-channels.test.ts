/** `ctx.channels` and `close(error(…))` in portable code: the Rust they become, and what stops the build. */
import { expect, test } from 'bun:test'
import { limitCalls } from '../../src/compiler/rust/channel-limits.ts'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

const emit = (source: string, file: string): string =>
  emitModule(scanModule(`/app/${file}`, file, source), { resolve: () => undefined })
const IMPORT = "import { error, json, notFound, redirect } from 'fyrqo/server'\n"
const GET = 'src/routes/api/+server.ts'
const endpoint = (body: string): string =>
  emit(`${IMPORT}export async function GET(ctx) { ${body} }`, GET)
const handler = (body: string): string =>
  emit(`${IMPORT}export function send(conn, data) { ${body} }`, 'src/channels/orders.ts')
const refused = (compile: () => string): string => {
  try {
    compile()
  } catch (e) {
    if (e instanceof PortableError) return e.message
    throw e
  }
  return 'compiles'
}

test('a route sends to a channel, and closes the connections of a room', () => {
  const code = endpoint(`
    ctx.channels.orders.to('user:1').emit('status', { state: 'shipped' })
    ctx.channels.orders.broadcast('notice')
    ctx.channels.orders.to('user:1').close(error(401, 'Signed out'))
    return json({})`)
  expect(code).toMatch(/\.channel\("orders"\)\?\.to\(&.*"user:1".*\)\?\.emit\(&.*"status"/)
  expect(code).toMatch(/\.channel\("orders"\)\?\.broadcast\(&.*"notice".*, &fyrqo::Value::Null\)/)
  expect(code).toMatch(/\.to\(&.*\)\?\.close\(&fyrqo::error\(fyrqo::js::status\(&/)
})

test('a channel whose name needs quotes is named in brackets', () => {
  expect(endpoint("ctx.channels['support-chat'].to('a').emit('b'); return json({})")).toMatch(
    /\.channel\("support-chat"\)\?\.to\(/,
  )
})

test('a handler closes its own connection and those of a room', () => {
  const code = handler(`conn.close(error(401, 'Signed out')); conn.to(data).close(notFound())`)
  expect(code).toContain('.close(&fyrqo::error(fyrqo::js::status(&')
  expect(code).toMatch(/\.to\(&.*\)\.close\(&fyrqo::error\(404, "Not found"/)
})

test('the limits of a channel are read from their literals', () => {
  const of = (source: string) =>
    scanModule('/app/src/channels/a.ts', 'src/channels/a.ts', source).options
  const limits = of(
    "export const rateLimit = { limit: 30, window: 10 }\nexport const connections = { limit: 5, key: 'session' }",
  )
  expect(limits).toEqual({
    rateLimit: { limit: 30, window: 10 },
    connections: { limit: 5, key: 'session' },
  })
  expect(limitCalls(limits)).toBe(
    '.rate_limit(30, 10, fyrqo::spec::RateLimitKey::Ip).connections(5, fyrqo::spec::RateLimitKey::Session)',
  )
  // A function of that name is a handler.
  expect(of('export const connections = (conn, data) => {}')).toEqual({})
  for (const wrong of ['MOST', '{ limit: 0 }', '{ limit: 1.5 }', "{ limit: 1, key: 'user' }", '{}'])
    expect(refused(() => String(of(`export const connections = ${wrong}`)))).toContain(
      "in whole numbers: `{ limit: 5, key: 'ip' }`",
    )
  expect(refused(() => String(of('export const rateLimit = { limit: 1 }')))).toContain(
    "`{ limit: 30, window: 10, key: 'ip' }`",
  )
})

test('another form stops the build with what to write', () => {
  const reason = /Write the reason in the call: `close\(error\(401, 'Signed out'\)\)`/
  expect(refused(() => handler('conn.close()'))).toMatch(reason)
  expect(refused(() => handler('conn.close(data)'))).toMatch(reason)
  expect(refused(() => handler("conn.close(redirect('/'))"))).toMatch(reason)
  expect(refused(() => endpoint("ctx.channels[ctx.params.x].broadcast('a')"))).toContain(
    'Name the channel in the code',
  )
  expect(refused(() => endpoint("ctx.channels.orders.emit('a')"))).toContain('only portable as')
  expect(refused(() => handler("conn.to('a').join('b')"))).toContain('it has `emit` and `close`')
  expect(refused(() => endpoint('const all = ctx.channels; return json({})'))).not.toBe('compiles')
})
