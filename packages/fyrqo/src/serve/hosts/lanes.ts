/**
 * Requests from a server in Duoryn that waits for none of them (`compiler/duoryn/server/lanes.duo`). Its workers write
 * them to a socket of this process, many on one connection, and other processes of it read the answers. A frame begins
 * with the size of its rest in 4 bytes, the number of the request in 8 and its place in 4, all with the lowest byte first.
 * One of a request also has the milliseconds until its turn.
 */

import { bodies } from '#config/bodies'
import {
  DUORYN_FRAME_BEGINS,
  DUORYN_FRAME_BREAKS,
  DUORYN_FRAME_ENDS,
  DUORYN_FRAME_PART,
  DUORYN_FRAME_SENT,
  DUORYN_FRAME_WAITS,
  DUORYN_FRAME_WHOLE,
  DUORYN_LANE_ANSWERS,
  DUORYN_LANE_ASK,
  DUORYN_LANE_ASKS,
  DUORYN_LANE_BYTES,
  DUORYN_LANE_WINDOW,
} from '#config/defaults-duoryn'
import { parseRange } from '#config/download'
import { madeOf } from '#config/made'
import type { Maybe } from '#config/maybe'

/** The size of a frame in which the program tells how far an answer is. */
const TOLD = 21

/** The size, the number, the place and the kind. */
const HEAD = 17
/** The status, the sizes of type and headers, and the length of the body. */
const ABOUT = 16

const EMPTY = Buffer.alloc(0)

/** Headers that the server in front writes itself. */
const OWN = new Set(['connection', 'date', 'keep-alive', 'transfer-encoding'])
/** Statuses of answers without a body. */
const NO_BODY = new Set([204, 205, 304])
const BYTES = 'application/octet-stream'

/** A connection of the program. */
class Line {
  kind = 0
  /** The beginning of a frame whose end has not come. */
  rest: Buffer = EMPTY
  private waiting: Uint8Array[] = []

  constructor(private readonly socket: { write(data: Uint8Array): number; end(): void }) {}

  add(frame: Uint8Array): void {
    this.waiting.push(frame)
  }

  /** Writes what waits, as far as the socket takes it. */
  flush(): void {
    const { waiting } = this
    if (waiting.length === 0) return
    const [first] = waiting
    const all = waiting.length === 1 && first ? first : Buffer.concat(waiting)
    const sent = Math.max(0, this.socket.write(all))
    this.waiting = sent < all.length ? [all.subarray(sent)] : []
  }

  close(): void {
    this.socket.end()
  }
}

/** A request that has no answer yet. */
interface Call {
  /** Its number and its place, as they came. */
  readonly id: Uint8Array
  readonly place: number
  readonly isHead: boolean
  /** Its header `range`, when no `if-range` stands beside it. */
  readonly range: string | null
  readonly since: number
  readonly leaves: AbortController
  /** Its answer is a stream of events, which may never end. */
  isEvents: boolean
  /** The connection for the parts of its answer, once it has begun. */
  line?: Line
  given: number
  sent: number
  /** Goes on with an answer once its visitor has more of it. */
  goesOn?: (() => void) | undefined
}

/** The request in `head`, whose body begins at `end`. */
function requestOf(all: Buffer, from: number, to: number, signal: AbortSignal): Request {
  const end = all.indexOf('\r\n\r\n', from, 'latin1')
  const [first = '', ...lines] = all.toString('latin1', from, end).split('\r\n')
  const [method = 'GET', target = '/'] = first.split(' ')
  let host = ''
  const headers = lines.map((line): [string, string] => {
    const colon = line.indexOf(':')
    const name = line.slice(0, colon)
    const value = line.slice(colon + 1).trim()
    if (name === 'host') host = value
    return [name, value]
  })
  const body = end + 4 < to ? new Uint8Array(all.subarray(end + 4, to)) : null
  return new Request(`http://${host}${target}`, { method, headers, body, signal })
}

/** What stands before the body of an answer. */
interface About {
  status: number
  type: string
  /** Its other headers, a line for each. */
  lines: string
  /** The length of its body, -1 while nobody knows it. */
  length: number
}

function aboutOf({ status, headers }: Response): About {
  const about = { status, type: '', lines: '', length: -1 }
  for (const [name, value] of headers) {
    if (name === 'content-type') about.type = value
    else if (name === 'content-length') about.length = Number(value)
    else if (!OWN.has(name)) about.lines += `${name}: ${value}\n`
  }
  return about
}

