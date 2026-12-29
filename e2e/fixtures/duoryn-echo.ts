/** Endpoints that send back what they were sent, for `e2e/duoryn-echo.test.ts`. */

const head = `import { route, s } from 'fyrqo/openapi'
import { json } from 'fyrqo/server'
`
const order = `const line = s.object({ item: s.string({ minLength: 1 }), count: s.integer({ minimum: 1 }) })
const order = s.object({ note: s.string(), tag: s.string().optional(), at: s.object({ x: s.number(), y: s.number() }), lines: s.array(line) })
`

/** The files of the app. */
export const ECHO_FILES: Readonly<Record<string, string>> = {
  'src/routes/hello/+server.ts': `${head}export const POST = route({ body: s.object({ message: s.string() }) }, (_ctx, { body }) => json(body))
`,
  'src/routes/order/+server.ts': `${head}${order}export const POST = route({ body: order }, (_ctx, { body }) => json(body, { status: 201 }))
export const PUT = route({ body: order }, (_ctx, { body }) => json({ id: 7, ...body, note: body.note.toUpperCase() }))
export const PATCH = route({ body: order }, (_ctx, { body }) => json({ lines: body.lines.filter((l) => l.count > 1), at: body.at }))
export const DELETE = route({ body: s.array(line) }, (_ctx, { body }) => json({ all: body, first: body[0] ?? null }))
`,
  'src/routes/find/[kind]/+server.ts': `${head}export const GET = route(
  { params: s.object({ kind: s.string() }), query: s.object({ q: s.string(), limit: s.integer().default(10), tags: s.array(s.string()).optional() }) },
  (_ctx, { params, query }) => json({ params, query, names: Object.keys(params) }),
)
`,
  // Nobody sees more than the names of its type.
  'src/routes/sum/+server.ts': `${head}${order}export const POST = route({ body: order }, (_ctx, { body }) => json({ sum: body.lines.reduce((all, l) => all + l.count, 0), x: body.at.x }))
`,
}

const line = '{"item":"a","count":2}'
const whole = `{"note":"hi","tag":"t","at":{"x":1,"y":2.5},"lines":[${line},{"item":"b","count":1}]}`

/** Bodies that each endpoint gets, most of which only some of them take. */
export const BODIES: Readonly<Record<string, string>> = {
  'a short one': '{"message":"hi"}',
  'one with a character of its own': '{"message":"caf\\u00e9 ☕ \\n\\"x\\": 1"}',
  'one with more names': '{"message":"hi","more":{"a":[1,null,"é"]},"2":3}',
  'one with a name twice': '{"message":"a","message":"b"}',
  'one with spaces': ' {\n "message" : "hi" }\t',
  'an empty object': '{}',
  nothing: '',
  'no JSON': '{"message"',
  'half of a character': '{"message":"\\ud800"}',
  'a whole order': whole,
  'an order without what may be missing': whole.replace('"tag":"t",', ''),
  'an order in another order': `{"lines":[],"at":{"y":1,"x":2},"tag":"t","note":""}`,
  'an order with more in an object': whole.replace('"x":1', '"x":1,"z":3'),
  'an order with more in a list': whole.replace('"item":"a"', '"item":"a","price":3'),
  'an order with a time in it': whole.replace('"hi"', '"at 12:30"'),
  'an order with `null`': whole.replace('"t"', 'null'),
  'an order with a wrong line': whole.replace('"count":2', '"count":0'),
  'a list': `[${line},${line}]`,
  'an empty list': '[]',
  'a list with more': `[${line},{"item":"b","count":1,"more":true}]`,
}

/** Addresses of the endpoint that shows its parameters. */
export const FINDS = [
  '/find/a?q=x',
  '/find/caf%C3%A9?q=&limit=3',
  '/find/a?limit=3&q=x&tags=a&tags=b',
  '/find/a?q=x&tags=a',
  '/find/a?q=x&more=1&q=y',
  '/find/a?q=x&limit=no',
  '/find/a',
] as const
