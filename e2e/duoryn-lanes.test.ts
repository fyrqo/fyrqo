/**
 * End-to-end: requests that a server in Duoryn hands to the JavaScript without a process that waits for the answer
 * (`compiler/duoryn/server/lanes.duo`). They get what Bun alone would send, whoever ends meanwhile.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { connect } from 'node:net'
import { type Both, bothServers, got, hasDuoryn } from './fixtures/duoryn-both.ts'

/** Each is the JavaScript's: no server in Duoryn has `eval`. */
const route = (body: string, method = 'GET'): string =>
  `const js = eval('1')\nconst bytes = (text: string) => new TextEncoder().encode(text)\nexport const ${method} = async ({ request, url }: { request: Request; url: URL }) => {\n  const n = Number(url.searchParams.get('n') ?? js)\n  ${body}\n}\n`

const MADE: Readonly<Record<string, string>> = {
  text: "return new Response('text')",
  empty: "return new Response('')",
  nothing: 'return new Response(null)',
  bytes: "return new Response(bytes('bytes'))",
  nobytes: 'return new Response(new Uint8Array(0))',
  typed: "return new Response(new Blob(['blob'], { type: 'image/png' }))",
  params: "return new Response(new URLSearchParams({ a: 'b' }))",
  file: "return new Response(Bun.file(process.env.A_FILE ?? ''))",
  slice:
    "return new Response(Bun.file(process.env.A_FILE ?? '').slice(2, 6), { status: 206, headers: { 'content-range': 'bytes 2-5/*' } })",
  nofile: "return new Response(Bun.file('/nowhere/a.txt'), { headers: { 'x-a': '1' } })",
  missing: "return new Response(Bun.file(process.env.A_FILE ?? ''), { status: 404 })",
  copy: "const first = new Response('copy', { headers: { 'x-a': '1' } }); return new Response(first.body, first)",
  one: "return new Response(new Blob(['one']).stream(), { headers: { 'content-type': 'text/x' } })",
  parts: `let at = 0
  return new Response(new ReadableStream({ async pull(c) { await Bun.sleep(1); if (at++ < 5) c.enqueue(bytes('part ' + at)); else c.close() } }))`,
  sized: `let at = 0
  return new Response(new ReadableStream({ async pull(c) { await Bun.sleep(1); if (at++ < 5) c.enqueue(bytes('p')); else c.close() } }), { headers: { 'content-length': '5' } })`,
  cookies: `const headers = new Headers({ 'x-latin': 'caf\\u00e9', 'x-empty': '' })
  headers.append('set-cookie', 'a=1; Path=/'); headers.append('set-cookie', 'b=2; Path=/')
  return new Response('cookies', { headers })`,
  none: "return new Response(null, { status: 204, headers: { 'x-a': '1' } })",
  reset: 'return new Response(null, { status: 205 })',
  same: `return new Response(null, { status: 304, headers: { etag: '"a"' } })`,
  own: "return new Response('odd', { status: 299 })",
  long: "return new Response('\\u00e9'.repeat(n))",
  json: "return Response.json({ url: request.url, a: '\\u{1f600}' })",
}

const FILES = {
  ...Object.fromEntries(
    Object.entries(MADE).map(([name, body]) => [`src/routes/made/${name}/+server.ts`, route(body)]),
  ),
  'src/routes/echo/+server.ts': `${route(
    `const body = await request.bytes()
  return Response.json([request.method, request.url.slice(url.origin.length), body.length, Bun.hash(body).toString(), [...request.headers].filter(([name]) => !/^(?:host|connection|content-length)$/.test(name))])`,
    'POST',
  )}export { POST as PUT, POST as DELETE }\n`,
  'src/routes/slow/+server.ts': route(
    'await Bun.sleep(n); return new Response(String(process.pid))',
  ),
  'src/routes/stream/+server.ts': `const seen = { made: 0, left: 0 }
${route(`if (url.searchParams.has('seen')) return Response.json(seen)
  seen.made = 0
  request.signal.addEventListener('abort', () => { seen.left++ })
  let at = 0
  return new Response(new ReadableStream({
    pull(c) { if (at++ >= n) return c.close(); seen.made += 65536; c.enqueue(new Uint8Array(65536).fill(at)) },
  }))`)}`,
  'src/routes/events/+server.ts': `const seen = { left: 0 }
${route(`if (url.searchParams.has('seen')) return Response.json(seen)
  request.signal.addEventListener('abort', () => { seen.left++ })
  return new Response(new ReadableStream({ async start(c) { for (let i = 0; i < n; i++) { c.enqueue(bytes('data: ' + i + '\\n\\n')); await Bun.sleep(20) } } }), { headers: { 'content-type': 'text/event-stream' } })`)}`,
  'src/routes/breaks/+server.ts': route(
    "let at = 0; return new Response(new ReadableStream({ async pull(c) { await Bun.sleep(5); if (at++ < 3) c.enqueue(bytes('x')); else c.error(new Error('broke')) } }))",
  ),
  'src/routes/compiled/+server.ts': "export const GET = () => new Response('compiled')\n",
}

