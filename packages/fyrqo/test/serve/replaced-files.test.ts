/**
 * A file that another replaces while the server reads it: size, date and bytes of an answer are of one of the two, on
 * every runtime. `crates/fyrqo-server/src/files.rs` has the same test.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { endProcesses, RUNTIMES, serveProcess, until } from './processes.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-replaced-'))
afterAll(() => {
  endProcesses()
  rmSync(dir, { recursive: true, force: true })
})

const FIRST = 1_600_000_000
/** The version `v` of a file: it has a size, a date and a letter of its own. */
const contentOf = (v: number, size: number): string =>
  String.fromCharCode(97 + (v % 26)).repeat(size + (v % 100))

function write(name: string, v: number, size: number): void {
  const next = join(dir, `next-${name}`)
  writeFileSync(next, contentOf(v, size))
  utimesSync(next, FIRST + v, FIRST + v)
  renameSync(next, join(dir, name))
}

/** The files of `dir` that the process has open. */
const openIn = (pid: number): string[] =>
  readdirSync(`/proc/${pid}/fd`).flatMap((fd) => {
    try {
      const file = readlinkSync(`/proc/${pid}/fd/${fd}`)
      return file.startsWith(dir) ? [file] : []
    } catch {
      return []
    }
  })

describe.each([...RUNTIMES])('%s', (runtime) => {
  test.skipIf(process.platform !== 'linux')(
    'no answer leaves its file open',
    async () => {
      write('small.txt', 0, 2000)
      write('large.txt', 0, 300_000)
      write('huge.bin', 0, 20_000_000)
      const code = JSON.stringify(join(import.meta.dir, '../../src/serve/compress.ts'))
      const server = await serveProcess(
        runtime,
        `() => new Response('the app', { status: 404 })`,
        { static: { dir, etag: true }, compression: true },
        { code: `compress: (await import(${code})).compressor` },
      )
      const url = (name: string) => `${server.url}/${name}.txt`
      await until(() =>
        fetch(url('small')).then(
          (r) => r.ok,
          () => false,
        ),
      )
      const tag = (await fetch(url('large'))).headers.get('etag') ?? ''
      const statuses = new Set<string>()
      for (let i = 0; i < 300; i++)
        await Promise.all(
          ['small', 'large'].flatMap((name) =>
            [
              {},
              { method: 'HEAD' },
              { headers: { 'if-none-match': tag } },
              { headers: { range: 'bytes=0-99999' } },
              { headers: { range: 'bytes=900000-' } },
              { headers: { 'accept-encoding': 'br' } },
              { headers: { 'accept-encoding': 'identity' } },
            ].map(async (init) => {
              const answer = await fetch(url(name), init)
              statuses.add(`${answer.status} ${answer.headers.get('content-encoding')}`)
              await answer.arrayBuffer()
            }),
          ),
        )
      expect([...statuses].sort()).toContain('200 br')
      for (const status of ['200 null', '206 null', '304 br', '416 null'])
        expect([...statuses]).toContain(status)
      // Visitors who leave in the middle.
      await Promise.all(
        Array.from({ length: 20 }, async () => {
          const leaves = new AbortController()
          const { body } = await fetch(`${server.url}/huge.bin`, { signal: leaves.signal })
          await body?.getReader().read()
          leaves.abort()
        }),
      )
      const none = await until(() => openIn(server.pid).length === 0, 10_000)
      expect(none ? [] : openIn(server.pid)).toEqual([])
      server.signalAll('SIGTERM')
    },
    60_000,
  )

  // The system says 4,096 bytes of this file, and it has some five.
  const FEWER = '/sys/class/net/lo/mtu'
  test.skipIf(!existsSync(FEWER))(
    'a file with fewer bytes than its size is an error, and the next answer is whole',
    async () => {
      symlinkSync(FEWER, join(dir, `${runtime}.txt`))
      write('next.txt', 1, 2000)
      const server = await serveProcess(runtime, `() => new Response('the app', { status: 404 })`, {
        static: { dir },
      })
      const ask = (name: string) => fetch(`${server.url}/${name}.txt`)
      const up = () =>
        ask('next').then(
          (r) => r.ok,
          () => false,
        )
      expect(await until(up)).toBe(true)
      const answer = await ask(runtime)
      expect([answer.status, await answer.text()]).toEqual([500, 'Internal Server Error'])
      expect(await (await ask('next')).text()).toBe(contentOf(1, 2000))
      expect(server.log()).toContain('became shorter')
      server.signalAll('SIGTERM')
    },
    30_000,
  )

  test.each([
    ['small.bin', 10],
    ['large.bin', 300_000],
  ])(
    '%s, replaced all the time, comes in one piece',
    async (name, size) => {
      write(name, 0, size)
      const server = await serveProcess(runtime, `() => new Response('the app', { status: 404 })`, {
        static: { dir, etag: true },
      })
      const url = `${server.url}/${name}`
      const up = () =>
        fetch(url).then(
          (r) => r.ok,
          () => false,
        )
      expect(await until(up)).toBe(true)
      const wrong: string[] = []
      let answers = 0
      let ends = false
      const ask = async (headers: Record<string, string>): Promise<void> => {
        while (!ends) {
          const answer = await fetch(url, { headers }).catch((e) => String(e))
          const text = typeof answer === 'string' ? '' : await answer.text().catch((e) => String(e))
          if (typeof answer === 'string') {
            wrong.push(answer)
            continue
          }
          const v = Date.parse(answer.headers.get('last-modified') ?? '') / 1000 - FIRST
          const whole = contentOf(v, size)
          const wants = answer.status === 206 ? whole.slice(3, 9) : whole
          const tag = answer.headers.get('etag') ?? ''
          const range = answer.headers.get('content-range')
          answers++
          if (
            text !== wants ||
            !tag.startsWith(`W/"${whole.length.toString(36)}-`) ||
            (range !== null && range !== `bytes 3-8/${whole.length}`)
          )
            wrong.push(
              `${answer.status} of ${v}: ${text.length} of ${text[0]}, not ${wants.length} of ${wants[0]}`,
            )
        }
      }
      const asks = [
        ask({}),
        ask({}),
        ask({ range: 'bytes=3-8' }),
        ask({ 'if-none-match': '"none"' }),
        ask({ 'if-modified-since': new Date(0).toUTCString() }),
      ]
      // A slow machine gets the time it needs for enough answers.
      for (let v = 1; v <= 1200 || (answers <= 500 && v <= 20_000); v++) {
        write(name, v, size)
        await Bun.sleep(1)
      }
      ends = true
      await Promise.all(asks)
      server.signalAll('SIGTERM')
      expect(answers).toBeGreaterThan(500)
      expect([wrong.length, wrong.slice(0, 3)]).toEqual([0, []])
    },
    60_000,
  )
})
