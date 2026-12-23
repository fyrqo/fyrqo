/** An `#[fyrqo::api]` endpoint has the layouts and parameter names of its folder, as a `+server.ts` there would. */
import { afterAll, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compileRustApp } from '#compiler/rust'
import { scanRoutes } from '#router/scan'
import { writeRouteTypes } from '../../src/cli/app-types.ts'
import { build } from '../../src/cli/build.ts'
import { projectCheck, projectRoutes } from '../../src/cli/check.ts'
import { loadConfig } from '../../src/cli/config.ts'
import { findCrates } from '../../src/cli/crates.ts'
import { formatRouteReport, routeReport } from '../../src/cli/routes.ts'
import { rustApiFiles } from '../../src/cli/rust-api.ts'
import { GUARD, PAGE, PLAIN, RULES, rustApps } from './fixtures/rust-api.ts'

const { app, remove } = rustApps()
afterAll(remove)

/** A layout that covers its endpoints: who is not `allowed` gets 403, `rules` and both hooks show in the answer. */
const section = (name: string, allowed: string): string => `
import { json } from 'fyrqo/server'
export const guard = (ctx) => ctx.request.headers.get('x-member') === ${allowed}
export const rules = { bodyLimit: 20, headers: { 'x-section': '${name}' } }
function stop(ctx) {
  if (ctx.request.headers.get('x-stop')) return json({ stopped: '${name}', id: ctx.route.id })
}
function stamp({ response }) { response.headers.set('x-after', '${name}') }
export const before = [stop]
export const after = [stamp]
${PLAIN}`

