import { afterEach, describe, expect, spyOn, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inlineScriptsOf } from '../../src/server/document.ts'
import { createHandler, type Hooks } from '../../src/server/handler.ts'
import {
  headerDifferences,
  type PageScript,
  pageScripts,
  scriptDifferences,
  unreported,
} from '../../src/server/inventory.ts'
import { SSRNode } from '../../src/server/runtime.ts'
import type {
  ReportedHeader,
  ReportedScript,
  ScriptInventory,
  SecurityReport,
} from '../../src/spec/types.ts'

interface Case {
  name: string
  route: string
  path: string
  html: string
  headers: Record<string, string>
  scripts: ReportedScript[]
  headerDiffs: ReportedHeader[]
}

// The inventory, pages and responses the Rust runtime tests too (crates/fyrqo/tests/inventory.rs).
const fixture: {
  inventory: ScriptInventory
  pages: { name: string; html: string; scripts: PageScript[] }[]
  cases: Case[]
} = JSON.parse(
  readFileSync(
    join(import.meta.dir, '../../../../crates/fyrqo/tests/fixtures/scripts.json'),
    'utf8',
  ),
)

describe('the scripts of a page', () => {
  for (const p of fixture.pages)
    test(p.name, () => {
      expect(pageScripts(p.html)).toEqual(p.scripts)
    })
})

describe('differences from the inventory, as on the Rust runtime', () => {
  for (const c of fixture.cases)
    test(c.name, async () => {
      const found = await scriptDifferences(fixture.inventory, c.route, pageScripts(c.html))
      expect(found).toEqual(c.scripts)
      expect(headerDifferences(fixture.inventory, c.path, new Headers(c.headers))).toEqual(
        c.headerDiffs,
      )
    })
})

test('a difference is reported once per route and build', () => {
  const found = { scripts: [{ hash: 'sha256-once' }], headers: [] }
  expect(unreported('once', '/a', found).scripts).toHaveLength(1)
  expect(unreported('once', '/a', found).scripts).toHaveLength(0)
  expect(unreported('once', '/b', found).scripts).toHaveLength(1)
  expect(unreported('twice', '/a', found).scripts).toHaveLength(1)
})

test('security.reportMaxEntries bounds what is remembered', () => {
  // The differences are remembered per process, so other tests' count too: with a bound of 0, none is new.
  const found = { scripts: [{ hash: 'sha256-bounded' }], headers: [] }
  expect(unreported('bounded', '/a', found, 0).scripts).toHaveLength(0)
  expect(unreported('bounded', '/a', found, Number.MAX_SAFE_INTEGER).scripts).toHaveLength(1)
})

/** A platform whose background work a test can wait for. */
function platform(): { waitUntil: (p: Promise<unknown>) => void; settled: () => Promise<void> } {
  const work: Promise<unknown>[] = []
  return {
    waitUntil: (p) => {
      work.push(p)
    },
    // Work can add work (a report's delivery): wait until none is added.
    settled: async () => {
      for (let seen = -1; seen !== work.length; ) {
        seen = work.length
        await Promise.allSettled(work)
      }
    },
  }
}

const PAINT = 'document.documentElement.dataset.theme="dark"'

/** An app whose `/` page is what the build listed, and whose `/changed` page adds a script of its own. */
async function app(
  build: string,
  setup: { url?: string; hooks?: Hooks; nonce?: boolean } = {},
): Promise<ReturnType<typeof createHandler>> {
  const manifest = { islands: {}, loader: '', beforePaint: [PAINT] }
  const csp = `script-src 'self'${setup.nonce ? " 'nonce-{fyrqo}'" : ''}`
  const headers = [{ path: '/*', set: { 'Content-Security-Policy': csp } }]
  // Every inline script Fyrqo writes is listed, as the build lists them.
  const scripts = inlineScriptsOf(manifest, { headers }).map((s) => ({
    hash: `sha256-${new Bun.CryptoHasher('sha256').update(s.text).digest('base64')}`,
    reason: s.reason,
  }))
  const inventory: ScriptInventory = {
    version: 1,
    build,
    reasons: {},
    routes: { '/': scripts, '/changed': scripts, '*': scripts },
    headers,
    unlisted: [],
  }
  const page = (html: string) => ({ default: () => new SSRNode(html) as never })
  return createHandler({
    manifest,
    routes: [
      { id: '', pattern: '/', layouts: [], page: page('<p>hi</p>') },
      { id: 'changed', pattern: '/changed', layouts: [], page: page('<script>steal()</script>') },
    ],
    options: {
      headers,
      securityReport: { ...(setup.url ? { url: setup.url } : {}), inventory },
    },
    ...(setup.hooks ? { hooks: setup.hooks } : {}),
  })
}

