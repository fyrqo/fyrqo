/**
 * `connect('chat')`: a typed connection to a channel (`src/channels/chat.ts`; types from
 * `.fyrqo/types/routes.d.ts`). `connect<typeof contract>(name)` for a channel on another server. Picks WebSocket, falls
 * back to SSE + POST, reconnects with backoff, and sends heartbeats. Works in islands, separate
 * frontends and Tauri apps (pass `baseUrl`). While a server renders a page it does nothing.
 */
import {
  REALTIME_CLOSE_TIMEOUT,
  REALTIME_HANDSHAKE_TIMEOUT,
  REALTIME_MAX_MESSAGE_BYTES,
} from '#config/defaults'
import { SSR_HOOKS } from '#core'
import type { ClientEvents, RpcCalls, Sent, ServerEvents } from './channel.ts'
import {
  CHANNEL_PREFIX,
  CHANNEL_TOKEN_HEADER,
  type ClientFrame,
  PING,
  type Problem,
  type ServerFrame,
} from './protocol.ts'

import type { webTransport } from './webtransport.ts'
export type Transport = 'websocket' | 'sse' | 'ipc' | 'webtransport'
type StreamTransport = ReturnType<typeof webTransport>

/**
 * An in-process transport (Tauri IPC in an app that embeds the Rust runtime): opens a channel
 * session, delivers server frames to `onFrame`, calls `onClose` when the session ends.
 */
export interface IpcTransport {
  open(
    name: string,
    url: string,
    onFrame: (text: string) => void,
    onClose: () => void,
  ): Promise<{ send(text: string): void; close(): void }>
}

let ipcTransport: IpcTransport | null = null

/** Routes every `connect()` over `transport` (`null` restores WebSocket/SSE). */
export function setIpcTransport(transport: IpcTransport | null): void {
  ipcTransport = transport
}
export type State = 'connecting' | 'open' | 'closed'

export interface ConnectOptions {
  /** Origin of the server. Default: the page's origin. Outside a browser nothing connects without it. */
  baseUrl?: string
  /** `auto` (default): the IPC transport when one is set, else WebSocket, then SSE. */
  transport?: Exclude<Transport, 'webtransport'> | 'auto' | StreamTransport
  /** An in-process transport for this connection (default: the one `setIpcTransport` set). */
  ipc?: IpcTransport
  /** Reconnect delays in ms: from `min`, doubling up to `max`. `false` turns reconnecting off. */
  reconnect?: { min?: number; max?: number } | false
  /**
   * Milliseconds between pings (WebSocket). A connection that has answered none by the next one is opened again, and the
   * new one has twice the time: a long message on a slow network looks the same.
   */
  heartbeat?: number
  /**
   * Milliseconds an RPC may take. A call that times out (or meets `close()`) before it was sent is never sent. One
   * that was sent may still run on the server: retry a mutation with an id of your own that the server checks.
   */
  timeout?: number
  /**
   * A room to request. The channel must authorize and join it. On Cloudflare each room is its
   * own Durable Object, and a connection lives in the one of the room it connected with.
   */
  room?: string
}

/** A failed RPC or a refused message: `problem` is the RFC 9457 body. */
export class ChannelError extends Error {
  constructor(readonly problem: Problem) {
    super(problem.detail ?? problem.title)
    this.name = 'ChannelError'
  }
}

export interface Connection<T> {
  readonly state: State
  readonly transport: Transport | null
  /** This connection's id (from the server's hello). */
  readonly id: string | null
  on<K extends keyof ServerEvents<T> & string>(
    event: K,
    fn: (data: ServerEvents<T>[K]) => void,
  ): () => void
  /**
   * Errors the server sent for events (RPC errors reject the call instead), and why it refused the connection (401,
   * 403): then the state is `closed`, and the next try comes after the next client navigation.
   */
  onError(fn: (problem: Problem) => void): () => void
  onState(fn: (state: State) => void): () => void
  emit<K extends keyof ClientEvents<T> & string>(event: K, ...data: Sent<ClientEvents<T>[K]>): void
  rpc: RpcCalls<T>
  call(method: string, input?: unknown): Promise<unknown>
  /** Ends the connection. What was sent still arrives; calls without an answer fail. */
  close(): void
}

