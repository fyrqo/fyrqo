import { PROFILE_CPU_MAX_SECONDS, PROFILE_CPU_SECONDS } from '#config/defaults'
import { sameSecret } from '#config/text'

/** Memory readings of the process, in bytes. Which fields a host has depends on its runtime. */
export interface MemoryReading {
  /** Resident set size: what the process holds in RAM. */
  rss?: number
  /** The highest resident set size since the process started. */
  peakRss?: number
  /** The JavaScript heap, used and reserved. */
  heapUsed?: number
  heapTotal?: number
  /** Memory outside the heap held by JavaScript objects (buffers). */
  external?: number
}

/** How a host reads its memory; the server itself stays web-standard. */
export interface Memory {
  read(): MemoryReading
  /** A heap snapshot (`.heapsnapshot` JSON, for Chrome DevTools' Memory panel), when the runtime can take one. */
  snapshot?(): Promise<BodyInit>
}

/**
 * A host's CPU profiler: starts sampling, and the function it returns stops and gives the profile (`.cpuprofile`
 * JSON, Chrome DevTools' format). Rejects when the runtime has no profiler to start.
 */
export type CpuProfiler = () => Promise<() => Promise<string>>

/** What the profile endpoint reads from the host it runs on. */
export interface ProfileHost {
  /** `bun`, `node`, `deno`: named in messages and file names. */
  runtime: string
  memory?: Memory | undefined
  cpu?: CpuProfiler | undefined
  /** Lifts the host's idle timeout for this request (Bun cuts a response that takes longer), for a CPU profile. */
  untimed?: (() => void) | undefined
}

/** `server.profile` as the server runs it. */
export interface Profile {
  path: string
  /** `FYRQO_PROFILE_TOKEN`, or '' when unset. */
  token: string
  /** Heap snapshots are served: with a token, or in `dev`. */
  heap: boolean
  /** CPU profiles are served: with a token, or in `dev`. */
  cpu: boolean
  /** `profile.cpuMaxSeconds`: the longest CPU profile one request may ask for. */
  cpuMax: number
  /** `Server-Timing` is sent: to requests with the token, or in `dev` when none is set. */
  timing: boolean
  /** `profile.slow`: requests slower than this many milliseconds are logged with their phases. */
  slow?: number
}

const noStore = { 'cache-control': 'no-store' }

const text = (body: string, status: number): Response =>
  new Response(body, {
    status,
    headers: { ...noStore, 'content-type': 'text/plain; charset=utf-8' },
  })

/**
 * The seconds `?cpu=<seconds>` asks for: digits with an optional fraction, more than 0 and at most `max`
 * (`profile.cpuMaxSeconds`); `?cpu` alone is `PROFILE_CPU_SECONDS`. Null for anything else (the Rust server reads it
 * by the same rule).
 */
export function cpuSeconds(value: string, max = PROFILE_CPU_MAX_SECONDS): number | null {
  if (value === '') return PROFILE_CPU_SECONDS
  if (!/^\d+(?:\.\d+)?$/.test(value)) return null
  const n = Number(value)
  return n > 0 && n <= max ? n : null
}

/** One CPU profile at a time in a process: the runtime's profiler is the process's. */
let sampling = false

/** Waits `ms`, or less when the client goes away. */
const waitFor = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((done) => {
    if (signal.aborted) {
      done()
      return
    }
    const t = setTimeout(done, ms)
    signal.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        done()
      },
      { once: true },
    )
  })

/** `?cpu=<seconds>`: samples the process for that long and answers the profile. */
async function cpuResponse(
  request: Request,
  value: string,
  profile: Profile,
  host: ProfileHost,
): Promise<Response> {
  if (!profile.cpu) return text('CPU profiles need FYRQO_PROFILE_TOKEN outside dev.', 404)
  const seconds = cpuSeconds(value, profile.cpuMax)
  if (seconds === null)
    return text(`?cpu takes the seconds to sample: more than 0 and at most ${profile.cpuMax}.`, 400)
  if (!host.cpu) return text(`CPU profiles are not available on ${host.runtime}.`, 501)
  if (sampling) return text('A CPU profile is already running; ask again when it ends.', 409)
  sampling = true
  try {
    let stop: () => Promise<string>
    try {
      stop = await host.cpu()
    } catch (e) {
      const why = e instanceof Error ? `: ${e.message}` : ''
      return text(`CPU profiles are not available on ${host.runtime}${why}`, 501)
    }
    host.untimed?.()
    await waitFor(seconds * 1000, request.signal)
    return new Response(await stop(), {
      headers: {
        ...noStore,
        'content-type': 'application/json',
        'content-disposition': `attachment; filename="fyrqo-${host.runtime}-${Date.now()}.cpuprofile"`,
      },
    })
  } finally {
    sampling = false
  }
}

/**
 * Answers the profile endpoint: the readings as JSON, with `?heap` a heap snapshot, with `?cpu=<seconds>` a CPU
 * profile. 404 for a request without the token when one is set, so the endpoint does not say it is there; heap
 * snapshots hold the heap's contents (secrets included) and CPU profiles the app's code paths, so outside `dev` they
 * are only served with a token.
 */
export async function profileResponse(
  request: Request,
  url: URL,
  profile: Profile,
  host: ProfileHost,
): Promise<Response> {
  const { memory, runtime } = host
  const auth = request.headers.get('authorization') ?? ''
  if (profile.token && !sameSecret(auth, `Bearer ${profile.token}`))
    return new Response('Not Found', { status: 404 })
  const cpu = url.searchParams.get('cpu')
  if (cpu !== null) return cpuResponse(request, cpu, profile, host)
  if (url.searchParams.has('heap')) {
    const snapshot = memory?.snapshot
    if (!profile.heap || !snapshot)
      return new Response(
        profile.heap
          ? `Heap snapshots are not available on ${runtime}.`
          : 'Heap snapshots need FYRQO_PROFILE_TOKEN outside dev.',
        { status: 404, headers: noStore },
      )
    return new Response(await snapshot(), {
      headers: {
        ...noStore,
        'content-type': 'application/json',
        'content-disposition': `attachment; filename="fyrqo-${runtime}-${Date.now()}.heapsnapshot"`,
      },
    })
  }
  return Response.json({ runtime, ...memory?.read() }, { headers: noStore })
}