/** The body of an answer, when it was made of something that is all there. */
function atHand(response: Response): string | Blob | Maybe<Uint8Array> | undefined {
  const known = bodies.get(response)
  if (known !== undefined) return known
  const of = madeOf(response)
  if (of === undefined) return undefined
  // One that was read already is an error, as with any server.
  if (response.bodyUsed || of === true) return response.bytes()
  return of
}

/** The type that Bun sends with a body when the app has said none. */
function typeOf(body: string | Uint8Array | Blob): string {
  if (typeof body === 'string') return body && 'text/plain;charset=utf-8'
  if (body instanceof Blob) return body.size > 0 ? body.type || BYTES : ''
  return body.length > 0 ? BYTES : ''
}

const isFile = (body: Blob): body is Bun.BunFile => 'exists' in body

/** Whether it is a file on the disk, and not a part of one or something in memory. */
function isWhole(body: Blob): boolean {
  const name = isFile(body) ? body.name : undefined
  return typeof name === 'string' && Bun.file(name).size === body.size
}

/** Where a body comes from, part by part. */
type Body = Pick<ReadableStreamDefaultReader<Uint8Array>, 'read' | 'cancel'>

/** Reads bytes that are all there. */
function readerOf(bytes: Uint8Array): Body {
  let isRead = false
  return {
    read: async () => {
      if (isRead) return { done: true, value: undefined }
      isRead = true
      return { done: false, value: bytes }
    },
    cancel: async () => {},
  }
}

const latin1 = (text: string): Buffer => Buffer.from(text, 'latin1')

/** What the answers of one process share. */
export class Lanes {
  private readonly calls = new Map<number, Call>()
  /** The connections for answers, which take turns. */
  private readonly lines: Line[] = []
  private turn = 0
  private isDue = false
  private asking: ReturnType<typeof setInterval> | undefined
  private readonly listener: { stop(closeActiveConnections?: boolean): void }

  constructor(
    path: string,
    private readonly answer: (request: Request) => Maybe<Response>,
  ) {
    this.listener = Bun.listen<Line>({
      unix: path,
      socket: {
        open: (socket) => {
          socket.data = new Line(socket)
        },
        data: (socket, chunk) => this.read(socket.data, chunk),
        drain: (socket) => socket.data.flush(),
        close: (socket) => this.closed(socket.data),
        error: () => {},
      },
    })
  }

  /** The answers that are not finished, without the streams of events. */
  get pending(): number {
    let count = 0
    for (const { isEvents } of this.calls.values()) if (!isEvents) count++
    return count
  }

  stop(): void {
    clearInterval(this.asking)
    this.listener.stop(true)
  }

  private read(line: Line, chunk: Buffer): void {
    let more = chunk
    if (line.kind === 0) {
      line.kind = more[0] ?? 0
      more = more.subarray(1)
      if (line.kind === DUORYN_LANE_ANSWERS) this.lines.push(line)
    }
    const all = line.rest.length > 0 ? Buffer.concat([line.rest, more]) : more
    let at = 0
    if (line.kind === DUORYN_LANE_ASKS) {
      while (all.length - at >= 4) {
        const end = at + 4 + all.readUInt32LE(at)
        if (end > all.length) break
        this.begin(all, at + 4, end)
        at = end
      }
      this.flush()
    } else {
      for (; all.length - at >= TOLD; at += TOLD) this.hears(all.subarray(at, at + TOLD))
    }
    line.rest = at < all.length ? all.subarray(at) : EMPTY
  }

  private begin(all: Buffer, at: number, end: number): void {
    const leaves = new AbortController()
    const request = requestOf(all, at + 16, end, leaves.signal)
    const isHead = request.method === 'HEAD'
    const range = isHead || request.headers.has('if-range') ? null : request.headers.get('range')
    const call: Call = {
      id: Buffer.from(all.subarray(at, at + 12)),
      place: all.readUInt32LE(at + 8),
      isHead,
      range,
      since: performance.now(),
      leaves,
      isEvents: false,
      given: 0,
      sent: 0,
    }
    this.calls.set(call.place, call)
    this.asking ??= setInterval(() => this.asks(), DUORYN_LANE_ASK)
    // On a full machine its turn comes later (`gate.duo`).
    const wait = all.readUInt32LE(at + 12)
    if (wait === 0) this.starts(call, request)
    else setTimeout(() => this.starts(call, request), wait)
  }

