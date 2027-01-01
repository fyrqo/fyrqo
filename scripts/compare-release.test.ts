// Two versions of four small apps: a header, a text, a build and a start differ. Each is found once, and accepted once a
// changeset tells it. The apps are built and served as `compare-release.ts` does it for the examples and starters.
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { compareAnswers, FOLLOWS, headersToCompare, withoutLeftOut } from './compare-answers.ts'
import { author, compareSides, lasting, reasonIn, report } from './compare-release.ts'
import { type Change, changesIn, type Difference, groups } from './release-changes.ts'

const work = realpathSync(mkdtempSync(join(tmpdir(), 'fyrqo-compare-test-')))
afterAll(() => rmSync(work, { recursive: true, force: true }), 60_000)

/** What every app has. */
const COMMON = {
  'package.json': '{ "private": true, "type": "module" }',
  'tsconfig.json': JSON.stringify({
    extends: join(import.meta.dir, '..', 'tsconfig.base.json'),
    compilerOptions: { jsxImportSource: 'fyrqo' },
  }),
  'fyrqo.config.ts': `import { defineConfig } from 'fyrqo/config'\n\nexport default defineConfig({})\n`,
}

/** An app's hooks: its server starts, or stops with a message. */
const START = (says?: string): string =>
  `export const onStart = () => {${says ? ` throw new Error('${says}') ` : ''}}\n`

/** The files of the apps. What a version of `fyrqo` would change is written into the apps here. */
const apps = (old: boolean): Record<string, string> => ({
  'examples/shop/public/robots.txt': 'User-agent: *\n',
  // A date that is not of today is content like any other.
  'examples/shop/src/routes/+page.tsx': `export default () => (
  <main>
    <h1>Shop</h1>
    <p>Open since ${old ? '2019' : '2020'}-05-01T08:00:00Z</p>
  </main>
)
`,
  // The time and the id differ in every answer: neither counts. Only one version sends an ETag, and a 304 for it.
  'examples/shop/src/routes/api/stock/+server.ts': `export const GET = ({ request }) =>
  request.headers.get('if-none-match') === '"3"'
    ? new Response(null, { status: 304 })
    : Response.json(
        { id: crypto.randomUUID(), at: Date.now(), today: new Date(), apples: 3 },
        { headers: { ${old ? "'x-shelf': 'left'" : "'x-shelf': 'right', etag: '\"3\"'"} } },
      )
`,
  'examples/till/src/routes/+page.tsx': `${old ? '' : "import { sum } from '../sum.ts'\n\n"}export default () => <p>{${old ? '3' : 'sum()'}}</p>\n`,
  'examples/lamp/src/hooks.ts': START(old ? undefined : 'no oil'),
  'examples/lamp/src/routes/+page.tsx': 'export default () => <p>Light</p>\n',
  'examples/same/src/routes/+page.tsx': 'export default () => <p>The same</p>\n',
  // A service worker's caches are named after the names of the built files, which hold the folder of the package.
  'examples/same/public/sw.js': ['pages', 'files', 'personal', '']
    .map((kind) => `names.push('fyrqo-${old ? '2qxfmm4zxyk3v' : '19kd0cr7ab3f'}.${kind}')\n`)
    .join(''),
  // Fails in both versions. Its message holds the app's folder and how long it took: neither counts.
  'examples/same/package.json':
    '{ "private": true, "type": "module", "scripts": { "test": "bun test" } }',
  'examples/same/src/same.test.ts': `import { test } from 'bun:test'

test('fails', () => {
  throw new Error(import.meta.path)
})
`,
})

/** The names of the apps that have these files. */
const namesOf = (files: Record<string, string>): string[] => [
  ...new Set(Object.keys(files).map((file) => file.split('/').slice(0, 2).join('/'))),
]

function makeSide(name: string, files: Record<string, string>): string {
  const side = join(work, name)
  const common = namesOf(files).flatMap((app) =>
    Object.entries(COMMON).map(([file, text]) => [join(app, file), text] as const),
  )
  for (const [file, text] of [...common, ...Object.entries(files)]) {
    mkdirSync(dirname(join(side, file)), { recursive: true })
    writeFileSync(join(side, file), text)
  }
  mkdirSync(join(side, 'node_modules'))
  symlinkSync(join(import.meta.dir, '..', 'packages', 'fyrqo'), join(side, 'node_modules', 'fyrqo'))
  return side
}

let found: Difference[] = []

