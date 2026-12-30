/**
 * End-to-end: `metrics()` in a server in Duoryn. The program counts what it answers itself, the server beside it the rest,
 * and a scraper reads the same as from the app on Bun alone. Skipped without the compiler (`FYRQO_DUORYN`) and where Duoryn
 * has no program for the system.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { freePort } from '../scripts/local-server.ts'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'
import { ASKED, LOG_FILES, LOG_HOOKS } from './fixtures/duoryn-logs.ts'

const PATH = '/_fyrqo/metrics'

const APPS: Readonly<Record<string, string>> = {
  'where visitors ask': 'plugins: [metrics()]',
  'with a path, stages and logs of its own':
    "plugins: [metrics({ path: '/numbers', buckets: [0.00000001, 0.5, 60] }), logs(), requestId()]",
  'at the address of `server.admin`':
    "server: { admin: { port: ADMIN, host: '127.0.0.1' } }, plugins: [metrics()]",
  'only in a preview': 'plugins: [metrics({ preview: true, production: false })]',
}

/** The numbers in the text for a scraper, by name and labels. */
const numbers = (text: string): Map<string, number> =>
  new Map(
    text
      .split('\n')
      .filter((line) => line && !line.startsWith('#'))
      .map((line) => [line.slice(0, line.lastIndexOf(' ')), Number(line.split(' ').at(-1))]),
  )

/** The text without how long the answers took. */
const plain = (text: string): string =>
  text.replace(/(_bucket\{le="[\d.e-]+"\}|_seconds_sum) .*/g, '$1 0')

for (const [name, config] of Object.entries(APPS))
  describe.skipIf(!hasDuoryn)(`the metrics of a server in Duoryn: ${name}`, () => {
    let app: ReturnType<typeof bothServers>
    let both: Both
    const at = config.includes('/numbers') ? '/numbers' : PATH
    const admin = config.includes('admin')
    const admins: number[] = []
    const configure = (): string => {
      admins.push(freePort())
      return config.replace('ADMIN', String(admins.at(-1)))
    }
    const scrape = async (which: 'alone' | 'duo'): Promise<string> => {
      const own = `http://127.0.0.1:${admins[which === 'alone' ? 0 : 1]}`
      return (await fetch(`${admin ? own : both[which]}${at}`)).text()
    }
    beforeAll(async () => {
      app = bothServers('duoryn-metrics', { ...LOG_FILES, ...LOG_HOOKS })
      both = await app.serve('metrics', configure, { FYRQO_WORKERS: '2' })
      for (const [path, init] of ASKED) {
        await got(both.duo, path, init)
        await got(both.alone, path, init)
      }
      // At its own address a scrape reads what the program has written down last.
      if (admin) await Bun.sleep(1500)
    }, 600_000)
    afterAll(() => app?.end())

    if (config.includes('production: false')) {
      test('there is none in this stage', async () => {
        for (const url of [both.alone, both.duo]) expect((await fetch(url + at)).status).toBe(404)
      })
      return
    }

    test('only one route is the JavaScript\u2019s', () => {
      expect(both.log.split('JavaScript answers')[1] ?? '').toContain('/mine')
      expect(both.log).toContain('Duoryn answers')
    })
    test('a scraper reads the same', async () => {
      const [duo, alone] = [await scrape('duo'), await scrape('alone')]
      expect(plain(duo)).toEqual(plain(alone))
      expect(numbers(duo).get('fyrqo_request_duration_seconds_count')).toBe(ASKED.length)
      if (admin) expect((await fetch(both.duo + at)).status).toBe(404)
    })
    test('the stages of the histogram hold all that is faster', async () => {
      const stages = [...numbers(await scrape('duo'))].filter(([key]) => key.includes('_bucket{'))
      const counts = stages.map(([, n]) => n)
      expect(counts).toEqual([...counts].sort((a, b) => a - b))
      expect(counts.at(-1)).toBeGreaterThanOrEqual(ASKED.length)
      if (at === '/numbers') expect(counts.slice(0, 2)).toEqual([0, counts.at(-1) ?? 0])
    })
    test('many at once are all counted', async () => {
      const key = 'fyrqo_requests_total{method="GET",route="/api/hello",status="200"}'
      const before = numbers(await scrape('duo')).get(key) ?? 0
      for (let round = 0; round < 10; round++)
        await Promise.all(
          Array.from({ length: 50 }, async () => (await fetch(`${both.duo}/api/hello`)).text()),
        )
      if (admin) await Bun.sleep(1500)
      const after = numbers(await scrape('duo'))
      expect(after.get(key)).toBe(before + 500)
      expect(after.get('fyrqo_requests_in_flight')).toBe(0)
    })
    test('no count goes back when the program starts again', async () => {
      const total = 'fyrqo_request_duration_seconds_count'
      const before = numbers(await scrape('duo')).get(total) ?? 0
      let killed = 0
      for (const pid of readdirSync('/proc').filter((name) => /^\d+$/.test(name))) {
        // One that ends by itself meanwhile, as they do when the first is gone, is no mistake.
        try {
          const line = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
          if (!line.includes(`${both.build}/server/app`)) continue
          process.kill(Number(pid), 'SIGKILL')
          killed++
        } catch {}
      }
      expect(killed).toBeGreaterThan(0)
      let up = false
      for (let i = 0; i < 100 && !up; i++) {
        await Bun.sleep(100)
        up = await fetch(`${both.duo}/api/hello`).then(
          (answer) => answer.ok,
          () => false,
        )
      }
      expect(up).toBe(true)
      if (admin) await Bun.sleep(1500)
      expect(numbers(await scrape('duo')).get(total)).toBeGreaterThan(before)
    }, 30_000)
  })
