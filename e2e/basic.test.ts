/**
 * End-to-end: builds examples/basic, runs the Bun server and drives a real browser.
 * Run with `bun run e2e`. Set CHROME_PATH to use a specific Chrome/Chromium.
 */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { join } from 'node:path'
import type { Browser } from 'playwright-core'
import { chromium } from 'playwright-core'
import { freePort } from '../scripts/local-server.ts'

const example = join(import.meta.dir, '..', 'examples', 'basic')
const port = freePort()
const origin = `http://localhost:${port}`
let server: ReturnType<typeof Bun.spawn>
let browser: Browser

beforeAll(async () => {
  const build = Bun.spawnSync(['bun', 'run', 'build'], {
    cwd: example,
    stdout: 'pipe',
    stderr: 'pipe',
  })
  if (build.exitCode !== 0) throw new Error(build.stderr.toString())
  server = Bun.spawn(['bun', join(example, 'dist', 'index.js')], {
    env: { ...process.env, PORT: String(port), FYRQO_WORKERS: '1' },
    stdout: 'pipe',
  })
  for (let i = 0; i < 50; i++) {
    try {
      await fetch(origin)
      break
    } catch {
      await Bun.sleep(100)
    }
  }
  browser = await chromium.launch({
    executablePath: process.env.CHROME_PATH ?? '/usr/bin/google-chrome',
  })
})

afterAll(async () => {
  await browser?.close()
  server?.kill()
})

test('static page loads no JavaScript', async () => {
  const page = await browser.newPage()
  const scripts: string[] = []
  page.on('request', (r) => {
    if (r.resourceType() === 'script') scripts.push(r.url())
  })
  await page.goto(origin)
  expect(await page.textContent('h1')).toBe('Hello from Fyrqo')
  expect(await page.locator('script[type="module"]').count()).toBe(0)
  expect(scripts).toEqual([])
  await page.close()
})

test('a visible island hydrates on its own, without any interaction', async () => {
  const page = await browser.newPage()
  const chunks: string[] = []
  page.on('request', (r) => {
    if (r.url().includes('/_fyrqo/')) chunks.push(r.url())
  })
  await page.goto(`${origin}/counter`)
  // The island element is display: contents; the loader must watch its rendered children.
  await page.waitForFunction(() =>
    performance.getEntriesByType('resource').some((e) => e.name.includes('Counter')),
  )
  expect(chunks.some((u) => u.includes('Counter'))).toBe(true)
  await page.close()
})