beforeAll(async () => {
  const [old, now] = [makeSide('old', apps(true)), makeSide('new', apps(false))]
  const results = Object.fromEntries(namesOf(apps(true)).map((a) => [a, author(old, a, 'bun')]))
  // The last release's side is kept: its files are older than those of a build of today.
  const files = join(old, 'examples/shop/dist/client')
  const then = new Date(Date.now() - 30 * 86_400_000)
  for (const file of readdirSync(files)) utimesSync(join(files, file), then, then)
  utimesSync(files, then, then)
  found = await compareSides({ dir: old, results }, now, () => false)
}, 60_000)

const TELL = {
  header: 'Changes: the answers of `/api/stock` say `X-Shelf: right`.',
  tag: 'Changes: the answers of `/api/stock` have an `ETag`.',
  text: 'Changes: the page `examples/shop /` says `Open since 2020…`.',
  build: 'Changes: `fyrqo build` stops when an import is not there (`../sum.ts`).',
  start:
    'Changes: `fyrqo preview` and the built server stop with `onStart of src/hooks.ts failed`.',
}
const told = (...texts: string[]): Change[] => texts.flatMap(changesIn)

test('each difference is found once, and nothing else', () => {
  const all = groups(found)
    .map(({ first }) => first)
    .sort((a, b) => a.part.localeCompare(b.part))
  expect(all.map((d) => [d.app, d.address, d.part])).toEqual([
    ['examples/shop', '/', 'body'],
    ['examples/shop', '/api/stock', 'etag'],
    ['examples/till', '', 'result'],
    ['examples/lamp', '', 'result'],
    ['examples/shop', '/api/stock', 'x-shelf'],
  ])
  const [text, , build, start, header] = all
  expect([header?.old, header?.new]).toEqual(['left', 'right'])
  expect(text?.old).toBe('Open since 2019-05-01T08:00:00Z')
  expect(text?.new).toBe('Open since 2020-05-01T08:00:00Z')
  // What the author of the app sees, without the folder it was built in.
  expect(build?.request).toBe('fyrqo build')
  expect(build?.old).toBe('works')
  expect(build?.new).toContain('../sum.ts')
  expect(build?.new).not.toContain(work)
  // A server that does not start any more gives no answers to compare, but its message.
  expect([start?.request, start?.old]).toEqual(['fyrqo preview', 'works'])
  expect(start?.new).toContain('[fyrqo] onStart of src/hooks.ts failed: no oil')
  expect(start?.new).not.toContain(work)
  expect(start?.new.length).toBeLessThan(4000)
})

test("the reason for an app that does not start is found in each server's words", () => {
  const reason = '[fyrqo] onStart of src/hooks.ts failed: no oil'
  const node = `/app/dist/server/app.js:1\nThrown code\n     ^\n\nError: ${reason}\n    at start (…)`
  expect(reasonIn(node)).toBe(reason)
  const rust = `[fyrqo] data.kv: memory KV here\nError: Custom { kind: Other, error: "${reason}" }`
  expect(reasonIn(rust)).toStartWith(reason)
  expect(reasonIn('error: port 3000 is in use')).toBeUndefined()
})

test('an app of the last release that does not start stops the check, except on a host it is not written for', async () => {
  const on = async (host: string, writtenFor: string): Promise<Difference[]> => {
    const files = {
      'examples/lamp/src/hooks.ts': START('no oil'),
      'examples/lamp/src/routes/+page.tsx': 'export default () => <p>Light</p>\n',
      'examples/lamp/fyrqo.config.ts': `import { ${writtenFor}Adapter } from 'fyrqo/adapters/${writtenFor}'
import { defineConfig } from 'fyrqo/config'

export default defineConfig({ adapter: ${writtenFor}Adapter() })\n`,
    }
    const name = `${writtenFor}-on-${host}`
    const [old, now] = [makeSide(`old-${name}`, files), makeSide(`new-${name}`, files)]
    const results = { 'examples/lamp': author(old, 'examples/lamp', host) }
    return compareSides({ dir: old, results }, now, () => false, host)
  }
  const stops = 'examples/lamp of the last release does not start'
  await expect(on('bun', 'bun')).rejects.toThrow(stops)
  const log = spyOn(console, 'log').mockImplementation(() => {})
  try {
    const passes = async (host: string, writtenFor: string): Promise<void> => {
      log.mockClear()
      expect(await on(host, writtenFor)).toEqual([])
      expect(log.mock.calls.join('\n')).toContain(
        'examples/lamp: does not start on this host. [fyrqo] onStart of src/hooks.ts failed: no oil',
      )
    }
    await passes('bun', 'node')
    if (!Bun.which('node')) return
    await passes('node', 'bun')
    await expect(on('node', 'node')).rejects.toThrow(stops)
  } finally {
    log.mockRestore()
  }
}, 60_000)

