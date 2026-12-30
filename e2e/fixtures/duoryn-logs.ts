/** An app with `logs()` and `requestId()`, and what is asked of it (`duoryn-logs.test.ts`). */

const SERVER = "import { type EndpointHandler, error, json } from 'fyrqo/server'\n"

export const LOG_FILES = {
  'public/robots.txt': 'User-agent: *\n',
  'src/routes/api/hello/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ hello: 'world' })
export const POST: EndpointHandler = () => new Response(null, { status: 204 })\n`,
  // In a folder that is no part of the address.
  'src/routes/(shop)/items/[id]/+server.ts': `${SERVER}export const GET: EndpointHandler<'/items/[id]'> = ({ params }) => {
  if (params.id === 'none') throw error(404, 'No such item')
  if (params.id === 'broken') throw new Error('line one\\nline "two"')
  return json({ id: params.id })
}\n`,
  'src/routes/id/+server.ts': `${SERVER}export const GET: EndpointHandler = ({ requestId }) => json({ requestId })\n`,
  'src/routes/about/+page.tsx': `import type { RequestContext } from 'fyrqo/server'
export const loader = ({ requestId }: RequestContext<'/about'>) => ({ id: requestId })
export default ({ data }: { data: { id: string } }) => <h1>{data.id}</h1>\n`,
  // The JavaScript's: it reads a header list.
  'src/routes/mine/+server.ts': `import type { EndpointHandler } from 'fyrqo/server'
export const GET: EndpointHandler = ({ request }) => Response.json(new WeakRef(request).deref() !== undefined)\n`,
}

/** Hooks around the routes of that app, which leave something for each other. */
export const LOG_HOOKS = {
  'src/hooks.ts': `import type { After, HookRequestContext } from 'fyrqo/server'
const known = ({ url }: HookRequestContext) => ({ locals: { long: url.pathname.length } })
const say: After = ({ ctx, response }) => {
  response.headers.set('x-long', ctx.locals.long > 9 ? 'yes' : 'no')
  return response
}
export const before = [known]
export const after = [say]\n`,
}

export const ASKED: readonly (readonly [string, RequestInit?])[] = [
  ['/'],
  ['/about'],
  ['/about', { headers: { 'x-request-id': 'mine-1.a:b' } }],
  ['/about', { headers: { 'x-request-id': 'not one' } }],
  ['/api/hello'],
  ['/api/hello', { method: 'HEAD' }],
  ['/api/hello', { method: 'POST', body: '{}', headers: { 'content-type': 'application/json' } }],
  ['/api/hello', { method: 'PUT', body: '{}', headers: { 'content-type': 'application/json' } }],
  ['/api/hello?'],
  ['/api/hello?a=1&token=secret&Code=x&b&tok%65n=y&to+ken=1&json=2&text=3&e-mail=a%40b'],
  ['/api/hello?q="é" <b>&token'],
  ['/items/7?key=abc'],
  ['/items/%22%5C%C3%A9'],
  ['/items/none'],
  ['/items/broken'],
  ['/items/7', { headers: { 'x-forwarded-for': '203.0.113.9, 198.51.100.7:4711' } }],
  ['/items/7', { headers: { 'x-forwarded-for': '[2001:db8::7]:80' } }],
  ['/items/7/'],
  ['/robots.txt'],
  ['/robots.txt?token=1'],
  ['/robots.txt', { headers: { 'if-none-match': '*' } }],
  ['/nothing/here'],
  ['/mine?password=1'],
  ['/id'],
]

export const LOG_APPS: Readonly<Record<string, string>> = {
  'JSON, with ids, behind a proxy':
    "server: { trustProxy: 1 }, plugins: [logs({ redact: ['E-Mail'] }), requestId()]",
  'JSON, without ids, on its own': 'plugins: [logs()]',
  'text, with ids in another header':
    "plugins: [logs({ format: 'text' }), requestId({ header: 'X-Trace' })]",
  'ids alone': 'plugins: [requestId()]',
  'only in a preview': 'plugins: [logs({ preview: true, production: false })]',
}