interface Link {
  /** Whether frames have to wait: the link asks for them when it is ready. */
  busy?(): boolean
  /** `false` from a stream: it did not take the frame. */
  send(text: string): unknown
  /** `rest`: frames that wait for their turn on this link, to be sent before it ends. Left out: nobody takes any more. */
  close(rest?: string[]): void
}

const DEFAULTS = { min: 250, max: 10_000, heartbeat: 25_000, timeout: 15_000 }

const problem = (title: string, status: number): Problem => ({ type: 'about:blank', title, status })
const DISCONNECTED = problem('Disconnected', 503)

/**
 * Whether the server lets this visitor in no better the next time: a host without channels says 501. Not for "try
 * later" and "not this transport".
 */
const refuses = (status: number): boolean =>
  status === 501 || (status > 400 && status < 500 && ![408, 425, 426, 429].includes(status))

/** What an answer says is wrong: an RFC 9457 problem, the JSON of `error(status, message)`, or its status only. */
async function problemIn(response: Response): Promise<Problem> {
  const body: unknown = await response.json().catch(() => undefined)
  const { title, detail, message = response.statusText }: Record<string, unknown> = Object(body)
  return {
    ...problem(String(title ?? (message || 'Refused')), response.status),
    ...(typeof detail === 'string' ? { detail } : {}),
  }
}

/** Tells the app's functions. An error in one is reported as any uncaught one is, and the others hear all the same. */
function tell<T>(fns: Iterable<(value: T) => void>, value: T): void {
  for (const fn of fns)
    try {
      fn(value)
    } catch (e) {
      queueMicrotask(() => {
        throw e
      })
    }
}

/** Whether a server renders the page this code is for. */
const rendering = (): boolean => SSR_HOOKS.rendering?.() === true

/** The app's channels by name (`src/channels/<name>.ts`), filled in by `fyrqo sync`. */
// biome-ignore lint/suspicious/noEmptyInterface: augmented by generated declarations.
export interface Channels {}

/** Names of the app's channels. */
export type ChannelId = keyof Channels & string

declare const unnamed: unique symbol
/** No contract type given: the name must be one of the app's channels. */
type Unnamed = typeof unnamed
type Given<T> = [T] extends [Unnamed] ? ([Unnamed] extends [T] ? false : true) : true
type ContractOf<N> = N extends keyof Channels
  ? Channels[N] extends { contract: infer C }
    ? C
    : unknown
  : unknown

/**
 * Connects to a channel: `connect('chat')` (typed from the app's `src/channels/chat.ts`; an
 * unknown name is a type error), or `connect<typeof contract>(name, { baseUrl })` for a channel
 * on another server.
 */
