/** An app with options of the config that hold for some of its addresses, for `e2e/duoryn-around.test.ts`. */
const SERVER = "import { type EndpointHandler, error, json } from 'fyrqo/server'\n"

export const AROUND_FILES = {
  'src/routes/docs/+server.ts': `${SERVER}
export const GET: EndpointHandler = () => json({ at: 'docs' }, { headers: { 'x-own': 'endpoint', 'x-secret': '1' } })
export const POST: EndpointHandler = () => { throw error(409, 'taken') }\n`,
  'src/routes/docs/[name]/+server.ts': `${SERVER}
export const GET: EndpointHandler = (ctx) => json({ name: ctx.params.name })\n`,
  'src/routes/docs/deep/page/+page.tsx': 'export default () => <p>deep</p>\n',
  'src/routes/other/[id]/+server.ts': `${SERVER}
export const GET: EndpointHandler = (ctx) => json({ id: ctx.params.id }, { headers: { 'x-secret': '2' } })\n`,
  'src/routes/kept/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ kept: true })\n`,
}

/** The last rule that names a header has the say, and an answer's own header comes before that of a rule. */
export const HEADER_RULES = `headers: {
  '/*': { 'x-all': 'yes', 'x-turn': 'first' },
  '/docs': { 'x-docs': 'one, two', 'x-own': 'config', 'x-secret': null },
  '/docs/*': { 'x-turn': 'second' },
  '/other/one': { 'x-one': 'only' },
  '/kept': { 'cache-control': 'public, max-age=5' },
}`

export const HEADER_ASKS: readonly (readonly [string, RequestInit?])[] = [
  ['/docs'],
  ['/docs', { method: 'HEAD' }],
  ['/docs', { method: 'POST' }],
  ['/docs', { method: 'PUT' }],
  ['/docs/'],
  ['/d%6fcs'],
  ['/docs/a%20b'],
  ['/docs/%C3%A9'],
  ['/docs/deep/page'],
  ['/docs/deep/none'],
  ['/other/one'],
  ['/other/two'],
  ['/kept'],
  ['/'],
]

/** An app whose `init` waits for a file, or fails. */
export const INIT_FILES = {
  'src/hooks.ts': `import { existsSync } from 'node:fs'
import type { Init } from 'fyrqo/server'
export const init: Init = async ({ env }) => {
  if (env.INIT_FAILS) throw new Error('no database')
  while (!existsSync(String(env.INIT_GATE))) await new Promise((next) => setTimeout(next, 20))
}\n`,
  'src/routes/plain/+server.ts': `${SERVER}export const GET: EndpointHandler = () => json({ plain: true })\n`,
}
