import { describe, expect, test } from 'bun:test'
import { DEV_PORT } from '#config/defaults'
import { listen, listenAsync, movedNote } from '../../src/cli/listen.ts'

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
  test('both paths avoid invalid ports at the top of the range', async () => {
    const bind = (p: number) => {
      if (p === 65535) throw Object.assign(new Error('occupied'), { code: 'EADDRINUSE' })
      return p
    }
    expect(listen(bind, 65535).port).toBe(65534)
    expect((await listenAsync(async (p) => bind(p), 65535)).port).toBe(65534)
    expect(() => listen(bind, 65536)).toThrow('port')
    expect(() => listen(bind, 3977, { attempts: 0 })).toThrow('portAttempts')
  })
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

test('the terminal gets no colours when NO_COLOR is set', () => {
  const before = process.env.NO_COLOR
  try {
    process.env.NO_COLOR = ''
    expect(movedNote(3977, 3978)).toBe('  \x1b[33mport 3977 is in use, using 3978\x1b[0m')
    process.env.NO_COLOR = '1'
    expect(movedNote(3977, 3978)).toBe('  port 3977 is in use, using 3978')
  } finally {
    if (before === undefined) delete process.env.NO_COLOR
    else process.env.NO_COLOR = before
  }
})