export function connect<T = Unnamed, const N extends string = string>(
  name: N & (Given<T> extends true ? string : ChannelId),
  options?: ConnectOptions,
): Connection<Given<T> extends true ? T : ContractOf<N>>
export function connect<T>(name: string, options: ConnectOptions = {}): Connection<T> {
  const origin = options.baseUrl ?? (typeof location === 'undefined' ? '' : location.origin)
  // The visitor is not there: a server renders the island, or loads its file. Nothing is opened, sent or kept for
  // it. The browser runs the same code again, and connects.
  const absent = rendering() || !(origin || (options.ipc ?? ipcTransport))
  const room = options.room ? `?room=${encodeURIComponent(options.room)}` : ''
  const path = `${origin}${CHANNEL_PREFIX}${encodeURIComponent(name)}${room}`
  const listeners = new Map<string, Set<(d: unknown) => void>>()
  const errorFns = new Set<(p: Problem) => void>()
  const stateFns = new Set<(s: State) => void>()
  const pending = new Map<
    number,
    {
      resolve: (v: unknown) => void
      reject: (e: Error) => void
      timer: ReturnType<typeof setTimeout>
      /** Handed to the link: the server may have it, so its outcome is unknown when no reply comes. */
      sent?: boolean
    }
  >()
  /** Frames waiting for an open connection, by the id of their call (below 0: an event), with their bytes on a `stream`. */
  let outbox = new Map<number, [text: string, bytes: number]>()
  const stream = typeof options.transport === 'object' ? options.transport : undefined
  let opening: AbortController | undefined
  let queued = 0
  let link: Link | null = null
  let state: State = 'connecting'
  let transport: Transport | null = null
  let id: string | null = null
  let nextId = 1
  let events = 0
  let closedByUser = false
  const retry = { ...DEFAULTS, ...(options.reconnect || {}) }
  let delay = retry.min
  let ping: ReturnType<typeof setInterval> | undefined
  /** How many pings in a row may go without an answer. */
  let patience = 1
  /** Whether SSE is worth a try when a WebSocket takes its time: not where the server has said that it has none. */
  let sse = options.transport !== 'websocket'
  /** Why calls fail once the connection is closed. */
  let ended = DISCONNECTED

  const setState = (s: State): void => {
    state = s
    tell(stateFns, s)
  }

  /**
   * Sends what waited, once the link is ready and the server's hello has come, in whichever order the two
   * arrive (an IPC link can hear the hello before its `open()` resolves, or after).
   */
  const drain = (): void => {
    for (const [n, frame] of outbox) {
      // An SSE link asks for more when it is ready.
      if (!link || link.busy?.() || state !== 'open') return
      const p = pending.get(n)
      outbox.delete(n)
      queued -= frame[1]
      if (p) p.sent = true
      if (link.send(frame[0]) !== false) continue
      // The stream's queue is full, and it ends once that has left: the frame waits for the next connection.
      if (p) p.sent = false
      outbox = new Map([[n, frame], ...outbox])
      queued += frame[1]
      link = null
      return
    }
  }

  /** Fails a call. One that never left is taken out of the outbox: a later hello must not send it after all. */
  const fail = (n: number, why: Problem): void => {
    const p = pending.get(n)
    if (!p) return
    pending.delete(n)
    clearTimeout(p.timer)
    queued -= outbox.get(n)?.[1] ?? 0
    outbox.delete(n)
    p.reject(new ChannelError(why))
  }

  const onFrame = (text: string): void => {
    if (closedByUser) return
    let f: ServerFrame
    try {
      f = JSON.parse(text) as ServerFrame
    } catch {
      return
    }
    if (f.t === 'hello') {
      id = f.id
      setState('open')
      delay = retry.min
      drain()
    } else if (f.t === 'emit') tell(listeners.get(f.e) ?? [], f.d)
    else if (f.t === 'rpc' || (f.t === 'error' && f.id !== undefined)) {
      const p = pending.get(f.id as number)
      if (!p) return
      pending.delete(f.id as number)
      clearTimeout(p.timer)
      if (f.t === 'rpc') p.resolve(f.d)
      else p.reject(new ChannelError(f.problem))
    } else if (f.t === 'error' && f.end) {
      // The server closes the connection for good. Its link says so again when it ends, and is not heard.
      const over = link
      lost(f.problem)
      over?.close()
    } else if (f.t === 'error') tell(errorFns, f.problem)
  }

  const send = (frame: ClientFrame, n = --events): void => {
    if (absent) return
    if (state === 'closed') {
      fail(n, ended)
      return
    }
    const text = JSON.stringify(frame)
    let bytes = 0
    if (stream) {
      bytes = stream.size(text)
      if (bytes > stream.maxMessageBytes || queued + bytes > stream.maxQueuedBytes) {
        const full = problem('WebTransport queue or message limit exceeded', 413)
        if (n > 0) fail(n, full)
        else tell(errorFns, full)
        return
      }
      queued += bytes
    }
    outbox.set(n, [text, bytes])
    drain()
  }

  /** The connection is over. `refused`: the server does not let this visitor in, so asking on is of no use. */
  const lost = (refused?: Problem): void => {
    if (state === 'closed') return
    clearInterval(ping)
    link = null
    id = null
    ended = refused ?? DISCONNECTED
    const ending = closedByUser || refused || options.reconnect === false
    // A call that was sent may or may not have run: it fails, and retrying it is the caller's choice. One that
    // never left waits for the next connection, within its own timeout, unless there is none.
    for (const [n, p] of pending) if (p.sent || ending) fail(n, ended)
    if (ending) {
      outbox.clear()
      queued = 0
      setState('closed')
      if (!refused || closedByUser) return
      tell(errorFns, refused)
      // By then the visitor may have signed in.
      if (options.reconnect !== false && typeof document !== 'undefined')
        document.addEventListener('fyrqo:navigate-end', again, { once: true })
      return
    }
    setState('connecting')
    const wait = delay
    delay = Math.min(delay * 2, retry.max)
    setTimeout(open, wait)
  }
  const again = (): void => {
    if (closedByUser) return
    setState('connecting')
    open()
  }

  const openWs = (): void => {
    const ws = new WebSocket(path.replace(/^http/, 'ws'))
    const alone = options.transport === 'websocket'
    let opened = false
    let over = false
    /** Pings since the server's last message. */
    let asked = 0
    /** Ends it once: a socket whose network died reports that minutes later. */
    const end = (code?: number): void => {
      if (over) return
      over = true
      clearTimeout(late)
      ws.close()
      // Why the handshake failed is known to nobody but the browser. SSE works where WebSockets don't, or is told.
      if (!opened && !closedByUser && !alone) {
        openSse()
        return
      }
      // Node and the Rust server end the connection at a message over `maxMessageBytes`, others say so in a frame.
      if (code === 1009) tell(errorFns, problem('Message too large', 413))
      lost()
    }
    // A proxy can take the handshake and never answer it. The browser waits for minutes.
    const late = sse ? setTimeout(end, REALTIME_HANDSHAKE_TIMEOUT) : undefined
    link = { send: (t) => ws.send(t), close: () => end() }
    ws.onopen = () => {
      clearTimeout(late)
      opened = true
      transport = 'websocket'
      ping = setInterval(() => {
        if (asked++ < patience) return ws.send(PING)
        // It may be a long message on a slow network, which nobody sees coming. The next connection has more time.
        patience *= 2
        end()
      }, options.heartbeat ?? DEFAULTS.heartbeat)
    }
    ws.onmessage = (e) => {
      if (asked === 1) patience = 1
      asked = 0
      onFrame(String(e.data))
    }
    ws.onclose = (e) => end(e.code)
  }

  /** SSE read with `fetch` (works where `EventSource` doesn't: Node, Bun, Tauri, workers). */
  const openSse = (): void => {
    const abort = new AbortController()
    // Another origin gets the cookies too, as it does over a WebSocket. The server decides which origins it takes.
    const request = { credentials: 'include', signal: abort.signal } as const
    transport = 'sse'
    // The session, and its secret from `hello`: the server takes POSTs only with it.
    let session = { id: '', token: '', heartbeat: 0 }
    /** Frames for the next POST, and whether one is on its way. */
    let lines: string[] = []
    let size = 0
    let busy = false
    let deadline: ReturnType<typeof setTimeout> | undefined
    let silence: ReturnType<typeof setTimeout> | undefined
    const cut = (refused?: Problem): void => {
      if (abort.signal.aborted) return
      abort.abort()
      lost(refused)
    }
    /** The server says something in every heartbeat. When it has not for two of them, the network died. */
    const alive = (): void => {
      clearTimeout(silence)
      if (session.heartbeat) silence = setTimeout(cut, session.heartbeat * 2)
    }
    /** The server takes a message for a session that lives: its stream ends after the last answer. */
    const end = (): void => {
      clearTimeout(deadline)
      if (busy || lines.length) deadline = setTimeout(() => abort.abort(), REALTIME_CLOSE_TIMEOUT)
      else abort.abort()
    }
    /**
     * One POST at a time, or a short message overtakes a long one. What comes meanwhile waits in the outbox, and leaves
     * with the next.
     */
    const post = async (): Promise<void> => {
      busy = true
      size = 0
      let count = 0
      let body = ''
      for (const line of lines) {
        if (count && body.length + line.length >= REALTIME_MAX_MESSAGE_BYTES) break
        body += count++ ? `\n${line}` : line
      }
      lines.splice(0, count)
      const status = await fetch(
        `${path}${room ? '&' : '?'}sid=${encodeURIComponent(session.id)}`,
        {
          ...request,
          method: 'POST',
          headers: { [CHANNEL_TOKEN_HEADER]: session.token },
          body,
        },
      ).then(
        (response) => (response.ok ? 0 : response.status),
        () => 503,
      )
      busy = false
      if (closedByUser) {
        if (lines.length) void post()
        end()
      } else if (abort.signal.aborted) return
      else if (status) {
        tell(errorFns, problem('SSE message refused', status))
        cut()
      } else if (lines.length) void post()
      else drain()
    }
    const later = (): void => queueMicrotask(() => void post())
    link = {
      busy: () => busy || size > REALTIME_MAX_MESSAGE_BYTES,
      send(text) {
        if (!lines.length) later()
        size += text.length
        lines.push(text)
      },
      close(rest) {
        if (!rest) return abort.abort()
        if (!busy && !lines.length && rest.length) later()
        lines = lines.concat(rest)
        end()
      },
    }
    void (async () => {
      let refused: Problem | undefined
      try {
        const res = await fetch(path, { ...request, headers: { accept: 'text/event-stream' } })
        sse = res.status !== 400
        if (refuses(res.status)) refused = await problemIn(res)
        if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
        const reader = res.body.getReader()
        const dec = new TextDecoder()
        let buf = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done || abort.signal.aborted) break
          alive()
          buf += dec.decode(value, { stream: true })
          for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
            const event = buf.slice(0, i)
            buf = buf.slice(i + 2)
            const data = event
              .split('\n')
              .filter((l) => l.startsWith('data:'))
              .map((l) => l.slice(5).replace(/^ /, ''))
              .join('\n')
            if (!data) continue
            if (data.startsWith('{"t":"hello"')) {
              session = { ...session, ...JSON.parse(data) }
              alive()
            }
            onFrame(data)
          }
        }
      } catch {
        // Closed or failed: reconnect below.
      }
      clearTimeout(silence)
      cut(refused)
    })()
  }

  const openLink = (ipc: IpcTransport): void => {
    transport = stream ? 'webtransport' : 'ipc'
    if (stream) opening = new AbortController()
    let ended = false
    const end = (): void => {
      if (ended) return
      ended = true
      lost()
    }
    const frame = (text: string) => {
      if (ended) return
      onFrame(text)
      ended = state === 'closed'
    }
    const promise = stream
      ? stream.open(name, path, frame, end, opening?.signal)
      : ipc.open(name, path, frame, end)
    promise.then((l) => {
      if (ended || closedByUser) return l.close()
      link = {
        send: (text) => {
          const taken: unknown = l.send(text)
          return taken !== false || !stream
        },
        close: () => {
          ended = true
          l.close()
        },
      }
      drain()
    }, end)
  }

  function open(): void {
    if (closedByUser) return
    const auto = !options.transport || options.transport === 'auto' || options.transport === 'ipc'
    const ipc = stream ?? options.ipc ?? (auto ? ipcTransport : null)
    if (ipc) {
      openLink(ipc)
      return
    }
    const ws = typeof WebSocket !== 'undefined' && options.transport !== 'sse'
    if (ws) openWs()
    else openSse()
  }

  const call = (method: string, input?: unknown): Promise<unknown> =>
    new Promise((resolve, reject) => {
      if (absent) {
        // A render has no use for an error. Other code on a server would wait for ever without one.
        if (!rendering())
          reject(new ChannelError(problem('connect() needs a baseUrl outside a browser', 503)))
        return
      }
      const n = nextId++
      const timer = setTimeout(
        () => fail(n, problem('Request Timeout', 408)),
        options.timeout ?? DEFAULTS.timeout,
      )
      pending.set(n, { resolve, reject, timer })
      send({ t: 'rpc', id: n, m: method, d: input }, n)
    })

  const listen = <F>(fns: Set<F>, fn: F): (() => void) => {
    if (!absent) fns.add(fn)
    return () => fns.delete(fn)
  }

  if (!absent) open()
  return {
    get state() {
      return state
    },
    get transport() {
      return transport
    },
    get id() {
      return id
    },
    on(event, fn) {
      let set = listeners.get(event)
      if (!set) {
        set = new Set()
        listeners.set(event, set)
      }
      return listen(set, fn as (d: unknown) => void)
    },
    onError: (fn) => listen(errorFns, fn),
    onState: (fn) => listen(stateFns, fn),
    emit(event, ...[data]) {
      send({ t: 'emit', e: event, d: data })
    },
    rpc: new Proxy(
      {},
      { get: (_t, m) => (input: unknown) => call(String(m), input) },
    ) as RpcCalls<T>,
    call,
    close() {
      closedByUser = true
      opening?.abort()
      // Over SSE a message can wait for its turn. What waits for a connection stays unsent, and calls without an
      // answer fail now.
      link?.close(state === 'open' ? Array.from(outbox.values(), ([text]) => text) : [])
      lost()
    },
  }
}