/** An app with an island and a size budget. */
const boat = (masts: string, clientJs: number, label = 'Up'): Record<string, string> => ({
  'examples/boat/fyrqo.config.ts': `import { defineConfig } from 'fyrqo/config'

export default defineConfig({ budgets: { clientJs: ${clientJs} } })\n`,
  'examples/boat/src/components/Sail.tsx': `import { signal } from 'fyrqo'

export default function Sail() {
  const up = signal(0)
  return <button onClick={() => up.value++}>${label} {up}</button>
}
`,
  'examples/boat/src/routes/+page.tsx': `import Sail from '../components/Sail.tsx'

export default () => <main><p>${masts} masts</p><Sail client:load /></main>
`,
})

test('an app that outgrows its size budget is told, and its pages are compared all the same', async () => {
  const [old, now] = [makeSide('old-boat', boat('One', 50)), makeSide('new-boat', boat('Two', 0.1))]
  const results = { 'examples/boat': author(old, 'examples/boat', 'bun') }
  const differs = await compareSides({ dir: old, results }, now, () => false)
  const [build, text] = groups(differs).map(({ first }) => first)
  expect([build?.request, build?.old]).toEqual(['fyrqo build', 'works'])
  expect(build?.new).toContain('Size budget exceeded')
  expect([text?.address, text?.old, text?.new]).toEqual(['/', 'One masts', 'Two masts'])
}, 60_000)

test('a budget that was exceeded before is no news, whatever the size is now', async () => {
  const more =
    'Hoists the sail, reefs it again when the wind freshens, and says how often it did that:'
  const [old, now] = [
    makeSide('old-hull', boat('One', 0.1)),
    makeSide('new-hull', boat('One', 0.1, more)),
  ]
  const results = { 'examples/boat': author(old, 'examples/boat', 'bun') }
  expect(results['examples/boat'].ran['fyrqo build']?.output).toContain('Size budget exceeded')
  const differs = await compareSides({ dir: old, results }, now, () => false)
  expect(differs.filter(({ part }) => part === 'result')).toEqual([])
  expect(differs.some(({ part }) => part === 'client code')).toBe(true)
}, 60_000)

test('a difference that no changeset tells fails the check, with both sides', () => {
  const others = told(TELL.header, TELL.tag, TELL.build, TELL.start)
  const { ok, text } = report(found, others, '1.2.3')
  expect(ok).toBe(false)
  expect(text).toContain('1 difference that no changeset tells')
  expect(text).toContain('✗ body: examples/shop / (GET, ')
  expect(text).toContain('  1.2.3      Open since 2019-05-01T08:00:00Z\n')
  expect(text).toContain('  this tree  Open since 2020-05-01T08:00:00Z\n')
  expect(text).toContain('✓ the answers of `/api/stock` say `X-Shelf: right`.\n')
  expect(text).toContain('    x-shelf: examples/shop /api/stock\n')
})

test('a paragraph tells its own difference and no other', () => {
  for (const [name, tell] of Object.entries(TELL)) {
    const others = Object.entries(TELL).flatMap(([other, text]) => (other === name ? [] : [text]))
    expect(report(found, told(tell), '1.2.3').text).toContain('4 differences that no')
    expect(report(found, told(...others), '1.2.3').text).toContain('1 difference that no')
  }
  // Another value, another address and a paragraph without `code` tell nothing.
  const wrong = [
    'Changes: the answers of `/api/stock` say `X-Shelf: left and right`.',
    'Changes: the answers of `/api/till` say `X-Shelf: right`.',
    'Changes: answers have another shelf.',
  ]
  expect(report(found, told(...wrong), '1.2.3').text).toContain('5 differences that no')
})

test('how long a body is counts, unless one version compresses it', () => {
  const plain = { 'content-type': 'text/plain', 'content-length': '9' }
  const cut = { 'content-type': 'text/plain', 'transfer-encoding': 'chunked' }
  expect(headersToCompare(plain, cut)).toEqual([
    'content-type',
    'content-length',
    'transfer-encoding',
  ])
  expect(headersToCompare(plain, { ...cut, 'content-encoding': 'br' })).toEqual([
    'content-type',
    'content-encoding',
  ])
})

test('what a live stream says first is compared, though its reader hangs up on it', async () => {
  const none = mkdtempSync(join(work, 'none-'))
  const radio = (says: string) =>
    Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      fetch: ({ method, url }) => {
        if (method !== 'GET' || !url.endsWith('/live')) return new Response(null, { status: 404 })
        const body = new ReadableStream<Uint8Array>({
          start: (to) => to.enqueue(new TextEncoder().encode(`data: ${says}\n\n`)),
        })
        return new Response(body, { headers: { 'content-type': 'text/event-stream' } })
      },
    })
  const [old, now] = [radio('one'), radio('two')]
  const version = ({ url }: { url: URL }) => ({ port: Number(url.port), files: none, dir: none })
  try {
    const { found } = await compareAnswers({
      name: 'examples/radio',
      routes: ['/live'],
      session: '',
      old: version(old),
      new: version(now),
    })
    const seen = groups(found).map(({ first }) => [first.address, first.part, first.old, first.new])
    expect(seen).toEqual([['/live', 'body', 'data: one', 'data: two']])
  } finally {
    await Promise.all([old.stop(true), now.stop(true)])
  }
})

