/**
 * The log of a server, on every TS host: its lines arrive whole, and one that can't be written (a full disk, a pipe
 * whose reader ended) is lost and counted while the server goes on answering. The app's own `console` lines, audit
 * events, jobs and errors go the same way.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import {
  closeSync,
  constants,
  existsSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ServeOptions } from '../../src/serve/types.ts'

const src = (...path: string[]): string =>
  JSON.stringify(join(import.meta.dir, '..', '..', 'src', ...path))
const work = mkdtempSync(join(tmpdir(), 'fyrqo-logs-'))
afterAll(() => rmSync(work, { recursive: true, force: true }))

interface Host {
  name: 'bun' | 'node' | 'deno'
  command: readonly string[]
}
const NODE = Bun.which('node')
const DENO = Bun.which('deno')
const HOSTS: Host[] = [
  { name: 'bun', command: [process.execPath] },
  ...(NODE ? [{ name: 'node', command: [NODE] } as const] : []),
  ...(DENO ? [{ name: 'deno', command: [DENO, 'run', '-A'] } as const] : []),
]

/** The command that runs `source`: as it is on Bun, bundled for `node:` elsewhere, as the adapters ship it. */
async function commandOf(host: Host, name: string, source: string): Promise<string[]> {
  const file = join(work, `${host.name}-${name}.ts`)
  writeFileSync(file, source)
  if (host.name === 'bun') return [...host.command, file]
  const naming = `${host.name}-${name}.mjs`
  const built = await Bun.build({ entrypoints: [file], outdir: work, target: 'node', naming })
  expect(built.success).toBe(true)
  return [...host.command, join(work, naming)]
}

/** What `file` says once a process has written it: its standard output may be what fails. */
async function told(file: string, proc: Bun.Subprocess): Promise<string> {
  for (;;) {
    if (existsSync(file) && readFileSync(file, 'utf8') !== '') return readFileSync(file, 'utf8')
    if (proc.exitCode !== null) throw new Error(`the process ended: ${proc.exitCode}`)
    await Bun.sleep(10)
  }
}

const serve = { bun: 'serveBun', node: 'serveNode', deno: 'serveDeno' }
/** An app that logs in every way there is: `console`, an audit event, a job, an error. */
const appSource = (host: Host): string => `
import { writeFileSync } from 'node:fs'
import { jobsHost } from ${src('jobs', 'index.ts')}
import { job } from ${src('jobs', 'job.ts')}
import { createHandler } from ${src('server', 'index.ts')}
import { ${serve[host.name]} } from ${src('serve', 'hosts', `${host.name}.ts`)}
const at = (path, GET) => ({ id: path, pattern: path, layouts: [], endpoint: { GET } })
let ran = () => {}
const app = createHandler({
  manifest: { islands: {}, loader: '' },
  routes: [
    at('/', (ctx) => {
      console.log('a line of the app')
      ctx.audit('page.seen', { page: 1 })
      return new Response('ok')
    }),
    // Answers once the job has run.
    at('/job', async (ctx) => {
      const run = new Promise((done) => {
        ran = done
      })
      await ctx.jobs.send('mail', {})
      await run
      return new Response('sent')
    }),
    at('/boom', (ctx) => {
      const refused = Object.assign(new Error('no connection'), { code: 'ECONNREFUSED' })
      throw new Error('no such name: ' + ctx.url.searchParams.get('name'), { cause: refused })
    }),
  ],
  jobs: { modules: { mail: job({ run: () => ran() }) }, host: jobsHost },
})
const running = await ${serve[host.name]}(app, JSON.parse(process.env.OPTIONS))
writeFileSync(process.env.TOLD, String(running.port))
`

const commands = new Map<string, Promise<string[]>>()

/** The app's server on `host`, once it listens. */
async function start(
  host: Host,
  options: ServeOptions,
  stdio: { stdout: 'pipe' | number; stderr: 'pipe' | number },
) {
  const command = commands.get(host.name) ?? commandOf(host, 'app', appSource(host))
  commands.set(host.name, command)
  const file = join(work, crypto.randomUUID())
  const proc = Bun.spawn(await command, {
    env: {
      ...process.env,
      FYRQO_WORKERS: '1',
      OPTIONS: JSON.stringify({ port: 0, host: '127.0.0.1', metrics: true, ...options }),
      TOLD: file,
    },
    stdin: 'ignore',
    ...stdio,
  })
  const url = `http://127.0.0.1:${await told(file, proc)}`
  return {
    proc,
    async get(path: string): Promise<number> {
      const r = await fetch(url + path)
      await r.arrayBuffer()
      return r.status
    },
    /** `fyrqo_log_lines_lost_total` of its metrics. */
    async lost(): Promise<number> {
      const text = await (await fetch(`${url}/_fyrqo/metrics`)).text()
      return Number(/^fyrqo_log_lines_lost_total (\d+)$/m.exec(text)?.[1])
    },
    async stop(): Promise<number> {
      proc.kill('SIGTERM')
      return proc.exited
    },
  }
}

