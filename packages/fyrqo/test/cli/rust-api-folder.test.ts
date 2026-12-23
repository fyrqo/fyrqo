/** The folder of an `#[fyrqo::api]` endpoint, and what the build says when a layout of another one does not cover it. */
import { afterAll, describe, expect, test } from 'bun:test'
import { relative } from 'node:path'
import { scanRoutes } from '#router/scan'
import { loadConfig } from '../../src/cli/config.ts'
import { rustApiFiles } from '../../src/cli/rust-api.ts'
import { loadServices } from '../../src/cli/service-run.ts'
import { GUARD, PAGE, PLAIN, RULES, rustApps } from './fixtures/rust-api.ts'

const { app, remove } = rustApps()
afterAll(remove)

/** What an app with one endpoint gets: its folder and its layouts, or why the build stops, and the warnings. */
async function placed(path: string, routes: Record<string, string>, settings?: string) {
  const config = await loadConfig(app({ it: `GET ${path}` }, routes, settings))
  const warnings: string[] = []
  try {
    const endpoints = rustApiFiles(config, undefined, (message) => warnings.push(message))
    const scan = await scanRoutes(config.routesDir, { apiBase: config.api.base, endpoints })
    const [folder = '', file] = [...endpoints].flat()
    const route = scan.routes.find((r) => r.endpoint === file)
    const layouts = (route?.ruleLayouts ?? route?.layouts ?? []).map((f) =>
      relative(config.root, f).replaceAll('\\', '/'),
    )
    return { folder, layouts, warnings }
  } catch (e) {
    return { stop: e instanceof Error ? e.message : String(e), warnings }
  }
}

/** The route folder one endpoint gets, or why it gets none. */
async function folderOf(path: string, routes: Record<string, string>): Promise<string> {
  const { folder, stop } = await placed(path, routes)
  return folder ?? stop ?? ''
}

