import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { build } from '../../src/cli/build.ts'
import { projectCheck } from '../../src/cli/check.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { doctor } from '../../src/cli/doctor.ts'
import { fileIssues } from '../../src/cli/named-files.ts'
import { scanRoutes } from '../../src/router/scan.ts'
import { createHandler } from '../../src/server/handler.ts'
import { buildError, linkFyrqo, projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

const page = 'export default () => <p>Here</p>'
const app = (files: Record<string, string>): string =>
  linkFyrqo(
    create({ 'fyrqo.config.ts': 'export default {}', 'src/routes/+page.tsx': page, ...files }),
  )

/** What is said of an app with `files`: each as `error: …` or `warning: …`. */
async function said(files: Record<string, string>): Promise<string[]> {
  const root = create({
    'fyrqo.config.ts': 'export default {}',
    'src/routes/+page.tsx': page,
    ...files,
  })
  const config = await loadConfig(root)
  return fileIssues(config, await scanRoutes(config.routesDir)).map(
    ({ level, message }) => `${level}: ${message}`,
  )
}

describe('the names of exports', () => {
  test('one that is a letter off is told with the right name; an access check stops the build', async () => {
    expect(
      await said({
        'src/routes/a/+page.tsx': `export const gaurd = () => false\n${page}`,
        'src/routes/b/+layout.tsx': `${page}\nexport const guards = () => false`,
        'src/routes/b/+page.tsx': `export const laoder = () => 1\nexport const ratelimit = 1\n${page}`,
        'src/routes/c/+server.ts':
          'export const middleware = []\nexport const get = () => new Response()\nexport const POST = get',
        'src/hooks.ts': 'export const befor = [() => new Response()]',
        'src/channels/chat.ts': 'export const Before = []\nexport const send = () => {}',
        'src/channels/news.ts': `export const ratelimit = { limit: 1, window: 1 }
export const connection = () => {}
export const connections = { limit: 1 }`,
      }),
    ).toEqual([
      'error: src/channels/chat.ts:1 exports `Before`: the name that Fyrqo reads is `before`.',
      'warning: src/channels/news.ts:1 exports `ratelimit`: the name that Fyrqo reads is `rateLimit`.',
      'error: src/hooks.ts:1 exports `befor`: the name that Fyrqo reads is `before`.',
      'error: src/routes/a/+page.tsx:1 exports `gaurd`: the name that Fyrqo reads is `guard`.',
      'error: src/routes/b/+layout.tsx:2 exports `guards`: the name that Fyrqo reads is `guard`.',
      'warning: src/routes/b/+page.tsx:1 exports `laoder`: the name that Fyrqo reads is `loader`.',
      'warning: src/routes/b/+page.tsx:2 exports `ratelimit`: the name that Fyrqo reads is `rateLimit`.',
      'error: src/routes/c/+server.ts:1 exports `middleware`: the name that Fyrqo reads is `before`.',
      'warning: src/routes/c/+server.ts:2 exports `get`: the name that Fyrqo reads is `GET`.',
    ])
  })

  test('a component is no check, whatever its name', async () => {
    const shown = `export const Before = () => <img src="a.png" alt="" />
export function Guard({ children }) { return children }
export function Loader({ rows }) {
  if (!rows) return null
  return rows.map((row) => <li>{row}</li>)
}
export const Cache = () => new Map()
${page}`
    expect(
      await said({
        'src/routes/a/+page.tsx': shown,
        'src/routes/b/+page.tsx': `export const Guard = () => false\n${page}`,
      }),
    ).toEqual([
      'warning: src/routes/a/+page.tsx:7 exports `Cache`: the name that Fyrqo reads is `cache`.',
      'error: src/routes/b/+page.tsx:1 exports `Guard`: the name that Fyrqo reads is `guard`.',
    ])
  })

  test('a rule that a file has no name for goes in `rules`', async () => {
    const limit = 'export const rateLimit = { limit: 2, window: 60 }'
    expect(
      await said({
        'src/routes/a/+layout.tsx': `${limit}\nexport default ({ children }) => children`,
        'src/routes/a/+page.tsx': `export const bodyLimit = 10\n${limit}\n${page}`,
      }),
    ).toEqual([
      'warning: src/routes/a/+layout.tsx:1 exports `rateLimit`, which does nothing in this file: write it in `rules`, `export const rules = { rateLimit: … }`.',
      'warning: src/routes/a/+page.tsx:1 exports `bodyLimit`, which does nothing in this file: write it in `rules`, `export const rules = { bodyLimit: … }`.',
    ])
  })
})

describe('what an export is', () => {
  test('an endpoint has a method, and returns a Response', async () => {
    const files = {
      'src/routes/a/+server.ts': 'export default () => new Response()',
      'src/routes/b/+server.ts': `export const GET = () => ({ ok: true })
export async function POST() {
  const list = [1].map((n) => { return { n } })
  if (list.length > 9) return new Response()
  return [list]
}
const text = () => \`late\`
export { text as PUT }`,
    }
    const plain = [
      'error: src/routes/b/+server.ts:1: GET returns an object, which is no answer: return `json(data)` or a `Response`.',
      'error: src/routes/b/+server.ts:5: POST returns an array, which is no answer: return `json(data)` or a `Response`.',
      'error: src/routes/b/+server.ts:7: PUT returns a text, which is no answer: return `json(data)` or a `Response`.',
    ]
    const none =
      'error: src/routes/a/+server.ts answers no request: name a handler by its method, `export const GET = () => json(data)`.'
    expect(await said(files)).toEqual([none, ...plain])
    // `codecs` write what an endpoint returns.
    expect(await said({ ...files, 'src/hooks.ts': 'export const codecs = []' })).toEqual([none])
  })

  test('a guard is a function, and a component is one', async () => {
    expect(
      await said({
        'src/routes/a/+page.tsx': `export const guard = [() => false]\n${page}`,
        'src/routes/b/+page.tsx': 'const Page = <p>Here</p>\nexport default Page',
      }),
    ).toEqual([
      'error: src/routes/b/+page.tsx has no component, its default export: export default function Page() { … }. A file that only answers requests is +server.ts',
      'error: src/routes/a/+page.tsx:1: `guard` is one function, `export const guard = (ctx) => …`. A list of checks is `before`.',
    ])
  })

  test('a rule has the shape of its type', async () => {
    const wrong = {
      a: 'rateLimit = { max: 2, window: 60 }',
      b: 'rateLimit = { limit: 2 }',
      c: "revalidate = 'sixty'",
      d: 'rules = { ratelimit: { limit: 2, window: 60 } }',
      // Values that only running the module gives, and the forms that are right.
      e: 'rateLimit = { limit: Number(process.env.LIMIT ?? 2), window: 60 }',
      f: 'prerender = { entries: () => [] }',
      g: "cache = 'no-store'",
    }
    const files = Object.entries(wrong).map(([name, text]) => [
      `src/routes/${name}/+page.tsx`,
      `${page}\nexport const ${text}`,
    ])
    const shape = '`rules.rateLimit` is `{ limit, window, key? }` (`key`: ip, session or global).'
    expect(await said(Object.fromEntries(files))).toEqual([
      `error: src/routes/a/+page.tsx:2: ${shape}`,
      `error: src/routes/b/+page.tsx:2: ${shape}`,
      'error: src/routes/c/+page.tsx:2: `rules.revalidate` is seconds or `{ after, every, stale, tags, query }`.',
      'error: src/routes/d/+page.tsx:2: `rules.ratelimit` is not a rule (cache, rateLimit, headers, cors, bodyLimit, timeout, revalidate, prerender).',
    ])
  })

  test('a server that starts checks the values, too', () => {
    const start = (module: object): (() => unknown) => {
      const route = {
        id: 'a',
        pattern: '/a',
        page: { default: () => '', ...module },
        layouts: [],
      }
      return () => createHandler({ routes: [route], manifest: { islands: {}, loader: '' } })
    }
    expect(start({ rateLimit: { limit: Number('two'), window: 60 } })).toThrow('`{ limit, window')
    expect(start({ rules: { revalidate: 'soon' } })).toThrow('a page: `rules.revalidate` is')
    expect(start({ guard: [() => false] })).toThrow('a page: export guard as one function')
    expect(
      start({
        guard: null,
        prerender: { entries: () => [] },
        rules: { prerender: { entries: () => [] }, own: 1 },
        cache: { public: true, maxAge: undefined },
      }),
    ).not.toThrow()
  })

  test('names of the browser that a server comes to', async () => {
    expect(
      await said({
        'src/routes/a/+page.tsx':
          'export default () => {\n  const w = window.innerWidth\n  return <p title={document.title}>{w}</p>\n}',
        'src/routes/b/+page.tsx': `${page}\nexport const loader = () => localStorage.getItem('a')`,
        // In the browser only, behind a question, or a name of the file's own.
        'src/routes/c/+page.tsx':
          "import { onMount } from 'fyrqo'\nexport default () => {\n  onMount(() => { window.scrollTo(0, 0) })\n  return <button onClick={() => document.title}>Go</button>\n}",
        'src/routes/d/+page.tsx':
          "export default () => <p>{typeof window === 'undefined' ? '' : window.name}</p>",
        'src/routes/e/+page.tsx':
          'export const ssr = false\nexport default () => <p>{window.name}</p>',
        'src/routes/f/+page.tsx':
          "import { document } from '../../docs.ts'\nexport default ({ data: window }) => <p>{window.name}{document.title}</p>",
        'src/docs.ts': 'export const document = { title: 1 }',
      }),
    ).toEqual([
      'warning: src/routes/a/+page.tsx:2 reads `window`, which a server does not have: read it in `onMount` or an event handler, or export `ssr = false`.',
      'warning: src/routes/a/+page.tsx:3 reads `document`, which a server does not have: read it in `onMount` or an event handler, or export `ssr = false`.',
      'warning: src/routes/b/+page.tsx:2 reads `localStorage`, which a server does not have: read it in `onMount` or an event handler, or export `ssr = false`.',
    ])
  })
})

describe('the names of files', () => {
  test('route files with another name, and folders with the parameters of another framework', async () => {
    const answer = 'export const GET = () => new Response()'
    expect(
      await said({
        'src/routes/a/+Layout.tsx': `export const guard = () => false\n${page}`,
        'src/routes/a/+Page.tsx': page,
        'src/routes/a/+not-found.tsx': page,
        'src/routes/a/+page.server.ts': 'export const load = () => 1',
        'src/routes/a/+middleware.ts': 'export const handle = () => {}',
        'src/routes/about/page.tsx': page,
        'src/routes/shop/index.tsx': page,
        'src/routes/team.tsx': page,
        'src/routes/api/route.ts': answer,
        'src/routes/x/:id/+page.tsx': page,
        'src/routes/x/{slug}/+page.tsx': page,
        'src/routes/x/$name/+server.ts': answer,
      }),
    ).toEqual([
      'error: src/routes/a/+Layout.tsx is not read: the name is +layout.tsx.',
      'warning: src/routes/a/+Page.tsx is not read: the name is +page.tsx.',
      'error: src/routes/a/+middleware.ts is not read: a route file is +page, +layout, +server, +error, +404, +loading.',
      'warning: src/routes/a/+not-found.tsx is not read: the name is +404.tsx.',
      'warning: src/routes/a/+page.server.ts is not read: the name is +page.tsx.',
      "warning: src/routes/about/page.tsx is no route, and nothing imports it: a route's file is src/routes/about/+page.tsx.",
      "warning: src/routes/api/route.ts is no route, and nothing imports it: a route's file is src/routes/api/+server.ts.",
      "warning: src/routes/shop/index.tsx is no route, and nothing imports it: a route's file is src/routes/shop/+page.tsx.",
      "warning: src/routes/team.tsx is no route, and nothing imports it: a route's file is src/routes/team/+page.tsx.",
      'warning: src/routes/x/$name/+server.ts answers the address "$name" as it is written: the folder of a parameter is [name].',
      'warning: src/routes/x/:id/+page.tsx answers the address ":id" as it is written: the folder of a parameter is [id].',
      'warning: src/routes/x/{slug}/+page.tsx answers the address "{slug}" as it is written: the folder of a parameter is [slug].',
    ])
  })

  test('hooks, jobs, channels and a second config that nothing reads', async () => {
    const job = 'export default { run() {} }'
    expect(
      await said({
        'fyrqo.config.js': 'export default {}',
        'src/hooks.tsx': 'export const handle = () => new Response()',
        'src/middleware.ts': 'export default () => new Response()',
        'src/jobs/nightly/clean.ts': job,
        'src/jobs/clean.up.ts': job,
        'src/jobs/mail.tsx': job,
        'src/channels/chat/room.ts': 'export const join = () => {}',
      }),
    ).toEqual([
      'warning: fyrqo.config.js is not read: the config is fyrqo.config.ts.',
      'error: src/hooks.tsx is not read, so nothing in it runs: the hooks of every request are in src/hooks.ts.',
      'error: src/middleware.ts is not read, so nothing in it runs: the hooks of every request are in src/hooks.ts.',
      'warning: src/channels/chat/room.ts is no channel, and nothing imports it: a channel is a file in src/channels itself, such as chat-room.ts.',
      'warning: src/jobs/clean.up.ts is no job, and nothing imports it: a job is a file in src/jobs itself, such as clean-up.ts.',
      'warning: src/jobs/mail.tsx is no job, and nothing imports it: a job is a file in src/jobs itself, such as mail.ts.',
      'warning: src/jobs/nightly/clean.ts is no job, and nothing imports it: a job is a file in src/jobs itself, such as nightly-clean.ts.',
    ])
  })

  test('files that others import, tests and helpers are left alone', async () => {
    expect(
      await said({
        'src/routes/+page.tsx': `import Card from './Card.tsx'\nimport { rows } from './parts'\nexport const columns = 3\n${page}`,
        'src/routes/Card.tsx': page,
        'src/routes/Card.test.tsx': page,
        'src/routes/parts/index.tsx': `export const rows = 2\n${page}`,
        'src/routes/types.ts': 'export interface Row { id: string }',
        'src/routes/users/[id]/+server.ts':
          'export const options = { a: 1 }\nexport const GET = () => new Response()',
        'src/hooks/index.ts': 'export const useCart = () => 1',
        'src/hooks.ts':
          "import { session } from './middleware.ts'\nexport const before = [session]",
        'src/middleware.ts': 'export default 1\nexport const session = () => {}',
        'src/jobs/mail.ts': "import { send } from './lib/send.ts'\nexport default { run: send }",
        'src/jobs/lib/send.ts': 'export const send = () => {}',
      }),
    ).toEqual([])
  })

  test('a file is imported by its path, not by its name', async () => {
    const check = 'export const guard = () => false\nexport default ({ children }) => children'
    expect(
      await said({
        'node_modules/shelf/package.json': '{ "name": "shelf" }',
        'node_modules/shelf/middleware.js': 'export const persist = 1',
        'src/middleware.ts': `import { persist } from 'shelf/middleware'\n${check}`,
        // A package, a type, a comment and a test: none of them runs it.
        'src/cart.ts': `import { persist } from 'shelf/middleware'
import type { Check } from './middleware.ts'
// import './middleware.ts'
export const cart: Check = persist`,
        'src/middleware.test.ts': "import './middleware.ts'",
        'src/routes/a/+page.tsx': `import './page.tsx'\n${page}`,
        'src/routes/a/page.tsx': page,
        'src/routes/b/page.tsx': page,
        'src/routes/b/Card.tsx': page,
        'src/routes/b/Card.test.tsx': "import Card from './Card.tsx'",
        'src/routes/c/layout.tsx': check,
        'src/routes/c/layout.test.tsx': "const layout = await import('./layout.tsx')",
      }),
    ).toEqual([
      'error: src/middleware.ts is not read, so nothing in it runs: the hooks of every request are in src/hooks.ts.',
      "warning: src/routes/b/page.tsx is no route, and nothing imports it: a route's file is src/routes/b/+page.tsx.",
      "error: src/routes/c/layout.tsx is no route, and only tests and types import it: a route's file is src/routes/c/+layout.tsx.",
    ])
  })

  test('a file that exports what others do, and imports by an alias', async () => {
    const files = {
      'tsconfig.json':
        '{ "compilerOptions": { "paths": { "@hooks": ["./src/hooks/index.ts"], "~/*": ["./src/*"] } } }',
      'src/routes/b/index.ts': "export * from './Card.tsx'\nexport * from './index.ts'",
      'src/routes/b/Card.tsx': 'export const Card = () => <p>Here</p>',
      'src/hooks/index.ts': "export * from './useCart.ts'",
      'src/hooks/useCart.ts': 'export const useCart = () => 1',
    }
    expect(await said(files)).toEqual([])
    const checks = {
      ...files,
      'src/hooks/useCart.ts': 'export const before = []',
      'src/routes/b/Card.tsx': 'export const GET = () => new Response()',
    }
    expect(await said(checks)).toEqual([
      'error: src/hooks/index.ts is not read, so nothing in it runs: the hooks of every request are in src/hooks.ts.',
      "warning: src/routes/b/index.ts is no route, and nothing imports it: a route's file is src/routes/b/+server.ts.",
    ])
    const uses = `import { before } from '@hooks'\nimport { GET } from '~/routes/b'\n${page}`
    expect(await said({ ...checks, 'src/routes/+page.tsx': uses })).toEqual([])
  })

  test('a file with a syntax error', async () => {
    const broken = 'export default () => <p>{</p>'
    expect(
      await said({
        'src/routes/a/draft.tsx': broken,
        // This one may hold the check of the routes in its folder.
        'src/routes/b/layout.tsx': broken,
        // What it imports is known all the same.
        'src/routes/c/+page.tsx': `import Card from './Card.tsx'\n${broken}`,
        'src/routes/c/Card.tsx': page,
      }),
    ).toEqual([
      'warning: src/routes/a/draft.tsx is no route, nothing imports it, and it cannot be read: Unexpected token.',
      "error: src/routes/b/layout.tsx is no route, and nothing imports it: a route's file is src/routes/b/+layout.tsx.",
    ])
  })
})

test('a config under another extension stops every command', async () => {
  const root = create({ 'fyrqo.config.mjs': 'export default {}' })
  const text =
    'fyrqo.config.mjs is not read, so none of its options count: rename it to fyrqo.config.ts.'
  await expect(loadConfig(root)).rejects.toThrow(text)
  expect((await doctor(root, '0.0.0')).map((f) => f.message)).toContain(text)
})

test('a config without a default export stops every command', async () => {
  const root = create({ 'fyrqo.config.ts': 'export const config = { plugins: [] }' })
  await expect(loadConfig(root)).rejects.toThrow('has no default export')
  expect((await doctor(root, '0.0.0')).map((f) => f.level)).toContain('error')
})

test('a build stops at the errors and warns of the rest, `fyrqo dev` warns once, and `fyrqo check` lists them', async () => {
  const root = app({
    'src/routes/a/+page.tsx': `export const gaurd = () => false\n${page}`,
    'src/routes/b/+page.tsx': `export const laoder = () => 1\n${page}`,
  })
  const [error, warning] = [
    'src/routes/a/+page.tsx:1 exports `gaurd`: the name that Fyrqo reads is `guard`.',
    'src/routes/b/+page.tsx:1 exports `laoder`: the name that Fyrqo reads is `loader`.',
  ]
  const warn = spyOn(console, 'warn').mockImplementation(() => {})
  const lines = () => warn.mock.calls.map(([line]) => String(line)).filter((l) => /exports/.test(l))
  try {
    expect(await buildError(root)).toBe(error)
    expect(lines()).toEqual([`[fyrqo] ${warning}`])
    const config = await loadConfig(root, 'dev')
    for (let i = 0; i < 2; i++) await build(config, { dev: true, outDir: `${root}/.fyrqo/dev/1` })
    expect(lines()).toEqual([`[fyrqo] ${warning}`, `[fyrqo] ${error}`])
  } finally {
    warn.mockRestore()
  }
  const { issues } = await projectCheck(root, '0.0.0')
  expect(issues.map((i) => [i.level, i.message])).toContainEqual(['error', error])
  expect(issues.map((i) => [i.level, i.message])).toContainEqual(['warning', warning])
}, 30_000)