test('island hydrates and reacts, replaying an early click', async () => {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${origin}/counter`)
  const output = page.locator('fyrqo-island output')
  expect((await output.textContent())?.trim()).toBe('3')
  // Click immediately: if the island is not live yet, the loader replays the click.
  await page.click('button[aria-label="Increment"]')
  await page.waitForFunction(
    () => document.querySelector('fyrqo-island output')?.textContent?.trim() === '4',
  )
  await page.click('button[aria-label="Increment"]')
  await page.click('button[aria-label="Decrement"]')
  await page.click('button[aria-label="Increment"]')
  expect((await output.textContent())?.trim()).toBe('5')
  expect(await page.textContent('fyrqo-island p')).toBe('Double: 10')
  expect(await page.textContent('fyrqo-island small')).toBe('The server supplies this note.')
  expect(errors).toEqual([])
  await page.close()
})

test('an island hydrates its server HTML: nothing is rebuilt, entrances play once', async () => {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    const w = window as unknown as { removed: string[]; entrances: number; first?: Element | null }
    w.removed = []
    w.entrances = 0
    // From the first byte of the page: every node removed from inside an island.
    new MutationObserver((records) => {
      for (const r of records) {
        const at = r.target as Element
        if (at.closest?.('fyrqo-island') || at.parentElement?.closest('fyrqo-island'))
          for (const n of r.removedNodes) w.removed.push(n.nodeName)
      }
    }).observe(document, { childList: true, subtree: true })
    addEventListener(
      'transitionrun',
      (e) => {
        const t = e as TransitionEvent
        if ((t.target as Element).matches('.double') && t.propertyName === 'opacity') w.entrances++
      },
      true,
    )
    addEventListener('DOMContentLoaded', () => {
      w.first = document.querySelector('fyrqo-island .double')
    })
  })
  await page.goto(`${origin}/counter`)
  // Wait until the island is live (the chunk has run), then use it.
  await page.waitForFunction(() =>
    performance.getEntriesByType('resource').some((e) => e.name.includes('Counter')),
  )
  await page.click('button[aria-label="Increment"]')
  await page.waitForFunction(
    () => document.querySelector('fyrqo-island output')?.textContent?.trim() === '4',
  )
  await page.waitForTimeout(800)
  const result = await page.evaluate(() => {
    const w = window as unknown as { removed: string[]; entrances: number; first?: Element | null }
    const p = document.querySelector('fyrqo-island .double')
    return {
      removed: w.removed,
      entrances: w.entrances,
      same: !!p && p === w.first,
      text: p?.textContent,
    }
  })
  expect(result.removed).toEqual([])
  expect(result.same).toBe(true)
  expect(result.text).toBe('Double: 8')
  // The @starting-style entrance ran at most once (a re-render would run it again).
  expect(result.entrances).toBeLessThanOrEqual(1)
  expect(errors).toEqual([])
  await page.close()
})

test('crashes render the +error page inside the layout, without leaking details', async () => {
  const res = await fetch(`${origin}/errors/crash`, { headers: { accept: 'text/html' } })
  expect(res.status).toBe(500)
  const html = await res.text()
  expect(html).toContain('<h1>Error 500</h1>')
  expect(html).toContain('Something went wrong')
  expect(html).not.toContain('secret database detail')
  expect(html).toContain('<nav>')
  expect(res.headers.get('cache-control')).toBe('no-store')
})

test('error(403) keeps headers set before it; nested +404 handles unknown URLs', async () => {
  const res = await fetch(`${origin}/errors/private`, { headers: { accept: 'text/html' } })
  expect(res.status).toBe(403)
  expect(res.headers.get('set-cookie')).toContain('seen=1')
  expect(await res.text()).toContain('Members only')
  const missing = await fetch(`${origin}/errors/nowhere/at/all`, {
    headers: { accept: 'text/html' },
  })
  expect(missing.status).toBe(404)
  expect(await missing.text()).toContain('Nothing at /errors/nowhere/at/all')
  const api = await fetch(`${origin}/errors/private`, { headers: { accept: 'application/json' } })
  expect(await api.json()).toMatchObject({ status: 403, detail: 'Members only' })
})

test('an island that fails to mount keeps its server HTML and reports the error', async () => {
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    addEventListener('fyrqo:island-error', () => {
      ;(window as unknown as { islandFailed: boolean }).islandFailed = true
    })
  })
  await page.goto(`${origin}/errors/broken-island`)
  await page.waitForFunction(() => (window as unknown as { islandFailed?: boolean }).islandFailed)
  expect(await page.locator('.broken a').textContent()).toBe('Still a working link')
  await page.click('.broken a')
  await page.waitForURL(`${origin}/counter`)
  await page.close()
})

/* ------------------------------------------------------------------ streaming */

test('streaming: the shell arrives first, regions replace their fallbacks, islands inside wake up', async () => {
  // Raw HTTP: the first chunk is the shell, well before the data.
  const res = await fetch(`${origin}/stream`, { headers: { accept: 'text/html' } })
  const reader = (res.body as ReadableStream<Uint8Array>).getReader()
  const started = performance.now()
  const first = new TextDecoder().decode((await reader.read()).value)
  expect(performance.now() - started).toBeLessThan(300)
  expect(first).toContain('<h1>Live report</h1>')
  expect(first).toContain('Loading stats…')
  await reader.cancel()

  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto(`${origin}/stream?slow=400`, { waitUntil: 'commit' })
  await page.waitForSelector('.stats-loading')
  await page.waitForSelector('.stats')
  expect(await page.locator('.stats-loading').count()).toBe(0)
  expect(await page.textContent('.stats p')).toContain('1284 visits, 37 sales')
  await page.waitForSelector('.comments li')
  expect(await page.locator('.comments li').count()).toBe(2)
  expect(await page.textContent('.failed')).toBe('The recommendations service is down')
  expect(await page.textContent('.offers')).toBe('No offers: The recommendations service is down')
  // The counter arrived in a streamed region: it still becomes interactive.
  await page.click('[aria-label="Increment"]')
  await page.waitForFunction(
    () => document.querySelector('.stats output')?.textContent?.trim() === '38',
  )
  expect(await page.locator('template[data-fq], fyrqo-suspense').count()).toBe(0)
  expect(errors).toEqual([])
  await page.close()
})

test('streaming: an async component shows +loading first; no-JS readers get complete HTML when prerendered', async () => {
  const page = await browser.newPage()
  await page.goto(`${origin}/stream/async`, { waitUntil: 'commit' })
  await page.waitForSelector('.forecast')
  expect(await page.textContent('.forecast')).toBe('Lisbon: 21°C')
  expect(await page.locator('.page-loading').count()).toBe(0)
  await page.close()
  const shell = await (
    await fetch(`${origin}/stream/async`, { headers: { accept: 'text/html' } })
  ).text()
  expect(shell).toContain('Loading the forecast…')
  const { handler } = await import(join(example, 'dist', 'server', 'entry.js'))
  const asked = new Request(`${origin}/stream/async`, { headers: { accept: 'text/html' } })
  const full = await (await handler(asked, { prerender: true })).text()
  expect(full).toContain('<p class="forecast">Lisbon: 21°C</p>')
  expect(full).not.toContain('Loading the forecast')
})

/* ------------------------------------------------------------------ prerender + ISR */

test('prerender: the page is a file from the build, the same on every request', async () => {
  const file = await Bun.file(join(example, 'dist', 'client', 'about.html')).text()
  expect(file).toContain('<h1>About</h1>')
  const a = await (await fetch(`${origin}/about`, { headers: { accept: 'text/html' } })).text()
  await Bun.sleep(20)
  const res = await fetch(`${origin}/about`, { headers: { accept: 'text/html' } })
  expect(res.headers.get('content-type')).toBe('text/html; charset=utf-8')
  expect(res.headers.get('x-fyrqo-cache')).toBeNull()
  expect(await res.text()).toBe(a)
  expect(a).toBe(file)
})

test('ISR: cached, then stale while regenerating, and revalidatePath on demand', async () => {
  const edition = async (): Promise<[string | null, string]> => {
    const res = await fetch(`${origin}/news`, { headers: { accept: 'text/html' } })
    return [res.headers.get('x-fyrqo-cache'), (await res.text()).match(/Edition (\d+)/)?.[1] ?? '']
  }
  const [first, n] = await edition()
  expect(first).toBe('MISS')
  expect(await edition()).toEqual(['HIT', n])
  await Bun.sleep(1100)
  expect(await edition()).toEqual(['STALE', n])
  await Bun.sleep(100)
  const [state, next] = await edition()
  expect(state).toBe('HIT')
  expect(Number(next)).toBe(Number(n) + 1)
  const refreshed = await fetch(`${origin}/news/refresh`, { method: 'POST' })
  expect(await refreshed.json()).toEqual({ revalidated: '/news' })
  expect((await edition())[0]).toBe('MISS')
})

/* ------------------------------------------------------------------ client-only pages */

test('ssr = false: the server sends +loading, the browser renders the page with its data', async () => {
  const html = await (await fetch(`${origin}/chart`, { headers: { accept: 'text/html' } })).text()
  expect(html).toContain('Loading the chart…')
  expect(html).not.toContain('<canvas')
  const page = await browser.newPage()
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.setViewportSize({ width: 900, height: 700 })
  await page.goto(`${origin}/chart`)
  await page.waitForSelector('canvas')
  expect(await page.textContent('.chart-info')).toBe('Window 900px · 7 points · path /chart')
  expect(await page.$('.chart-loading')).toBeNull()
  // Drawn on the client from loader data.
  const filled = await page.evaluate(() => {
    const c = document.querySelector('canvas') as HTMLCanvasElement
    return (c.getContext('2d') as CanvasRenderingContext2D).getImageData(5, 115, 1, 1).data[3]
  })
  expect(filled).toBe(255)
  expect(errors).toEqual([])
  await page.close()
})

test('server code never reaches client JavaScript, even from a page with an island', async () => {
  const files = [...new Bun.Glob('**/*.js').scanSync(join(example, 'dist', 'client'))]
  expect(files.length).toBeGreaterThan(0)
  for (const f of files) {
    const text = await Bun.file(join(example, 'dist', 'client', f)).text()
    expect(text).not.toContain('SERVER_ONLY_SECRET_42')
  }
})

/* ------------------------------------------------------------------ HTTP + hooks */

test('src/hooks.ts runs for pages, endpoints and 404s', async () => {
  for (const path of ['/counter', '/news/refresh', '/no-such-page']) {
    const res = await fetch(`${origin}${path}`, { headers: { accept: 'text/html' } })
    expect(res.headers.get('server-timing')).toMatch(/^app;dur=\d/)
  }
})

test('ETag + 304 for pages and static files; HEAD has no body', async () => {
  for (const path of ['/counter', '/favicon.svg']) {
    const res = await fetch(`${origin}${path}`, { headers: { accept: 'text/html' } })
    const tag = res.headers.get('etag') as string
    expect(tag).toMatch(/^W\/"/)
    const again = await fetch(`${origin}${path}`, {
      headers: { accept: 'text/html', 'if-none-match': tag, 'accept-encoding': 'br' },
    })
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')
  }
  const head = await fetch(`${origin}/counter`, {
    method: 'HEAD',
    headers: { accept: 'text/html' },
  })
  expect(head.status).toBe(200)
  expect(await head.text()).toBe('')
})