describe('the folder', () => {
  test('the deepest one whose URL begins the endpoint’s: groups add nothing, parameters match by place', async () => {
    const routes = {
      '+layout.tsx': PLAIN,
      'orgs/+page.tsx': PAGE,
      'orgs/[orgId]/+layout.ts': GUARD,
      'orgs/[orgId]/teams/[teamId]/+page.tsx': PAGE,
      '(app)/+layout.ts': GUARD,
      '(app)/dash/settings/+page.tsx': PAGE,
      '(site)/(blog)/posts/+layout.ts': GUARD,
      'users/[id]/+layout.ts': GUARD,
    }
    for (const [path, folder] of [
      ['/health', 'health'],
      ['/', ''],
      ['/orgs/[org_id]', 'orgs/[orgId]'],
      ['/orgs/[org_id]/members/[id]', 'orgs/[orgId]/members/[id]'],
      ['/orgs/[a]/teams/[b]/files/[c]', 'orgs/[orgId]/teams/[teamId]/files/[c]'],
      ['/orgs/new', 'orgs/new'],
      // `(app)/dash` has no file of its own, but it is where the settings page is.
      ['/dash/stats', '(app)/dash/stats'],
      ['/dash/settings', '(app)/dash/settings'],
      ['/posts/count', '(site)/(blog)/posts/count'],
      // A fixed segment is not in the folder of a parameter, as for files.
      ['/users/search', 'users/search'],
    ] as const)
      expect([path, await folderOf(path, routes)]).toEqual([path, folder])
  })

  test('a group in the path is the group’s folder, and it has to be there', async () => {
    const routes = {
      '(app)/+layout.ts': GUARD,
      '(app)/dash/+page.tsx': PAGE,
      '(site)/(blog)/posts/+layout.ts': GUARD,
      'dash/(admin)/+layout.ts': GUARD,
    }
    for (const [path, folder] of [
      ['/(app)/health', '(app)/health'],
      ['/(app)', '(app)'],
      ['/(app)/dash/stats', '(app)/dash/stats'],
      ['/(blog)/posts/count', '(site)/(blog)/posts/count'],
      ['/dash/(admin)/stats', 'dash/(admin)/stats'],
    ] as const)
      expect([path, await folderOf(path, routes)]).toEqual([path, folder])
    expect(await folderOf('/(ap)/dash/stats', routes)).toEndWith(
      '#[fyrqo::api] it: the path names a group, but no route file is in src/routes/(ap). A +layout.ts with `export {}` is enough',
    )
    for (const [path, folder] of [
      ['/dash/(app)/stats', 'dash/(app)'],
      ['/(app)/(site)/stats', '(app)/(site)'],
    ] as const)
      expect(await folderOf(path, routes)).toContain(`no route file is in src/routes/${folder}. `)
  })

  test('a page and an endpoint at one URL have one folder, also when the page is directly in a group', async () => {
    const routes = {
      '(site)/+layout.ts': GUARD,
      '(site)/+page.tsx': PAGE,
      'dash/(inner)/(home)/+page.tsx': PAGE,
      'dash/(inner)/+layout.ts': GUARD,
      '(app)/+layout.ts': GUARD,
    }
    for (const [path, folder] of [
      ['/', '(site)'],
      ['/(site)', '(site)'],
      ['/dash', 'dash/(inner)/(home)'],
      ['/dash/(inner)', 'dash/(inner)/(home)'],
      // Below the page nothing is in its group, as for a `+server.ts` in `dash/stats`.
      ['/dash/stats', 'dash/stats'],
      ['/health', 'health'],
    ] as const)
      expect([path, await folderOf(path, routes)]).toEqual([path, folder])
    expect(await folderOf('/(app)/dash', routes)).toEndWith(
      'the page of /dash is in src/routes/dash/(inner)/(home), and the endpoint has to be there too: write #[fyrqo::api(GET, "/dash/(inner)/(home)")]',
    )
    // With `api.base` the page is at another URL.
    const { folder, stop } = await placed('/', routes, "{ api: { base: '/v1' } }")
    expect([folder, stop]).toEqual(['', undefined])
  })

  test('a check of another folder with the same URL stops the build, and the message is the way out', async () => {
    const both = { '(app)/dash/+layout.ts': GUARD, '(admin)/dash/+layout.ts': GUARD }
    expect(await folderOf('/dash/stats', both)).toEndWith(
      `server/src/lib.rs: #[fyrqo::api] it: GET /dash/stats would not be covered by src/routes/(app)/dash/+layout.ts (guard).
  src/routes/(admin)/dash and src/routes/(app)/dash both match /dash/stats.
  If it should not be covered, write #[fyrqo::api(GET, "/(admin)/dash/stats")].
  If it should be, write #[fyrqo::api(GET, "/(app)/dash/stats")].
  The URL stays /dash/stats.`,
    )
    // The URL is the one that is called.
    const { stop } = await placed('/dash/stats', both, "{ api: { base: '/v1' } }")
    expect(stop).toContain('both match /v1/dash/stats.')
    expect(stop).toContain('"/(app)/dash/stats"')
    expect(stop).toContain('The URL stays /v1/dash/stats.')

    // The layout is above the folder, or only one of the two has one, or it is not as deep as the other folder.
    for (const routes of [
      { '(app)/+layout.ts': GUARD, '(app)/dash/+page.tsx': PAGE, '(b)/dash/x/+page.tsx': PAGE },
      { '(app)/dash/+layout.ts': GUARD, 'dash/+page.tsx': PAGE },
      { '(app)/dash/+layout.ts': GUARD, '(b)/dash/stats/+page.tsx': PAGE },
      { 'dash/+layout.ts': GUARD, '(app)/dash/stats/+error.tsx': PAGE },
      { '(app)/dash/+layout.ts': GUARD, '(app)/(b)/dash/+layout.ts': GUARD },
    ])
      expect(await folderOf('/dash/stats', routes)).toContain('both match /dash/stats')
    expect(
      await folderOf('/a/[x]/c', { 'a/[b]/+layout.ts': GUARD, 'a/[d]/c/+page.tsx': PAGE }),
    ).toContain('src/routes/a/[d]/c and src/routes/a/[b] both match /a/[x]/c')
  })

  test('a [[name]] or [...name] folder cannot hold the endpoint: its check stops the build when it matches the URL', async () => {
    const version = { 'docs/[[version]]/+layout.ts': GUARD, 'docs/[[version]]/+page.tsx': PAGE }
    const lang = { '[[lang]]/admin/+layout.ts': GUARD, '[[lang]]/admin/+page.tsx': PAGE }
    for (const [path, routes, folder] of [
      ['/docs/search', { 'docs/[...path]/+layout.ts': GUARD }, 'docs/[...path]'],
      ['/docs', { 'docs/[...path]/+layout.ts': GUARD }, 'docs/[...path]'],
      ['/health', { '[...path]/+layout.ts': GUARD }, '[...path]'],
      ['/docs/a/b/edit/x', { 'docs/[...path]/edit/+layout.ts': GUARD }, 'docs/[...path]/edit'],
      ['/api/x', { '[...path]/+layout.ts': GUARD, 'api/+layout.ts': GUARD }, '[...path]'],
      // With the segment there, whatever it is, and without it.
      ['/docs', version, 'docs/[[version]]'],
      ['/docs/search', version, 'docs/[[version]]'],
      ['/docs/[id]/search', version, 'docs/[[version]]'],
      ['/admin/stats', lang, '[[lang]]/admin'],
      ['/fr/admin/stats', lang, '[[lang]]/admin'],
      ['/[lang]/admin/stats', lang, '[[lang]]/admin'],
      ['/health', { '[[lang]]/+layout.ts': GUARD }, '[[lang]]'],
      ['/', { '[[lang]]/+layout.ts': GUARD }, '[[lang]]'],
      [
        '/admin/stats',
        { '[[lang]]/+layout.ts': GUARD, '[[lang]]/admin/+page.tsx': PAGE },
        '[[lang]]',
      ],
    ] as const) {
      const message = await folderOf(path, routes)
      expect([path, message]).toEqual([
        path,
        expect.stringContaining(`src/routes/${folder} matches ${path} too, but a Rust endpoint`),
      ])
    }
    // Their pages alone say nothing about the endpoint, and a folder's own layouts are not another folder's.
    for (const [path, routes] of [
      ['/docs/search', { 'docs/+layout.ts': GUARD, 'docs/[...path]/+page.tsx': PAGE }],
      ['/docs/search', { 'docs/[...path]/+layout.tsx': PLAIN }],
      ['/admin/stats', { '[[lang]]/+layout.tsx': PLAIN, '[[lang]]/admin/+page.tsx': PAGE }],
      ['/blog/count', { 'docs/[...path]/+layout.ts': GUARD }],
      ['/health', lang],
      ['/fr/de/admin', lang],
    ] as const)
      expect([path, await folderOf(path, routes)]).toEqual([path, path.slice(1)])
    // A group in the path is the folder itself.
    const routes = { '[...path]/+layout.ts': GUARD, '(app)/+layout.ts': GUARD }
    expect(await folderOf('/health', routes)).toContain('src/routes/[...path]')
    expect(await folderOf('/(app)/health', routes)).toBe('(app)/health')
  })

  test('each way out the message names settles it', async () => {
    const site = { '(site)/+layout.ts': GUARD, '(site)/[...slug]/+page.tsx': PAGE }
    for (const [path, routes, ways] of [
      ['/api/items', site, ['/(api)/api/items', '/(site)/api/items']],
      [
        '/api/items',
        { ...site, '(api)/+layout.ts': '' },
        ['/(api)/api/items', '/(site)/api/items'],
      ],
      // What covers the endpoint now still does.
      ['/api/items', { ...site, 'api/+layout.ts': RULES }, ['/api/(api)/items', undefined]],
      ['/api/items', { ...site, 'api/+page.tsx': PAGE }, ['/(api)/api/items', '/(site)/api/items']],
      ['/health', { '[[lang]]/+layout.ts': GUARD }, ['/(api)/health', undefined]],
      ['/', { '[[lang]]/+layout.ts': GUARD }, ['/(api)', undefined]],
      [
        '/docs/x',
        { 'docs/[[v]]/+layout.ts': GUARD, 'docs/+layout.ts': RULES },
        ['/docs/(api)/x', undefined],
      ],
      // Of two folders in one group, only the inner one has a path of its own.
      [
        '/dash/stats',
        { '(app)/dash/+layout.ts': GUARD, '(app)/(b)/dash/+layout.ts': GUARD },
        ['/(app)/(b)/dash/stats', undefined],
      ],
      // A group with the name of ours is not suggested when the layout is its own, or another one has the name too.
      [
        '/items',
        { '(api)/+layout.ts': GUARD, '(api)/[...rest]/+page.tsx': PAGE },
        [undefined, '/(api)/items'],
      ],
      [
        '/items',
        { '[...rest]/+layout.ts': GUARD, '(old)/(api)/[[v]]/+layout.ts': GUARD },
        [undefined, undefined],
      ],
      // The endpoint of a page's URL cannot leave the page's folder.
      ['/', { '(site)/+page.tsx': PAGE, '[[lang]]/+layout.ts': GUARD }, ['/(site)', undefined]],
      ['/dash', { 'dash/+page.tsx': PAGE, '(app)/dash/+layout.ts': GUARD }, [undefined, undefined]],
    ] as const) {
      const { stop = '' } = await placed(path, routes)
      const [, lost = ''] = /not be covered by (\S+) \(guard\)/.exec(stop) ?? []
      const lines = ['should not be covered', 'should be,'].map(
        (text) => stop.split('\n').find((line) => line.includes(`If it ${text}`)) ?? '',
      )
      const written = lines.map((line) => /api\(GET, "(.+)"\)/.exec(line)?.[1])
      expect([path, written]).toEqual([path, [...ways]])
      for (const [i, way] of written.entries()) {
        if (way === undefined) continue
        const added = /add src\/routes\/(\S+) with `(.+?)`/.exec(lines[i] ?? '')
        expect(Object.keys(routes)).not.toContain(added?.[1])
        const { layouts, ...rest } = await placed(way, {
          ...routes,
          ...(added?.[1] && added[2] ? { [added[1]]: added[2] } : {}),
        })
        expect([way, rest]).toEqual([way, { folder: expect.any(String), warnings: [] }])
        expect([way, layouts?.includes(lost)]).toEqual([way, i === 1])
      }
      // Else it is a file of its own, and it says where to write what covers the endpoint.
      if (ways[0] === undefined) expect(lines[0]).toContain(`from src/routes${path}/+server.ts.`)
      if (ways[1] === undefined) expect(lines[1]).toContain('export what it needs from ')
    }
  })

  test('what a layout exports decides: a check stops the build, the rest warns, and what only renders does not matter', async () => {
    const plain = { '(app)/dash/+layout.tsx': PLAIN, '(admin)/dash/+layout.tsx': PLAIN }
    const both = (code: string) =>
      placed('/dash/stats', { ...plain, '(app)/dash/+layout.tsx': code + PLAIN })
    expect(await both('export interface rules {}\n')).toMatchObject({
      folder: '(admin)/dash/stats',
      warnings: [],
    })
    for (const [code, says] of [
      [GUARD, 'guard'],
      ['export const before = [check]\n', 'before'],
      ["export { guard } from '../guard.ts'\n", 'guard'],
      ['export const { rules, guard, ...rest } = policy\n', 'guard, rules'],
      // It may export anything.
      ["export * from '../policy.ts'\n", 'guard, before, rules, after, docs'],
    ] as const) {
      const { stop, warnings } = await both(code)
      expect([code, stop, warnings]).toEqual([
        code,
        expect.stringContaining(
          `would not be covered by src/routes/(app)/dash/+layout.tsx (${says})`,
        ),
        [],
      ])
    }
    for (const [code, says] of [
      [RULES, 'rules'],
      ['export const after = [mark]\n', 'after'],
      ['export const docs = { group: "Admin" }\n', 'docs'],
      ['export const { docs, rules, ...rest } = policy\n', 'rules, docs'],
    ] as const) {
      const { folder, warnings } = await both(code)
      expect([code, folder, warnings]).toEqual([
        code,
        '(admin)/dash/stats',
        [
          `src/routes/(app)/dash/+layout.tsx (${says}) does not cover the Rust endpoint GET /dash/stats.
  src/routes/(admin)/dash and src/routes/(app)/dash both match /dash/stats.
  If it should not be covered, write #[fyrqo::api(GET, "/(admin)/dash/stats")].
  If it should be, write #[fyrqo::api(GET, "/(app)/dash/stats")].
  The URL stays /dash/stats.`,
        ],
      ])
    }
    // One that can't be read might say anything. While its author types, the message is the parser's.
    for (const code of [
      'export const guard = (\n',
      'export default (p) => <main>{p.children</main>\n',
    ])
      expect((await both(code)).stop).toMatch(
        /#\[fyrqo::api\] it: src\/routes\/\(app\)\/dash\/\+layout\.tsx has a syntax error: \w/,
      )
    // Neither the names of the groups nor how many layouts they have decide: a check that one of them lacks stops.
    expect(
      await placed('/dash/stats', { ...plain, '(admin)/dash/+layout.tsx': RULES + PLAIN }),
    ).toMatchObject({ folder: '(app)/dash/stats', warnings: [expect.any(String)] })
    for (const [guarded, others] of [
      ['(a)', '(b)'],
      ['(b)', '(a)'],
    ])
      expect(
        await folderOf('/dash/stats', {
          [`${guarded}/dash/+layout.ts`]: GUARD,
          [`${others}/+layout.ts`]: RULES,
          [`${others}/dash/+layout.ts`]: RULES,
        }),
      ).toContain(`not be covered by src/routes/${guarded}/dash/+layout.ts (guard)`)
  })
})

