/**
 * Calls functions of a compiled program that runs beside the server (RFC 0046): a language with a native form that is no
 * part of this process, such as Duoryn. The build writes the program (`cli/duo-program.ts`). It connects to a local
 * socket of ours, with the frames that the JavaScript beside a Rust server has, and answers one call at a time. So a
 * call that stops or never ends takes nothing with it but its own process.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { ENV_WORKERS, SERVER_RESERVE } from '#config/defaults'
import {
  BESIDE_FRAME_BYTES,
  BESIDE_LAST_WORDS,
  BESIDE_SHARE_ENV,
  BESIDE_SOCKET_ENV,
} from '#config/defaults-beside'
import {
  DUORYN_IDLE,
  DUORYN_LONGEST,
  DUORYN_MAIN,
  DUORYN_QUEUE,
  DUORYN_START_TIMEOUT,
} from '#config/defaults-duoryn'
import { frames } from './beside.ts'
import { HEAD } from './beside-values.ts'
import { availableCpu } from './hosts/allowance.ts'
import { Said } from './said.ts'

export interface ProgramOptions {
  /** Where the program is. */
  file: string
  /** Its language, for messages: `Duoryn`. */
  language: string
  /** The key of its settings in the config: `duoryn`. */
  settings: string
  /** The most processes of it, in the whole server. Without: the processors, less the part that the server leaves free. */
  processes?: number | undefined
  /** Milliseconds a call may take, 0 for the longest time that a program can watch itself: a day. */
  timeLimit: number
  /** Whether one process stays when there is no work. The dev server's do not: a change makes another program. */
  stays?: boolean
  /** Milliseconds until a process without work ends. */
  idle?: number
}

/** What a function gave back as its error or, with `failed`, why it stopped. */
class ProgramError extends Error {
  readonly failed: boolean
  constructor(name: string, message: string, failed: boolean) {
    super(message)
    this.name = name
    this.failed = failed
  }
}

/** One call. */
interface Job {
  /** The function's name, for messages. */
  name: string
  payload: string
  done: (value: unknown) => void
  fail: (error: Error) => void
}

interface Started {
  child: ChildProcess
  said: Said
}

/** One process of the program. */
interface Lane extends Started {
  socket: Socket
  job?: Job | undefined
  /** The end of the call's time. Of all that belongs to a process, only this keeps ours alive. */
  timer?: ReturnType<typeof setTimeout> | undefined
  /** Since when it has had nothing to do. */
  since: number
}

/**
 * How many processes this one of the server may start: its share of `processes` or, without that, of the processors less
 * the part that the server leaves free. At least one. The others are the server's workers, or a Rust server and the
 * other processes with its JavaScript.
 */
function share(processes: number | undefined): number {
  const [most, pools] = (process.env[BESIDE_SHARE_ENV] ?? '').split('/').map(Number)
  if (most && pools) return Math.max(1, Math.floor((processes ?? most) / pools))
  const all = processes ?? availableCpu(Math.max(1, availableParallelism())) * (1 - SERVER_RESERVE)
  return Math.max(1, Math.floor(all / (Number(process.env[ENV_WORKERS]) || 1)))
}

/** Starts the program, which connects to the socket at `path`. */
function run(file: string, path: string) {
  try {
    return spawn(file, [], {
      env: { ...process.env, [BESIDE_SOCKET_ENV]: path },
      stdio: ['ignore', 'inherit', 'pipe'],
    })
  } catch (error) {
    return error instanceof Error ? error : new Error(String(error))
  }
}

type Ends = (code: number | null, signal: string | null) => void

/**
 * Calls `ends` for a process whose socket or itself is gone, when its `close` does not come soon: that waits for each
 * process that has its standard error, also for one that a function has started.
 */
function lastWords(child: ChildProcess, ends: Ends): void {
  const late = setTimeout(() => {
    const { exitCode, signalCode } = child
    child.kill('SIGKILL')
    child.stderr?.destroy()
    ends(exitCode, signalCode)
  }, BESIDE_LAST_WORDS)
  child.once('close', () => clearTimeout(late))
  unref(late)
}

const digits = (text: string): string =>
  text
    .replace(/e.*/i, '')
    .replace(/\D/g, '')
    .replace(/^0+|0+$/g, '')

/** A number that JavaScript would round is an error, as it is where the function runs as WebAssembly. */
function assertExact(json: string): void {
  if (!/\d[\d.]{15}/.test(json)) return
  for (const [found] of json.matchAll(/"(?:[^"\\]|\\.)*"|-?\d[\d.eE+-]*/g)) {
    if (/^-?\d{16,}$/.test(found) && BigInt(Number(found)) !== BigInt(found))
      throw new RangeError(
        `the Int ${found} does not fit into a number of JavaScript, let the function return it as a Text`,
      )
    if (/^-?\d+\.\d+$/.test(found) && digits(found).length > 15)
      if (digits(String(Number(found))) !== digits(found))
        throw new RangeError(
          `the Decimal ${found} does not fit into a number of JavaScript, let the function return its decimalText()`,
        )
  }
}

