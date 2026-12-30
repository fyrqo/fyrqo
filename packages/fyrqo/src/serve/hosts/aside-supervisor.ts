import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AsideProcesses } from '../asides.ts'
import { type AsideMessage, asideMessage } from './aside.ts'
import { keepFiles } from './kept-files.ts'

/**
 * The processes beside the workers of one server (RFC 0052), as the main process has them: it starts them, and tells the
 * workers where they listen. `W` is a worker, a process or a thread.
 */
export class Beside<W> {
  readonly own = new Set<W>()
  /** The folder of their sockets: `mkdtemp` makes it for this user alone. */
  #folder: { path: string; end(): void } | undefined
  readonly #processes: AsideProcesses<W>
  readonly #send: (to: W, message: AsideMessage) => void
  #workers: Iterable<W> = []

  /** `start` starts one that listens at the socket `path`. */
  constructor(
    most: number,
    start: (path: string) => void,
    send: (to: W, message: AsideMessage) => void,
  ) {
    this.#send = send
    this.#processes = new AsideProcesses(
      most,
      (number) => start(join(this.#place(), String(number))),
      (paths) => {
        for (const worker of this.#workers)
          if (!this.own.has(worker)) send(worker, { fyrqo: 'asides', paths })
      },
    )
  }

  #place(): string {
    if (!this.#folder) {
      const path = mkdtempSync(join(tmpdir(), 'fyrqo-'))
      this.#folder = { path, end: keepFiles(path) }
    }
    return this.#folder.path
  }

  /** Whether `message` was about them. `workers`: those that listen. */
  heard(worker: W, message: unknown, workers: Iterable<W>): boolean {
    const said = asideMessage(message)
    if (!said) return false
    this.#workers = workers
    if (said.fyrqo === 'aside') this.#processes.wanted()
    else if (said.fyrqo === 'beside') this.#processes.listens(worker, said.path)
    else if (said.fyrqo === 'leaves') this.#processes.leaves(worker)
    return true
  }

  /** A worker that starts later has to know them too. */
  greet(worker: W): void {
    const { paths } = this.#processes
    if (paths.length > 0) this.#send(worker, { fyrqo: 'asides', paths })
  }

  /** Whether the worker that has ended was one of them. `name`: what to call it when nobody has asked it to end. */
  ended(worker: W, name: string | undefined, how: string | number): boolean {
    if (!this.own.delete(worker)) return false
    this.#processes.ended(worker)
    if (name !== undefined && how !== 0)
      console.error(
        `[fyrqo] ${name} for long calculations stopped (${how}): another starts when a route needs it`,
      )
    return true
  }

  /** The server has stopped. */
  done(): void {
    this.#folder?.end()
    if (this.#folder) rmSync(this.#folder.path, { recursive: true, force: true })
  }
}
