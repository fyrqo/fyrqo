import { describe, expect, test } from 'bun:test'
import { DEV_PORT } from '#config/defaults'
import { listen, movedNote } from '../../src/cli/listen.ts'

/** Two adjacent ports that were free a moment ago (the OS picks the first). */
function freePorts(): number {
  for (;;) {
    const probe = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: () => new Response() })
    const port = probe.port as number
    probe.stop(true)
    try {
      Bun.serve({ port: port + 1, hostname: '127.0.0.1', fetch: () => new Response() }).stop(true)
      Bun.serve({ port: port + 2, hostname: '127.0.0.1', fetch: () => new Response() }).stop(true)
      return port
    } catch {
      // Neighbour taken: try another.
    }
  }
}

const serve = (port: number) =>
  Bun.serve({ port, hostname: '127.0.0.1', fetch: () => new Response('ok') })

describe('listen', () => {
  test('uses the preferred port when it is free', () => {
    const { server, port, moved } = listen(serve, freePorts())
    expect(server.port).toBe(port)
    expect(moved).toBe(false)
    server.stop(true)
  })

  test('moves to the next free port when the preferred one is taken', () => {
    const base = freePorts()
    const blocker = serve(base)
    const { server, port, moved } = listen(serve, base)
    expect(port).toBe(base + 1)
    expect(moved).toBe(true)
    expect(movedNote(base, port)).toContain(`port ${base} is in use, using ${base + 1}`)
    server.stop(true)
    blocker.stop(true)
  })

  test('strict mode and exhausted ranges fail with a helpful message', () => {
    const base = freePorts()
    const a = serve(base)
    const b = serve(base + 1)
    expect(() => listen(serve, base, { strict: true })).toThrow('--strict-port')
    expect(() => listen(serve, base, { attempts: 2 })).toThrow(`${base}–${base + 1} are all in use`)
    a.stop(true)
    b.stop(true)
  })

  test('rethrows errors that are not about the port being taken', () => {
    expect(() =>
      listen(() => {
        throw new Error('boom')
      }, 1234),
    ).toThrow('boom')
  })

  test('the default port is the FYRQ keypad number', () => {
    expect(DEV_PORT).toBe(3977)
  })
})
