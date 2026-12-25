/** Methods that no app is asked for. `security.rs` has the same cases for the Rust server. */
import { afterAll, describe, expect, test } from 'bun:test'
import { connect } from 'node:net'
import { endProcesses, RUNTIMES, type Runtime, serveProcess, until } from './processes.ts'

afterAll(endProcesses)

/** The status of one request, and whether the app answered it. */
const ask = (port: number, method: string, ...lines: string[]) =>
  new Promise<string>((resolve, reject) => {
    let answer = ''
    const head = [`${method} /page HTTP/1.1`, 'Host: ok.test', 'Connection: close', ...lines]
    const socket = connect(port, '127.0.0.1', () => socket.write(`${head.join('\r\n')}\r\n\r\n`))
    socket.on('data', (d) => {
      answer += d
    })
    socket.on('error', reject)
    socket.on('close', () => {
      resolve(`${answer.split(' ')[1]}${answer.includes('the app') ? ' by the app' : ''}`)
    })
  })

/** Bun 1.4 closes the connection without an answer. */
const BUN_ANSWERS = Bun.semver.satisfies(Bun.version, '>=1.5.0')

/** What the runtime's own parser says of a method that it does not know. Deno's knows none, and asks the server. */
const UNKNOWN: Record<Runtime, { get: string; TRACK: string; FOO: string }> = {
  bun: BUN_ANSWERS
    ? { get: '501', TRACK: '501', FOO: '501' }
    : { get: 'undefined', TRACK: 'undefined', FOO: 'undefined' },
  node: { get: '400', TRACK: '400', FOO: '400' },
  deno: { get: '501', TRACK: '405', FOO: '200 by the app' },
}

describe.each([...RUNTIMES])('on %s', (runtime) => {
  test('TRACE is a 405, and neither it nor `get` a 500 behind a proxy', async () => {
    const app = "() => new Response('the app')"
    const { port, url, log } = await serveProcess(runtime, app, { trustProxy: 1 })
    expect(
      await until(() =>
        fetch(url).then(
          (r) => r.ok,
          () => false,
        ),
      ),
    ).toBe(true)
    // The address is another one than the request's: the server makes the request again for the app.
    for (const lines of [[], ['X-Forwarded-Proto: https']]) {
      expect(await ask(port, 'TRACE', ...lines)).toBe('405')
      expect(await ask(port, 'PROPFIND', ...lines)).toBe('200 by the app')
      for (const [method, answer] of Object.entries(UNKNOWN[runtime]))
        expect(`${method} ${await ask(port, method, ...lines)}`).toBe(`${method} ${answer}`)
    }
    expect(log()).not.toContain('forbidden')
  }, 40_000)
})