  private starts(call: Call, request: Request): void {
    if (call.leaves.signal.aborted) return
    const broken = (error: unknown): void => {
      if (call.leaves.signal.aborted) return
      console.error('[fyrqo]', error)
      if (call.line) this.ends(call, DUORYN_FRAME_BREAKS)
      else this.whole(call, aboutOf(new Response(null, { status: 500 })), EMPTY)
    }
    try {
      const answered = this.answer(request)
      const sending =
        answered instanceof Promise
          ? answered.then((response) => this.send(call, response))
          : this.send(call, answered)
      if (sending instanceof Promise) sending.catch(broken)
    } catch (error) {
      broken(error)
    }
  }

  /** Sends an answer: at once where its body is at hand, and else as it comes. */
  private send(call: Call, response: Response): Maybe<void> {
    if (call.leaves.signal.aborted) {
      void response.body?.cancel().catch(() => {})
      return
    }
    if (NO_BODY.has(response.status)) return this.whole(call, aboutOf(response), EMPTY)
    // The server has taken the body away: how long it was says the header alone.
    if (call.isHead && !response.body) return this.headOnly(call, aboutOf(response))
    const there = atHand(response)
    if (there instanceof Promise) return there.then((body) => this.gives(call, response, body))
    if (there !== undefined) return this.gives(call, response, there)
    const about = aboutOf(response)
    const { body } = response
    if (!call.isHead && body) {
      // Bun believes only what it has counted itself.
      about.length = -1
      return this.reads(call, about, body.getReader())
    }
    void body?.cancel().catch(() => {})
    return this.headOnly(call, about)
  }

  /** Sends an answer all of which is there. */
  private gives(call: Call, response: Response, all: string | Uint8Array | Blob): Maybe<void> {
    if (all instanceof Blob && all.size === 0 && isFile(all))
      return all.exists().then((exists) => {
        const answer = exists ? response : new Response(null, { status: 404 })
        this.whole(call, aboutOf(answer), EMPTY)
      })
    const about = aboutOf(response)
    about.type ||= typeOf(all)
    const body = all instanceof Blob ? this.ranged(call, about, all) : all
    about.length =
      body instanceof Blob
        ? body.size
        : typeof body === 'string'
          ? Buffer.byteLength(body)
          : body.length
    if (call.isHead) return this.headOnly(call, about)
    if (body instanceof Blob) {
      if (body.size > DUORYN_LANE_BYTES) return this.reads(call, about, body.stream().getReader())
      return body.bytes().then((bytes) => this.whole(call, about, bytes))
    }
    if (about.length <= DUORYN_LANE_BYTES) return this.whole(call, about, body)
    return this.reads(call, about, readerOf(typeof body === 'string' ? Buffer.from(body) : body))
  }

  /** The part of a file that the visitor asks for, as `Bun.serve` gives it. */
  private ranged({ range }: Call, about: About, file: Blob): Blob {
    if (!range || about.status !== 200 || !isWhole(file)) return file
    if (about.lines.includes('content-range: ')) return file
    const part = parseRange(range, file.size)
    if (part === null) return file
    about.lines += 'accept-ranges: bytes\n'
    if (part === 'invalid') {
      about.status = 416
      about.type = ''
      about.lines += `content-range: bytes */${file.size}\n`
      return new Blob([])
    }
    about.status = 206
    about.lines += `content-range: bytes ${part.start}-${part.end}/${file.size}\n`
    return file.slice(part.start, part.end + 1, file.type)
  }

  private headOnly(call: Call, about: About): void {
    this.put(call, this.headOf(call, about, DUORYN_FRAME_BEGINS))
    this.ends(call, DUORYN_FRAME_ENDS)
  }

  private whole(call: Call, about: About, body: string | Uint8Array): void {
    const isText = typeof body === 'string'
    const size = isText ? Buffer.byteLength(body) : body.length
    about.length = size
    const frame = this.headOf(call, about, DUORYN_FRAME_WHOLE, size)
    if (isText) frame.write(body, frame.length - size, 'utf8')
    else frame.set(body, frame.length - size)
    this.put(call, frame)
    this.over(call)
  }

