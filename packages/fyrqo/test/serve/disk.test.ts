/**
 * A slow disk must not hold up other requests: after a few late files the next ones are read off the event loop, and some
 * seconds later one is tried at once again. Both ways give the same answers. No test here waits: they have a clock.
 */
import { afterAll, describe, expect, test } from 'bun:test'
import {
  mkdtempSync,
  readdirSync,
  readlinkSync,
  renameSync,
  rmSync,
  truncateSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  DISK_LATE_FILES,
  DISK_LATE_MS,
  DISK_LATE_PAUSE,
  DISK_LATE_WITHIN,
} from '../../src/config/defaults/hosts.ts'
import { type Files, filesBy, type OpenFile } from '../../src/serve/files.ts'
import { withBunFile } from '../../src/serve/hosts/bun.ts'
import { createServer } from '../../src/serve/index.ts'
import { answerFile } from '../../src/serve/static.ts'

const dir = mkdtempSync(join(tmpdir(), 'fyrqo-disk-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const DATE = 1_600_000_000
function write(name: string, text: string, date = DATE): string {
  const path = join(dir, name)
  writeFileSync(`${path}.next`, text)
  utimesSync(`${path}.next`, date, date)
  renameSync(`${path}.next`, path)
  return path
}
const SMALL = 'fyrqo'.repeat(400)
const LARGE = '0123456789'.repeat(20_000)
const small = write('small.txt', SMALL)
write('large.txt', LARGE)
write('empty.txt', '')

/** The files of `dir` that this process has open. */
const open = (): string[] =>
  readdirSync('/proc/self/fd').flatMap((fd) => {
    try {
      const file = readlinkSync(`/proc/self/fd/${fd}`)
      return file.startsWith(dir) ? [file] : []
    } catch {
      return []
    }
  })
const allClosed = async (): Promise<string[]> => {
  for (let i = 0; i < 200 && open().length > 0; i++) await Bun.sleep(5)
  return open()
}

/** A disk that takes `ms` for each step that somebody waits for. */
class Clocked {
  ms = 0
  at = 1_000_000
  /** Opened at once, or off the event loop. */
  ways = ''
  readonly files: Files
  constructor() {
    const files = filesBy(() => {
      this.at += this.ms
      return this.at
    })
    this.files = {
      ...files,
      open: (path) => {
        const file = files.open(path)
        this.ways += file instanceof Promise ? 'L' : 'N'
        return file
      },
    }
  }

  /** Opens and reads so many files. */
  async read(count: number, path = small): Promise<string> {
    this.ways = ''
    for (let i = 0; i < count; i++) {
      const file = await this.files.open(path)
      if (file) expect(await new Response(await file.body(0, 4)).text()).toBe('fyrqo')
    }
    return this.ways
  }
}
const slow = async (): Promise<Clocked> => {
  const disk = new Clocked()
  disk.ms = DISK_LATE_MS * 5
  await disk.read(2)
  // It stays so for the test.
  disk.ms = 0
  return disk
}

describe('which way', () => {
  test('late files in a row make the disk a slow one, and one that is in time again a fast one', async () => {
    const disk = new Clocked()
    expect(await disk.read(5)).toBe('NNNNN')
    disk.ms = DISK_LATE_MS * 5
    expect(await disk.read(6)).toBe('NNLLLL')
    // Both of the first two were late twice: as they were opened, and as they were read.
    // Still slow after the pause: one file is tried, and holds up the others once.
    disk.at += DISK_LATE_PAUSE
    expect(await disk.read(4)).toBe('NLLL')
    disk.at += DISK_LATE_PAUSE
    disk.ms = 0
    expect(await disk.read(5)).toBe('NNNNN')
  })

  test('a late one now and then says nothing: the process had to wait for its processor', async () => {
    const disk = new Clocked()
    let ways = ''
    for (let i = 0; i < 10; i++) {
      disk.ms = DISK_LATE_MS * 5
      ways += await disk.read(1)
      disk.ms = 0
      ways += await disk.read(DISK_LATE_WITHIN)
    }
    expect(ways).toBe('N'.repeat(10 * (1 + DISK_LATE_WITHIN)))
  })

  test('a large file that is late once still goes out as one of Bun, with its length', async () => {
    const disk = new Clocked()
    const ask = async (): Promise<boolean> => {
      const answer = await answerFile(new Request('http://a/large.txt'), { dir }, disk.files)
      const sent = answer && withBunFile(answer)
      await sent?.body?.cancel()
      return sent !== answer
    }
    disk.ms = DISK_LATE_MS * 5
    expect(await ask()).toBe(true)
    disk.ms = 0
    expect(await ask()).toBe(true)
    // From a disk that is known to be slow it is a stream: Bun would read it on the event loop.
    disk.ms = DISK_LATE_MS * 5
    await disk.read(DISK_LATE_FILES)
    expect(await ask()).toBe(false)
  })

  test('files that are not there hold up the others as well, and so do large ones', async () => {
    for (const path of [join(dir, 'none.txt'), join(dir, 'large.txt')]) {
      const disk = new Clocked()
      disk.ms = DISK_LATE_MS * 5
      for (let i = 0; i < 4; i++) (await disk.files.open(path))?.close()
      expect(disk.ways).toBe('NNNL')
    }
  })
})

describe('both ways give the same', () => {
  const tag = (path: string): Promise<string> =>
    Promise.resolve(
      answerFile(
        new Request(`http://a/${path}`),
        { dir },
        filesBy(() => 0),
      ),
    ).then(async (answer) => {
      await answer?.body?.cancel()
      return answer?.headers.get('etag') ?? ''
    })
  const said = async (request: Request, files: Files) => {
    const answer = await answerFile(request, { dir }, files)
    return answer && [answer.status, [...answer.headers].sort(), await answer.text()]
  }

  test.each(['small.txt', 'large.txt', 'empty.txt', 'none.txt'])('%s', async (name) => {
    const [fast, late] = [new Clocked(), await slow()]
    late.ways = ''
    const dated = new Date(DATE * 1000).toUTCString()
    const asks: RequestInit[] = [
      {},
      { method: 'HEAD' },
      { headers: { range: 'bytes=3-8' } },
      { headers: { range: 'bytes=5-' } },
      { headers: { range: 'bytes=-7' } },
      { headers: { range: 'bytes=99999999-' } },
      { headers: { range: 'bytes=0-1', 'if-range': '"another"' } },
      { headers: { 'if-none-match': await tag(name) } },
      { headers: { 'if-none-match': '"another"' } },
      { headers: { 'if-modified-since': dated } },
      { headers: { 'if-modified-since': new Date(0).toUTCString() } },
    ]
    for (const init of asks) {
      const request = () => new Request(`http://a/${name}`, init)
      const answer = await said(request(), late.files)
      expect(answer).toEqual(await said(request(), fast.files))
      if (name === 'none.txt') expect(answer).toBeNull()
    }
    expect(late.ways).toMatch(/^L+$/)
    expect(fast.ways).toMatch(/^N+$/)
    if (process.platform === 'linux') expect(await allClosed()).toEqual([])
  })

  test('a file that is replaced between its date and its bytes', async () => {
    for (const disk of [new Clocked(), await slow()]) {
      write('changes.txt', 'the first one')
      const files: Files = {
        ...disk.files,
        async stat(path) {
          const info = await disk.files.stat(path)
          write('changes.txt', 'another', DATE + 60)
          return info
        },
      }
      const request = new Request('http://a/changes.txt', { headers: { 'if-none-match': '"x"' } })
      const answer = await answerFile(request, { dir }, files)
      expect(answer?.headers.get('content-length')).toBe('7')
      expect(answer?.headers.get('last-modified')).toBe(new Date((DATE + 60) * 1000).toUTCString())
      expect(await answer?.text()).toBe('another')
    }
  })

  test('a file that becomes shorter is an error, and no answer with another length than it says', async () => {
    for (const disk of [new Clocked(), await slow()]) {
      const cut = (file: OpenFile | null): OpenFile | null => {
        truncateSync(join(dir, 'cut.txt'), 5)
        return file
      }
      const files: Files = {
        ...disk.files,
        open(path) {
          const file = disk.files.open(path)
          return file instanceof Promise ? file.then(cut) : cut(file)
        },
      }
      write('cut.txt', SMALL)
      const server = createServer(
        { fetch: () => new Response('the app') },
        { static: { dir }, logs: false },
        { files, host: 'bun' },
      )
      const answer = await server.fetch(new Request('http://a/cut.txt'))
      expect([answer.status, await answer.text()]).toEqual([500, 'Internal Server Error'])
      if (process.platform === 'linux') expect(await allClosed()).toEqual([])
    }
  })
})

describe.skipIf(process.platform !== 'linux')('off the event loop no file stays open', () => {
  test('when the visitor leaves before it is open, before it is read, and in the middle', async () => {
    const { files } = await slow()
    const server = Bun.serve({
      port: 0,
      async fetch(request) {
        const answer = await answerFile(request, { dir }, files)
        return answer ? withBunFile(answer) : new Response(null, { status: 404 })
      },
    })
    try {
      for (let i = 0; i < 60; i++) {
        const leaves = new AbortController()
        const url = new URL(i % 3 ? '/large.txt' : '/small.txt', server.url)
        const asked = fetch(url, { signal: leaves.signal }).catch(() => undefined)
        // Some leave at once, some when the head of the answer is there.
        if (i % 2) await (await asked)?.body?.getReader().read()
        else await Bun.sleep(i % 4)
        leaves.abort()
        await asked
      }
      for (const [name, text] of [
        ['small', SMALL],
        ['large', LARGE],
      ])
        expect(await (await fetch(new URL(`/${name}.txt`, server.url))).text()).toBe(text ?? '')
      expect(await allClosed()).toEqual([])
    } finally {
      await server.stop(true)
    }
  })

  test('when nobody takes its bytes', async () => {
    const { files } = await slow()
    ;(await files.open(small))?.close()
    await (await files.open(small))?.body(0, 9)
    const large = new Response(await (await files.open(join(dir, 'large.txt')))?.body(0, 199_999))
    expect(open()).toHaveLength(1)
    await large.body?.cancel()
    expect(await allClosed()).toEqual([])
  })
})
