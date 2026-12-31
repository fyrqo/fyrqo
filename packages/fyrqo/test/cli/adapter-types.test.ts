// The types that an adapter writes, for each named app and by each command, and what `fyrqo sync` says of an API that
// it can't see.
import { afterAll, expect, spyOn, test } from 'bun:test'
import { existsSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { writeAdapterTypes } from '../../src/cli/adapter-types.ts'
import { run } from '../../src/cli/cli.ts'
import { projects } from './fixtures/app.ts'

const { create, remove } = projects()
afterAll(remove)

/** An adapter whose host has types of its own, as Cloudflare's: `Env`, from the app's bindings. */
const HOST = `import { mkdirSync, writeFileSync } from 'node:fs'
export const host = (binding) => ({
  name: 'host',
  build() {},
  async types({ workDir, srcDir, root }) {
    mkdirSync(workDir + '/types', { recursive: true })
    writeFileSync(workDir + '/types/host.d.ts', 'interface Env { ' + binding + ': string } // ' + srcDir.slice(root.length + 1))
  },
})
`
const project = (): string =>
  create({
    'host.ts': HOST,
    'fyrqo.config.ts': `import { host } from './host.ts'
export default { services: {
  web: { entry: 'services/web/server.ts' },
  api: { entry: 'services/api/server.ts', adapter: host('DB') },
  jobs: { entry: 'services/jobs/server.ts', adapter: host('QUEUE') },
} }`,
    ...Object.fromEntries(
      ['web', 'api', 'jobs'].flatMap((name) => [
        [`services/${name}/server.ts`, 'export default {}\n'],
        [`services/${name}/routes/${name}/+server.ts`, 'export const GET = () => new Response()\n'],
      ]),
    ),
  })
const typesOf = (root: string, name: string): string => {
  const file = join(root, '.fyrqo/services', name, 'types/host.d.ts')
  return existsSync(file) ? readFileSync(file, 'utf8') : ''
}

/** What a command prints. */
async function printed(...argv: string[]): Promise<string[]> {
  const lines: string[] = []
  const spies = [
    spyOn(console, 'log').mockImplementation((line: unknown) => lines.push(String(line))),
    spyOn(console, 'warn').mockImplementation((line: unknown) => lines.push(String(line))),
  ]
  try {
    await run(argv)
  } finally {
    for (const spy of spies) spy.mockRestore()
  }
  return lines
}

test('`fyrqo sync` and `fyrqo build` write the types of each named app’s adapter', async () => {
  const root = project()
  await printed('sync', '--root', root)
  expect(typesOf(root, 'api')).toBe('interface Env { DB: string } // services/api')
  expect(typesOf(root, 'jobs')).toBe('interface Env { QUEUE: string } // services/jobs')
  expect(typesOf(root, 'web')).toBe('')

  rmSync(join(root, '.fyrqo'), { recursive: true })
  await printed('build', 'api', '--root', root)
  expect(typesOf(root, 'api')).toContain('DB')
  expect(typesOf(root, 'jobs')).toBe('')
}, 60_000)

test('an adapter that fails leaves the types of the others alone', async () => {
  const written: string[] = []
  const failed: string[] = []
  type App = Parameters<typeof writeAdapterTypes>[0][number]
  const app = (name: string, fails = false): App => ({
    root: '/',
    srcDir: '/src',
    workDir: `/${name}`,
    adapter: {
      name,
      async build() {},
      async types({ workDir = '' }) {
        if (fails) throw new Error(`${name} has no bindings`)
        written.push(workDir)
      },
    },
  })
  await writeAdapterTypes(
    [app('a'), app('b', true), app('c')],
    () => {},
    (message) => failed.push(message),
  )
  expect(written).toEqual(['/a', '/c'])
  expect(failed).toEqual(['b has no bindings'])
})

test('`fyrqo sync` says once that an API in the hooks has no types, and the file says it too', async () => {
  const root = create({
    'fyrqo.config.ts': `export default { services: {
  web: { entry: 'services/web/server.ts' },
  api: { entry: 'services/api/server.ts' },
  jobs: { entry: 'services/jobs/server.ts' },
} }`,
    'services/web/server.ts': 'export default {}\n',
    'services/web/routes/+page.tsx': 'export default () => <p>shop</p>\n',
    'services/web/hooks.ts': 'export const handle = ({ resolve, event }) => resolve(event)\n',
    'services/api/server.ts': 'export default {}\n',
    'services/api/hooks.ts': 'export const handle = ({ event }) => new Response(event.url)\n',
    // No API: it has hooks for its start alone.
    'services/jobs/server.ts': 'export default {}\n',
    'services/jobs/hooks.ts': 'export async function onStart() {}\n',
  })
  const guide = 'https://www.fyrqo.com/docs/existing-api#types-for-its-callers'
  const lines = (await printed('sync', '--root', root)).filter((line) => line.includes(guide))
  expect(lines).toEqual([
    `  api: its hooks answer and it has no routes, so Services['api'] is empty and its client knows no paths: ${guide}`,
  ])
  const noted = (await printed('check', '--root', root)).filter((line) => line.includes(guide))
  expect(noted).toHaveLength(1)
  expect(noted[0]).toStartWith('note  api: its hooks answer')
  const types = readFileSync(join(root, '.fyrqo/types/services.d.ts'), 'utf8')
  expect(types.split(guide)).toHaveLength(2)
  expect(types).toMatch(/\/\*\* Empty: .*existing-api.* \*\/\n {4}"api": ServiceApi<\{\}>/)
})

test('an API whose endpoints say nothing of their answers is noted, by `fyrqo sync` and `fyrqo check`', async () => {
  const app = (health: string, config = 'web: { entry: "services/web/server.ts" },') => ({
    'fyrqo.config.ts': `export default { services: { ${config} api: { entry: 'services/api/server.ts' } } }`,
    'services/web/server.ts': 'export default {}\n',
    'services/web/routes/+page.tsx': 'export default () => <p>shop</p>\n',
    // The app with the pages is the one that calls.
    'services/web/routes/robots.txt/+server.ts': 'export const GET = () => new Response("")\n',
    'services/api/server.ts': 'export default {}\n',
    'services/api/api.ts': `export const app = { fetch: (_: Request) => new Response() }
export const made = () => () => new Response()\n`,
    'services/api/routes/[...rest]/+server.ts': `import { app } from '../../api.ts'
const all = ({ request }: { request: Request }) => app.fetch(request)
export { all as GET, all as POST }\n`,
    'services/api/routes/health/+server.ts': health,
  })
  const plain = `export async function GET() {
  const rows = [1].map((n) => { return n + 1 })
  if (!rows.length) return new Response(null, { status: 503 })
  return Response.json({ rows })
}\n`
  const said = async (root: string) => {
    const [sync, check] = [
      await printed('sync', '--root', root),
      await printed('check', '--root', root),
    ].map((lines) => lines.filter((line) => line.includes('plain Response')))
    return { sync, check }
  }
  const { sync, check } = await said(create(app(plain)))
  expect(sync).toEqual([
    "  api: its endpoints return a plain Response, so createClient<Services['api']>() knows its paths and not its answers: https://www.fyrqo.com/docs/existing-api#types-for-its-callers",
  ])
  expect(check).toHaveLength(1)
  expect(check?.[0]).toMatch(/^note {2}api: its endpoints return a plain Response/)

  // One with types is enough, also one that a function of the app may have made. And nobody is there to call this one.
  for (const files of [
    app("import { json } from 'fyrqo/server'\nexport const GET = () => json({ ok: true })\n"),
    app("import { made } from '../../api.ts'\nexport const GET = made()\n"),
    app(plain, ''),
  ])
    expect(await said(create(files))).toEqual({ sync: [], check: [] })
}, 60_000)
