/**
 * Calls functions of a compiled program that runs beside the server (RFC 0046): a language with a native form that is no
 * part of this process, such as Duoryn. The build writes the program (`cli/duo-program.ts`). It connects to a local
 * socket of ours, with the frames that the JavaScript beside a Rust server has, and answers one call at a time. So a
 * call that stops or never ends takes nothing with it but its own process.
 *
 * While all processes are busy, calls that take a moment are sent before the ones ahead of them are answered: a process
 * then goes from one to the next without a wait. It works in the order of the calls, so when it stops, the first one
 * without an answer is the one it had, and those behind it have not begun: another process gets them.
 *
 * The answers come over a connection of their own: a write that finds no process closes its connection at once, and with it
 * would go what a process had answered before it ended.
 *
 * Another process also gets them when the one ahead takes long. Nobody waits for the program there, which can't answer:
 * the server writes that it takes them back, and reads after that. The program writes an answer, and reads after that
 * whether something was taken back, before it begins a call. So one of the two sees what the other one wrote: when the
 * server finds no answer of the first call, the program will not begin the next one.
 */
import { type ChildProcess, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { availableParallelism, tmpdir } from 'node:os'
import { join } from 'node:path'
import process from 'node:process'
import { setImmediate } from 'node:timers'
import { ENV_WORKERS, SERVER_RESERVE } from '#config/defaults'
import {
  BESIDE_FRAME_BYTES,
  BESIDE_LAST_WORDS,
  BESIDE_SHARE_ENV,
  BESIDE_SOCKET_ENV,
} from '#config/defaults-beside'
import {
  DUORYN_AHEAD,
  DUORYN_AHEAD_BYTES,
  DUORYN_AHEAD_PATIENCE,
  DUORYN_AHEAD_TIME,
  DUORYN_IDLE,
  DUORYN_LONGEST,
  DUORYN_MAIN,
  DUORYN_QUEUE,
  DUORYN_START_TIMEOUT,
  DUORYN_TAKE_BACK,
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
  /** What the program calls it. */
  unit: string
  /** All that is sent. The process that gets it has a number of its own for it. */
  frame: Buffer
  /** Milliseconds it takes, by what the last ones took. */
  cost: number
  done: (value: unknown) => void
  fail: (error: Error) => void
  /** Its time was over, and it has failed. */
  late?: boolean
}

interface Started {
  child: ChildProcess
  said: Said
}

/** One process of the program. */
interface Lane extends Started {
  /** Brings the answers. */
  socket: Socket
  /** Takes the calls. */
  calls: Socket
  /** The calls it was sent and has not answered. It works on the first one. */
  jobs: Job[]
  /** The number of the first one, as the program sends it back. */
  number: number
  /** What its calls take together. */
  load: number
  /** What the next write has. */
  out: Buffer[]
  /** It was told to end, and gets nothing more. */
  ending?: boolean
  /** Its calls were taken back, and it has not said yet that it knows. Until then it gets no other. */
  held?: boolean
  /** How its process ended. */
  exit?: { code: number | null; signal: string | null }
  /** No answer comes any more: `all` when what it had sent was read before, to the last answer. */
  read?: 'all' | 'some'
  /** The end of the call's time. Of all that belongs to a process, only this keeps ours alive. */
  timer?: ReturnType<typeof setTimeout> | undefined
  /** Since when it has had nothing to do, or has been at the first call. */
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
  /** Milliseconds a call of each function took lately, the way there and back included. */
  private readonly costs = new Map<string, number>()
  private readonly most: number
  private readonly idle: number
  private readonly limit: number
  private starting = false
  private closed = false
  private sweep: ReturnType<typeof setTimeout> | undefined
  private watch: ReturnType<typeof setTimeout> | undefined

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
    const size = Buffer.byteLength(payload)
    if (size > BESIDE_FRAME_BYTES)
      return Promise.reject(
        new RangeError(
          `${name}: the call takes ${size} bytes as JSON, and one call can have ${BESIDE_FRAME_BYTES}`,
        ),
      )
    const frame = Buffer.allocUnsafe(HEAD + size)
    frame.writeUInt32LE(size, 0)
    frame.write(payload, HEAD)
    return new Promise((done, fail) => {
      const cost = this.costs.get(unit) ?? Number.POSITIVE_INFINITY
      const job: Job = { name, unit, frame, cost, done, fail }
      if (this.closed) return fail(this.over())
      const lane = this.free.pop() ?? this.behind(job)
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
    clearTimeout(this.watch)
    for (const job of this.waiting.splice(0)) job.fail(this.over())
    for (const { child } of this.lanes) child.kill('SIGKILL')
  }

  /** The process that `job` can be sent to while all are busy, and there can be no more of them. */
  private behind(job: Job): Lane | undefined {
    if (this.waiting.length || this.lanes.size < this.most) return
    let least: Lane | undefined
    for (const lane of this.lanes)
      if (hasRoom(lane, job) && !(least && least.load <= lane.load)) least = lane
    return least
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
      let answers: Socket | undefined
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
        if (lane && this.lanes.has(lane)) {
          lane.exit ??= { code, signal }
          this.gone(lane)
        } else
          failed(started?.said.kept.trim() || `it ended with ${signal ?? `the status ${code}`}`)
      }
      const timer = setTimeout(
        () => failed(`it did not connect within ${DUORYN_START_TIMEOUT} ms`),
        DUORYN_START_TIMEOUT,
      )
      server.on('error', (error) => failed(error.message))
      server.on('connection', (socket) => {
        if (!started || lane) return void socket.destroy()
        // The first one is for the answers.
        if (!answers) {
          answers = socket.on('error', () => {})
          return
        }
        const own: Lane = Object.assign(started, {
          socket: answers,
          calls: socket,
          jobs: [],
          number: 1,
          load: 0,
          out: [],
          since: 0,
        })
        lane = own
        socket.on('error', () => {})
        unref(socket)
        answers.on('close', () => {
          own.read ??= 'all'
          if (own.exit) this.gone(own)
          else lastWords(own.child, ends)
        })
        unref(answers)
        answers.on(
          'data',
          frames((number, payload) => {
            if (settled) return this.answered(own, number, payload)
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

  /** Gives a process the next call, when it has none, and short ones behind it. */
  private next(lane: Lane): void {
    if (lane.ending || lane.held) return
    for (let [job] = this.waiting; job; [job] = this.waiting) {
      // What it took lately can be known by now.
      job.cost = this.costs.get(job.unit) ?? job.cost
      if (lane.jobs.length && !(this.lanes.size >= this.most && hasRoom(lane, job))) break
      this.waiting.shift()
      this.send(lane, job)
    }
    if (lane.jobs.length) return
    lane.since = performance.now()
    this.free.push(lane)
    this.rest()
  }

  /** Sends a call to a process that has none, or to one that has room for it behind the others. */
  private send(lane: Lane, job: Job): void {
    const { frame } = job
    frame.writeUInt32LE((lane.number + lane.jobs.length) >>> 0, 4)
    lane.load += job.cost
    if (lane.jobs.push(job) === 1) this.begins(lane, job)
    else this.watches()
    // The calls of all requests that came together go together: each write wakes the process, and costs the server more
    // than all else about a short call.
    if (lane.out.push(frame) === 1) setImmediate(() => flush(lane))
  }

  /** Looks after calls that are behind another one, while there are some. */
  private watches(): void {
    this.watch ??= setTimeout(() => {
      this.watch = undefined
      const now = performance.now()
      let more = false
      for (const lane of this.lanes) {
        if (lane.jobs.length < 2 || lane.ending || lane.held) continue
        if (now - lane.since >= DUORYN_AHEAD_PATIENCE) this.takeBack(lane)
        else more = true
      }
      if (more) this.watches()
    }, DUORYN_AHEAD_PATIENCE)
  }

  /** Takes back what is behind the first call of a process. */
  private takeBack(lane: Lane): void {
    const [first] = lane.jobs
    if (!first) return
    lane.held = true
    // None goes behind the next calls of that function for a while.
    this.costs.set(first.unit, performance.now() - lane.since)
    const frame = Buffer.alloc(HEAD)
    frame.writeUInt32LE(DUORYN_TAKE_BACK, 4)
    lane.out.push(frame)
    flush(lane, (error) => {
      // An answer that was there before is read by then: a runtime looks at its sockets between two timers.
      const later = () => {
        if (!lane.held || lane.jobs[0] !== first || !this.lanes.has(lane)) return
        this.again(lane.jobs.splice(1))
      }
      if (!error) setTimeout(() => setTimeout(later, 2), 2)
    })
  }

  /** Other processes get these calls, which have not begun. */
  private again(jobs: Job[]): void {
    this.waiting.unshift(...jobs.filter((job) => !job.late))
    for (const lane of [...this.free.splice(0)]) this.next(lane)
    this.grow()
  }

  /** A process knows that its calls were taken back, also the first one if it is without an answer now. */
  private released(lane: Lane): void {
    lane.held = false
    if (lane.ending) return
    clearTimeout(lane.timer)
    lane.load = 0
    this.waiting.unshift(...lane.jobs.splice(0))
    this.next(lane)
  }

  /** The process is at `job` from now on. */
  private begins(lane: Lane, job: Job): void {
    lane.since = performance.now()
    lane.timer = setTimeout(() => this.late(lane, job), this.limit)
  }

  /** The time of a call is over. A server that was busy itself reads first what has come in the meantime. */
  private late(lane: Lane, job: Job): void {
    setImmediate(() => {
      if (lane.jobs[0] !== job) return
      job.late = true
      this.costs.set(job.unit, this.limit)
      lane.ending = true
      lane.child.kill('SIGKILL')
      job.fail(
        new Error(
          `${job.name} did not end within ${this.limit} ms, and was stopped (\`${this.options.settings}.timeLimit\`)`,
        ),
      )
    })
  }

  private answered(lane: Lane, number: number, payload: Buffer): void {
    if (number === DUORYN_TAKE_BACK && !payload.length) {
      this.released(lane)
      return
    }
    const job = lane.jobs[0]
    if (!job || number !== lane.number) return
    clearTimeout(lane.timer)
    lane.jobs.shift()
    lane.number = (number + 1) >>> 0
    lane.load = lane.jobs.length ? lane.load - job.cost : 0
    const took = performance.now() - lane.since
    const before = this.costs.get(job.unit) ?? took
    this.costs.set(job.unit, before + (took - before) / 8)
    const [now] = lane.jobs
    if (now) this.begins(lane, now)
    // Before the caller goes on, so that one call after the other needs one process.
    this.next(lane)
    if (job.late) return
    const kind = payload[0]
    const json = payload.toString('utf8', 1)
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

  /** A process has ended or closed its socket. What it had answered is read first, if that does not take long. */
  private gone(lane: Lane): void {
    if (lane.read) {
      this.ended(lane)
      return
    }
    const late = setTimeout(() => {
      lane.read = 'some'
      this.ended(lane)
    }, BESIDE_LAST_WORDS)
    lane.socket.once('close', () => clearTimeout(late))
    unref(late)
  }

  /**
   * A process is gone. The call it had fails, and is not made again: it may have written something. Those behind it have
   * not begun and get another process, unless answers can be missing here: then nobody knows which one it had.
   */
  private ended(lane: Lane): void {
    if (!this.lanes.delete(lane)) return
    clearTimeout(lane.timer)
    const at = this.free.indexOf(lane)
    if (at >= 0) this.free.splice(at, 1)
    lane.socket.destroy()
    lane.calls.destroy()
    const [job, ...behind] = lane.jobs.splice(0)
    if (job && !job.late) job.fail(this.error(this.why(lane, job), true))
    else lane.said.end()
    if (lane.read === 'all' && !this.closed) this.waiting.unshift(...behind)
    else
      for (const { name, fail } of behind)
        fail(
          this.closed
            ? this.over()
            : this.error(
                `${name} was sent to a process that has ended. It may have run, and is not called again`,
                true,
              ),
        )
    this.grow()
  }

  /** Why `job` stopped: what the program said of it, or how it ended. */
  private why({ said, exit }: Lane, { name }: Job): string {
    const own = said.kept
      .split('\n')
      .filter((line) => !CALLED_FROM_MAIN.test(line))
      .join('\n')
      .trimEnd()
    if (own) return own
    if (exit?.signal) return `${name} was ended by ${exit.signal}`
    return typeof exit?.code === 'number'
      ? `${name} ended its process with the status ${exit.code}`
      : `${name} closed its connection to the server`
  }

  /** Ends the processes that had nothing to do for a while, all but one. */
  private rest(): void {
    if (this.sweep) return
    this.sweep = setTimeout(() => {
      this.sweep = undefined
      // Beside a Rust server none: that keeps one itself.
      const kept = this.options.stays === false || process.env[BESIDE_SHARE_ENV] ? 0 : 1
      const before = performance.now() - this.idle
      while (this.lanes.size > kept) {
        const [first] = this.free
        if (!first || first.since > before) break
        this.free.shift()
        this.lanes.delete(first)
        // It ends when its socket does.
        first.calls.end()
      }
      if (this.lanes.size > kept && this.free.length) this.rest()
    }, this.idle)
    unref(this.sweep)
  }
}

/** Whether a short call can go behind those that a process has. */
const hasRoom = (lane: Lane, { cost, frame }: Job): boolean =>
  !lane.ending &&
  !lane.held &&
  lane.jobs.length < DUORYN_AHEAD &&
  lane.load + cost <= DUORYN_AHEAD_TIME &&
  frame.length <= DUORYN_AHEAD_BYTES

/** Writes what is to go to a process. `done` is called once the system has it. */
function flush(lane: Lane, done?: (error?: Error | null) => void): void {
  const out = lane.out.splice(0)
  if (out.length) lane.calls.write(Buffer.concat(out), done)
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