/** Builds an app for the TypeScript server and sends it requests. */
async function served(root: string) {
  const config = await loadConfig(root)
  const { serverEntry } = await build(config, {
    env: {},
    dev: true,
    addon: join(root, 'addon.cjs'),
  })
  const app: { handler: (request: Request) => Promise<Response> } = await import(serverEntry)
  return (path: string, headers: Record<string, string> = {}, body?: string): Promise<Response> =>
    app.handler(
      new Request(`http://example.test${path}`, {
        headers: {
          ...headers,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(body === undefined ? {} : { method: 'POST', body }),
      }),
    )
}

describe('on the server', () => {
  const orgs = {
    'orgs/[orgId]/+layout.ts': section('orgs', 'ctx.params.orgId'),
    'orgs/[orgId]/+page.tsx': PAGE,
  }

  test('a guard reads the parameter by the folder’s name, and the function gets its argument', async () => {
    const root = app(
      {
        member: 'GET /orgs/[org_id]/members/[id]',
        invite: 'POST /orgs/[org_id]/members/[id]',
        org: 'GET /orgs/[id]',
      },
      orgs,
    )
    await Bun.write(
      join(root, 'src/hooks.ts'),
      `export const after = [({ ctx, response }) => {
        response.headers.set('x-route', [ctx.route.id, ...Object.keys(ctx.params)].join(' '))
      }]`,
    )
    const send = await served(root)
    for (const path of ['/orgs/acme/members/7', '/orgs/acme']) {
      expect((await send(path)).status).toBe(403)
      expect((await send(path, { 'x-member': 'other' })).status).toBe(403)
    }
    const member = await send('/orgs/acme/members/7', { 'x-member': 'acme' })
    expect(member.status).toBe(200)
    expect(await member.json()).toEqual(['test_server.member', 'acme', '7'])
    expect(member.headers.get('x-section')).toBe('orgs')
    expect(member.headers.get('x-after')).toBe('orgs')
    // The app's own hooks see the folder's names too.
    expect(member.headers.get('x-route')).toBe('/orgs/[orgId]/members/[id] orgId id')
    // The page and the endpoint of one folder are one route.
    const org = await send('/orgs/acme', { 'x-member': 'acme', accept: 'application/json' })
    expect(org.headers.get('x-section')).toBe('orgs')
    const stopped = await send('/orgs/acme/members/7', { 'x-member': 'acme', 'x-stop': '1' })
    expect(await stopped.json()).toEqual({ stopped: 'orgs', id: '/orgs/[orgId]/members/[id]' })
  })

  test('a folder in a group covers it, also under api.base and with the group in the path', async () => {
    const routes = {
      '(app)/teams/[teamId]/+layout.ts': section('app', 'ctx.params.teamId'),
      '(admin)/teams/[id]/+layout.ts': section('admin', "'admin of ' + ctx.params.id"),
      '(admin)/+layout.tsx': PLAIN,
      '(app)/notes/[noteId]/+page.tsx': PAGE,
      '(app)/notes/[noteId]/+layout.ts': section('notes', 'ctx.params.noteId'),
    }
    const endpoints = {
      stats: 'POST /(app)/teams/[team_id]/stats',
      audit: 'POST /(admin)/teams/[team_id]/audit',
      lines: 'POST /notes/[note]/lines',
      health: 'GET /health',
      left: 'GET /(app)/left',
    }
    for (const base of ['', '/v1']) {
      // `backend.routes` lists URLs, and a group is not in them.
      const config = `{ api: { base: '${base}' }, backend: { routes: { exclude: ['${base}/left'] } } }`
      const send = await served(app(endpoints, routes, config))
      for (const [url, fn, name, member, id] of [
        ['/teams/red/stats', 'stats', 'app', 'red', '/teams/[teamId]/stats'],
        ['/teams/red/audit', 'audit', 'admin', 'admin of red', '/teams/[id]/audit'],
        ['/notes/red/lines', 'lines', 'notes', 'red', '/notes/[noteId]/lines'],
      ] as const) {
        const path = `${base}${url}`
        const allowed = { 'x-member': member }
        expect([path, (await send(path, {}, '"hi"')).status]).toEqual([path, 403])
        expect([path, (await send(path, { 'x-member': 'blue' }, '"hi"')).status]).toEqual([
          path,
          403,
        ])
        const ok = await send(path, allowed, '"hi"')
        expect([ok.status, await ok.json()]).toEqual([200, [`test_server.${fn}`, 'red', 'hi']])
        expect([ok.headers.get('x-section'), ok.headers.get('x-after')]).toEqual([name, name])
        const large = await send(path, allowed, JSON.stringify('x'.repeat(20)))
        expect([path, large.status]).toEqual([path, 413])
        const stopped = await send(path, { ...allowed, 'x-stop': '1' }, '"hi"')
        expect(await stopped.json()).toEqual({ stopped: name, id: `${base}${id}` })
        expect((await send(`${base}/(app)${url}`, allowed, '"hi"')).status).toBe(404)
      }
      expect((await send(`${base}/health`)).status).toBe(200)
      expect((await send(`${base}/left`)).status).toBe(404)
    }
  })

  test('a missing check stops the build and fyrqo check', async () => {
    const root = app(
      { stats: 'GET /dash/stats' },
      { '(app)/dash/+layout.ts': GUARD, '(admin)/dash/+layout.ts': GUARD },
    )
    const why = 'src/routes/(admin)/dash and src/routes/(app)/dash both match /dash/stats'
    await expect(served(root)).rejects.toThrow(why)
    const { issues } = await projectCheck(root, '1.0.0')
    expect(issues).toContainEqual({
      level: 'error',
      message: expect.stringContaining(why),
      fix: 'Check the route tree',
    })
  })

  test('without a missing check the app is built, and a start says once per layout what does not cover which endpoints', async () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const root = app(
      { home: 'POST /', ...Object.fromEntries(names.map((name) => [name, `GET /api/${name}`])) },
      {
        '(site)/+layout.tsx': RULES + PLAIN,
        '(site)/[...slug]/+page.tsx': PAGE,
        '(site)/[[lang]]/about/+page.tsx': PAGE,
        '(home)/+page.tsx': PAGE,
      },
    )
    // A warning has the endpoints its advice is for. This one is in the group of its page.
    const home = `src/routes/(site)/+layout.tsx (rules) does not cover the Rust endpoint POST /.
  src/routes/(site)/[...slug] matches / too, but a Rust endpoint can't be in a [[name]] or [...name] folder.
  If it should not be covered, write #[fyrqo::api(POST, "/(home)")].
  If it should be, do that too, and export what it needs from a layout of src/routes/(home).
  The URL stays /.`
    const text = `src/routes/(site)/+layout.tsx (rules) does not cover the Rust endpoints GET /api/a, GET /api/b, GET /api/c, GET /api/d, GET /api/e and 2 more.
  src/routes/(site)/[...slug] matches /api/a too, but a Rust endpoint can't be in a [[name]] or [...name] folder.
  If it should not be covered, add src/routes/(api)/+layout.ts with \`export {}\` and write #[fyrqo::api(GET, "/(api)/api/a")].
  If it should be, write #[fyrqo::api(GET, "/(site)/api/a")].
  The URL stays /api/a.`
    const warn = spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      const send = await served(root)
      expect((await send('/api/a')).status).toBe(200)
      await served(root)
      const said = warn.mock.calls.flat().filter((line) => String(line).includes('does not cover'))
      expect(said).toEqual([`[fyrqo] ${home}`, `[fyrqo] ${text}`])
    } finally {
      warn.mockRestore()
    }
    const { issues } = await projectCheck(root, '1.0.0')
    for (const message of [home, text])
      expect(issues).toContainEqual({ level: 'warning', message, fix: 'Check the route tree' })
  })
})

