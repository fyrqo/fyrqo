/**
 * What the workers of one machine tell each other: a page that was revalidated and a change in an `app` store reach
 * all of them, and a scrape has the counts of all, on real processes (Bun, Node) and threads (Deno); and the lines
 * between them, in one process.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { workerLine, workerRelay } from '../../src/serve/relay.ts'
import { endProcesses, freePort, RUNTIMES, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

type Line = ReturnType<typeof workerLine>

/** Workers with a line each, over one relay; `reach` says whether a worker still answers. */
function workers(count: number, reach = (_: number) => true) {
  const relay = workerRelay<number>((to, m) => {
    if (reach(to)) lines[to]?.receive(structuredClone(m))
  })
  const lines: Line[] = Array.from({ length: count }, (_, i) =>
    workerLine((m) => relay.receive(i, structuredClone(m))),
  )
  return { relay, lines }
}

const line = (lines: Line[], at: number): Line => {
  const found = lines[at]
  if (!found) throw new Error(`no worker ${at}`)
  return found
}

describe('the line between workers', () => {
  test('what one tells is done once every other has taken it in; it does not hear itself', async () => {
    const { lines } = workers(3)
    const took: string[] = []
    for (const [i, l] of lines.entries())
      l.hear(async (topic, text) => {
        await Bun.sleep(i * 5)
        took.push(`${i} ${topic} ${text}`)
      })
    await line(lines, 0).tell('path', '/news')
    expect(took).toEqual(['1 path /news', '2 path /news'])
  })

  test('what each uses is added up; one that has ended uses nothing', async () => {
    let silent = -1
    const { lines, relay } = workers(3, (to) => to !== silent)
    expect(await line(lines, 0).used(0.5)).toBe(0.5)
    expect(await line(lines, 1).used(0.25)).toBe(0.75)
    expect(await line(lines, 0).used(1)).toBe(1.25)
    relay.gone(0)
    expect(await line(lines, 1).used(0.25)).toBe(0.25)
    // Without an answer, the question is over with the next one.
    silent = 1
    const unanswered = line(lines, 1).used(0.25)
    silent = -1
    expect(await line(lines, 1).used(0.5)).toBe(0.5)
    expect(await unanswered).toBeUndefined()
  })

  test('one alone has nobody to tell or to ask', async () => {
    const { lines } = workers(1)
    line(lines, 0).hear(() => 'mine')
    await line(lines, 0).tell('path', '/')
    expect(await line(lines, 0).ask('stores')).toBe('')
  })

  test('a question goes to the one that joined first', async () => {
    const { lines, relay } = workers(3)
    for (const i of [2, 0, 1]) line(lines, i).hear((topic) => `${topic} of ${i}`)
    expect(await line(lines, 1).ask('stores')).toBe('stores of 2')
    expect(await line(lines, 2).ask('stores')).toBe('stores of 0')
    relay.gone(2)
    expect(await line(lines, 1).ask('stores')).toBe('stores of 0')
  })

  test('one that ends, fails or hangs holds nobody up for good', async () => {
    let silent = -1
    const { lines, relay } = workers(4, (to) => to !== silent)
    const error = console.error
    console.error = () => {}
    try {
      for (const [i, l] of lines.entries())
        l.hear(() => {
          if (i === 1) throw new Error('broken')
        })
      await line(lines, 0).tell('tag', 'news')
      silent = 3
      const started = performance.now()
      const told = line(lines, 0).tell('tag', 'news')
      setTimeout(() => relay.gone(3), 20)
      await told
      expect(performance.now() - started).toBeLessThan(500)
      silent = 2
      await line(lines, 0).tell('tag', 'news')
      expect(performance.now() - started).toBeLessThan(2500)
    } finally {
      console.error = error
    }
  })

  test('what all have counted is added up, and what one had that has ended stays', async () => {
    const { lines, relay } = workers(3)
    for (const [i, l] of lines.entries())
      l.counting(() => ({ total: 10 ** i, 'in flight': i, [`only ${i}`]: 1 }))
    const own = { total: 1, 'in flight': 0, 'only 0': 1 }
    const only = { 'only 0': 1, 'only 1': 1, 'only 2': 1 }
    const all = () => line(lines, 0).counted(own)
    expect(await all()).toEqual({ total: 111, 'in flight': 3, ...only })
    line(lines, 1).ended({ total: 15, 'in flight': 1, 'only 1': 1 })
    relay.gone(1)
    expect(await all()).toEqual({ total: 116, 'in flight': 2, ...only })
    // It was added up: what still comes from it changes nothing.
    line(lines, 1).ended({ total: 15, 'in flight': 1, 'only 1': 1 })
    expect(await all()).toEqual({ total: 116, 'in flight': 2, ...only })
  })

  test('one that hangs counts as it did before, and nothing is said without the main process', async () => {
    let silent = -1
    const { lines } = workers(3, (to) => to !== silent)
    let total = 5
    for (const l of lines) l.counting(() => ({ total }))
    expect(await line(lines, 0).counted({ total })).toEqual({ total: 15 })
    silent = 2
    total = 7
    const alone = workerLine(() => {})
    expect(
      await Promise.all([line(lines, 0).counted({ total }), alone.counted({ total })]),
    ).toEqual([{ total: 19 }, undefined])
  })

  test('anything else on the same channel is left alone', () => {
    const { lines, relay } = workers(2)
    line(lines, 0).hear(() => {
      throw new Error('nothing was told')
    })
    for (const m of [
      'fyrqo:stop',
      null,
      7,
      {},
      { fyrqo: 'call' },
      { fyrqo: 'reply', n: 9, text: '' },
    ]) {
      relay.receive(1, m)
      line(lines, 0).receive(m)
    }
  })
})

