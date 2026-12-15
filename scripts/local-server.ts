// Starts a server for a script (parity, bench) on a port the OS picks. A random port from a fixed range can be one
// an outgoing connection holds (Linux hands out 32768-60999), and the server then fails to bind: the parity check
// flaked that way under load.

/** A loopback port free at the time of the call. */
export function freePort(): number {
  const probe = Bun.listen({ hostname: '127.0.0.1', port: 0, socket: { data() {} } })
  const { port } = probe
  probe.stop(true)
  return port
}

/** What `startLocal` gives back: the process, where it listens, and how long it took to answer. */
export interface LocalServer<P> {
  proc: P
  port: number
  origin: string
  ms: number
}

/**
 * Starts `start(port)` on a free port and waits until `path` answers. A process that exits first (the port was taken
 * between the check and its bind) is started again on another port, up to `attempts` times.
 */
export async function startLocal<P extends { kill(): void; readonly exitCode: number | null }>(
  name: string,
  start: (port: number) => P,
  path: string,
  { attempts = 3, wait = 20_000 } = {},
): Promise<LocalServer<P>> {
  for (let attempt = 1; ; attempt++) {
    const port = freePort()
    const origin = `http://127.0.0.1:${port}`
    const t0 = performance.now()
    const proc = start(port)
    while (proc.exitCode === null && performance.now() - t0 < wait) {
      try {
        await fetch(`${origin}${path}`)
        return { proc, port, origin, ms: performance.now() - t0 }
      } catch {
        await Bun.sleep(10)
      }
    }
    proc.kill()
    if (proc.exitCode === null || attempt >= attempts) throw new Error(`${name} did not start`)
  }
}