/** The processes of one program. */
export class Program {
  private readonly lanes = new Set<Lane>()
  /** Those without work: the one that worked last is at the end, and gets the next call. */
  private readonly free: Lane[] = []
  private readonly waiting: Job[] = []
  private readonly most: number
  private readonly idle: number
  private readonly limit: number
  private starting = false
  private closed = false
  private sweep: ReturnType<typeof setTimeout> | undefined

  constructor(private readonly options: ProgramOptions) {
    this.most = share(options.processes)
    this.idle = options.idle ?? DUORYN_IDLE
    this.limit = options.timeLimit || DUORYN_LONGEST
  }

  /** The process ids. */
  get pids(): number[] {
    return [...this.lanes].flatMap(({ child }) => child.pid ?? [])
  }

  /** Calls `unit`, the program's name of the function `name`, with `count` arguments that JSON has a form for. */
  call(unit: string, name: string, args: readonly unknown[], count: number): Promise<unknown> {
    let payload = unit
    for (let i = 0; i < count; i++) payload += `\n${JSON.stringify(args[i]) ?? 'null'}`
    return new Promise((done, fail) => {
      const job = { name, payload, done, fail }
      if (this.closed) return fail(this.over())
      const lane = this.free.pop()
      if (lane) return this.send(lane, job)
      if (this.waiting.length >= DUORYN_QUEUE) {
        const { language, settings } = this.options
        return fail(
          new Error(
            `${name}: ${DUORYN_QUEUE} calls of ${language} functions wait already, with at most ${this.most} at the same time (\`${settings}.processes\`)`,
          ),
        )
      }
      this.waiting.push(job)
      this.grow()
    })
  }

  /** Ends the processes. The calls that are on their way or wait fail, and so does a later one. */
  close(): void {
    this.closed = true
    clearTimeout(this.sweep)
    for (const job of this.waiting.splice(0)) job.fail(this.over())
    for (const { child } of this.lanes) child.kill('SIGKILL')
  }

  /** Starts a process when calls wait. One at a time: short calls are over before a second one would be there. */
  private grow(): void {
    if (this.starting || this.closed || !this.waiting.length || this.lanes.size >= this.most) return
    this.starting = true
    this.start().then(
      (lane) => {
        this.starting = false
        if (this.closed) lane.child.kill('SIGKILL')
        this.next(lane)
        this.grow()
      },
      (error: Error) => {
        this.starting = false
        // Those that run can still take what waits.
        if (this.lanes.size === 0) for (const job of this.waiting.splice(0)) job.fail(error)
      },
    )
  }

  private start(): Promise<Lane> {
    const { file, language } = this.options
    // Only this user can open the folder, and nobody can guess its name. It is gone once the program has connected.
    const dir = mkdtempSync(join(tmpdir(), 'fyrqo-'))
    const path = join(dir, 's')
    return new Promise<Lane>((ready, fail) => {
      const server = createServer()
      let started: Started | undefined
      let lane: Lane | undefined
      let settled = false
      const over = (): void => {
        settled = true
        clearTimeout(timer)
        server.close()
        rmSync(dir, { recursive: true, force: true })
      }
      const failed = (why: string): void => {
        if (settled) return
        over()
        started?.child.kill('SIGKILL')
        fail(new Error(`The program with the app's ${language} functions did not start: ${why}`))
      }
      const ends = (code: number | null, signal: string | null): void => {
        if (lane && this.lanes.has(lane)) this.ended(lane, code, signal)
        else failed(started?.said.kept.trim() || `it ended with ${signal ?? `the status ${code}`}`)
      }
      const timer = setTimeout(
        () => failed(`it did not connect within ${DUORYN_START_TIMEOUT} ms`),
        DUORYN_START_TIMEOUT,
      )
      server.on('error', (error) => failed(error.message))
      server.on('connection', (socket) => {
        if (!started || lane) return void socket.destroy()
        const own: Lane = Object.assign(started, { socket, since: 0 })
        lane = own
        socket.on('error', () => {})
        socket.on('close', () => lastWords(own.child, ends))
        unref(socket)
        socket.on(
          'data',
          frames((_, payload) => {
            if (settled) return this.answered(own, payload)
            // The first frame, an empty one, says that it is there.
            over()
            this.lanes.add(own)
            ready(own)
          }),
        )
      })
      server.listen(path, () => {
        const child = run(file, path)
        // Bun throws where Node has an event: a program that is for another processor.
        if (child instanceof Error) {
          failed(child.message)
          return
        }
        const own: Started = { child, said: new Said(tell) }
        started = own
        child.on('error', (error) => failed(error.message))
        child.stderr.setEncoding('utf8').on('data', (text: string) => own.said.add(text))
        child.on('exit', () => lastWords(child, ends))
        child.on('close', ends)
        unref(child)
        unref(child.stderr)
      })
    })
  }