/** An app with a page that is cached for an hour, and an `app` store. Its news is a file that every worker reads. */
const source = (file: string) => `(() => {
  const { createHandler, revalidatePath, revalidateTag } = require(${JSON.stringify(join(import.meta.dir, '..', '..', 'src', 'server', 'index.ts'))})
  const { defineStore, useStore } = require(${JSON.stringify(join(import.meta.dir, '..', '..', 'src', 'store', 'index.ts'))})
  const { signal } = require(${JSON.stringify(join(import.meta.dir, '..', '..', 'src', 'core', 'index.ts'))})
  const { readFileSync, writeFileSync } = require('node:fs')
  const flags = defineStore('flags', () => ({ sale: signal(true), day: signal(new Date(0)) }), { scope: 'app', handoff: false })
  const page = (id, page) => ({ id, pattern: id, layouts: [], page })
  const endpoint = (id, endpoint) => ({ id, pattern: id, layouts: [], endpoint })
  const news = () => readFileSync(${JSON.stringify(file)}, 'utf8')
  return createHandler({
    manifest: { islands: {}, loader: '' },
    routes: [
      page('/news', { revalidate: { after: 3600, tags: ['news'] }, default: () => 'Story ' + news() }),
      endpoint('/publish', { async POST({ url }) {
        writeFileSync(${JSON.stringify(file)}, url.searchParams.get('story'))
        await (url.searchParams.has('tag') ? revalidateTag('news') : revalidatePath('/news'))
        return new Response(me)
      } }),
      endpoint('/flags', {
        GET: () => { const s = useStore(flags); return new Response(s.sale.value + ' ' + s.day.value.toISOString().slice(0, 4)) },
        POST() { const s = useStore(flags); s.$patch({ sale: !s.sale.value, day: new Date(Date.UTC(2030, 5)) }); return new Response(me) },
      }),
      endpoint('/end', { POST() { setTimeout(() => process.kill(process.pid, 'SIGKILL'), 5); return new Response(me) } }),
    ],
  })
})()`

