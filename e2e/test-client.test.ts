/**
 * End-to-end: `fyrqo/test`'s `testClient` on both runtimes (RFC 0024). `e2e/fixtures/test-client` is loaded with
 * `loadApp`, once in this process (`ts`, a production build like the Rust one) and once as the built Rust server
 * (`runtime: 'rust'`, cargo included), and the same tests run against each: what an app does to run its API tests
 * on both runtimes. Jobs too: what the app sent waits for `runJobs`, and `clock` moves both servers' time. Pages with
 * custom elements have the same HTML from both.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { type LoadedApp, loadApp, testClient } from '../packages/fyrqo/src/cli/testing/client.ts'
import { clock } from '../packages/fyrqo/src/cli/testing/clock.ts'
import { runJobs } from '../packages/fyrqo/src/cli/testing/jobs.ts'

/** The fixture's operations, as the generated route types give them in an app. */
type Paths = {
  '/api/account': { get: { response: { user: string | null; role: string | null } } }
  '/api/account/admin': { get: { response: { admin: string } } }
}

const fixture = join(import.meta.dir, 'fixtures', 'test-client')
const apps: Partial<Record<'ts' | 'rust', LoadedApp>> = {}

beforeAll(async () => {
  apps.ts = await loadApp(fixture, { dev: false })
  apps.rust = await loadApp(fixture, { runtime: 'rust' })
}, 900_000)

afterAll(async () => {
  await apps.ts?.close()
  await apps.rust?.close()
})

const loaded = (runtime: 'ts' | 'rust'): LoadedApp => {
  const app = apps[runtime]
  if (!app) throw new Error(`the ${runtime} app did not load`)
  return app
}

for (const runtime of ['ts', 'rust'] as const) {
  describe(`testClient on ${runtime}`, () => {
    test('says which runtime answers, and serves public files', async () => {
      const app = loaded(runtime)
      expect(app.runtime).toBe(runtime)
      const res = await testClient(app).fetch('/hello.txt')
      expect(res.status).toBe(200)
      expect(await res.text()).toBe('hello from public\n')
    })

    test('elements get their data as JSON in the page, and in an island from its code', async () => {
      const page = await (await testClient(loaded(runtime)).fetch('/sales')).text()
      const row = '{&quot;name&quot;:&quot;D&quot;,&quot;total&quot;:2}'
      expect(page).toContain(
        `<shop-chart rows="[{&quot;name&quot;:&quot;A &amp; \\&quot;B\\&quot; &lt;c&gt;&quot;,&quot;total&quot;:1.5},${row}]" page-sizes="[10,20]" total="2"></shop-chart>`,
      )
      expect(page).toContain(`<shop-total row="${row}" sizes="{&quot;page&quot;:10}"></shop-total>`)
      expect(page.split('&quot;').join("'")).toContain(
        `<shop-odd kinds="{'2':[null,null,0,1e+21,null],'10':'ten','name':'odd'}" data-list="[1]"></shop-odd>`,
      )
      expect(page).toContain('<shop-filter open></shop-filter>')
    })

    test('as(): a session the app opens, guards included', async () => {
      const app = testClient<Paths>(loaded(runtime))
      expect(await app.get('/api/account')).toEqual({ user: null, role: null })
      expect((await app.fetch('/api/account/admin')).status).toBe(403)
      const admin = app.as({ user: 'ann', role: 'admin' })
      expect(await admin.get('/api/account')).toEqual({ user: 'ann', role: 'admin' })
      expect(await admin.get('/api/account/admin')).toEqual({ admin: 'ann' })
      const member = app.as({ user: 'bob', role: 'member' })
      expect((await member.fetch('/api/account/admin')).status).toBe(403)
    })

    test('the cookie jar keeps the session the app sets; redirects are followed when asked', async () => {
      const app = testClient<Paths>(loaded(runtime))
      const res = await app.fetch('/api/account', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost' },
        body: JSON.stringify({ name: 'cy' }),
      })
      expect(res.status).toBe(200)
      expect(await app.get('/api/account')).toEqual({ user: 'cy', role: 'member' })
      const signedOut = testClient(loaded(runtime))
      const sent = await signedOut.fetch('/api/account/private')
      expect(sent.status).toBe(303)
      expect(sent.headers.get('location')).toBe('/')
      const followed = testClient(loaded(runtime), { followRedirects: true })
      const home = await followed.fetch('/api/account/private', {
        headers: { accept: 'text/html' },
      })
      expect(home.status).toBe(200)
      expect(await home.text()).toContain('<h1>Home</h1>')
    })

    test('jobs: what the app sent waits for runJobs, at the time clock says', async () => {
      const built = loaded(runtime)
      await built.jobs.clear()
      const app = testClient(built)
      const res = await app.fetch('/api/welcome', {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: 'http://localhost' },
        body: JSON.stringify({ name: runtime }),
      })
      expect(res.status).toBe(200)
      const { id } = await res.json()
      expect(await built.jobs.sent()).toMatchObject([
        { id, name: 'welcome', payload: { name: runtime } },
      ])
      expect(await runJobs(built)).toEqual([]) // sent five minutes ahead
      try {
        clock.advance('5m')
        // The server reads the test's time: five minutes on, not the real time.
        const { now } = await (await app.fetch('/api/welcome?name=nobody')).json()
        expect(now).toBeGreaterThanOrEqual(Date.now() - 60_000)
        expect(await runJobs(built)).toMatchObject([
          { id, name: 'welcome', attempt: 1, outcome: 'done' },
        ])
      } finally {
        clock.restore()
      }
      const status = await (await app.fetch(`/api/welcome?name=${runtime}`)).json()
      expect(status.welcomed).toBeGreaterThan(0)
      expect(await runJobs(built)).toEqual([])
    })
  })
}