test('two addresses with one limit for each visitor are the same, also when one version is slow at one', async () => {
  const none = mkdtempSync(join(work, 'none-'))
  const team = (slowAt: string) => {
    const calls = new Map<string, number>()
    return Bun.serve({
      port: 0,
      hostname: '0.0.0.0',
      fetch: async (request, server) => {
        const { pathname } = new URL(request.url)
        if (!pathname.startsWith('/team/')) return new Response(null, { status: 404 })
        if (pathname === slowAt) await Bun.sleep(5)
        const from = server.requestIP(request)?.address ?? ''
        const count = (calls.get(from) ?? 0) + 1
        calls.set(from, count)
        return new Response('', { headers: { ratelimit: `"team";r=${1000 - count};t=9` } })
      },
    })
  }
  const [old, now] = [team('/team/a'), team('/team/b')]
  const version = ({ url }: { url: URL }) => ({ port: Number(url.port), files: none, dir: none })
  try {
    const { found } = await compareAnswers({
      name: 'examples/team',
      routes: ['/team/a', '/team/b'],
      session: '',
      old: version(old),
      new: version(now),
    })
    expect(found).toEqual([])
  } finally {
    await Promise.all([old.stop(true), now.stop(true)])
  }
})

test('a difference that nobody told counts when a second look finds one at the same place', () => {
  const page = { app: 'examples/shop', request: 'GET', part: 'body', old: '' }
  const told = { ...page, address: '/', new: 'told' }
  const silent = { ...page, address: '/', new: 'by chance' }
  const elsewhere = { ...silent, address: '/about' }
  const look = (again: Difference[]): Difference[] =>
    lasting([told, silent, elsewhere], again, (d) => d === told)
  expect(look([told])).toEqual([told])
  expect(look([told, { ...silent, new: 'by chance again' }])).toEqual([told, silent])
})

test('a number that the last release itself does not say twice is no difference', () => {
  const at = { app: 'examples/shop', request: 'GET', address: '/visits', part: 'body' }
  const lasts = (first: [string, string], again: [string, string]): boolean => {
    const [a, b] = [first, again].map(([old, now]) => ({ ...at, old, new: now }))
    return a !== undefined && b !== undefined && lasting([a], [b], () => false).length > 0
  }
  expect(lasts(['Visit 3', 'Visit 4'], ['Visit 8', 'Visit 9'])).toBe(false)
  // The same number each time is no count, and the words around one always say the same.
  expect(lasts(['3 apples', '4 apples'], ['3 apples', '4 apples'])).toBe(true)
  expect(lasts(['Visit 3', 'Visits: 4'], ['Visit 8', 'Visits: 9'])).toBe(true)
})

test('a copy may be fresh in one version and stale in the other, when its age says the same', () => {
  const state = (value: string, age: string, rule = 'public, max-age=0, s-maxage=2'): string =>
    FOLLOWS['x-fyrqo-cache']?.(value, { age, 'cache-control': rule }) ?? ''
  expect(state('HIT', '1')).toBe(state('STALE', '2'))
  expect(state('HIT', '9', 'private, no-cache')).toBe(state('HIT', '1'))
  // A server that calls every copy stale, or none, is another server.
  expect(state('STALE', '1')).toBe('STALE')
  expect(state('HIT', '2')).toBe('HIT')
  expect(state('MISS', '0', 'no-store')).toBe('MISS')
  expect(state('NEVER', '0', 'no-store')).toBe('NEVER')
})

test('the check passes once every difference is told', () => {
  const { ok, text } = report(found, told(...Object.values(TELL)), '1.2.3')
  expect(ok).toBe(true)
  expect(text).toEndWith('A changeset tells every difference.')
})

test('a large answer without a space is read in time that goes with its length', () => {
  expect(withoutLeftOut("open('shop-0abc123def4.pages')")).toBe("open('shop-<hash>.pages')")
  // As /api/desk-files of examples/rust-app sends it: this took minutes, for each request.
  const large = `"${'0123456789abcdef'.repeat(100_000)}`
  const from = performance.now()
  expect(withoutLeftOut(large)).toBe(large)
  expect(performance.now() - from).toBeLessThan(5000)
})