describe.if(process.platform === 'linux')('several workers answer as one', () => {
  for (const runtime of RUNTIMES)
    test(`${runtime}: a page revalidated in one is new in all, and so is a store`, async () => {
      const file = join(tmpdir(), `fyrqo-news-${runtime}-${freePort()}`)
      await Bun.write(file, '1')
      try {
        const server = await serveProcess(runtime, source(file), { workers: 3 })
        expect((await server.pids(3)).size).toBe(3)
        // A new connection each time: any of the workers takes it.
        const read = async (path: string, method = 'GET') =>
          (await fetch(server.url + path, { method, headers: { connection: 'close' } })).text()
        const seen = async (path: string, times = 40) =>
          new Set(await Promise.all(Array.from({ length: times }, () => read(path))))
        const story = (html: string) => /Story \d+/.exec(html)?.[0]
        const stories = async () => [...new Set([...(await seen('/news'))].map(story))]
        expect(await stories()).toEqual(['Story 1'])
        for (const [i, query] of ['story=2', 'story=3&tag', 'story=4'].entries()) {
          await read(`/publish?${query}`, 'POST')
          expect(await stories()).toEqual([`Story ${i + 2}`])
        }
        // A worker that has not used the store yet begins with what another changed.
        await read('/flags', 'POST')
        expect(await until(async () => (await seen('/flags')).size === 1)).toBe(true)
        expect([...(await seen('/flags'))]).toEqual(['false 2030'])
        await read('/flags', 'POST')
        await Bun.sleep(100)
        expect([...(await seen('/flags'))]).toEqual(['true 2030'])
        if (runtime === 'deno') return
        // So does one that is started in place of another.
        await read('/flags', 'POST')
        await read('/end', 'POST')
        await until(() => server.log().includes('starting another'))
        await Bun.sleep(1500)
        expect([...(await seen('/flags', 60))]).toEqual(['false 2030'])
      } finally {
        rmSync(file, { force: true })
      }
    }, 60_000)

  /**
   * Counts of what it answers; `/fail` leaves an error that nobody catches, which ends its worker. On Deno the main
   * thread is a worker too, and ends the whole server: it answers `/fail` with nothing, and fails for `/fail-main`.
   */
  const COUNTED = `(request, platform) => {
    const { pathname } = new URL(request.url)
    const main = globalThis.Deno?.mainModule !== undefined
    if (pathname.startsWith('/fail') && main !== (pathname === '/fail-main')) return new Response('')
    if (pathname.startsWith('/fail')) setTimeout(() => { throw new Error('gone') }, 5)
    return new Response(me, { headers: { 'x-fyrqo-route': pathname } })
  }`

  /** Asks until a worker that can has failed, and gives its name. */
  async function fail(url: string, path = '/fail'): Promise<string> {
    let name = ''
    await until(async () => {
      name = await (await fetch(url + path, { headers: { connection: 'close' } })).text()
      return name !== ''
    })
    return name
  }

  for (const runtime of RUNTIMES)
    test(`${runtime}: a scrape has the counts of all, also of one that has ended`, async () => {
      const server = await serveProcess(runtime, COUNTED, { workers: 4, metrics: true })
      expect((await server.pids(4)).size).toBe(4)
      // A new connection each time: any of the workers takes it.
      const read = async (path: string) =>
        (await fetch(server.url + path, { headers: { connection: 'close' } })).text()
      const ask = (times: number) =>
        Promise.all(Array.from({ length: times }, () => read('/orders')))
      const counted = async (route: string) => {
        const line = new RegExp(`requests_total.*route="${route}".* (\\d+)$`, 'm')
        return Number(line.exec(await read('/_fyrqo/metrics'))?.[1])
      }
      expect(new Set(await ask(400)).size).toBe(4)
      // Whichever worker answers.
      expect(await Promise.all(Array.from({ length: 12 }, () => counted('/orders')))).toEqual(
        Array.from({ length: 12 }, () => 400),
      )
      expect(await read('/_fyrqo/metrics')).toContain('fyrqo_requests_in_flight 0\n')
      await ask(100)
      const pid = await fail(server.url)
      expect(await until(() => server.log().includes('starting another'))).toBe(true)
      expect(await until(async () => (await server.pids(4)).size === 4)).toBe(true)
      expect(await server.pids(4)).not.toContain(pid)
      expect([await counted('/orders'), await counted('/fail')]).toEqual([500, 1])
    }, 60_000)

  test.skipIf(!RUNTIMES.includes('deno'))(
    'deno: an error in the main thread ends the server with code 1, as with one worker',
    async () => {
      const server = await serveProcess('deno', COUNTED, { workers: 4 })
      expect((await server.pids(4)).size).toBe(4)
      await fail(server.url, '/fail-main')
      expect(await server.exited).toBe(1)
      expect(server.log()).not.toContain('starting another')
    },
    60_000,
  )
})
