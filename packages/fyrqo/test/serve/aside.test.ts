/** Long calculations beside a JavaScript server (RFC 0052): who answers what, and that nobody sees a difference. */
import { afterAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { join } from 'node:path'
import { ASIDE_ANSWERS, ASIDE_LONG } from '../../src/config/defaults/hosts.ts'
import { Arrival } from '../../src/serve/arrival.ts'
import { type AsideAnswer, AsideError, LongRoutes } from '../../src/serve/aside.ts'
import { AsideProcesses } from '../../src/serve/asides.ts'
import { mayHandOn } from '../../src/serve/workers.ts'
import { endProcesses, RUNTIMES, type ServerProcess, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

const APP = `(await import(${JSON.stringify(join(import.meta.dir, 'aside-app.ts'))})).app`
const OPTIONS = {
  workers: 2,
  reserveInterval: 100,
  requestId: true,
  limits: { bodyBytes: 3_000_000 },
  shutdown: { timeout: 3000 },
}

const meOf = async (url: string, init?: RequestInit): Promise<string> => {
  const answer: unknown = await (await fetch(url, init)).json()
  return String(Object(answer).me)
}

/** An answer as it comes over the wire, but for its date and what names the process and the request. */
const answerOf = (port: number, request: string): Promise<object> =>
  new Promise((resolve, reject) => {
    let text = ''
    const socket = connect(port, '127.0.0.1', () => socket.write(request))
    socket.on('data', (data) => {
      text += data
    })
    socket.once('error', reject)
    socket.once('close', () => {
      const [head = '', body = ''] = text.split('\r\n\r\n')
      const [status, ...headers] = head.toLowerCase().split('\r\n')
      // The order of headers says nothing. The length is that of a body with other names.
      const same = headers.map((line) =>
        line.replace(/^(date|x-request-id|content-length):.*/, '$1'),
      )
      const length = head.match(/^content-length: (\d+)$/im)?.[1]
      const whole = length === undefined || body === '' || Number(length) === body.length
      resolve({
        status,
        headers: same.sort(),
        whole,
        body: body.replace(/"(me|id)":"[^"]*"/g, '"$1"'),
      })
    })
  })

/** The workers of `server`, as its app names them. */
async function workersOf(server: ServerProcess): Promise<Set<string>> {
  const all = new Set<string>()
  await until(async () => {
    all.add(await meOf(`${server.url}/quick`, { headers: { connection: 'close' } }).catch(() => ''))
    all.delete('')
    return all.size === OPTIONS.workers
  })
  return all
}

/** Asks for `path` from several visitors until nobody of `workers` answers it any more. */
async function movedAway(server: ServerProcess, workers: Set<string>, path: string, init = {}) {
  let last: string[] = []
  const moved = await until(async () => {
    const asked = Array.from({ length: 6 }, () => meOf(server.url + path, init))
    last = await Promise.all(asked)
    return last.every((me) => !workers.has(me))
  })
  expect({ path, moved, last: moved ? [] : last }).toEqual({ path, moved: true, last: [] })
}

describe.each([...RUNTIMES])('%s', (runtime) => {
  test('a route that calculates for long leaves the workers, and its answers stay the same', async () => {
    const server = await serveProcess(runtime, APP, OPTIONS)
    const { url } = server
    const workers = await workersOf(server)
    const before = await (await fetch(`${url}/long/0?a=%20b`)).json()
    await movedAway(server, workers, '/long/40')

    const answer = await fetch(`${url}/long/40?a=%20b`)
    const { me, id, ...after } = await answer.json()
    expect(workers.has(me)).toBe(false)
    expect(answer.headers.get('x-request-id')).toBe(id)
    expect([...answer.headers.keys()].filter((name) => name.startsWith('x-fyrqo'))).toEqual([])
    expect(after).toEqual({
      url: `${url}/long/40?a=%20b`,
      address: before.address,
      headers: before.headers,
    })
    expect(after.address).toBe('127.0.0.1')

    // A method of its own, with a body, and two cookies.
    await movedAway(server, workers, '/long/40', { method: 'POST', body: 'x' })
    const posted = await fetch(`${url}/long/40`, { method: 'POST', body: 'x'.repeat(2_500_000) })
    const { me: poster, size } = await posted.json()
    expect({ size, away: !workers.has(poster) }).toEqual({ size: 2_500_000, away: true })
    expect(posted.headers.getSetCookie()).toEqual(['a=1', 'b=2'])
    const large = await fetch(`${url}/long/40`, { method: 'POST', body: 'x'.repeat(3_500_000) })
    expect(large.status).toBe(413)
    const streamed = await fetch(`${url}/long/40`, {
      method: 'POST',
      body: new ReadableStream({
        start(c) {
          for (let i = 0; i < 40; i++) c.enqueue(new Uint8Array(100_000))
          c.close()
        },
      }),
      duplex: 'half',
    } as RequestInit)
    expect(streamed.status).toBe(413)

    // What takes no time is answered where the visitor is.
    expect(workers.has(await meOf(`${url}/quick`))).toBe(true)
    server.signalAll('SIGTERM')
    expect(await server.exited).toBe(0)
  }, 60_000)

  test('its answers are those of a worker over the wire, and the app sees the same headers', async () => {
    const server = await serveProcess(runtime, APP, OPTIONS)
    const asks = [
      'GET /long/40 HTTP/1.1\r\nhost: shop.test\r\nconnection: close\r\n\r\n',
      'HEAD /long/40 HTTP/1.1\r\nhost: shop.test\r\nconnection: close, x-own\r\nx-own: 1\r\nte: trailers\r\n\r\n',
      'POST /long/40 HTTP/1.1\r\nhost: shop.test\r\nconnection: close\r\ncontent-length: 2\r\n\r\nok',
      'GET /long/1 HTTP/1.0\r\n\r\n',
    ]
    const all = async (): Promise<object[]> => {
      const answers: object[] = []
      for (const ask of asks) answers.push(await answerOf(server.port, ask))
      return answers
    }
    const workers = await workersOf(server)
    const before = await all()
    await movedAway(server, workers, '/long/40')
    await movedAway(server, workers, '/long/40', { method: 'POST', body: 'x' })
    expect(await all()).toEqual(before)
    expect(before[0]).toMatchObject({ whole: true })
  }, 60_000)

  test('a route that only waits stays', async () => {
    const server = await serveProcess(runtime, APP, OPTIONS)
    const workers = await workersOf(server)
    const long = movedAway(server, workers, '/long/40')
    const waits = Promise.all(Array.from({ length: 8 }, () => meOf(`${server.url}/waits`)))
    await Promise.all([long, waits])
    await until(async () => workers.has(await meOf(`${server.url}/waits`)))
    for (let i = 0; i < 3; i++) expect(workers.has(await meOf(`${server.url}/waits`))).toBe(true)
  }, 60_000)

  test.skipIf(!Bun.which('taskset'))(
    'on a full machine quick answers do not wait for long ones',
    async () => {
      const command = { bun: 'bun', node: 'node', deno: 'deno run -A --unstable-net' }[runtime]
      const run = ['taskset', '-c', '0,1', ...command.split(' ')]
      const server = await serveProcess(runtime, APP, OPTIONS, { run })
      await workersOf(server)
      let open = true
      const long = Array.from({ length: 8 }, async () => {
        while (open) await meOf(`${server.url}/long/80`)
      })
      const quick = async (): Promise<number> => {
        const from = performance.now()
        await meOf(`${server.url}/quick`)
        return performance.now() - from
      }
      // Half of them at least: the system may give both processors to the calculations for a moment.
      const answered = await until(async () => {
        const times: number[] = []
        for (let i = 0; i < 20; i++) times.push(await quick())
        return times.filter((ms) => ms < 20).length > 10
      })
      open = false
      await Promise.all(long)
      expect(answered).toBe(true)
    },
    60_000,
  )

  test('a visitor who leaves ends the request there too', async () => {
    const server = await serveProcess(runtime, APP, OPTIONS)
    await movedAway(server, await workersOf(server), '/leaves')
    const visitor = new AbortController()
    const asked = fetch(`${server.url}/leaves?wait`, { signal: visitor.signal }).catch(() => {})
    await Bun.sleep(400)
    visitor.abort()
    await asked
    await server.says('left ')
    expect(server.log()).not.toContain('error')
  }, 60_000)
})

// A thread can't be killed from outside: on Deno the whole process would go.
test.each(RUNTIMES.filter((runtime) => runtime !== 'deno'))(
  'on %s one that is killed takes nobody with it',
  async (runtime) => {
    const server = await serveProcess(runtime, APP, OPTIONS)
    const workers = await workersOf(server)
    await movedAway(server, workers, '/ends')
    await movedAway(server, workers, '/ends', { method: 'POST' })
    const refused = await fetch(`${server.url}/ends?now`, { method: 'POST' })
    expect([refused.status, refused.headers.get('retry-after')]).toEqual([503, '1'])
    await server.says('for long calculations stopped')
    // The next ones are answered: by the workers, then by a new process.
    expect(await meOf(`${server.url}/ends`)).toContain('-')
    await movedAway(server, workers, '/ends')
    server.signalAll('SIGTERM')
    expect(await server.exited).toBe(0)
  },
  60_000,
)

test.each([
  ['with `aside: false`', { aside: false }],
  ['with `reserve: 0`', { reserve: 0 }],
  ['with channels, whose clients are in the memory of a worker', { perProcess: ['channels'] }],
])(
  '%s all stays with the workers',
  async (_, more) => {
    const server = await serveProcess('bun', APP, { ...OPTIONS, ...more })
    const workers = await workersOf(server)
    for (let i = 0; i < 12; i++) {
      const asked = Array.from({ length: 6 }, () => meOf(`${server.url}/long/40`))
      for (const me of await Promise.all(asked)) expect(workers.has(me)).toBe(true)
    }
  },
  60_000,
)

test('what may be handed on', () => {
  expect(mayHandOn({})).toBe(true)
  expect(mayHandOn({ perProcess: ['kv', 'rateLimit', 'sessions'] })).toBe(true)
  for (const kept of ['channels', 'sse', 'jobs'])
    expect(mayHandOn({ perProcess: [kept] })).toBe(false)
  expect(mayHandOn({ aside: false })).toBe(false)
  expect(mayHandOn({ reserve: 0 })).toBe(false)
})

describe('which routes are long', () => {
  /** A worker whose processes beside answer with these times, or not at all. */
  function worker(times: (number | undefined | Error)[]) {
    const asked: string[] = []
    const routes = new LongRoutes((path) => (path === '/none' ? undefined : path), {
      ask(request): Promise<AsideAnswer> | undefined {
        if (times.length === 0) return undefined
        asked.push(new URL(request.url).pathname)
        const took = times.shift()
        return took instanceof Error
          ? Promise.reject(took)
          : Promise.resolve({ response: new Response('aside'), took })
      },
    })
    const ask = async (path: string, init: RequestInit = {}): Promise<string> => {
      if (routes.calm) return 'here'
      const request = new Request(`http://a.test${path}`, init)
      const made = await routes.answer(new Arrival(request, undefined, 0), request)
      return made ? made.text() : 'here'
    }
    /** Two late looks, with `path` answered between them. */
    const late = async (path: string): Promise<void> => {
      routes.looked(200)
      await ask(path)
      routes.looked(200)
    }
    return { routes, asked, ask, late }
  }

  test('no request is looked at while nothing is late', async () => {
    const { routes, ask, asked } = worker([ASIDE_LONG])
    routes.looked(0)
    expect(routes.calm).toBe(true)
    routes.looked(200)
    expect(routes.calm).toBe(false)
    await ask('/a')
    routes.looked(1)
    // It was no late one: still, the next may be.
    expect([routes.calm, asked]).toEqual([false, []])
  })

  test('calculations that come in bursts are found too', async () => {
    const { routes, ask } = worker([50, 50])
    for (let i = 0; i < 2; i++) {
      await ask('/a')
      routes.looked(180)
      // The next look is at once, before anybody has asked again.
      routes.looked(0)
    }
    expect(await ask('/a')).toBe('aside')
  })

  test('one trial clears a quick route, and a long one stays away', async () => {
    const { routes, ask, late } = worker([1, 50, 50])
    await late('/quick')
    routes.looked(0)
    expect([await ask('/quick'), await ask('/quick')]).toEqual(['aside', 'here'])
    // Not again so soon.
    await late('/quick')
    expect(await ask('/quick')).toBe('here')
    await late('/long')
    routes.looked(0)
    expect([await ask('/long'), await ask('/long'), await ask('/none')]).toEqual([
      'aside',
      'aside',
      'here',
    ])
  })

  test('a trial without a time is over: the route waited for longer than it may', async () => {
    const { ask, late, asked } = worker([undefined])
    await late('/a')
    for (let i = 0; i < 4; i++) await ask('/a')
    expect(asked).toEqual(['/a'])
  })

  test('a time that others had a part in brings no route back', async () => {
    const some = Array.from({ length: ASIDE_ANSWERS * 2 }, () => undefined)
    const { ask, late, asked } = worker([50, ...some])
    await late('/a')
    for (const _ of [0, ...some]) await ask('/a')
    expect(asked.length).toBe(some.length + 1)
  })

  test('a long route that has become quick comes back', async () => {
    const { ask, late, asked } = worker([50, ...Array.from({ length: ASIDE_ANSWERS + 5 }, () => 1)])
    await late('/a')
    for (let i = 0; i < ASIDE_ANSWERS + 5; i++) await ask('/a')
    expect(asked.length).toBe(ASIDE_ANSWERS + 1)
  })

  test('without an answer, what is safe or was never seen is answered here', async () => {
    const gone = (untouched: boolean): Error => new AsideError(untouched, new Error('gone'))
    const { ask, late } = worker([gone(false), gone(true), gone(false), gone(true)])
    await late('/a')
    expect(await ask('/a')).toBe('here')
    const post = { method: 'POST' }
    const other = worker([50, gone(true), gone(false), gone(true)])
    other.routes.looked(200)
    await other.ask('/a', post)
    other.routes.looked(200)
    expect([await other.ask('/a', post), await other.ask('/a', post)]).toEqual(['aside', 'here'])
    await expect(other.ask('/a', post)).rejects.toBeInstanceOf(AsideError)
    await expect(other.ask('/a', { ...post, body: 'x' })).rejects.toBeInstanceOf(AsideError)
  })
})

test('the processes start one at a time, up to the most, and are counted when they end', () => {
  const started: number[] = []
  const told: string[][] = []
  const all = new AsideProcesses<string>(
    2,
    (n) => started.push(n),
    (paths) => told.push(paths),
  )
  all.wanted()
  all.wanted()
  expect(started).toEqual([1])
  all.listens('a', '/1')
  all.wanted()
  all.listens('b', '/2')
  all.wanted()
  expect([started, told]).toEqual([
    [1, 2],
    [['/1'], ['/1', '/2']],
  ])
  // One says that it ends; another may start before it has.
  all.leaves('a')
  all.wanted()
  all.ended('a')
  expect([started.length, all.paths]).toEqual([3, ['/2']])
  // One that could not start, and one that was killed.
  all.ended('c')
  all.ended('b')
  all.wanted()
  expect([started.length, all.paths]).toEqual([4, []])
})

test('the worker writes one line in the log for each request, with its route', async () => {
  const server = await serveProcess('bun', APP, { ...OPTIONS, logs: { format: 'json' } })
  await movedAway(server, await workersOf(server), '/long/40')
  await fetch(`${server.url}/long/41`)
  await server.says('/long/41')
  const lines = server
    .log()
    .split('\n')
    .filter((line) => line.includes('/long/41'))
  expect(lines.length).toBe(1)
  const { method, status, route } = JSON.parse(lines[0] ?? '')
  expect({ method, status, route }).toEqual({ method: 'GET', status: 200, route: '/long/[ms]' })
}, 60_000)