describe('the route tree', () => {
  const routes = {
    '+layout.tsx': PLAIN,
    'orgs/[orgId]/+layout.ts': `${GUARD}export const rules = settings.rules\nexport const before = [() => undefined]\n`,
    'orgs/[orgId]/members/[id]/+page.tsx': PAGE,
  }
  const endpoints = {
    member: 'GET /orgs/[org_id]/members/[member_id]',
    invite: 'POST /orgs/[org]/members/[member]',
    files: 'GET /orgs/[org_id]/files/[file_id]',
    health: 'GET /health',
  }

  test('types, routes.rs, the generated module and the native app have the folder’s names', async () => {
    const config = await loadConfig(app(endpoints, routes))
    const { root, workDir, routesDir, srcDir } = config
    const crates = findCrates(root, config.backend.crate)
    const files = rustApiFiles(config, crates)
    // Two functions of one URL are one route, also when they name its parameters differently.
    expect([...files.keys()]).toEqual([
      'orgs/[orgId]/members/[id]',
      'orgs/[orgId]/files/[file_id]',
      'health',
    ])
    const code = readFileSync(files.get('orgs/[orgId]/members/[id]') ?? '', 'utf8')
    expect(code).toContain('params: s.object({ "orgId": s.string(), "id": s.string() })')
    expect(code).toContain('callGET(input.params.orgId, input.params.id)')
    expect(code).toContain('callPOST(input.params.orgId, input.params.id, input.body)')

    await writeRouteTypes(workDir, routesDir, { endpoints: files, rust: true })
    for (const file of ['types/routes.d.ts', 'rust/routes.rs']) {
      const text = readFileSync(join(workDir, file), 'utf8')
      expect(text).toContain('/orgs/[orgId]/members/[id]')
      expect(text).toContain('/orgs/[orgId]/files/[file_id]')
      expect(text).not.toContain('[org_id]')
    }

    const guarded = { ...routes, 'orgs/[orgId]/+layout.ts': section('orgs', 'ctx.params.orgId') }
    const native = await loadConfig(app(endpoints, guarded))
    const { code: rust } = await compileRustApp({
      root: native.root,
      srcDir: native.srcDir,
      crates: findCrates(native.root, native.backend.crate),
      endpoints: rustApiFiles(native),
    })
    expect(srcDir).not.toBe(native.srcDir)
    const lines = rust.split('\n')
    const route = lines.find((l) => l.includes('Route::new("/orgs/[orgId]/files/[file_id]")')) ?? ''
    expect(route).toContain('orgs/[orgId]/+layout')
    // The app makes each layout once. The route names their places in that list, the folder's own last.
    const [places = ''] = /r\.layouts = vec!\[.*?\.clone\(\)\];/.exec(route) ?? []
    const own = Number([...places.matchAll(/layouts\[(\d+)\]/g)].at(-1)?.[1])
    expect(lines[lines.indexOf('fn layouts() -> Layouts {') + 2 + own]).toContain('guard: Some(')
  })

  test('fyrqo routes and the MCP list name the layouts of each endpoint', async () => {
    const root = app(endpoints, routes)
    const config = await loadConfig(root)
    const report = await routeReport(config.routesDir, undefined, '', [], rustApiFiles(config))
    const text = formatRouteReport(report, undefined)
    expect(text).toMatch(/✓ \/health +endpoint\n {4}layouts \+layout\n/)
    expect(text).toMatch(
      /✓ \/orgs\/\[orgId\]\/files\/\[file_id\] +endpoint\n {4}layouts \+layout, orgs\/\[orgId\]\/\+layout\n/,
    )
    // A layout's computed rules are the endpoint's too.
    const files = report.routes.find((r) => r.pattern.includes('file_id'))
    expect(files?.computed).toEqual([expect.stringContaining('orgs/[orgId]/+layout.ts')])
    const listed = await projectRoutes(root, '/orgs/[orgId]/files/[file_id]')
    expect(listed.map((r) => r.layouts)).toEqual([
      ['src/routes/+layout.tsx', 'src/routes/orgs/[orgId]/+layout.ts'],
    ])
  })

  test('one owner for each URL, whatever groups the paths name', async () => {
    const scan = async (endpoints: Record<string, string>, routes: Record<string, string>) => {
      const config = await loadConfig(app(endpoints, routes))
      return scanRoutes(config.routesDir, { apiBase: '/v1', endpoints: rustApiFiles(config) })
    }
    const server = 'export const POST = () => new Response()\n'
    const layouts = { '(app)/+layout.ts': GUARD, '(admin)/+layout.ts': GUARD }
    for (const [endpoints, routes] of [
      [{ a: 'GET /(app)/health' }, { ...layouts, 'health/+server.ts': server }],
      [{ a: 'GET /(app)/health' }, { ...layouts, '(admin)/health/+server.ts': server }],
      [{ a: 'GET /(app)/health', b: 'POST /(admin)/health' }, layouts],
      [{ a: 'GET /(app)/health', b: 'POST /health' }, layouts],
      [{ a: 'GET /(app)/x/[id]' }, { ...layouts, 'x/[slug]/+server.ts': server }],
    ] as const)
      await expect(scan(endpoints, routes)).rejects.toThrow('Conflicting endpoints for /')
    await expect(scan({ a: 'GET /(app)/health', b: 'GET /(app)/health' }, layouts)).rejects.toThrow(
      'duplicate GET /(app)/health',
    )
    const { routes: found } = await scan({ a: 'GET /(app)/health', b: 'GET /ready' }, layouts)
    expect(found.map((r) => [r.pattern, r.ruleLayouts?.length ?? 0])).toEqual([
      ['/v1/health', 1],
      ['/v1/ready', 0],
    ])
  })
})
