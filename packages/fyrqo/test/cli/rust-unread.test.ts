import { afterAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import { unreadChecks } from '../../src/cli/rust-unread.ts'
import { buildApp, buildError, linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const AUTH = `import { error, type RequestContext } from 'fyrqo/server'
export function member(ctx: RequestContext) {
  if (ctx.cookies.get('who') !== 'ada') throw error(403, 'members only')
}
export const secured = { before: [member] }
export const limited = { rules: { rateLimit: { limit: 1, window: 60 } } }
export const plain = { summary: 'Prices' }
`

/** What `fyrqo build` says, which compiles for Rust too, where it stops. */
async function cliError(cwd: string): Promise<string> {
  const bin = join(import.meta.dir, '../../bin/fyrqo.ts')
  const run = Bun.spawn([process.execPath, bin, 'build'], { cwd, stdout: 'ignore', stderr: 'pipe' })
  const said = await new Response(run.stderr).text()
  return (await run.exited) === 0 ? '' : said
}

/** An app for both runtimes with one endpoint, whose handler is made with `spec`. */
const app = (spec: string, more: Record<string, string> = {}): string =>
  linkFyrqo(
    create({
      'package.json': '{"name":"unread","private":true}',
      'fyrqo.config.ts': 'export default { portable: true }\n',
      'src/lib/auth.ts': AUTH,
      'src/routes/api/prices/+server.ts':
        `import { contract, implement, route } from 'fyrqo/openapi'
import { error, json, type RequestContext } from 'fyrqo/server'
import { limited, plain, secured } from '../../../lib/auth.ts'
function own(ctx: RequestContext) {
  if (ctx.cookies.get('who') !== 'ada') throw error(403, 'members only')
}
function log() {}
const here = { before: [own] }
const listed = contract({ method: 'GET', path: '/api/prices', ...limited })
export const all = [limited, plain, secured, here, listed, implement, route]
export const GET = ${spec}
`.replace('export const all', 'const all'),
      ...more,
    }),
  )

test('a build for Rust stops at hooks and rules of route() that are not written in it', async () => {
  for (const [spec, missed] of [
    ['route({ ...secured }, async () => json(1))', 'before'],
    ['route(secured, async () => json(1))', 'before'],
    ['route(here, async () => json(1))', 'before'],
    ["route({ ['before']: [own] }, async () => json(1))", 'before'],
    ['route({ ...limited }, async () => json(1))', 'rules'],
    ['implement(listed, async () => json(1))', 'rules'],
  ] as const)
    expect(await buildError(app(spec)), spec).toContain(`GET /api/prices: \`${missed}\``)
}, 60_000)

test('it goes on where all of them are written there, and where a spread has none', async () => {
  for (const spec of [
    "route({ 'before': [own] }, async () => json(1))",
    'route({ ...plain, before: [own] }, async () => json(1))',
    'route(plain, async () => json(1))',
    'route({ rules: { rateLimit: { limit: 1, window: 60 } } }, async () => json(1))',
  ])
    await buildApp(app(spec))
}, 60_000)

test('it stops where the last of two is another one than the one that is written', async () => {
  for (const [spec, key] of [
    ['route({ before: [log], ...secured }, async () => json(1))', 'before'],
    ['route({ after: [log], ...{ after: [own] } }, async () => json(1))', 'after'],
    ["route({ before: [log], ['before']: [own] }, async () => json(1))", 'before'],
    [
      'route({ rules: { rateLimit: { limit: 9, window: 60 } }, ...limited }, async () => json(1))',
      'rules',
    ],
  ] as const)
    expect(await cliError(app(spec)), spec).toContain(`Write \`${key}\` after it, once.`)
}, 60_000)

test('it stops at a list or a limit that other code changes', async () => {
  // The checks of a module as it runs, against its source: what `unreadChecks` compares.
  const root = create({
    'src/routes/api/+server.ts': `function log() {}
export const before = [log]
export const rateLimit = { limit: 9, window: 60 }
export const rules = { rateLimit: { limit: 9, window: 60 } }
export const GET = () => new Response('')
`,
  })
  const file = join(root, 'src/routes/api/+server.ts')
  const log = () => {}
  const said = (more: object): string | undefined => {
    const endpoint = {
      before: [log],
      rateLimit: { limit: 9, window: 60 },
      rules: { rateLimit: { limit: 9, window: 60 } },
      ...more,
    }
    return unreadChecks(
      {
        routes: [{ id: 'api', pattern: '/api', layouts: [], endpoint }],
        channels: {},
        hooks: undefined,
      },
      {
        routes: [{ id: 'api', pattern: '/api', layouts: [], endpoint: file }],
        channels: [],
        hooks: undefined,
      },
    )
  }
  expect(said({})).toBeUndefined()
  expect(said({ before: [log, log] })).toContain('/api: `before`')
  expect(said({ rateLimit: { limit: 1, window: 60 } })).toContain('/api: `rateLimit`')
  expect(said({ rules: { rateLimit: { limit: 1, window: 60 } } })).toContain('/api: `rules`')
})

test('it stops at a handler of a channel that is not written as a function', async () => {
  const channel = (join: string) => ({
    'src/channels/chat.ts': `import { error } from 'fyrqo/server'
import type { Conn } from 'fyrqo/realtime/server'
const only = (name: string) => (conn: Conn) => {
  if (conn.url.searchParams.get('who') !== name) throw error(403, 'members only')
}
const names = [only]
${join}
export function say(conn: Conn, data: unknown) { conn.emit('said', data) }
`,
  })
  const plain = 'route(plain, async () => json(1))'
  expect(await buildError(app(plain, channel("export const join = only('ada')")))).toContain(
    'channel chat: `join`',
  )
}, 60_000)