describe('security.report', () => {
  afterEach(() => {
    spyOn(console, 'warn').mockRestore()
  })

  test('a changed script is reported once, to the hook, with the route and its hash', async () => {
    const reports: SecurityReport[] = []
    const handler = await app('hook', { hooks: { securityReport: (r) => void reports.push(r) } })
    const host = platform()
    for (let i = 0; i < 3; i++) {
      const res = await handler(new Request('http://localhost/changed'), host)
      expect(await res.text()).toContain('<script>steal()</script>')
    }
    await host.settled()
    expect(reports).toHaveLength(1)
    expect(reports[0]).toMatchObject({ build: 'hook', route: '/changed', path: '/changed' })
    expect(reports[0]?.scripts).toHaveLength(1)
    expect(reports[0]?.scripts[0]?.hash).toMatch(/^sha256-/)
    expect(reports[0]?.headers).toEqual([])
    expect(Number.isNaN(Date.parse(reports[0]?.at ?? ''))).toBe(false)
  })

  test('the page as built, with a nonce on each script, is not reported', async () => {
    const reports: SecurityReport[] = []
    const handler = await app('nonce', {
      hooks: { securityReport: (r) => void reports.push(r) },
      nonce: true,
    })
    const host = platform()
    const res = await handler(new Request('http://localhost/'), host)
    expect(res.headers.get('content-security-policy')).toMatch(/'nonce-[^{]/)
    expect(await res.text()).toMatch(/<script nonce="[^"]+">document/)
    await host.settled()
    expect(reports).toEqual([])
  })

  test("a changed header is reported once, nonces read as the policy's source", async () => {
    const reports: SecurityReport[] = []
    const weaker = "script-src 'self' 'unsafe-inline'"
    const handler = await app('header', {
      nonce: true,
      hooks: {
        securityReport: (r) => void reports.push(r),
        // The app's own policy, set in a hook on one page: the rules keep a header the app set.
        handle: async ({ ctx, resolve }) => {
          const res = await resolve(ctx)
          if (ctx.url.searchParams.has('weak')) res.headers.set('content-security-policy', weaker)
          return res
        },
      },
    })
    const host = platform()
    await handler(new Request('http://localhost/'), host)
    await handler(new Request('http://localhost/?weak'), host)
    await handler(new Request('http://localhost/?weak=again'), host)
    await host.settled()
    expect(reports).toHaveLength(1)
    expect(reports[0]?.scripts).toEqual([])
    expect(reports[0]?.headers).toEqual([
      {
        name: 'content-security-policy',
        expected: "script-src 'self' 'nonce-{fyrqo}'",
        actual: weaker,
      },
    ])
  })

  test('the URL form posts the report as JSON', async () => {
    const posted: { url: string; type: string | null; body: unknown }[] = []
    const real = globalThis.fetch
    globalThis.fetch = Object.assign(
      async (input: string | URL | Request, init?: RequestInit) => {
        const request = new Request(input, init)
        posted.push({
          url: request.url,
          type: request.headers.get('content-type'),
          body: await request.json(),
        })
        return new Response(null, { status: 204 })
      },
      { preconnect: real.preconnect },
    )
    try {
      const handler = await app('url', { url: 'https://reports.example/fyrqo' })
      const host = platform()
      await handler(new Request('http://localhost/changed'), host)
      await handler(new Request('http://localhost/changed'), host)
      await host.settled()
    } finally {
      globalThis.fetch = real
    }
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({
      url: 'https://reports.example/fyrqo',
      type: 'application/json',
      body: { build: 'url', route: '/changed' },
    })
  })

  test('without a hook or a URL, one JSON line on the console', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const handler = await app('console')
    const host = platform()
    await handler(new Request('http://localhost/changed'), host)
    await host.settled()
    const lines = warn.mock.calls
      .map((c) => String(c[0]))
      .filter((l) => l.includes('securityReport'))
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ securityReport: { route: '/changed' } })
  })

  test('a report the hook or the URL did not take is left in the log: it is not made again', async () => {
    const error = spyOn(console, 'error').mockImplementation(() => {})
    const busy = Bun.serve({ port: 0, fetch: () => new Response('', { status: 503 }) })
    const securityReport = () => Promise.reject(new Error('the ticket system is away'))
    try {
      for (const { build, why, ...setup } of [
        { build: 'lost-hook', hooks: { securityReport }, why: 'the ticket system is away' },
        { build: 'lost-url', url: busy.url.href, why: 'the URL answered 503' },
      ]) {
        error.mockClear()
        const handler = await app(build, setup)
        const host = platform()
        await handler(new Request('http://localhost/changed'), host)
        await host.settled()
        const [failed, line] = error.mock.calls
        expect(failed).toEqual(['[fyrqo] security.report failed:', new Error(why)])
        expect(JSON.parse(String(line?.[0]))).toMatchObject({
          securityReport: { build, route: '/changed' },
        })
      }
    } finally {
      await busy.stop(true)
      error.mockRestore()
    }
  })

  test('off without `securityReport` in the options: nothing read, nothing reported', async () => {
    const warn = spyOn(console, 'warn').mockImplementation(() => {})
    const handler = createHandler({
      manifest: { islands: {}, loader: '' },
      routes: [
        {
          id: '',
          pattern: '/',
          layouts: [],
          page: { default: () => new SSRNode('<script>steal()</script>') as never },
        },
      ],
    })
    const host = platform()
    await handler(new Request('http://localhost/'), host)
    await host.settled()
    expect(warn).not.toHaveBeenCalled()
  })
})

test('pageScripts reads a page once: unclosed tags cost linear time', () => {
  // Many `<script\t` with no `>` made the old regex retry from each one: quadratic, seconds at this size.
  const evil = '<script\t'.repeat(50_000)
  const start = performance.now()
  expect(pageScripts(evil)).toEqual([])
  expect(pageScripts(`${'<script>'.repeat(20_000)}x`)).toEqual([])
  expect(performance.now() - start).toBeLessThan(500)
})
