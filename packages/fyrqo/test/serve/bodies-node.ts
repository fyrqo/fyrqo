// Runs in real Node: a body over a connection, read whole or piece by piece, whatever becomes of the visitor.
import assert from 'node:assert/strict'
import { connect, type Socket } from 'node:net'
import { serveNode } from '../../src/serve/hosts/node.ts'

/** Reads the body, one way or the other. */
const READS: Record<string, (request: Request) => Promise<string>> = {
  whole: (request) => request.text(),
  stream: async (request) => {
    let text = ''
    const decoder = new TextDecoder()
    if (request.body)
      for await (const piece of request.body) text += decoder.decode(piece, { stream: true })
    return text
  },
}
const LIMIT = 3_000_000
/** What came of reads that no answer tells of. */
type Later = ReturnType<typeof Promise.withResolvers<string>>
const told = new Map<string, Later>()
const heard = (name: string): Later => {
  const there = told.get(name) ?? Promise.withResolvers<string>()
  told.set(name, there)
  return there
}
const named = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e))

const server = await serveNode(
  async (request: Request) => {
    const url = new URL(request.url)
    const read = READS[url.searchParams.get('read') ?? '']
    if (!read) return new Response('no way to read')
    if (url.pathname === '/late') {
      setTimeout(
        () =>
          read(request).then(heard(url.search).resolve, (e) => heard(url.search).resolve(named(e))),
        50,
      )
      return new Response('answered')
    }
    heard(`begun ${url.search}`).resolve('')
    const text = await read(request).catch((e: unknown) => {
      heard(url.search).resolve(`${named(e)}, ${request.signal.aborted}`)
      throw e
    })
    return new Response(`${text.length} ${text.slice(0, 3)} ${text.slice(-3)}`)
  },
  { port: 0, host: '127.0.0.1', reserve: 0, limits: { bodyBytes: LIMIT } },
)
const port = Number(new URL(server.url).port)
const answers: string[] = []

/** A connection, and all that has come over it once `mark` was there so many times. */
function open(): { socket: Socket; until: (mark: string, times?: number) => Promise<string> } {
  const socket = connect(port, '127.0.0.1')
  let got = ''
  socket.setEncoding('utf8').on('error', () => {})
  socket.on('data', (part) => {
    got += part
  })
  const until = async (mark: string, times = 1): Promise<string> => {
    const end = Date.now() + 5000
    while (got.split(mark).length <= times) {
      if (Date.now() > end) throw new Error(`waited for ${mark}: ${got}`)
      await new Promise((next) => setTimeout(next, 5))
    }
    return got
  }
  return { socket, until }
}
const head = (path: string, length: number | 'chunked'): string =>
  `POST ${path} HTTP/1.1\r\nhost: a.test\r\n${length === 'chunked' ? 'transfer-encoding: chunked' : `content-length: ${length}`}\r\n\r\n`
const pause = (): Promise<void> => new Promise((next) => setTimeout(next, 20))

try {
  for (const read of Object.keys(READS)) {
    const path = `/now?read=${read}`
    const { socket, until } = open()
    // In pieces that part a letter, and another request behind it on the same connection.
    const text = Buffer.from('aéb')
    socket.write(head(path, text.length))
    for (const byte of text) {
      await pause()
      socket.write(Uint8Array.of(byte))
    }
    await until('3 aéb aéb')
    socket.write(head(path, 0))
    await until('\r\n\r\n0  ')
    // Larger than what is on its way at once, and one that does not say how long it is.
    const large = `abc${'x'.repeat(2_000_000)}xyz`
    socket.write(head(path, large.length) + large)
    await until('2000006 abc xyz')
    const chunk = `${large.length.toString(16)}\r\n${large}\r\n`
    socket.write(`${head(path, 'chunked')}3\r\nabc\r\n0\r\n\r\n`)
    await until('3 abc abc')
    socket.write(`${head(path, 'chunked')}${chunk}0\r\n\r\n`)
    await until('2000006 abc xyz', 2)
    // More than the limit, said and not said.
    socket.write(`${head(path, 'chunked')}${chunk}${chunk}0\r\n\r\n`)
    answers.push(/HTTP\/1.1 413/.exec(await until('HTTP/1.1 413'))?.[0] ?? '')
    socket.destroy()

    // The visitor leaves in the middle.
    const leaving = open()
    leaving.socket.write(`${head(`${path}&left`, 100)}abc`)
    await heard(`begun ?read=${read}&left`).promise
    await pause()
    leaving.socket.destroy()
    answers.push(await heard(`?read=${read}&left`).promise)

    // Nobody waits for a body that the app asks for after its answer, whether it was there or not.
    for (const [name, sent] of [
      ['there', 'abc'],
      ['half', 'a'],
    ] as const) {
      const late = open()
      late.socket.write(head(`/late?read=${read}&${name}`, 3) + sent)
      await late.until('answered')
      answers.push(await heard(`?read=${read}&${name}`).promise)
      late.socket.destroy()
    }
  }
  const half = answers.length / 2
  assert.deepEqual(answers.slice(0, half), answers.slice(half))
  assert.match(answers[1] ?? '', /^AbortError: .*, true$/)
  for (const late of answers.slice(2, half)) assert.match(late, /was dropped after the answer/)
} finally {
  await server.stop()
}