  /** Sends a body in parts, no faster than its visitor takes them. */
  private async reads(call: Call, about: About, reader: Body): Promise<void> {
    call.isEvents = about.type.startsWith('text/event-stream')
    call.leaves.signal.addEventListener('abort', () => {
      call.goesOn?.()
      void reader.cancel(call.leaves.signal.reason).catch(() => {})
    })
    const first = await reader.read()
    if (first.done) return this.whole(call, about, EMPTY)
    let next = reader.read()
    next.catch(() => {})
    if (about.length < 0) {
      // A body of one part goes out in one piece, with its length.
      const soon = new Promise<undefined>((resolve) => setImmediate(resolve))
      const second = await Promise.race([next, soon])
      if (second?.done && first.value.length <= DUORYN_LANE_BYTES) {
        // Nobody knows what it was made of. Without a type a browser would guess one.
        about.type ||= BYTES
        return this.whole(call, about, first.value)
      }
    }
    this.put(call, this.headOf(call, about, DUORYN_FRAME_BEGINS))
    let part = first.value
    while (true) {
      for (let at = 0; at < part.length; at += DUORYN_LANE_BYTES) {
        this.part(call, part.subarray(at, at + DUORYN_LANE_BYTES))
        if (call.given - call.sent > DUORYN_LANE_WINDOW)
          await new Promise<void>((resolve) => {
            call.goesOn = resolve
          })
        if (call.leaves.signal.aborted) return
      }
      const { done, value } = await next
      if (call.leaves.signal.aborted) return
      if (done) return this.ends(call, DUORYN_FRAME_ENDS)
      part = value
      next = reader.read()
      next.catch(() => {})
    }
  }

  private part(call: Call, data: Uint8Array): void {
    const frame = Buffer.allocUnsafe(HEAD + data.length)
    this.begun(frame, call, DUORYN_FRAME_PART)
    frame.set(data, HEAD)
    call.given += data.length
    this.put(call, frame)
  }

  private ends(call: Call, what: number): void {
    const frame = Buffer.allocUnsafe(HEAD)
    this.begun(frame, call, what)
    this.put(call, frame)
    this.over(call)
  }

  private over(call: Call): void {
    if (this.calls.get(call.place) === call) this.calls.delete(call.place)
    if (this.calls.size === 0) {
      clearInterval(this.asking)
      this.asking = undefined
    }
  }

  /** Writes the beginning of a frame. */
  private begun(frame: Buffer, { id }: Call, what: number): void {
    frame.writeUInt32LE(frame.length - 4, 0)
    frame.set(id, 4)
    frame.writeUInt8(what, 16)
  }

  /** The frame with the head of an answer, and room for so many bytes behind it. */
  private headOf(call: Call, about: About, what: number, room = 0): Buffer {
    const [type, lines] = [latin1(about.type), latin1(about.lines)]
    const frame = Buffer.allocUnsafe(HEAD + ABOUT + type.length + lines.length + room)
    this.begun(frame, call, what)
    frame.writeUInt16LE(about.status, HEAD)
    frame.writeUInt16LE(type.length, HEAD + 2)
    frame.writeUInt32LE(lines.length, HEAD + 4)
    frame.writeBigInt64LE(BigInt(about.length), HEAD + 8)
    frame.set(type, HEAD + ABOUT)
    frame.set(lines, HEAD + ABOUT + type.length)
    return frame
  }

  /** Gives a frame to a connection. All of one answer goes over the same. */
  private put(call: Call, frame: Buffer): void {
    const line = call.line ?? this.lines[this.turn % this.lines.length]
    if (!line) return
    if (frame[16] === DUORYN_FRAME_BEGINS) call.line = line
    line.add(frame)
    if (this.isDue) return
    this.isDue = true
    setImmediate(() => this.flush())
  }

  private flush(): void {
    this.isDue = false
    this.turn++
    for (const line of this.lines) line.flush()
  }

  /** Asks whether the visitors of longer requests still wait. */
  private asks(): void {
    const now = performance.now()
    for (const call of this.calls.values()) {
      if (now - call.since < DUORYN_LANE_ASK || call.leaves.signal.aborted) continue
      const frame = Buffer.allocUnsafe(HEAD)
      this.begun(frame, call, DUORYN_FRAME_WAITS)
      this.put(call, frame)
    }
  }

  private hears(frame: Buffer): void {
    const call = this.calls.get(frame.readUInt32LE(0))
    // The place may have another request by now.
    if (!call || frame.compare(call.id, 0, 8, 4, 12) !== 0) return
    if (frame[12] === DUORYN_FRAME_SENT) {
      call.sent = Number(frame.readBigInt64LE(13))
      if (call.given - call.sent > DUORYN_LANE_WINDOW) return
      call.goesOn?.()
      call.goesOn = undefined
      return
    }
    this.leaves(call)
  }

  private leaves(call: Call): void {
    this.over(call)
    call.leaves.abort()
  }

  private closed(line: Line): void {
    const at = this.lines.indexOf(line)
    if (at >= 0) this.lines.splice(at, 1)
    for (const call of this.calls.values()) if (call.line === line) this.leaves(call)
  }
}