describe('the parameter names', () => {
  // The folder calls the first parameter what the path calls the last.
  const path = '/orgs/[org_id]/members/[id]'

  test('a name the folder and the rest of the path both have keeps the endpoint out of the folder', async () => {
    for (const routes of [
      { 'orgs/[id]/+page.tsx': PAGE },
      { 'orgs/[id]/+page.tsx': PAGE, 'orgs/[id]/+layout.tsx': PLAIN },
      { 'orgs/[id]/+page.tsx': PAGE, 'orgs/+layout.ts': GUARD },
    ])
      expect(await placed(path, routes)).toMatchObject({
        folder: 'orgs/[org_id]/members/[id]',
        warnings: [],
      })
    expect(await folderOf('/pairs/[b]/[a]', { 'pairs/[a]/+page.tsx': PAGE })).toBe('pairs/[b]/[a]')
    // Two names in another order are no such case: each has its place.
    expect(await folderOf('/pairs/[b]/[a]', { 'pairs/[a]/[b]/+page.tsx': PAGE })).toBe(
      'pairs/[a]/[b]',
    )
  })

  test('a layout of that folder is not left out in silence, and another name is the way out', async () => {
    const { stop } = await placed(path, { 'orgs/[id]/+layout.ts': GUARD })
    expect(
      stop,
    ).toEndWith(`it: GET /orgs/[org_id]/members/[id] would not be covered by src/routes/orgs/[id]/+layout.ts (guard).
  src/routes/orgs/[id] matches /orgs/[org_id]/members/[id] too, but it calls [org_id] [id], and the path has another [id].
  If it should not be covered, add src/routes/(api)/+layout.ts with \`export {}\` and write #[fyrqo::api(GET, "/(api)/orgs/[org_id]/members/[id]")].
  If it should be, rename [id] in the path, and its argument.
  The URL stays /orgs/[org_id]/members/[id].`)
    const { folder, warnings } = await placed(path, { 'orgs/[id]/+layout.ts': RULES })
    expect([folder, warnings]).toEqual([
      'orgs/[org_id]/members/[id]',
      [expect.stringContaining('src/routes/orgs/[id]/+layout.ts (rules) does not cover the')],
    ])
    const renamed = '/orgs/[org_id]/members/[member_id]'
    expect(await placed(renamed, { 'orgs/[id]/+layout.ts': GUARD })).toMatchObject({
      folder: 'orgs/[id]/members/[member_id]',
      layouts: ['src/routes/orgs/[id]/+layout.ts'],
    })
    // The path names a group of the folder.
    const group = { 'orgs/[id]/(app)/+layout.ts': GUARD }
    expect(await folderOf('/orgs/[org_id]/(app)/members/[id]', group)).toEndWith(
      "it can't be in src/routes/orgs/[id]/(app): it calls [org_id] [id], and the path has another [id]. To fix it, rename [id] in the path, and its argument",
    )
  })

  test('a path has each name once', async () => {
    expect(await folderOf('/orgs/[id]/members/[id]', {})).toEndWith(
      'repeated path parameter [id] in /orgs/[id]/members/[id]',
    )
  })
})