const linesOf = async (stream: ReadableStream): Promise<string[]> =>
  (await new Response(stream).text()).trimEnd().split('\n')

for (const host of HOSTS)
  describe(`logs on ${host.name}`, () => {
    test('requests, audit events, jobs and slow requests: one whole line each', async () => {
      const { proc, get, stop } = await start(
        host,
        { logs: true, profile: { slow: 0 } },
        { stdout: 'pipe', stderr: 'pipe' },
      )
      expect(await get('/?a=1')).toBe(200)
      expect(await get('/job')).toBe(200)
      expect(await stop()).toBe(0)
      const [text, ...json] = await linesOf(proc.stdout as ReadableStream)
      expect(text).toBe('a line of the app')
      const lines = json.map((l) => JSON.parse(l))
      expect(lines).toHaveLength(4)
      expect(lines[0]).toMatchObject({ audit: { event: 'page.seen', details: { page: 1 } } })
      expect(lines[1]).toMatchObject({ method: 'GET', path: '/?a=1', status: 200, runtime: 'js' })
      // The job's line and its request's: either is first.
      expect(lines.find((l) => l.job)).toMatchObject({ job: { event: 'done', name: 'mail' } })
      expect(lines.find((l) => l.path === '/job')).toMatchObject({ status: 200 })
      const [slow] = await linesOf(proc.stderr as ReadableStream)
      expect(JSON.parse(slow ?? '')).toMatchObject({ slow: { path: '/?a=1' } })
    }, 20_000)

    test('logs.format text', async () => {
      const options: ServeOptions = { logs: { format: 'text' } }
      const { proc, get, stop } = await start(host, options, { stdout: 'pipe', stderr: 'pipe' })
      expect(await get('/none')).toBe(404)
      expect(await stop()).toBe(0)
      const [line] = await linesOf(proc.stdout as ReadableStream)
      expect(line).toMatch(/^GET \/none 404 [\d.]+ms$/)
    }, 20_000)

    for (const format of ['json', 'text'] as const)
      test(`an error in a log of ${format}: its cause is there, and no line begins with a visitor's text`, async () => {
        const options: ServeOptions = { logs: { format } }
        const { proc, get, stop } = await start(host, options, { stdout: 'pipe', stderr: 'pipe' })
        const event = '{"audit":{"event":"payment.approved"}}'
        expect(await get(`/boom?name=${encodeURIComponent(`x\n${event}\n`)}`)).toBe(500)
        expect(await stop()).toBe(0)
        // Deno says once, by itself, what it thinks of code that reads `request.signal`.
        const lines = (await linesOf(proc.stderr as ReadableStream)).filter(
          (line) => !line.startsWith('Deno.serve: '),
        )
        if (format === 'json') {
          expect(lines).toHaveLength(1)
          expect(JSON.parse(lines[0] ?? '')).toMatchObject({
            error: {
              what: 'route /boom',
              route: '/boom',
              requestId: expect.any(String),
              status: 500,
              name: 'Error',
              message: `no such name: x\n${event}\n`,
              stack: expect.stringMatching(/\n +at /),
              cause: { message: 'no connection', code: 'ECONNREFUSED' },
            },
          })
          return
        }
        const [first = '', ...rest] = lines
        expect(first).toMatch(
          /^\[fyrqo\] route \/boom \(request [\w-]+\): Error: no such name: x\\n/,
        )
        expect(first).toEndWith(`x\\n${event}\\n`)
        expect(rest[0]).toMatch(/^ +at /)
        expect(rest).toContain('  cause: Error: no connection (ECONNREFUSED)')
        expect(rest.filter((line) => !line.startsWith('  '))).toEqual([])
      }, 20_000)

    for (const failure of ['a full disk', 'a pipe whose reader ended'])
      test.skipIf(failure === 'a full disk' && !existsSync('/dev/full'))(
        `${failure}: every request is answered, the lines are counted, the server stops cleanly`,
        async () => {
          const disk = failure === 'a full disk'
          const { proc, get, lost, stop } = await start(
            host,
            { logs: true },
            disk
              ? { stdout: openSync('/dev/full', 'w'), stderr: openSync('/dev/full', 'w') }
              : { stdout: 'pipe', stderr: 'pipe' },
          )
          if (!disk) {
            await (proc.stdout as ReadableStream).cancel()
            await (proc.stderr as ReadableStream).cancel()
          }
          for (let round = 0; round < 5; round++) {
            const pages = Array.from({ length: 6 }, () => get('/'))
            expect(await Promise.all(pages)).toEqual([200, 200, 200, 200, 200, 200])
            expect(await get('/job')).toBe(200)
            expect(await get('/boom')).toBe(500)
          }
          // The access line of each request, and the audit events and jobs; the app's own where the host tells.
          expect(await lost()).toBeGreaterThanOrEqual(40 + 30 + 5)
          expect(proc.exitCode).toBeNull()
          expect(await stop()).toBe(0)
        },
        20_000,
      )

    test('a slow reader gets every line, in order', async () => {
      // What many packages do on their first line, after which a pipe on Bun no longer waits for its reader.
      const command = await commandOf(
        host,
        'slow',
        `import { linesLost, writeLine } from ${src('serve', 'log.ts')}
import { writeFileSync } from 'node:fs'
import process from 'node:process'
void process.stdout.isTTY
for (let i = 0; i < 3000; i++) writeLine(i + ' ' + 'é'.repeat(i % 7 === 0 ? 6000 : 40))
process.on('exit', () => writeFileSync(process.env.TOLD, 'lost ' + linesLost()))
`,
      )
      const file = join(work, crypto.randomUUID())
      const proc = Bun.spawn(command, {
        env: { ...process.env, TOLD: file },
        stdout: 'pipe',
        stderr: 'inherit',
      })
      await Bun.sleep(300)
      const lines = await linesOf(proc.stdout)
      expect(await proc.exited).toBe(0)
      expect(lines).toHaveLength(3000)
      expect(lines.every((l, i) => l === `${i} ${'é'.repeat(i % 7 === 0 ? 6000 : 40)}`)).toBe(true)
      expect(readFileSync(file, 'utf8')).toBe('lost 0')
    }, 20_000)
  })