  /** Gives a process that is free the next call. */
  private next(lane: Lane): void {
    const job = this.waiting.shift()
    if (job) {
      this.send(lane, job)
      return
    }
    lane.since = Date.now()
    this.free.push(lane)
    this.rest()
  }

  private send(lane: Lane, job: Job): void {
    const size = Buffer.byteLength(job.payload)
    if (size > BESIDE_FRAME_BYTES) {
      job.fail(
        new RangeError(
          `${job.name}: the call takes ${size} bytes as JSON, and one call can have ${BESIDE_FRAME_BYTES}`,
        ),
      )
      this.next(lane)
      return
    }
    lane.job = job
    const frame = Buffer.allocUnsafe(HEAD + size)
    frame.writeUInt32LE(size, 0)
    frame.writeUInt32LE(1, 4)
    frame.write(job.payload, HEAD)
    lane.socket.write(frame)
    lane.timer = setTimeout(() => this.late(lane, job), this.limit)
  }

  /** The time of a call is over. A server that was busy itself reads first what has come in the meantime. */
  private late(lane: Lane, job: Job): void {
    setImmediate(() => {
      if (lane.job !== job) return
      lane.job = undefined
      lane.child.kill('SIGKILL')
      job.fail(
        new Error(
          `${job.name} did not end within ${this.limit} ms, and was stopped (\`${this.options.settings}.timeLimit\`)`,
        ),
      )
    })
  }

  private answered(lane: Lane, payload: Buffer): void {
    const { job } = lane
    if (!job) return
    clearTimeout(lane.timer)
    lane.job = undefined
    const kind = payload[0]
    const json = payload.toString('utf8', 1)
    // Before the caller goes on, so that one call after the other needs one process.
    this.next(lane)
    try {
      if (kind !== OK) throw this.error(String(JSON.parse(json)), false)
      assertExact(json)
      job.done(JSON.parse(json))
    } catch (error) {
      job.fail(error instanceof Error ? error : new Error(String(error)))
    }
  }

  private over(): Error {
    return new Error(`The program with the app's ${this.options.language} functions was ended`)
  }

  private error(message: string, failed: boolean): ProgramError {
    return new ProgramError(`${this.options.language}Error`, message, failed)
  }

  /** A process is gone. The call it had fails, and is not made again: it may have written something. */
  private ended(lane: Lane, code: number | null, signal: string | null): void {
    clearTimeout(lane.timer)
    this.lanes.delete(lane)
    const at = this.free.indexOf(lane)
    if (at >= 0) this.free.splice(at, 1)
    lane.socket.destroy()
    if (lane.job) {
      const said = lane.said.kept
        .split('\n')
        .filter((line) => !CALLED_FROM_MAIN.test(line))
        .join('\n')
        .trimEnd()
      const status =
        code === null
          ? 'closed its connection to the server'
          : `ended its process with the status ${code}`
      const end = signal ? `was ended by ${signal}` : status
      lane.job.fail(this.error(said || `${lane.job.name} ${end}`, true))
    } else lane.said.end()
    this.grow()
  }

  /** Ends the processes that had nothing to do for a while, all but one. */
  private rest(): void {
    if (this.sweep) return
    this.sweep = setTimeout(() => {
      this.sweep = undefined
      // Beside a Rust server none: that keeps one itself.
      const kept = this.options.stays === false || process.env[BESIDE_SHARE_ENV] ? 0 : 1
      const before = Date.now() - this.idle
      while (this.lanes.size > kept) {
        const [first] = this.free
        if (!first || first.since > before) break
        this.free.shift()
        this.lanes.delete(first)
        // It ends when its socket does.
        first.socket.end()
      }
      if (this.lanes.size > kept && this.free.length) this.rest()
    }, this.idle)
    unref(this.sweep)
  }
}

/** The first byte of an answer that is the function's result. Else it is the reason of its error. */
const OK = '='.charCodeAt(0)

/** Shows what functions wrote to standard error. */
function tell(said: string): void {
  if (said) console.error(said.replace(/\n$/, ''))
}

const CALLED_FROM_MAIN = new RegExp(`^  called from ${DUORYN_MAIN}\\.\\w+:\\d+$`)

/** Timers, sockets and pipes have it on every runtime, only not in every type. */
function unref(it: object): void {
  if ('unref' in it && typeof it.unref === 'function') it.unref()
}

const programs = new Map<string, Program>()

/** The program at `options.file`, started by its first call. Everybody who asks gets the same one. */
export function program(options: ProgramOptions): Program {
  const known = programs.get(options.file)
  if (known) return known
  const made = new Program(options)
  programs.set(options.file, made)
  return made
}
