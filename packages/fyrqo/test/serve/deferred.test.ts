/** A promise a loader hands out fails: the page and the error hook hear of it, and the other visitors stay served. */
import { afterAll, describe, expect, test } from 'bun:test'
import { join } from 'node:path'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

const app = `(await import(${JSON.stringify(join(import.meta.dir, 'deferred-app.ts'))})).app`

/** Each page, its status, what the error hook hears, and what the page shows. */
const PAGES: [path: string, status: number, heard: string[], shows?: string][] = [
  // Fails while the loader still runs: the region keeps its fallback.
  ['/early', 200, ['stream early'], 'Loading'],
  ['/missing', 404, ['stream missing']],
  ['/not-shown', 200, ['stream not-shown'], 'Nothing'],
  ['/redirected', 303, ['stream redirected']],
  ['/late', 303, ['stream late']],
  ['/plain', 200, ['stream plain'], 'Loading'],
  ['/inline', 200, [], 'Sorry'],
  ['/shown', 200, [], 'Sorry: shown'],
  ['/awaited', 500, ['request awaited']],
  ['/posted', 303, ['stream posted']],
  ['/thrown', 303, []],
]

describe.each([...RUNTIMES])('data that fails on %s', (runtime) => {
  test('is told once, and ends no process', async () => {
    const server = await serveProcess(runtime, app, { workers: 1 })
    const [pid] = await server.pids(1)
    const close = { connection: 'close' }
    // Others are being served all the while.
    const visitors = Array.from({ length: 5 }, () =>
      fetch(`${server.url}/visitor`, { headers: close }).then(
        (r) => r.text(),
        () => 'cut off',
      ),
    )
    expect(await until(() => server.log().split('visitor came').length === 6)).toBe(true)
    const heard = (): string[] =>
      [...server.log().matchAll(/heard: (.*?);/g)].map((m) => String(m[1]))
    let told = 0
    for (const [path, status, hears, shows = ''] of PAGES) {
      const answer = await fetch(server.url + path, {
        method: path === '/posted' ? 'POST' : 'GET',
        headers: { accept: 'text/html', ...close },
        redirect: 'manual',
      })
      expect([path, answer.status]).toEqual([path, status])
      expect(await answer.text()).toContain(shows)
      // Longer than any of them takes to fail.
      await Bun.sleep(60)
      expect(await until(() => heard().length >= told + hears.length)).toBe(true)
      expect([path, ...heard().slice(told)]).toEqual([path, ...hears])
      told += hears.length
    }
    expect((await fetch(`${server.url}/end`, { headers: close })).status).toBe(200)
    expect(await Promise.all(visitors)).toEqual(visitors.map(() => 'served'))
    expect([...(await server.pids(1))]).toEqual([String(pid)])
  }, 30_000)
})