describe('an endpoint backend.routes leaves out', () => {
  test('neither stops the build nor warns', async () => {
    const left = "{ backend: { routes: { exclude: ['/dash/stats'] } } }"
    const other = "{ backend: { routes: { include: ['/api'] } } }"
    for (const [routes, stops] of [
      [{ '(app)/dash/+layout.ts': GUARD, '(admin)/dash/+layout.ts': GUARD }, true],
      [{ '(app)/dash/+layout.ts': RULES, '(admin)/dash/+layout.ts': RULES }, false],
      [{ '[...slug]/+layout.ts': GUARD }, true],
    ] as const) {
      const kept = await placed(
        '/dash/stats',
        routes,
        "{ backend: { routes: { include: ['/dash'] } } }",
      )
      expect([kept.stop !== undefined, kept.warnings.length]).toEqual([stops, stops ? 0 : 1])
      for (const settings of [left, other]) {
        const { stop, warnings } = await placed('/dash/stats', routes, settings)
        expect([stop, warnings]).toEqual([undefined, []])
      }
    }
    // Its group may be in the routes of another service.
    expect(await placed('/(api)/dash/stats', {}, left)).toMatchObject({ warnings: [] })
    // The lists have URLs, so `api.base` is in them.
    const base = "{ api: { base: '/v1' }, backend: { routes: { exclude: ['/v1/dash'] } } }"
    const guards = { '(app)/dash/+layout.ts': GUARD, '(admin)/dash/+layout.ts': GUARD }
    expect((await placed('/dash/stats', guards, base)).stop).toBeUndefined()
  })

  test('two services share one src/routes: only the one that serves the endpoint says something', async () => {
    const routes = { '(site)/+layout.ts': RULES, '(site)/[...slug]/+page.tsx': PAGE }
    const split = `{ services: {
      web: { routes: { exclude: ['/api'] } },
      api: { routes: { include: ['/api'] } },
    } }`
    const root = app({ items: 'GET /api/items' }, routes, split)
    const { services } = await loadServices(root, 'dev')
    const said = services.map((service) => {
      const warnings: string[] = []
      rustApiFiles(service, undefined, (message) => warnings.push(message))
      return [service.service?.name, warnings.length]
    })
    expect(said).toEqual([
      ['web', 0],
      ['api', 1],
    ])
  })
})