/** The processes of the server that `build` has, by what they are. */
function processesOf(build: string): { program: number[]; javascript: number[] } {
  const program: number[] = []
  const javascript: number[] = []
  for (const pid of readdirSync('/proc').map(Number).filter(Boolean))
    try {
      const line = readFileSync(`/proc/${pid}/cmdline`, 'utf8')
      if (!line.includes(build)) continue
      if (line.startsWith(`${build}/server/app`)) program.push(pid)
      else if (readFileSync(`/proc/${pid}/environ`, 'utf8').includes('FYRQO_BEHIND_SOCKET='))
        javascript.push(pid)
    } catch {
      // It has ended.
    }
  return { program, javascript }
}

const until = async (holds: () => boolean | Promise<boolean>, ms = 10_000): Promise<void> => {
  const end = Date.now() + ms
  while (!(await holds())) {
    if (Date.now() > end) throw new Error('It did not come to that')
    await Bun.sleep(20)
  }
}

describe.skipIf(!hasDuoryn)('requests that no process waits for', () => {
  let app: ReturnType<typeof bothServers>
  let both: Both
  beforeAll(async () => {
    app = bothServers('duoryn-lanes', FILES)
    both = await app.serve('lanes', '', {
      FYRQO_WORKERS: '2',
      A_FILE: import.meta.path,
    })
  }, 600_000)
  afterAll(() => app?.end())

  const seen = async (path: string): Promise<{ made: number; left: number }[]> => {
    // One of the two processes has it.
    const all = await Promise.all(
      Array.from({ length: 12 }, async () => (await fetch(`${both.duo}${path}?seen`)).json()),
    )
    return all
  }

  for (const name of Object.keys(MADE))
    test(`an answer of the kind ${name}`, async () => {
      const sizes = name === 'long' ? [1, 32_767, 32_768, 32_769, 500_000] : [1]
      for (const n of sizes)
        for (const init of [
          {},
          { headers: { range: 'bytes=1-2' } },
          { headers: { range: 'bytes=5-' } },
          { headers: { range: 'bytes=9999-' } },
          { headers: { range: 'bytes=1-2', 'if-range': '"x"' } },
          { method: 'HEAD' },
        ]) {
          const path = `/made/${name}?n=${n}`
          expect({ init, ...(await got(both.duo, path, init)) }).toEqual({
            init,
            ...(await got(both.alone, path, init)),
          })
        }
    })

  test('a request comes as it was sent, whatever size its body has', async () => {
    for (const method of ['POST', 'PUT', 'DELETE'])
      for (const size of [0, 1, 1000, 65_535, 65_536, 65_537, 900_000]) {
        const body = new Uint8Array(size).map((_, i) => (i * 31) % 251)
        const headers = { 'content-type': 'application/octet-stream', 'x-odd': ' a  b ', 'x-e': '' }
        const init = { method, body, headers }
        const path = '/echo?a=%20b+c&d=\'"<>&&=/../%zz'
        expect(await got(both.duo, path, init)).toEqual(await got(both.alone, path, init))
      }
  })

  test('many wait at once without a process for each', async () => {
    const { program } = processesOf(both.build)
    const asked = Array.from({ length: 400 }, () => fetch(`${both.duo}/slow?n=1500`))
    await Bun.sleep(800)
    // A compiled answer goes out beside them.
    expect(await (await fetch(`${both.duo}/compiled`)).text()).toBe('compiled')
    expect(processesOf(both.build).program.length).toBeLessThan(program.length + 20)
    for (const answer of await Promise.all(asked)) expect(answer.status).toBe(200)
  })

  test('a body comes whole, and no faster than its visitor reads', async () => {
    const whole = await (await fetch(`${both.duo}/stream?n=300`)).bytes()
    expect(whole).toHaveLength(300 * 65_536)
    expect(whole.at(-1)).toBe(300 % 256)
    const slow = connect(Number(new URL(both.duo).port), '127.0.0.1')
    slow.write('GET /stream?n=3000 HTTP/1.1\r\nhost: a.test\r\n\r\n')
    slow.pause()
    await Bun.sleep(1500)
    // What the system keeps for the socket is some megabytes. All of it would be 196.
    const made = Math.max(...(await seen('/stream')).map((one) => one.made))
    expect(made).toBeLessThan(40_000_000)
    slow.destroy()
    await until(async () => (await seen('/stream')).some(({ left }) => left > 0))
  })

  test('events come one by one, and a visitor who leaves is told to the app', async () => {
    const gone = new AbortController()
    const answer = await fetch(`${both.duo}/events?n=500`, { signal: gone.signal })
    const reader = answer.body?.getReader()
    const first = await reader?.read()
    expect(new TextDecoder().decode(first?.value)).toStartWith('data: 0\n\n')
    gone.abort()
    await until(async () => (await seen('/events')).some(({ left }) => left > 0))
  })

  test('a visitor who leaves before the answer is told to the app', async () => {
    const before = processesOf(both.build).program.length
    await Promise.all(
      Array.from({ length: 50 }, () =>
        fetch(`${both.duo}/slow?n=3000`, { signal: AbortSignal.timeout(300) }).catch(() => {}),
      ),
    )
    expect((await fetch(`${both.duo}/slow`)).status).toBe(200)
    expect(processesOf(both.build).program.length).toBeLessThan(before + 20)
  })

  test('an answer that breaks is not taken for a whole one', async () => {
    const read = async (url: string) => {
      const answer = await fetch(`${url}/breaks`)
      return answer.text().then(
        () => 'whole',
        () => 'broken',
      )
    }
    expect(await read(both.alone)).toBe('broken')
    expect(await read(both.duo)).toBe('broken')
  })

  test('who waits for a process that ends learns it at once, and the others get their answers', async () => {
    for (let round = 0; round < 3; round++) {
      const asked = Array.from({ length: 40 }, async () => {
        const answer = await fetch(`${both.duo}/slow?n=1000`)
        return { status: answer.status, by: await answer.text() }
      })
      await Bun.sleep(300)
      const [victim = 0] = processesOf(both.build).javascript
      process.kill(victim, 'SIGKILL')
      const answers = await Promise.all(asked)
      const lost = answers.filter(({ status }) => status === 502)
      expect(answers.filter(({ status }) => status === 200).length + lost.length).toBe(40)
      expect(lost.length).toBeGreaterThan(0)
      expect(lost.length).toBeLessThan(40)
      // The next ones find a process that runs, at each moment.
      for (let i = 0; i < 20; i++) expect((await fetch(`${both.duo}/slow`)).status).toBe(200)
      await until(async () => {
        const by = await Promise.all(
          Array.from({ length: 16 }, async () => (await fetch(`${both.duo}/slow?n=20`)).text()),
        )
        return new Set(by).size === 2
      })
    }
  }, 60_000)

  test('a process of the program that ends keeps nobody waiting for long', async () => {
    for (const pid of processesOf(both.build).program.slice(1)) {
      const asked = Array.from({ length: 10 }, () =>
        fetch(`${both.duo}/slow?n=200`, { signal: AbortSignal.timeout(8000) }).then(
          (answer) => answer.status,
          (error: unknown) => (error instanceof Error ? error.name : ''),
        ),
      )
      await Bun.sleep(50)
      try {
        process.kill(pid, 'SIGKILL')
      } catch {
        // It stood in for another one and has left.
      }
      expect(await Promise.all(asked)).not.toContain('TimeoutError')
      await until(async () => {
        const answer = await fetch(`${both.duo}/slow`).catch(() => undefined)
        return answer?.status === 200
      })
    }
  }, 120_000)
})

test.skipIf(!hasDuoryn)(
  'a server that stops still sends what it was asked for',
  async () => {
    const app = bothServers('duoryn-lanes-stop', FILES)
    try {
      const both = await app.serve('stop', '', { FYRQO_WORKERS: '2' })
      const asked = Array.from({ length: 30 }, () => fetch(`${both.duo}/slow?n=1500`))
      const long = fetch(`${both.duo}/stream?n=50`).then((answer) => answer.bytes())
      await Bun.sleep(400)
      const ended = app.end()
      for (const answer of await Promise.all(asked)) expect(answer.status).toBe(200)
      expect(await long).toHaveLength(50 * 65_536)
      await ended
    } finally {
      await app.end()
    }
  },
  300_000,
)