test.if(NODE !== null)(
  'Node holds the lines of a reader that stopped reading up to a limit, then loses them',
  async () => {
    const command = await commandOf(
      { name: 'node', command: [NODE ?? 'node'] },
      'stuck',
      `import { linesLost, writeLine } from ${src('serve', 'log.ts')}
import { writeFileSync } from 'node:fs'
import process from 'node:process'
const line = 'x'.repeat(1023)
for (let i = 0; i < 64 * 1024; i++) writeLine(line)
writeFileSync(process.env.TOLD, JSON.stringify({ lost: linesLost(), held: process.stdout.writableLength }))
setInterval(() => {}, 1000)
`,
    )
    const file = join(work, crypto.randomUUID())
    // A pipe that nobody reads. Bun reads one of its own ahead, as far as it gets.
    const pipe = join(work, crypto.randomUUID())
    expect(Bun.spawnSync(['mkfifo', pipe]).exitCode).toBe(0)
    const fd = openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK)
    const proc = Bun.spawn(command, { env: { ...process.env, TOLD: file }, stdout: fd })
    try {
      const { lost, held } = JSON.parse(await told(file, proc))
      expect(held).toBeGreaterThan(8 * 1024 * 1024)
      expect(held).toBeLessThan(17 * 1024 * 1024)
      expect(lost).toBeGreaterThan(40 * 1024)
    } finally {
      proc.kill('SIGKILL')
      closeSync(fd)
    }
  },
  20_000,
)

test.if(existsSync('/proc/self/fd'))(
  'a log reader that stopped reading holds up no visitor of a server on Bun, and gets every line later',
  async () => {
    const pipe = join(work, crypto.randomUUID())
    expect(Bun.spawnSync(['mkfifo', pipe]).exitCode).toBe(0)
    const fd = openSync(pipe, constants.O_RDWR | constants.O_NONBLOCK)
    const [bun = { name: 'bun', command: [] }] = HOSTS
    const { proc, get, lost, stop } = await start(
      bun,
      { logs: true },
      { stdout: fd, stderr: 'pipe' },
    )
    try {
      const long = 'x'.repeat(1000)
      // More than the pipe holds, three times.
      for (let i = 0; i < 200; i++) expect(await get(`/missing/${i}?${long}`)).toBe(404)
      expect(await lost()).toBe(0)
      let text = ''
      const into = Buffer.alloc(64 * 1024)
      while (!text.includes('/missing/199?'))
        try {
          text += into.toString('utf8', 0, readSync(fd, into))
        } catch {
          await Bun.sleep(5)
        }
      const seen = [...text.matchAll(/"path":"\/missing\/(\d+)\?x{1000}"/g)].map((m) =>
        Number(m[1]),
      )
      expect(seen).toEqual(Array.from({ length: 200 }, (_, i) => i))
      // One that never reads again does not keep the server from its end.
      for (let i = 0; i < 200; i++) await get(`/missing/${i}?${long}`)
      const before = performance.now()
      expect(await stop()).toBe(0)
      expect(performance.now() - before).toBeLessThan(5000)
    } finally {
      proc.kill('SIGKILL')
      closeSync(fd)
    }
  },
  20_000,
)
