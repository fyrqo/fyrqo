import { expect, test } from 'bun:test'
import { emitModule, PortableError, scanModule } from '../../src/compiler/rust/index.ts'

/** The Rust of an endpoint module whose POST has `body`. */
const endpoint = (body: string): string => {
  const source = `import { json, sign, verifyWebhook } from 'fyrqo/server'\nexport async function POST(ctx) {\n${body}\n}`
  return emitModule(
    scanModule('/app/src/routes/hooks/+server.ts', 'src/routes/hooks/+server.ts', source),
    { resolve: () => undefined },
  )
}

const fails = (body: string, message: string | RegExp): void => {
  try {
    endpoint(body)
  } catch (e) {
    if (!(e instanceof PortableError)) throw e
    expect(e.message).toMatch(message)
    return
  }
  throw new Error('expected a PortableError')
}

test('verifyWebhook becomes the runtime call, with the store named', () => {
  const code =
    endpoint(`const event = await verifyWebhook(ctx.request, [ctx.platform.env.OLD, ctx.platform.env.SECRET], { tolerance: 60, store: ctx.kv })
return json({ id: event.id, type: event.payload.type })`)
  expect(code).toMatch(
    /fyrqo::webhooks::verify_value\(&ctx, &fyrqo::Value::array\(.*\), &fyrqo::Value::Number\(60(\.0)?\), fyrqo::webhooks::Store::Kv\)\.await\?/,
  )
  expect(
    endpoint('await verifyWebhook(ctx.request, ctx.platform.env.SECRET)\nreturn json({})'),
  ).toContain(', &fyrqo::Value::Undefined, fyrqo::webhooks::Store::Memory).await?')
  expect(
    endpoint('await verifyWebhook(ctx.request, "whsec_x", { store: false })\nreturn json({})'),
  ).toContain('fyrqo::webhooks::Store::Off).await?')
})

test('sign becomes the runtime call, its options a value', () => {
  const code = endpoint(`const body = JSON.stringify({ type: 'ping' })
const headers = await sign(body, ctx.platform.env.SECRET, { id: 'msg_1' })
return json(headers)`)
  expect(code).toMatch(
    /fyrqo::webhooks::sign_value\(&.*, &.*, &fyrqo::Value::object\(.*"id".*\)\)\?/,
  )
})

test('the forms the Rust build refuses say what to write instead', () => {
  fails('verifyWebhook(ctx.request, "s")\nreturn json({})', /must be awaited/)
  fails('sign("{}", "s")\nreturn json({})', /must be awaited/)
  fails('await verifyWebhook(new Request("http://x"), "s")\nreturn json({})', /takes `ctx.request`/)
  fails('const o = {}\nawait verifyWebhook(ctx.request, "s", o)\nreturn json({})', /object literal/)
  fails(
    'await verifyWebhook(ctx.request, "s", { store: ctx.db })\nreturn json({})',
    /`ctx.kv` or `false`/,
  )
  fails(
    'await verifyWebhook(ctx.request, "s", { now: 1 })\nreturn json({})',
    /not a `verifyWebhook` option/,
  )
  fails('await verifyWebhook(ctx.request)\nreturn json({})', /needs a request and a secret/)
})
